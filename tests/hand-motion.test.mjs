import test from 'node:test'
import assert from 'node:assert/strict'
import { Bone, Group } from 'three'
import { createHandMotion } from '../src/interaction/hand-motion.mjs'

function fixture() {
  const mesh=new Group(), wrist=new Bone(), finger=new Bone()
  mesh.add(wrist)
  wrist.add(finger)
  mesh.skeleton={bones:[wrist,finger]}
  return mesh
}
function pose(mesh,x) {
  mesh.position.set(x,0,0)
  mesh.rotation.y=.6
  mesh.skeleton.bones[1].rotation.x=1
}
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,a+' != '+b)

test('hand damping follows elapsed time independently of display rate',()=>{
  for(const hz of [30,60,90,120]) {
    const motion=createHandMotion(),mesh=fixture()
    motion.show(mesh,0,.04)
    for(let i=0;i<hz/10;i++) {
      pose(mesh,.004)
      motion.show(mesh,1/hz,.04)
    }
    close(mesh.position.x,.004*(1-Math.exp(-2.5)))
    close(mesh.rotation.y,.6*(1-Math.exp(-5)))
    close(mesh.skeleton.bones[1].rotation.x,1-Math.exp(-2.5))
  }
})

test('paused and fading hands keep the displayed pose and independent histories',()=>{
  const motion=createHandMotion(),a=fixture(),b=fixture()
  motion.show(a,0,.04)
  pose(b,.8)
  close(motion.show(b,.016,.04),1)
  for(const [dt,resting] of [[0,false],[1/90,true]]) {
    pose(a,.9)
    close(motion.show(a,dt,.04,resting),1)
    close(a.position.x,0)
    close(a.rotation.y,0)
    close(a.skeleton.bones[1].rotation.x,0)
  }
  close(b.position.x,.8)
  pose(a,.055)
  motion.show(a,1/90,.04)
  close(a.position.x,.05)
  assert.ok(a.rotation.y>0&&a.rotation.y<.3)
  assert.ok(a.skeleton.bones[1].rotation.x>0&&a.skeleton.bones[1].rotation.x<.3)
})

test('a remote cut fades at the destination and zero damping takes immediate effect',()=>{
  const motion=createHandMotion(),mesh=fixture()
  motion.show(mesh,0,.04)
  pose(mesh,.3)
  close(motion.show(mesh,1/90,.04),0)
  close(mesh.position.x,.3)
  close(motion.show(mesh,0,.04),0)
  close(motion.show(mesh,.04,.04),1-Math.exp(-1))
  pose(mesh,-.4)
  close(motion.show(mesh,1/90,0),1)
  close(mesh.position.x,-.4)
  close(motion.show(mesh,1/90,.04),1)
  motion.forget(mesh)
  pose(mesh,.5)
  close(motion.show(mesh,1/90,.04),1)
})
