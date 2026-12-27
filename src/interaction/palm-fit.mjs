import { Matrix4, Quaternion, Vector3 } from 'three'

// A hand spans a much larger region than an active collision patch. Fit
// to the visible torso in its own frame. Only the owner's contact layer
// decides which of the resulting probes can move a vertex.
const limit=(x,a,b)=>Math.max(a,Math.min(b,x))
const mix=(a,b,t)=>a+(b-a)*t
const names=['thumb','index','middle','ring','little']
const vec=()=>new Vector3()
const up=/* @__PURE__ */new Vector3(0,1,0)
const step=(from,to,t,rate)=>from+limit((to-from)*-Math.expm1(-t*48),-rate*t,rate*t)

// Fit two broad secants around the palm rather than accepting a single
// triangle normal at the lower fold. Keep a positive forward component
// even at a silhouette, so the longitudinal axis can't flip over.
function palmFrame(shell,center,normal,sign,grip,flank,grasp) {
  const {x,y,z}=center, sample=shell.depth
  function slope(dx,dy,fallback) {
    let sum=0,weight=0
    for (const k of [-.52,0,.52]) {
      const a=sample(x-dx-k*dy,y-dy+k*dx)
      const b=sample(x+dx-k*dy,y+dy+k*dx)
      if(!Number.isFinite(a+b)) continue
      sum+=limit((b-a)/(2*(dx+dy)),-1.55,1.55)
      weight++
    }
    return mix(limit(-fallback/Math.max(.33,normal.z),-1.35,1.35),sum/Math.max(1,weight),.333*weight)
  }
  const sx=slope(.024,0,normal.x)
  const sy=slope(0,.031,normal.y)
  // The palm approaches from below. Give the proximal joints room to
  // wrap over the ridge before the interphalangeal joints need to bend.
  const ahead=sample(x+sign*.007,y+.045)
  const arc=Number.isFinite(ahead) ? limit((z+sy*.045-ahead)/.025,0,1) : .45
  const rise=Number.isFinite(ahead) ? limit((ahead-z-.006)/.045,-1.12,1.05) : -.8
  // Where the heel has moved down onto the ribs, include the slope
  // behind the pick. Otherwise the fading cuff is the first point to
  // touch and holds the entire palmar pad in the air.
  const behind=sample(x-sign*.006,y-.041)
  const base=Number.isFinite(behind) ? limit((z-behind)/.041,-1.1,1.1) : sy
  // At the ribs a palm-width slope can be shallow while the fingers
  // encounter the underside. Start lifting the distal palm before the
  // little finger can prop up the entire hand.
  const ridge=sample(x+sign*.016,y+.080)
  const approach=(ridge-z-.010)/.080
  const localPitch=Math.max(rise-.20,mix(sy,base,.55)+.02+.14*arc+.075*grip)
  const pitch=limit(mix(localPitch,Math.max(localPitch,approach),
    limit((approach-.08)/.10,0,1)),-1.08,1.02)
  const outward=vec().set(-sx,-pitch,1).normalize()
  // Across a steep lower fold, angling every finger inward wedges the
  // thumb web against the ribs and props up the palm. Turn the hand as
  // a unit toward the outside, fading back to the side grip at the rim.
  const fold=grasp ? 0 : limit((sx*sign-.68)/.36,0,1)*limit((pitch-.24)/.35,0,1)*
    limit((-y-.04)/.04,0,1)*limit(1.2-flank*2,0,1)
  const inward=mix(.19+.30*limit((Math.abs(sx)-.64)/.68,0,1)+flank*1.05,-.20,fold)
  const axis=vec().set(inward,sign,inward*sx+sign*pitch).normalize()
  const basis=new Matrix4().makeBasis(axis,outward,axis.clone().cross(outward))
  return {rotation:new Quaternion().setFromRotationMatrix(basis),arc,
    wrist:limit(Math.atan(pitch)-Math.atan(base)+.095,0,.49)}
}

// Precompute the skinning rows once. Evaluating the blended vertices
// against a single palette avoids rebuilding four bone matrices per
// sample during the trial rotations.
function prepare(hand) {
  const {mesh,joints,skin,patches,sites,sections}=hand
  const {position,normal,skinIndex,skinWeight}=mesh.geometry.attributes
  const matrices=joints.map(()=>new Matrix4()),palette=matrices.map(()=>new Matrix4())
  for(const p of skin) {
    p.rest=vec().fromBufferAttribute(position,p.id)
    p.influences=[]
    for(let j=0;j<4;j++) {
      const w=skinWeight.getComponent(p.id,j)
      const bone=skinIndex.getComponent(p.id,j)
      if(w) p.influences.push({w,m:palette[bone],bone})
    }
  }
  const sample=vec()
  // The detachable mesh includes a short, fading length of forearm but
  // the imported wrist is its root. Bend this cuff about the heel so it
  // doesn't act as a rigid prop below the palm when approaching from below.
  const cuff=[],tracked=new Map(skin.map(v=>[v.id,v]))
  for(let i=0;i<position.count;i++) {
    const x=position.getX(i),y=position.getY(i),lever=hand.sign*x-.018
    if(lever>=0) continue
    const w=limit(-lever/.024,0,1)
    cuff.push({i,x,y,nx:normal.getX(i),ny:normal.getY(i),lever,w:w*w*(3-2*w),rest:tracked.get(i)?.rest})
  }
  let previous=0
  function flexWrist(tilt) {
    if(tilt===previous) return
    previous=tilt
    for(const {i,x,y,nx,ny,lever,w,rest} of cuff) {
      const c=Math.cos(tilt*w),s=Math.sin(tilt*w)
      position.setXY(i,x+hand.sign*((c-1)*lever+s*y),c*y-s*lever)
      normal.setXY(i,c*nx+hand.sign*s*ny,c*ny-hand.sign*s*nx)
      if(rest) rest.fromBufferAttribute(position,i)
    }
    position.needsUpdate=true
    normal.needsUpdate=true
  }
  function skinHand(vertices=skin,boneCount=joints.length) {
    for(let i=0;i<boneCount;i++) {
      const b=joints[i]
      b.updateMatrix()
      const parent=i%3===1?0:i-1
      if(i) matrices[i].multiplyMatrices(matrices[parent],b.matrix)
      else matrices[i].copy(b.matrix)
      palette[i].multiplyMatrices(matrices[i],mesh.skeleton.boneInverses[i])
    }
    for(const {point,rest,influences} of vertices) {
      point.setScalar(0)
      for(const {w,m} of influences) point.addScaledVector(sample.copy(rest).applyMatrix4(m),w)
    }
  }
  const probes=names.map((finger,i)=>({finger,part:'tip',points:sites[finger].tip,
    radius:limit(joints[3+i*3].position.length()*.29,.005,.008)}))
  for (const {finger,part,radius} of sections) probes.push({finger,part,radius,points:sites[finger][part]})
  probes.push({finger:'palm',part:'palm',radius:.025,points:sites.palm})
  // Test both sides of each surface ring, including the proximal
  // phalanges. A missing ring simply contributes no constraint.
  const samples=patches.slice(1).map((patch,i)=>{
    // The web has no useful lever arm about this joint. Forward its
    // clearance to the wrist. It cannot be freed by extending the finger.
    const root=hand.pivots[1+3*i]
    const points=i===0 ? patch.concat(patches[0].filter(v=>v.influences.some(b=>b.bone===1)))
      : patch.filter(v=>hand.sign*(v.rest.x-root.x)>.009)
    for (const v of points) {
      v.wrist=v.influences.find(b=>!b.bone)?.w??0
      v.pivot=vec()
    }
    return points.filter((v,j)=>i===0 || j%2===0 || v.rest.y<-.011)
  })
  const palm=patches[0].filter(v=>v.influences.every(b=>b.bone!==1))
  const thenar=patches[1].filter(v=>hand.sign*v.rest.x<.031)
  return {skinHand,flexWrist,probes,samples,palm,thenar,angles:new Float64Array(5),frame:new Matrix4(),point:vec()}
}

function place(hand,root,shell,frame) {
  const {mesh}=hand
  root.updateWorldMatrix(true,false)
  const toWorld=shell.local.clone().invert()
  root.matrixWorld.clone().invert().multiply(toWorld).multiply(frame)
    .decompose(mesh.position,mesh.quaternion,mesh.scale)
  mesh.visible=true
  mesh.updateMatrixWorld(true)
  return toWorld
}

// The thumb mound can already support the palm while the pad still
// hangs clear. Close the two short links around their own oblique axes.
// Test only the affected skin, never stretch a bone or move the wrist.
function fitThumb(hand,shell,frame,dt,reset,afterLoad) {
  const {joints,axes,wrapState:state}=hand
  const {point,skinHand}=state
  const pad=hand.pads[0]
  const neutral=state.thumbRest
  const initial=afterLoad ? state.thumbCurl : 0
  const key=afterLoad?'thumbFollow':'thumbCurl'
  function bend(extra) {
    joints[2].quaternion.setFromAxisAngle(axes[2],neutral+extra)
    joints[3].quaternion.setFromAxisAngle(axes[3],neutral*.53+extra*.48)
    skinHand(pad,4)
  }
  function clearance() {
    let min=Infinity
    for (const v of pad) min=Math.min(min,shell.gap(point.copy(v.point).applyMatrix4(frame)))
    return min
  }
  const active=!afterLoad || (hand.pressure>0 && state.hover<.00025)
  const gap=active?clearance():Infinity
  let target=0
  const trial=Number.isFinite(gap) && gap>.00025
  if (trial) {
    const max=Math.min(.94-neutral-initial,gap/.018)
    bend(initial+max)
    const end=clearance()
    if (Number.isFinite(end) && end<gap) {
      target=max*limit((gap-.0002)/(gap-end),0,1)
    }
  }
  const extra=reset ? target : limit(step(state[key],target,dt,2.8),0,.94-neutral-initial)
  state[key]=extra
  if (trial || extra) bend(initial+extra)
}

export function wrapPalm(hand,root,mode,position,normal,pressure,shell,
    {grip=0,spread=.8,dt=1/90,hover=0,stroke,lateral=false,overhang=0,bank=0}={}) {
  const {joints,sign,axes,pivots}=hand
  const state=hand.wrapState??=prepare(hand)
  const {frame,point,angles}=state
  const grasp=mode==='multi'
  const target=position.clone().applyMatrix4(shell.local)
  const reset=state.mode!==mode || state.stroke!==stroke
  // Roll the hand around the visible side. The cursor can travel half a
  // palm past the silhouette while fingers curl back onto the actual rig.
  const amount=lateral ? limit((Math.abs(target.x)-.074)/.025,0,1)*
    limit((.092-target.z+overhang)/.055,0,1) : 0
  const wanted=-sign*1.32*amount*amount*(3-2*amount)
  let yaw=reset ? wanted : step(state.yaw,wanted,dt,6)
  if (dt && Math.abs(yaw)<.0001) yaw=0
  if (!reset && yaw!==state.yaw) {
    // Re-express history in the new basis before damping. Without this,
    // rotating the depth projection would spin the hand a second time.
    const change=new Quaternion().setFromAxisAngle(up,state.yaw-yaw)
    state.center.applyQuaternion(change)
    state.q.premultiply(change)
    if (state.drawZ!==undefined) {
      state.drawZ=point.setFromMatrixPosition(frame).setZ(state.drawZ).applyQuaternion(change).z
    }
  }
  state.yaw=yaw
  state.overhang=reset ? overhang : step(state.overhang,overhang,dt,.62)
  if (yaw) {
    shell=shell.turned(yaw)
    target.copy(position).applyMatrix4(shell.local)
    target.x-=sign*state.overhang*.62
    const surface=shell.depth(target.x,target.y)
    if (Number.isFinite(surface)) target.z=surface
  }
  const n=normal.clone().transformDirection(shell.local)
  // A ray grazing the flank may land several centimetres behind the
  // visible bulge. Let the outer palm take that point while the knuckles
  // straddle the rim. Estimate the front of the hand's footprint from
  // nearby samples, independently of any single face normal.
  if (Math.abs(target.x)>.068 && Math.abs(yaw)<.25) {
    const toward=-Math.sign(target.x)
    const inner=shell.depth(target.x+toward*.018,target.y)
    const side=limit((inner-target.z-.022)/.046,0,1)
    if(side) {
      target.x+=toward*.014*side
      target.z=Math.max(target.z,inner-.024, shell.depth(target.x,target.y))
    }
  }
  if(reset) {
    state.mode=mode
    state.stroke=stroke
    state.center=target.clone()
    state.close=grip
    state.offset=undefined
    state.drawZ=undefined
    state.thumbFollow=0
  } else {
    // Integrate at the physics clock. A paused redraw advances no state.
    const z=step(state.center.z,target.z,dt,.63)
    const dist=Math.hypot(state.center.x-target.x,state.center.y-target.y)
    // A front ray can move from the ridge to a rib in a single pixel.
    // Limit travel along the side as well as along the front depth axis.
    const speed=mix(1.6,.46,limit(Math.max(Math.abs(yaw),Math.abs(wanted))/.36,0,1))
    state.center.lerp(target,Math.min(-Math.expm1(-dt*63),dt*speed/Math.max(1e-7,dist)))
    state.center.z=z
    state.close=step(state.close,grip,dt,7)
  }
  const center=state.center,close=state.close
  const {rotation,arc,wrist}=palmFrame(shell,center,n,sign,close,Math.abs(yaw)/1.32,grasp)
  // Roll around the palm normal before fitting the fingers to the surface.
  if (bank) rotation.multiply(new Quaternion().setFromAxisAngle(up,bank))
  state.wrist=reset?wrist:step(state.wrist,wrist,dt,3)
  state.flexWrist(state.wrist)
  if(reset) {
    state.q=rotation
    state.arc=arc
  } else {
    state.q.rotateTowards(rotation,Math.min(6.2*dt,state.q.angleTo(rotation)*-Math.expm1(-dt*39)))
    state.arc=step(state.arc,arc,dt,5)
  }
  const arch=.35+.4*state.arc+.25*close
  frame.makeRotationFromQuaternion(state.q)
  // Share the roll around the outer flank with the middle joints. Use
  // the filtered palm orientation so a change of triangle cannot snap them.
  const roll=limit((Math.abs(frame.elements[4])-.55)/.22,0,1)
  const origin=center.clone().sub(vec().set(.046*sign,-.021,-.007).applyMatrix4(frame))
  frame.setPosition(origin)
  joints[0].quaternion.identity()
  // No rigid metacarpals in the imported hand. Roll the ulnar roots
  // around the wrist, keeping the original parent-child lengths. The
  // two outer joints flex together and never chase a missing fingertip.
  // On the upper slope the thumb mound meets the surface before the
  // flat pad. Include it in the initial wrist height, at an open angle.
  const thumbOpen=.38
  state.thumbRest=.42+.25*close
  for(let i=0;i<5;i++) {
    const k=1+3*i,b=joints[k],thumb=i===0
    const cup=[0,0,.012,.056,.104][i]*arch
    b.position.copy(pivots[k])
    if(cup) b.position.applyAxisAngle(vec().set(0,0,-sign),cup)
    // Reserve some web space even at the narrow end of the fan.
    const splay=thumb ? .065+.10*(spread-.8)+.19*(spread**5-.8**5) :
      [-.04,.01,0,-.016,-.035][i]+(spread-.8)*[0,.18,.04,-.12,-.24][i]
    const pip=thumb ? state.thumbRest :
      .26+.032*i+.15*state.arc+.16*roll+(grasp ? .13 : .03)+close*(grasp ? .20 : .14)
    const dip=pip*(thumb ? .53 : .51)
    b.rotation.set(0,-sign*splay,thumb ? sign*thumbOpen : 0,'ZYX')
    joints[k+1].quaternion.setFromAxisAngle(axes[k+1],pip)
    joints[k+2].quaternion.setFromAxisAngle(axes[k+2],dip)
  }
  state.skinHand()
  const gap=pts=>{
    let min=Infinity
    for(const p of pts) min=Math.min(min,shell.gap(point.copy(p.point).applyMatrix4(frame)))
    return min
  }
  const palmGap=gap(state.palm)
  const upper=limit((frame.elements[5]+.12)/.2,0,1)
  const support=Number.isFinite(palmGap)
    ? mix(palmGap,Math.min(palmGap,gap(state.thenar)+.001),upper) : gap(state.thenar)
  // Return just the thumb patch to its neutral root before testing the
  // absolute joint angles. The web shares weights with adjacent bones.
  joints[1].rotation.z=0
  state.skinHand(state.samples[0],4)
  let dz=Number.isFinite(support) ? limit((grasp ? .0045 : .00025)-support,-.027,.060) : 0
  dz+=state.overhang*.62
  if(!reset) dz=step(state.height,dz,dt,1.05)
  state.height=dz
  frame.elements[14]+=dz
  for(let i=0;i<5;i++) {
    const k=1+3*i, base=joints[k],pivot=base.position,thumb=i===0
    const sample=state.samples[i]
    // At the web, only the finger's share of a blended vertex rotates
    // around its root. The wrist contribution remains in place.
    for (const v of sample) v.pivot.copy(pivot).lerp(v.rest,v.wrist)
    // Search a single bounded motion of the complete chain at the MCP.
    // The first supporting phalanx stops the rotation for the whole ray.
    const clearance=angle=>{
      let d=Infinity
      const c=Math.cos(angle),s=-sign*Math.sin(angle)
      for (const {point:p,pivot:q} of sample) {
        const x=p.x-q.x, y=p.y-q.y
        point.set(c*x-s*y+q.x,s*x+c*y+q.y,p.z).applyMatrix4(frame)
        // Let the long fingers close into a small contact allowance. The
        // final whole-hand clearance removes overlap before drawing.
        const allowance=thumb ? 0 : .00125+.0004*limit((.044-sign*x)/.025,0,1)
        d=Math.min(d,shell.gap(point)+allowance)
      }
      return d
    }
    let lo=thumb ? -1.16 : -.50, hi=thumb ? .44 : 1.19
    const rest=thumb ? -.44 : .13+.16*arch
    const distance=clearance(rest)
    let angle=rest
    if (Number.isFinite(distance)) {
      if (distance<0) hi=rest
      else lo=rest
      for(let j=0;j<(thumb ? 8 : 7);j++) {
        const a=.5*(lo+hi)
        const d=clearance(a)
        if(d>0 && Number.isFinite(d)) lo=a
        else hi=a
      }
      angle=lo
    }
    if (i>1 && !Number.isFinite(clearance(angle))) angle=mix(angles[i-1],rest,.28)
    if (i>1) angle=Math.min(angle,angles[i-1]+.42)
    angles[i]=reset?angle:step(angles[i],angle,dt,5.8)
    base.rotation.z=-sign*angles[i]
  }
  state.skinHand()
  fitThumb(hand,shell,frame,dt,reset,false)
  const min=gap(hand.skin)
  const lift=Number.isFinite(min)?limit(-min-.00035,0,.046):0
  state.lift=reset?lift:step(state.lift,lift,dt,1.12)
  frame.elements[14]+=state.lift+hover
  state.toWorld=place(hand,root,shell,frame)
  hand.mode=mode
  hand.state=null
  hand.history=null
  hand.pressure=pressure
  state.hover=hover
  if (!pressure) return []
  const probes=[],palm=hand.heel.clone().applyMatrix4(frame).applyMatrix4(state.toWorld)
  const m=state.toWorld.clone().multiply(frame)
  const outward=vec().setFromMatrixColumn(m,1).normalize()
  for(const {finger,part,points,radius} of state.probes) {
    if(grasp && (part==='palm'||part==='base')) continue
    const min=gap(points)
    if(!Number.isFinite(min)) continue
    const at=vec()
    let total=0
    for(const p of points) {
      const d=shell.gap(point.copy(p.point).applyMatrix4(frame))
      const w=Math.max(0,.002+min-d)
      at.addScaledVector(point,w)
      total+=w
    }
    if(!total) continue
    at.multiplyScalar(1/total)
    // No physical stroke is generated by skinning overlap or a missed
    // patch. Virtual pressure is limited by the commanded travel.
    at.z+=Math.max(0,-min)
    const travel=(part==='palm' ? .014 : .016)*pressure
    at.applyMatrix4(state.toWorld).addScaledVector(outward,radius-travel)
    probes.push({finger,part,radius,position:at,palm:part==='palm'?undefined:palm})
  }
  return probes
}

// Translate the coherent hand into the indentation left after pressure.
// Only the opposed thumb takes up the remaining pad clearance. Its
// display correction does not feed back into the next pressure samples.
export function followPalm(hand,root,shell,dt) {
  const {frame,point,hover}=hand.wrapState
  const state=hand.wrapState
  if (state.yaw) shell=shell.turned(state.yaw)
  let nearest=Infinity
  for(const {point:p} of hand.skin) nearest=Math.min(nearest,shell.gap(point.copy(p).applyMatrix4(frame)))
  let dz=Number.isFinite(nearest) ? limit(.00012+hover-nearest,-.014,.04) : 0
  if (state.mode==='multi') {
    let palmGap=Infinity
    for(const {point:p} of hand.patches[0]) palmGap=Math.min(palmGap,shell.gap(point.copy(p).applyMatrix4(frame)))
    dz=Math.max(dz,.0022+hover-palmGap)
  }
  state.offset=state.offset===undefined?dz:step(state.offset,dz,dt,1.3)
  const z=frame.elements[14]+state.offset
  state.drawZ=state.drawZ===undefined ? z : limit(z,state.drawZ-.57*dt,state.drawZ+.68*dt)
  const draw=frame.clone().setPosition(point.setFromMatrixPosition(frame).setZ(state.drawZ))
  fitThumb(hand,shell,draw,dt??0,false,true)
  place(hand,root,shell,draw)
}
