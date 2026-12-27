import {Box3,DoubleSide,Matrix4,Mesh,Raycaster,Triangle,Vector3} from 'three'

// Group nearby triangles in bind space. Each cell retains the bones that
// affect it. The union of their transformed boxes also encloses the blended
// vertices, so an animated arm does not need a freshly skinned BVH per tick.
function partition(mesh,slot) {
  const {index,attributes:{position,skinIndex,skinWeight}}=mesh.geometry
  const cells=new Map(), size=slot==='base'?.046:.025
  const p=new Vector3(), q=new Vector3()
  for(let i=0;i<index.count;i+=3) {
    const a=index.getX(i), b=index.getX(i+1), c=index.getX(i+2)
    p.fromBufferAttribute(position,a).add(q.fromBufferAttribute(position,b)).add(q.fromBufferAttribute(position,c))
    p.multiplyScalar(1/(3*size)).floor()
    const key=p.x*65536+p.y*256+p.z
    let cell=cells.get(key)
    if (!cell) {
      cell={indices:[],bones:new Set(),bounds:new Box3(),pad:0}
      cells.set(key,cell)
    }
    for(const id of [a,b,c]) {
      cell.indices.push(id)
      cell.bounds.expandByPoint(q.fromBufferAttribute(position,id))
      for(let k=0;k<4;k++) if(skinWeight.getComponent(id,k)) cell.bones.add(skinIndex.getComponent(id,k))
    }
  }
  for(const cell of cells.values()) {
    cell.bones=[...cell.bones]
    // Facial morphs and the pressure pass can move vertices inside their
    // bone frames. Expand only the broad phase, never the hit triangle.
    if(mesh.morphTargetInfluences?.length) cell.pad=.036
    else if(slot==='top'||(slot==='base'&&cell.bounds.max.y>1.08&&cell.bounds.min.x<.17&&cell.bounds.max.x>-.17)) cell.pad=.026
    cell.center=cell.bounds.getCenter(new Vector3())
    cell.extent=cell.bounds.getSize(new Vector3()).multiplyScalar(.5).addScalar(cell.pad)
  }
  return [...cells.values()]
}

function surface(mesh,slot) {
  const {bones,boneInverses}=mesh.skeleton
  const palette=bones.map(()=>new Matrix4())
  const frame=new Matrix4(), local=new Vector3(), v=new Vector3()
  const head=slot==='head'||slot==='front'||slot==='back'
  let index,cells,pose=false,vertices,marks,epoch=0
  function update() {
    frame.multiplyMatrices(mesh.matrixWorld,mesh.bindMatrixInverse)
    for(let i=0;i<bones.length;i++) palette[i].multiplyMatrices(frame,bones[i].matrixWorld)
      .multiply(boneInverses[i]).multiply(mesh.bindMatrix)
  }
  function capture() {
    if(head) { update(); pose=true }
  }
  function refresh() {
    if (mesh.geometry.index!==index) {
      index=mesh.geometry.index
      cells=partition(mesh,slot)
      vertices=Array(mesh.geometry.attributes.position.count)
      marks=new Uint32Array(vertices.length)
    }
    if(!pose) update()
    epoch++
  }
  function world(id) {
    if(marks[id]===epoch) return vertices[id]
    const p=vertices[id]??=new Vector3()
    const {skinIndex,skinWeight,position}=mesh.geometry.attributes
    if(mesh.morphTargetInfluences?.length) Mesh.prototype.getVertexPosition.call(mesh,id,local)
    else local.fromBufferAttribute(position,id)
    p.setScalar(0)
    for(let k=0;k<4;k++) {
      const weight=skinWeight.getComponent(id,k)
      if(weight) p.addScaledVector(v.copy(local).applyMatrix4(palette[skinIndex.getComponent(id,k)]),weight)
    }
    marks[id]=epoch
    return p
  }
  // Recompute only three points while holding a captured triangle.
  function sample({face:{a,b,c},uvw,flip}) {
    refresh()
    const position=new Vector3(), normal=new Vector3()
    const {skinIndex,skinWeight,normal:n}=mesh.geometry.attributes
    for(const [id,f] of [[a,uvw.x],[b,uvw.y],[c,uvw.z]]) {
      position.addScaledVector(world(id),f)
      local.fromBufferAttribute(n,id)
      for(let k=0;k<4;k++) {
        const w=skinWeight.getComponent(id,k)
        if(w) normal.addScaledVector(v.copy(local).transformDirection(palette[skinIndex.getComponent(id,k)]),w*f)
      }
    }
    const faceNormal=Triangle.getNormal(world(a),world(b),world(c),v)
    if(normal.normalize().dot(faceNormal)<.2) normal.copy(faceNormal)
    if(flip)normal.negate()
    return {position,normal}
  }
  const box=new Box3(), point=new Vector3(), weights=new Vector3()
  function intersects(ray,{bones,center,extent}) {
    const {x,y,z}=extent
    box.makeEmpty()
    for(const i of bones) {
      const e=palette[i].elements
      local.copy(center).applyMatrix4(palette[i])
      v.set(Math.abs(e[0])*x+Math.abs(e[4])*y+Math.abs(e[8])*z,
        Math.abs(e[1])*x+Math.abs(e[5])*y+Math.abs(e[9])*z,
        Math.abs(e[2])*x+Math.abs(e[6])*y+Math.abs(e[10])*z)
      box.expandByPoint(point.subVectors(local,v))
      box.expandByPoint(point.addVectors(local,v))
    }
    return ray.intersectsBox(box)
  }
  function trace(ray,cut,best) {
    for(let obj=mesh;obj;obj=obj.parent) if(!obj.visible) return best
    if (!mesh.material.visible) return best
    refresh()
    const {position}=mesh.geometry.attributes
    const arm=id=>Math.abs(position.getX(id))>=.19&&position.getY(id)>=1.16?1:0
    const single=mesh.material.side!==DoubleSide
    for(const cell of cells) {
      if(!intersects(ray,cell)) continue
      const ids=cell.indices
      for(let j=0;j<ids.length;j+=3) {
        const a=ids[j],b=ids[j+1],c=ids[j+2]
        const A=world(a),B=world(b),C=world(c)
        if(!ray.intersectTriangle(A,B,C,single,point)) continue
        const distance=ray.origin.distanceTo(point)
        if (best && best.distance<=distance) continue
        if (!Triangle.getBarycoord(point,A,B,C,weights)) continue
        // Match the shader's interpolated exception for hanging arms.
        if (point.y<cut && (slot!=='base' || arm(a)*weights.x+arm(b)*weights.y+arm(c)*weights.z<.5)) continue
        const flip=!single && Triangle.getNormal(A,B,C,v).dot(ray.direction)>0
        best={bodyTouch:true,mesh,slot,distance,face:{a,b,c},uvw:weights.clone(),flip,sample}
      }
    }
    return best
  }
  // Warm the cells at rig attachment, before the first pointer movement.
  refresh()
  return {capture,trace}
}

export function createBodyTouch(model,canvas,camera) {
  const surfaces=[]
  for(const [slot,unit] of model.assembly.units) for(const mesh of unit.meshes) {
    // Eyebrow/lash decals, interior mouth pieces and duplicate ink shells
    // do not provide additional physical surfaces on the 0000 character.
    if(slot==='head' && !/^cf_O_(face|hitomi_[LR])$/.test(mesh.name)) continue
    if(slot==='base' && mesh!==model.body) continue
    if(!mesh.isSkinnedMesh || !mesh.geometry.index || mesh.name.endsWith('_line')) continue
    surfaces.push(surface(mesh,slot))
  }
  // Reaction animation temporarily offsets the neck only while rendering.
  // Keep that small skin palette after the renderer restores the host rig.
  const capture=()=>{for (const s of surfaces) s.capture()}
  model.captureBodyPose=capture
  const caster=new Raycaster(), p=new Vector3()
  function pick(e) {
    const {left,top,width,height}=canvas.getBoundingClientRect()
    const x=(e.clientX-left)/width, y=(e.clientY-top)/height
    if (!(x>=0 && y>=0 && x<=1 && y<=1)) return null
    camera.updateMatrixWorld()
    caster.setFromCamera({x:2*x-1,y:1-2*y},camera)
    let hit=null
    // Use the renderer's current plane, including the part below the navel.
    const cut=model.cutY ?? -Infinity
    for(const s of surfaces) hit=s.trace(caster.ray,cut,hit)
    if(hit) hit.side=model.root.worldToLocal(caster.ray.at(hit.distance,p)).x>=0?'L':'R'
    return hit
  }
  function dispose() {
    if(model.captureBodyPose===capture) delete model.captureBodyPose
    surfaces.length=0
  }
  return {pick,sample:hit=>hit.sample(hit),dispose}
}
