import {BufferAttribute,BufferGeometry,Vector3} from 'three'

// One cubic Hermite midpoint per smooth shared edge. Do not split UV seams,
// garment boundaries, folded faces or edges spanning different bone groups.
function refine(source) {
  const {position:p,normal:n,skinIndex:ids,skinWeight:weights}=source.attributes
  if (!source.index || !n || !weights || !ids || source.groups.length ||
      Object.keys(source.morphAttributes).length || source.drawRange.count!==Infinity) return null
  const original=source.index.array, count=p.count, uses=new Map(), edges=[]
  const code=(a,b)=>a<b ? a*count+b : b*count+a
  for (let i=0;i<original.length;i++) {
    const key=code(original[i],original[i%3===2?i-2:i+1])
    uses.set(key,(uses.get(key)??0)+1)
  }
  const split=new Map(), na=new Vector3(), nb=new Vector3(), d=new Vector3()
  for (const [key,times] of uses) {
    if (times!==2) continue
    const a=Math.floor(key/count), b=key%count
    if (Math.min(p.getY(a),p.getY(b))<1.015) continue
    const len=na.fromBufferAttribute(p,a).distanceTo(nb.fromBufferAttribute(p,b))
    if (len<.005 || len>.048 || na.fromBufferAttribute(n,a).dot(nb.fromBufferAttribute(n,b))<.72) continue
    const blend=new Map()
    let common=0
    for (let j=0;j<4;j++) {
      const k=ids.getComponent(a,j), w=weights.getComponent(a,j)
      if (w) blend.set(k,w*.5)
    }
    for (let j=0;j<4;j++) {
      const k=ids.getComponent(b,j), w=weights.getComponent(b,j)
      if (!w) continue
      const before=blend.get(k)??0
      common+=Math.min(2*before,w)
      blend.set(k,before+w*.5)
    }
    if (common<.88 || blend.size>4) continue
    split.set(key,count+edges.length)
    edges.push({a,b,blend})
  }
  if (!edges.length) return null
  const triangles=[]
  for (let i=0;i<original.length;i+=3) {
    let a=original[i], b=original[i+1], c=original[i+2]
    let x=split.get(code(a,b)),y=split.get(code(b,c)),z=split.get(code(c,a))
    if (x&&y&&z) triangles.push(a,x,z, x,b,y, z,y,c, x,y,z)
    else if (!x&&!y&&!z) triangles.push(a,b,c)
    else {
      // Rotate the triangle until AB is split and CA is intact.
      while (!x||z) {
        ;[a,b,c]=[b,c,a]
        ;[x,y,z]=[y,z,x]
      }
      if (y) triangles.push(a,x,c, x,b,y, x,y,c)
      else triangles.push(a,x,c, x,b,c)
    }
  }
  const geo=new BufferGeometry()
  geo.setIndex(triangles)
  for (const [name,attr] of Object.entries(source.attributes)) {
    const size=attr.itemSize, ArrayType=attr.array.constructor
    const result=new BufferAttribute(new ArrayType((count+edges.length)*size),size,attr.normalized)
    result.array.set(attr.array)
    for (const [i,{a,b,blend}] of edges.entries()) {
      const id=count+i
      if (name==='skinIndex'||name==='skinWeight') {
        let j=0
        for (const [bone,weight] of blend) result.setComponent(id,j++,name==='skinIndex'?bone:weight)
      } else for (let k=0;k<size;k++) {
        result.setComponent(id,k,.5*(attr.getComponent(a,k)+attr.getComponent(b,k)))
      }
    }
    geo.setAttribute(name,result)
  }
  let version=-1, normals=-1
  const dest=geo.attributes.position, normal=geo.attributes.normal
  function sync() {
    if (version===p.version && normals===n.version) return
    version=p.version
    normals=n.version
    dest.array.set(p.array)
    normal.array.set(n.array)
    for (let i=0;i<edges.length;i++) {
      const {a,b}=edges[i]
      na.fromBufferAttribute(n,a)
      nb.fromBufferAttribute(n,b)
      d.set(p.getX(b)-p.getX(a),p.getY(b)-p.getY(a),p.getZ(b)-p.getZ(a))
      const u=na.dot(d),v=nb.dot(d), id=count+i
      d.copy(nb).multiplyScalar(v).addScaledVector(na,-u).multiplyScalar(.125).clampLength(0,.00055)
      dest.setXYZ(id,p.getX(a)*.5+p.getX(b)*.5+d.x,p.getY(a)*.5+p.getY(b)*.5+d.y,p.getZ(a)*.5+p.getZ(b)*.5+d.z)
      na.add(nb).normalize()
      normal.setXYZ(id,na.x,na.y,na.z)
    }
    dest.needsUpdate=normal.needsUpdate=true
  }
  return {geo,source,index:source.index,sync}
}

export function createRefinement({body,top}) {
  const layers=new Map()
  function dispose() {
    for (const entry of layers.values()) entry.geo.dispose()
    layers.clear()
  }
  function render(renderer,scene,camera,enabled) {
    if (!enabled) return renderer.render(scene,camera)
    try {
      for (const mesh of [body,top]) {
        if (!mesh.visible) continue
        const source=mesh.geometry
        let entry=layers.get(mesh)
        if (source!==entry?.source || source.index!==entry.index) {
          entry?.geo.dispose()
          layers.delete(mesh)
          entry=refine(source)
          if (!entry) continue
          layers.set(mesh,entry)
        }
        entry.sync()
        mesh.geometry=entry.geo
      }
      renderer.render(scene,camera)
    } finally {
      // The picker, heatmap, contact solver and host always see their
      // own original meshes, including on renderer failure.
      for (const [mesh,entry] of layers) if (mesh.geometry===entry.geo) mesh.geometry=entry.source
    }
  }
  return {render,dispose}
}
