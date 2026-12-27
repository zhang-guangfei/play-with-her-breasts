import { Matrix4, Raycaster, Ray, Vector3, Triangle } from 'three'
import { fromBelow, cupped, isGather } from './support.mjs'

// Filter by actual skin weights once. A pick stores the triangle and
// barycentric coordinates, so it can follow the posed garment or body.
export function createPicker(model, canvas, camera) {
  const mesh = model.clothed ? model.top : model.body
  // The original faces are the only ones that can carry a load. Manual
  // tools can also rest on neighbouring unweighted ribs and upper abdomen.
  // Keep this separate from the collision patch in Core/contact.
  const points=[], faces=[], surround=[], hull=[], sources=[]
  function collect(source,belowHem=false) {
    const {skinIndex,skinWeight,position}=source.geometry.attributes
    const index=source.geometry.index.array
    const binding=source.skeleton.bones.map(b=>/^cf_s_b(?:ust0[123]|nip.*)_([LR])$/.exec(b.name)?.[1])
    const torso=source.skeleton.bones.map(b=>/^cf_s_(?:bust|bnip|spine|waist|neck)/.test(b.name))
    const vertices=[]
    for (let i=0;i<position.count;i++) {
      const x=position.getX(i),y=position.getY(i),z=position.getZ(i)
      if (y<.955 || (belowHem && y>1.146)) continue
      let l=0,r=0,t=0
      for(let k=0;k<4;k++) {
        const j=skinIndex.getComponent(i,k), w=skinWeight.getComponent(i,k)
        if (binding[j]==='L') l+=w
        if (binding[j]==='R') r+=w
        if (torso[j]) t+=w
      }
      if (!l && !r && t<=.2) continue
      const v={i,l,r,x,y,z,torso:t>.2,adjacent:[],extended:[],pos:new Vector3(),local:new Vector3()}
      vertices[i]=v
    }
    for (let i=0;i<index.length;i+=3) {
      const a=vertices[index[i]], b=vertices[index[i+1]], c=vertices[index[i+2]]
      if (!a || !b || !c) continue
      const inside=a.torso && b.torso && c.torso
      if (inside) hull.push({a:a.local,b:b.local,c:c.local,inv:0,minX:0,minY:0,maxX:0,maxY:0})
      const l=a.l+b.l+c.l, r=a.r+b.r+c.r
      const side=l>r ? 'L' : 'R'
      const active=!belowHem && (side==='L'?a.l&&b.l&&c.l:a.r&&b.r&&c.r)
      // 0000 rest coordinates. Include the lateral rib cage, stopping
      // short of the back, neckline and arm openings.
      if (!active && (!inside || (a.y+b.y+c.y)/3<1.098 || (a.y+b.y+c.y)/3>1.365 ||
        (a.z+b.z+c.z)/3<-.048 || Math.abs(a.x+b.x+c.x)>.465)) continue
      const face={a,b,c,side:active?side:a.x+b.x+c.x>0?'L':'R',support:!active}
      if (active) {
        faces.push(face)
        for (const v of [a,b,c]) v.adjacent.push(face)
      } else surround.push(face)
      for (const v of [a,b,c]) v.extended.push(face)
    }
    const live=vertices.filter(v=>v.torso || v.extended.length)
    points.push(...live)
    sources.push(createSampler(source,live))
  }
  collect(mesh)
  if (model.clothed) collect(model.body,true)
  const extended=faces.concat(surround)
  const used=points.filter(v=>v.adjacent.length)
  const supported=points.filter(v=>v.extended.length)
  supported.forEach((v,i)=>{v.slot=i;v.rest=new Vector3()})
  function partition(faces,vertices,key) {
    const group={all:{faces,vertices}}
    for (const side of ['L','R']) group[side]={
      faces:faces.filter(f=>f.side===side),
      vertices:vertices.filter(v=>v[key].some(f=>f.side===side)),
    }
    return group
  }
  const patches=partition(faces,used,'adjacent'), supports=partition(extended,supported,'extended')
  let revision=0
  function refresh() {
    for (const update of sources) if (update()) revision++
    return revision
  }
  const raycaster = new Raycaster(), spot = new Vector3()
  function trace(ray,side,manual=false) {
    refresh()
    let hit = null, best = Infinity
    for (const face of manual?extended:faces) {
      if (side && side!==face.side) continue
      const {a,b,c}=face
      if (!ray.intersectTriangle(a.pos,b.pos,c.pos,true,spot)) continue
      const distance=spot.distanceToSquared(ray.origin)
      if (distance>=best) continue
      best=distance
      hit={face,side:face.side,uvw:Triangle.getBarycoord(spot,a.pos,b.pos,c.pos,new Vector3()),extended:manual,support:face.support}
    }
    return hit
  }
  function sample({face,uvw,extended}) {
    refresh()
    const {a,b,c} = face
    const position = new Vector3(), normal = new Vector3(), n = new Vector3(), tri = new Vector3()
    for (const [v,w] of [[a,uvw.x],[b,uvw.y],[c,uvw.z]]) {
      n.setScalar(0)
      for (const f of extended?v.extended:v.adjacent) {
        Triangle.getNormal(f.a.pos,f.b.pos,f.c.pos,tri)
        n.add(tri)
      }
      position.addScaledVector(v.pos,w)
      normal.addScaledVector(n.normalize(),w)
    }
    return {position, normal:normal.normalize()}
  }
  // At a grazing angle the side wall can be visible even if the front
  // projection is occluded. Accept outward-facing ribs, never a back face.
  const localPoint=new Vector3(), faceNormal=new Vector3()
  function accessible(point,shell,face) {
    const p=localPoint.copy(point).applyMatrix4(shell.local)
    const z=shell.depth(p.x,p.y)
    if (Number.isFinite(z) && z-p.z<=.006) return true
    if (Math.abs(p.x)<.075 || p.z<-.048 || p.z>.080) return false
    const {a,b,c}=face
    const n=Triangle.getNormal(a.pos,b.pos,c.pos,faceNormal).transformDirection(shell.local)
    return Math.sign(p.x)*n.x>.58 && n.z>-.64
  }
  // The friction spring stores displacement in the original tangent frame.
  // Project its endpoint onto the current triangle patch, including edges.
  // A ray along the original normal can miss a steep flank entirely. Use
  // the interpolated normal of the new facet to roll the hand as it slides.
  function slide(target,offset,start=sample(target)) {
    if (offset.lengthSq()<1e-12) return start
    const point=start.position.clone().add(offset)
    refresh()
    const nearest=closestOn((target.extended?supports:patches)[target.side],point)
    return nearest?sample({...nearest,extended:target.extended}):start
  }
  function closestOn(patch,point) {
    const triangle=new Triangle(), uvw=new Vector3(), bestUVW=new Vector3()
    let best=Infinity, nearest=null, shell
    for (const face of patch.faces) {
      const {a,b,c}=face
      triangle.a=a.pos
      triangle.b=b.pos
      triangle.c=c.pos
      triangle.closestPointToPoint(point,spot)
      const d=spot.distanceToSquared(point)
      if (d>=best || !triangle.getBarycoord(spot,uvw)) continue
      if (face.support && !accessible(spot,shell??=clearance(),face)) continue
      nearest=face
      bestUVW.copy(uvw)
      best=d
    }
    return nearest?{face:nearest,uvw:bestUVW}:null
  }
  // A palm can straddle the silhouette even when its centre no longer
  // intersects a triangle. Find the actual rim on the pointer's row.
  // Store the overhang separately so sliding and mirroring never invent
  // a floating triangle or extend the set of force-bearing vertices.
  function lateralReach(ray,front) {
    if (front<.70) return null
    const right=new Vector3(1,0,0).transformDirection(model.root.matrixWorld)
    const row=new Vector3().crossVectors(ray.direction,right).normalize()
    const across=right.projectOnPlane(ray.direction).normalize()
    const origin=model.root.getWorldPosition(new Vector3())
    const offset=across.dot(ray.origin)-across.dot(origin)
    if (Math.abs(offset)<.063 || Math.abs(offset)>.22) return null
    const sign=Math.sign(offset), side=sign>0?'L':'R'
    const reach=.046*Math.min(1,(front-.7)/.18)
    const level=row.dot(ray.origin), edge=new Vector3(), point=new Vector3()
    let dist=reach, chosen
    function intersect(face,a,b,da,db) {
      if ((da<0)===(db<0)) return
      point.lerpVectors(a.pos,b.pos,da/(da-db))
      const d=sign*(across.dot(ray.origin)-across.dot(point))
      if (d<0 || d>=dist) return
      dist=d
      chosen=face
      edge.copy(point)
    }
    for (const face of supports[side].faces) {
      const {a,b,c}=face
      if (sign*(a.x+b.x+c.x)<.183) continue
      const da=row.dot(a.pos)-level, db=row.dot(b.pos)-level, dc=row.dot(c.pos)-level
      if ((da<0)===(db<0) && (da<0)===(dc<0)) continue
      if (Triangle.getNormal(a.pos,b.pos,c.pos,faceNormal).dot(ray.direction)>0) continue
      intersect(face,a,b,da,db)
      intersect(face,b,c,db,dc)
      intersect(face,c,a,dc,da)
    }
    if (!chosen) return null
    const {a,b,c}=chosen
    const uvw=Triangle.getBarycoord(edge,a.pos,b.pos,c.pos,new Vector3())
    return uvw && {face:chosen,side,uvw,extended:true,support:true,overhang:dist}
  }
  function pick(e,manual=false) {
    const rect=canvas.getBoundingClientRect()
    camera.updateMatrixWorld()
    raycaster.setFromCamera({x:2*(e.clientX-rect.left)/rect.width-1, y:1-2*(e.clientY-rect.top)/rect.height},camera)
    const ray=raycaster.ray
    const forward=new Vector3(0,0,1).transformDirection(model.root.matrixWorld)
    const front=-ray.direction.dot(forward)
    if (manual && (front<-.18 || camera.position.clone().applyMatrix4(model.root.matrixWorld.clone().invert()).z<-.015)) return null
    const h=trace(ray,undefined,manual)
    if (h && (!h.support || accessible(sample(h).position,clearance(),h.face))) return h
    if (manual && !h) {
      const rim=lateralReach(ray,front)
      if (rim) return rim
    }
    // A ray grazing the outer silhouette or passing through the narrow
    // centre seam can miss the last face. Snap only within a fingertip
    // radius, onto a real weighted edge. Never add torso colliders.
    let dist=.006**2, closest=null
    const edge=new Vector3(), uvw=new Vector3()
    for (const face of faces) {
      const {a,b,c}=face
      const reach=Math.max(a.pos.distanceToSquared(b.pos),a.pos.distanceToSquared(c.pos))
      if (ray.distanceSqToPoint(a.pos)>(.006+Math.sqrt(reach))**2) continue
      if (Triangle.getNormal(a.pos,b.pos,c.pos,spot).dot(ray.direction)>0) continue
      for (const [u,v] of [[a,b],[b,c],[c,a]]) {
        const d=ray.distanceSqToSegment(u.pos,v.pos,null,edge)
        if (d>=dist || !Triangle.getBarycoord(edge,a.pos,b.pos,c.pos,uvw)) continue
        closest={face,side:face.side,uvw:uvw.clone(),extended:manual}
        dist=d
      }
    }
    return closest
  }
  function front(point,side) {
    const forward = new Vector3(0,0,1).transformDirection(model.root.matrixWorld)
    return trace(new Ray(point.clone().addScaledVector(forward,.26),forward.negate()),side)
  }
  // A rigid support can seat a wrist but cannot keep a pressure stroke
  // alive. Leave a small margin inside the fading skin-weight boundary.
  function canLoad({face,side,uvw,overhang}) {
    if (face.support || overhang) return false
    const key=side==='L'?'l':'r'
    return face.a[key]*uvw.x+face.b[key]*uvw.y+face.c[key]*uvw.z>=.15
  }
  // Work in the posed chest frame. The two outer references are bones,
  // not fixed coordinates, so this follows size and the torso's yaw.
  function axes() {
    const L=model.bones.get('cf_j_bust03_L').getWorldPosition(new Vector3())
    const R=model.bones.get('cf_j_bust03_R').getWorldPosition(new Vector3())
    const right=L.clone().sub(R)
    const half=right.length()*.5
    right.normalize()
    const front=new Vector3(0,0,1).transformDirection(model.root.matrixWorld).projectOnPlane(right).normalize()
    return {mid:L.lerp(R,.5),right,up:front.clone().cross(right),front,half}
  }
  // Select a real lower facet once at touchdown. A ray cast from the front
  // at a fixed Y offset often lands on the anterior surface instead.
  function lower(side,cup) {
    const {mid,right,up,front,half}=axes()
    const sign=side==='L'?1:-1
    const wanted=right.clone().multiplyScalar(sign*(cup ? .56 : .08))
      .addScaledVector(up,cup?-.69:-.86).addScaledVector(front,.47).normalize()
    const depth=.026+.031*model.shape.body3
    const x=half*(cup?1.13:.86)
    const p=new Vector3(),n=new Vector3()
    let best=-Infinity,chosen=null
    refresh()
    for(const face of faces) {
      if(face.side!==side) continue
      const {a,b,c}=face, attr=side==='L'?'l':'r'
      const weight=(a[attr]+b[attr]+c[attr])/3
      if(weight<.34) continue
      p.copy(a.pos).add(b.pos).add(c.pos).multiplyScalar(1/3).sub(mid)
      const dx=p.dot(right)*sign-x, drop=-p.dot(up)
      if(Math.abs(dx)>.026||drop<.012||drop>.087) continue
      Triangle.getNormal(a.pos,b.pos,c.pos,n)
      if(n.dot(front)<.06||n.dot(up)>-.08) continue
      const score=n.dot(wanted)+.08*weight-175*dx*dx-45*(drop-depth)**2
      if(score<=best)continue
      best=score
      chosen={face,side,uvw:new Vector3(1/3,1/3,1/3)}
    }
    return chosen
  }
  // Approach from the outer slope, away from the anterior tip and armpit.
  // Store the chosen facet on touchdown so both pads follow the same skin
  // as the two halves move towards each other.
  function outer(side) {
    const {mid,right,up,front,half}=axes()
    const sign=side==='L'?1:-1, attr=side==='L'?'l':'r'
    const size=model.shape.body3, p=new Vector3(), n=new Vector3()
    const wanted=right.clone().multiplyScalar(sign*.89).addScaledVector(front,.46).addScaledVector(up,.04)
    let best=-Infinity,chosen=null
    refresh()
    for (const face of faces) {
      if (face.side!==side) continue
      const {a,b,c}=face, weight=(a[attr]+b[attr]+c[attr])/3
      if (weight<.45) continue
      p.copy(a.pos).add(b.pos).add(c.pos).multiplyScalar(1/3).sub(mid)
      const x=p.dot(right)*sign-half, y=p.dot(up), z=p.dot(front)
      // Keep even the innermost pad off the front projection at minimum
      // size with the longest body12 setting.
      if (x<.014 || Math.abs(y)>.033) continue
      Triangle.getNormal(a.pos,b.pos,c.pos,n)
      if (n.dot(right)*sign<.55 || n.dot(front)<.08) continue
      const score=n.dot(wanted)+.12*weight-80*(x-.009-.022*size)**2-18*Math.max(0,.021-x)
        -145*(y+.001)**2-80*(z+.003+.023*size)**2
      if (score<=best) continue
      best=score
      chosen={face,side,uvw:new Vector3(1/3,1/3,1/3)}
    }
    return chosen
  }
  function center(side,action) {
    if (isGather(action)) return outer(side)
    const p=model.bones.get('cf_j_bust03_'+side).getWorldPosition(new Vector3())
    if (action==='palmRoll') {
      // Offset both anchor points independently of the spring excursion.
      const {right,up}=axes()
      const outside=p.clone().addScaledVector(right,side==='L' ? .005 : -.005).addScaledVector(up,-.014)
      return front(outside,side)??front(p,side)
    }
    if (fromBelow(action)) {
      const anchored=lower(side,cupped(action))
      if(anchored)return anchored
      p.y-=.024
    }
    return front(p,side)
  }
  function mirror(hit) {
    const p=model.root.worldToLocal(sample(hit).position)
    p.x*=-1
    const side=hit.side==='L'?'R':'L'
    const mirrored=model.root.localToWorld(p)
    if (hit.extended) {
      // A reflected rib point and the outer chest can share (x,y) but
      // differ by centimetres in depth. Preserve the 3D surface branch.
      const near=closestOn(supports[side],mirrored)
      if (near) return {...near,side,extended:true,support:!!hit.overhang || near.face.support,overhang:hit.overhang}
    }
    return front(mirrored,side) ?? center(side)
  }
  function fit(side,across=false,manual=false) {
    const patch=(manual?supports:patches)[across?'all':side]
    refresh()
    // This stroke's parallel rays refer to the unloaded mesh. Keep that
    // sample intact when clearance() refreshes the deformed surface.
    for (const v of patch.vertices) v.rest.copy(v.pos)
    const ray = new Ray(), axis=new Vector3(), previous=new Vector3()
    // A pose tests many parallel rays. Cull faces outside the line's
    // transverse coordinate before doing the exact intersection.
    const transverse=new Float64Array(supported.length)
    return (p,n) => {
      if (!previous.equals(n)) {
        previous.copy(n)
        if (Math.abs(n.x)>.7) axis.set(n.y,-n.x,0)
        else axis.set(0,n.z,-n.y)
        for (const v of patch.vertices) transverse[v.slot]=axis.dot(v.rest)
      }
      const x=axis.dot(p), low=x-1e-9, high=x+1e-9
      ray.origin.copy(p).addScaledVector(n,.05)
      ray.direction.copy(n).negate()
      let best=Infinity
      for (const {a,b,c} of patch.faces) {
        const u=transverse[a.slot],v=transverse[b.slot],w=transverse[c.slot]
        if ((u<low && v<low && w<low) || (u>high && v>high && w>high)) continue
        if (!ray.intersectTriangle(a.rest,b.rest,c.rest,true,spot)) continue
        best=Math.min(best,spot.distanceToSquared(ray.origin))
      }
      if (best<.145**2) return Math.sqrt(best)-.05
    }
  }
  const clearance=createTorsoDepth(points,hull,model.root,refresh)
  return {pick, pickSupport:e=>pick(e,true), canLoad, sample, slide, center, mirror, fit, axes, clearance}
}

// A step may pick, mirror, fit both hands and then seat each finger.
// Reuse the same posed positions until either the bones or the (possibly
// dented) vertex buffer changes. Never cache across a restore/write pair.
function createSampler(mesh,vertices) {
  const {bones,boneInverses}=mesh.skeleton
  const {skinIndex,skinWeight}=mesh.geometry.attributes
  const palette=new Map(), world=mesh.matrixWorld.clone(), frame=world.clone()
  for (const v of vertices) {
    v.skin=[]
    for(let j=0;j<4;j++) {
      const k=skinIndex.getComponent(v.i,j), w=skinWeight.getComponent(v.i,j)
      if (!w) continue
      if (!palette.has(k)) palette.set(k,{bone:bones[k],inverse:boneInverses[k],last:world.clone(),m:world.clone()})
      v.skin.push({w,e:palette.get(k).m.elements})
    }
  }
  let previous,version
  return () => {
    const {position}=mesh.geometry.attributes
    const morph=mesh.morphTargetInfluences?.length
    let dirty=morph || previous!==position || version!==position.version || !world.equals(mesh.matrixWorld)
    if (!dirty) for (const {bone,last} of palette.values()) if (!last.equals(bone.matrixWorld)) {dirty=true;break}
    if (!dirty) return false
    previous=position
    version=position.version
    world.copy(mesh.matrixWorld)
    frame.multiplyMatrices(world,mesh.bindMatrixInverse)
    for (const {bone,inverse,last,m} of palette.values()) {
      last.copy(bone.matrixWorld)
      m.multiplyMatrices(last,inverse).multiply(mesh.bindMatrix)
    }
    for (const v of vertices) {
      if (morph) {
        mesh.getVertexPosition(v.i,v.pos).applyMatrix4(world)
        continue
      }
      const x=position.getX(v.i), y=position.getY(v.i), z=position.getZ(v.i)
      let px=0,py=0,pz=0
      for (const {w,e} of v.skin) {
        px+=w*(e[0]*x+e[4]*y+e[8]*z+e[12])
        py+=w*(e[1]*x+e[5]*y+e[9]*z+e[13])
        pz+=w*(e[2]*x+e[6]*y+e[10]*z+e[14])
      }
      v.pos.set(px,py,pz).applyMatrix4(frame)
    }
    return true
  }
}

// The long fingers, thumb web or wrist can span the other side or leave
// the weighted contact patch. Project the full torso in its own front
// frame, including unweighted triangles. Bins accelerate repeated queries
// on the final deformed surface without reading the GPU depth buffer.
function createTorsoDepth(vertices,triangles,root,refresh) {
  const n=64, bins=Array.from({length:n*n},()=>[]), counts=new Uint32Array(n*n)
  const cell=x=>Math.floor(x*2*n+n/2)
  const local=root.matrixWorld.clone(), previous=local.clone()
  function depth(px,py) {
    const x=cell(px), y=cell(py)
    if (x<0||x>=n||y<0||y>=n) return -Infinity
    let front=-Infinity
    const id=x+y*n, list=bins[id], end=counts[id]
    for (let i=0;i<end;i++) {
      const {a,b,c,inv,minX,minY,maxX,maxY}=list[i]
      if (px<minX || py<minY || px>maxX || py>maxY) continue
      const u=((px-a.x)*(c.y-a.y)-(py-a.y)*(c.x-a.x))*inv
      if (u<0||u>1) continue
      const w=((b.x-a.x)*(py-a.y)-(b.y-a.y)*(px-a.x))*inv
      if (w>=0 && w+u<=1) front=Math.max(front,a.z+(b.z-a.z)*u+(c.z-a.z)*w)
    }
    return front
  }
  // A flank has a vertical tangent in the front view. Reproject the
  // very same skinned triangles along the hand's approach direction.
  // Allocate a separate set of bins lazily so the second hand, picking
  // and the front-facing tools can keep using the unchanged front view.
  let oblique
  function turned(yaw) {
    if (!yaw) return shell
    if (!oblique) {
      const map=new Map()
      const points=vertices.map(v=>{
        const local=new Vector3()
        map.set(v.local,local)
        return {pos:v.pos,local}
      })
      const faces=triangles.map(({a,b,c})=>({a:map.get(a),b:map.get(b),c:map.get(c)}))
      oblique=createTorsoDepth(points,faces,root,refresh)
    }
    return oblique(yaw)
  }
  const shell={local,depth,turned,gap:p=>p.z-depth(p.x,p.y)}
  const turn=new Matrix4()
  let version=-1,angle=0
  return (yaw=0) => {
    const next=refresh()
    if (next===version && angle===yaw && previous.equals(root.matrixWorld)) return shell
    version=next
    angle=yaw
    previous.copy(root.matrixWorld)
    local.copy(previous).invert()
    local.elements[13]-=1.25
    if (yaw) local.premultiply(turn.makeRotationY(-yaw))
    for (const v of vertices) v.local.copy(v.pos).applyMatrix4(local)
    // Keep each cell's high-water capacity instead of freeing thousands
    // of small arrays and regrowing them on every substep.
    counts.fill(0)
    for (const face of triangles) {
      const {a,b,c}=face
      const det=(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)
      if (det<1e-12) continue
      face.inv=1/det
      const x0=Math.max(0,cell(face.minX=Math.min(a.x,b.x,c.x))), x1=Math.min(n-1,cell(face.maxX=Math.max(a.x,b.x,c.x)))
      const y0=Math.max(0,cell(face.minY=Math.min(a.y,b.y,c.y))), y1=Math.min(n-1,cell(face.maxY=Math.max(a.y,b.y,c.y)))
      for(let y=y0;y<=y1;y++) for(let id=x0+y*n;id<=x1+y*n;id++) bins[id][counts[id]++]=face
    }
    return shell
  }
}
