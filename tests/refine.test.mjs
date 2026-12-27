import test from 'node:test'
import assert from 'node:assert/strict'
import { BufferGeometry, Float32BufferAttribute, Uint16BufferAttribute, SkinnedMesh } from 'three'
import { createRefinement } from '../src/render/refine.mjs'

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,a+' ≠ '+b)

// Two triangles share one smooth diagonal. The four boundary edges stay intact.
function patch() {
  const geo=new BufferGeometry(), z=Math.sqrt(.96)
  geo.setIndex([0,1,2,0,2,3])
  geo.setAttribute('position',new Float32BufferAttribute([0,1.2,0, .02,1.2,0, .02,1.22,0, 0,1.22,0],3))
  geo.setAttribute('normal',new Float32BufferAttribute([-.2,0,z, 0,0,1, .2,0,z, 0,0,1],3))
  geo.setAttribute('uv',new Float32BufferAttribute([0,0,1,0,1,1,0,1],2))
  geo.setAttribute('skinIndex',new Uint16BufferAttribute([7,9,0,0, 7,0,0,0, 12,7,0,0, 7,0,0,0],4))
  geo.setAttribute('skinWeight',new Float32BufferAttribute([.9,.1,0,0, 1,0,0,0, .05,.95,0,0, 1,0,0,0],4))
  return new SkinnedMesh(geo)
}

test('refinement shares a bounded Hermite midpoint, preserves winding and merges weights by bone',()=>{
  const body=patch(), source=body.geometry
  const layer=createRefinement({body,top:{visible:false}})
  layer.render({render(){
    const {position:p,normal,uv,skinIndex,skinWeight}=body.geometry.attributes
    assert.equal(p.count,5)
    close(p.getX(4),.01)
    close(p.getY(4),1.21)
    close(p.getZ(4),.00055)
    close(normal.getZ(4),1)
    close(uv.getX(4),.5)
    close(uv.getY(4),.5)
    const expected=new Map([[7,.925],[9,.05],[12,.025],[0,0]])
    for (let k=0;k<4;k++) {
      const bone=skinIndex.getComponent(4,k)
      close(skinWeight.getComponent(4,k),expected.get(bone))
      expected.delete(bone)
    }
    const index=body.geometry.index.array
    assert.equal(index.length,12)
    for (let i=0;i<index.length;i+=3) {
      const [a,b,c]=index.subarray(i,i+3)
      const area=(p.getX(b)-p.getX(a))*(p.getY(c)-p.getY(a))-(p.getX(c)-p.getX(a))*(p.getY(b)-p.getY(a))
      close(area,.0002)
    }
  }},null,null,true)
  assert.equal(body.geometry,source)
  assert.equal(source.attributes.position.count,4)
  assert.deepEqual([...source.index.array],[0,1,2,0,2,3])
  layer.dispose()
})

test('source edits update the display mesh without drift, including normal-only changes',()=>{
  const body=patch(), source=body.geometry
  const layer=createRefinement({body,top:{visible:false}})
  const draw=enabled=>{
    let visible
    layer.render({render(){visible=body.geometry}},null,null,enabled)
    assert.equal(body.geometry,source)
    return visible
  }
  const mesh=draw(true), {position,normal}=source.attributes
  assert.equal(draw(false),source)
  normal.setXYZ(0,0,0,1).setXYZ(2,0,0,1)
  normal.needsUpdate=true
  close(draw(true).attributes.position.getZ(4),0)
  position.setZ(2,-.004)
  position.needsUpdate=true
  assert.equal(draw(true),mesh)
  close(mesh.attributes.position.getZ(4),-.002)
  const snapshot=mesh.attributes.position.array.slice()
  position.needsUpdate=true
  assert.deepEqual(draw(true).attributes.position.array,snapshot)
  layer.dispose()
})

test('renderer failure restores both original meshes and disposal releases only display geometry',()=>{
  const body=patch(), top=patch(), sources=[body.geometry,top.geometry]
  const layer=createRefinement({body,top})
  let disposed=0
  for (const geo of sources) geo.addEventListener('dispose',()=>assert.fail('Disposed a source mesh'))
  assert.throws(()=>layer.render({render(){
    for (const mesh of [body,top]) {
      assert.ok(!sources.includes(mesh.geometry))
      mesh.geometry.addEventListener('dispose',()=>disposed++)
    }
    throw new Error('render interrupted')
  }},null,null,true),/render interrupted/)
  assert.equal(body.geometry,sources[0])
  assert.equal(top.geometry,sources[1])
  layer.dispose()
  layer.dispose()
  assert.equal(disposed,2)
})
