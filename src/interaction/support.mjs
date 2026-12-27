import { Vector3 } from 'three'

// Placement shared by the input driver and the offline reference camera.
export const fromBelow = action => ['under','lift','cup','scoop','alternate'].includes(action)
export const cupped = action => action==='cup'||action==='scoop'
export const supportGrip = (action,pressure) => (cupped(action) ? .68 : .29)*pressure

export function supportFrame(picker,target,action,pressure,hover) {
  const {position,normal}=picker.sample(target)
  const {up,right,front,half}=picker.axes()
  const s=target.side==='L'?1:-1, cup=cupped(action)
  // The palm rolls from facing up to supporting the outer slope. Fingers
  // run across the lower rim, with the wrist staying outside the torso.
  const tilt=cup ? .48 : .09
  const down=up.clone().negate().addScaledVector(right,s*tilt).addScaledVector(front,.36).normalize()
  normal.lerp(down,cup ? .52 : .7).normalize()
  // Leave space for both sets of fingers at the midline. The fingertips
  // point forward around the edge instead of behind the rib cage.
  // From below, roll the wrist farther forward to keep the thumb out
  // of the rib cage. The oblique cup already has this lateral clearance.
  const forward=(cup ? .55 : 1.05)+1.5*Math.max(0,Math.min(1,(.083-half)/.023))
  const tangent=right.clone().multiplyScalar(-s).addScaledVector(front,forward)
  // Move the heel laterally so the long fingers do not meet at the midline.
  const fit=picker.fit(target.side)
  const start=position.clone()
  for(const fraction of [1,.75,.5,.25,0]) {
    position.copy(start).addScaledVector(right,s*(cup ? .012 : .019)*fraction).addScaledVector(front,.012*fraction)
    const dist=fit(position,normal)
    if(Number.isFinite(dist)){
      position.addScaledVector(normal,-dist)
      break
    }
  }
  position.addScaledVector(up,-hover).addScaledVector(front,.24*hover)
  return {position,normal,tangent,fit,grip:supportGrip(action,pressure)}
}

export function supportProbes(hands,picker,target,action,pressure,hover,spread,grip) {
  const {side}=target
  const at=supportFrame(picker,target,action,pressure,hover)
  grip=Math.max(at.grip,grip)
  const pads=hands.pose(side,'palm',at.position,at.normal,pressure,at.fit,{grip,spread,tangent:at.tangent})
  if(!pressure)return []
  return pads.map(pad=>({...pad,side,grip}))
}

export const isGather = action => ['gather','gatherPulse','gatherRoll'].includes(action)

// Fractions of the lateral spring drive at full seating. The web and
// thenar lead, while losing a palm or finger reduces the transmitted load.
// Local mesh response still uses every sphere's measured depth directly.
const gatherWeights={web:.30,thenar:.23,palm:.22,index:.13,ring:.12}
export function gatherLoad(contacts) {
  let load=0
  for (const {finger,depth} of contacts) {
    load+=(gatherWeights[finger]??0)*Math.min(1,depth/.003)
  }
  return Math.min(1,load)
}

const landmarks=new WeakMap()
// Pick actual palmar skin vertices by rest coordinate (metres) and bone
// weights. The first two sites define the wrist anchor, not a contact mask.
function gatherLandmarks(mesh,sign) {
  if (landmarks.has(mesh)) return landmarks.get(mesh)
  const {position,skinWeight,skinIndex}=mesh.geometry.attributes
  const names=mesh.skeleton.bones.map(b=>b.name)
  const p=new Vector3()
  function closest(finger,x,y,z,radius,binding) {
    const at=new Vector3(x*sign,y,z)
    let best=Infinity,id
    for (let i=0;i<position.count;i++) {
      const distance=p.fromBufferAttribute(position,i).distanceToSquared(at)
      if (distance>=best) continue
      const weights={}
      for (let k=0;k<4;k++) {
        const name=names[skinIndex.getComponent(i,k)]
        weights[name]=(weights[name]??0)+skinWeight.getComponent(i,k)
      }
      if (finger==='web' ? !(weights.thumb1>.05 && weights.index1>.05) : !(weights[binding]>.5)) continue
      id=i
      best=distance
    }
    if (id===undefined) throw new Error('Missing hand landmark '+finger)
    return {id,finger,part:binding===finger+'1'?'base':finger,radius}
  }
  const pads=[
    closest('web',.042,-.019,.020,.012),
    closest('thenar',.015,-.030,.024,.016,'thumb1'),
    closest('palm',.038,-.016,-.001,.017,'wrist'),
    closest('index',.072,-.015,.024,.008,'index1'),
    closest('ring',.068,-.014,-.0095,.008,'ring1'),
  ]
  landmarks.set(mesh,pads)
  return pads
}

export function gatherProbes(hands,picker,target,pressure,hover,spread) {
  const {side}=target, sign=side==='L'?-1:1
  const {position,normal}=picker.sample(target)
  const {up,right,front,half}=picker.axes()
  const outward=right.multiplyScalar(-sign)
  const narrow=Math.max(0,Math.min(1,(.058-half)/.016))
  const tangent=up.clone().addScaledVector(outward,-1.08+.40*narrow)
  const back=front.clone().addScaledVector(outward,.81+.10*narrow).addScaledVector(up,-.15).normalize()
  hands.pose(side,'web',position,back,pressure,null,{spread,tangent})
  const mesh=hands.mesh(side)
  const sites=gatherLandmarks(mesh,sign)
  const skin=({id})=>mesh.getVertexPosition(id,new Vector3()).applyMatrix4(mesh.matrixWorld)
  // Lower the web to let the ring finger wrap onto the upper slope.
  // The hovering hand clears the front as well as the outer side.
  const shift=position.addScaledVector(up,-.0195)
    .addScaledVector(outward,hover-.0138+.014*(.65-pressure)+.005*Math.max(0,1-pressure/.55)**2)
    .addScaledVector(front,.003+.007*(.65-pressure)+.42*hover)
    .addScaledVector(skin(sites[0]),-.5).addScaledVector(skin(sites[1]),-.5)
  mesh.position.copy(hands.root.worldToLocal(mesh.getWorldPosition(new Vector3()).add(shift)))
  mesh.updateMatrixWorld(true)
  if (!pressure) return []
  // Each pad is tangent to its own posed skin sample. The index spans
  // the front slope while the ring and palm load the outside.
  const axis=(x,y,z)=>outward.clone().multiplyScalar(x).addScaledVector(up,y).addScaledVector(front,z).normalize()
  const axes=[normal,normal,axis(.8,0,.6),axis(.25,.35,.9),axis(.7,.55,.45)]
  // Seat the two phalanges independently on the moving mesh. Rotate at
  // the MCP instead of moving either collision sphere off the finger.
  const fit=picker.fit(side)
  for (const i of [3,4]) {
    const site=sites[i], joint=mesh.skeleton.getBoneByName(site.finger+'1')
    const point=skin(site)
    const gap=fit(point,axes[i])
    if (!Number.isFinite(gap)) continue
    const lever=point.distanceTo(joint.getWorldPosition(new Vector3()))
    const depth=(i===3 ? .008 : .006)*pressure
    const roll=(gap+depth)/Math.max(lever,.014)
    joint.rotation.z-=sign*Math.max(-.23,Math.min(.18,roll))*Math.min(1,pressure*4)*Math.max(0,1-hover/.012)
  }
  mesh.updateMatrixWorld(true)
  return sites.map((site,i)=>({
    side,finger:site.finger,part:site.part,radius:site.radius,position:skin(site).addScaledVector(axes[i],site.radius),
  }))
}
