import test from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, Vector3 } from 'three'
import { fieldOfView, torsoFrame, waistCut } from '../src/app/framing.mjs'
import { createBodyTouch } from '../src/interaction/body-touch.mjs'
import { wristOffset } from '../src/interaction/touch-offset.mjs'
import { character } from './character.mjs'

const screens=[[308,444],[374,708],[344,836],[836,286],[744,900]]

test('the mobile presets keep the navel in frame and the cut below the screen',()=>{
  for (const [width,height] of screens) for (const view of ['home','focus']) {
    const aspect=width/height
    const pose=torsoFrame(view,aspect)
    const camera=new PerspectiveCamera(fieldOfView(view,aspect,true),aspect,.025,12)
    camera.position.set(0,pose.center,pose.distance)
    camera.updateMatrixWorld()
    const y=(height,z)=>new Vector3(0,height,z).project(camera).y
    for (const rise of [-.035,0,.05,.1]) {
      const cut=waistCut(view,true,rise)
      for (const depth of [-.145,.065]) assert.ok(y(cut,depth)<-1)
    }
    for (const height of [1.071,1.081,1.091]) assert.ok(Math.abs(y(height,.064))<1)
    const lowerEdge=pose.center-(pose.distance-.06)*Math.tan(camera.fov*Math.PI/360)
    assert.ok(Math.abs(lowerEdge-(view==='home'?1.029:1.020))<.001)
    if (view==='focus') assert.ok(Math.abs(y(1.398,.04))<1)
    assert.ok(Math.abs(y(1.37,0))<1)
    if (view==='focus' && aspect>.75) assert.ok(y(1.404,.04)>1)
    if (view==='home') assert.ok(Math.abs(y(1.664,0))<1)
  }
  assert.equal(waistCut('full',true,.05),-1)
  assert.equal(waistCut('portrait',false,.05),1.035+.05)
  assert.equal(fieldOfView('focus',.5,false),25)
})

test('the visible waist remains pickable down to the cut on both layouts',async()=>{
  const model=await character()
  model.assembly={units:new Map([['base',{meshes:[model.body]}]])}
  const camera=new PerspectiveCamera(25,1,.025,12)
  const canvas={getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})}
  const touch=createBodyTouch(model,canvas,camera)
  const pick=y=>{
    camera.position.set(0,y,1)
    return touch.pick({clientX:50,clientY:50})
  }
  for (const compact of [true,false]) for (const view of ['home','focus']) {
    model.cutY=waistCut(view,compact,0)
    assert.equal(waistCut(view,compact,.05),model.cutY)
    assert.ok(model.cutY <= (compact ? .970 : 1.000))
    assert.equal(pick(model.cutY+.003)?.slot,'base')
    assert.equal(pick(model.cutY-.003),null)
  }
  touch.dispose()
})

test('focus fits both sides on tall screens even at maximum size',()=>{
  for (const aspect of [.37,.46,.53,.7,1,2.8]) {
    for (const [size,halfWidth] of [[.6,.1158],[.8,.1387],[1,.1633]]) {
      const pose=torsoFrame('focus',aspect,size)
      const slope=Math.tan(fieldOfView('focus',aspect,true)*Math.PI/360)
      assert.ok(pose.distance*aspect*slope>=halfWidth+.009)
      assert.ok(pose.center-(pose.distance+.105)*slope>waistCut('focus',true,0))
    }
  }
})

test('the palm offset projects vertically at the current zoom',()=>{
  const rect={left:8,top:62,width:374,height:708}
  const point={clientX:195,clientY:416}
  const aspect=rect.width/rect.height
  for (const view of ['home','focus']) {
    const {distance}=torsoFrame(view,aspect)
    const fov=fieldOfView(view,aspect,true)
    const p=wristOffset(rect,distance,fov)(point)
    const camera=new PerspectiveCamera(fov,aspect,.025,12)
    const heel=new Vector3(0,-.055,-distance).project(camera)
    assert.ok(Math.abs(point.clientY-p.clientY+heel.y*rect.height/2)<1e-6)
    assert.equal(p.clientX,point.clientX)
  }
})

test('touch offset leaves X unchanged everywhere at every zoom',()=>{
  for (const [width,height] of screens) for (const d of [.3,1.6,2.2,4]) {
    const rect={left:8,top:62,width,height}
    const map=wristOffset(rect,d,13.93)
    for (const x of [0,8,15,width*.3,width/2,width*.7,width-15,width-8,width]) {
      const point={clientX:rect.left+x,clientY:rect.top+height/2}
      assert.equal(map(point).clientX,point.clientX)
      assert.ok(map(point).clientY<point.clientY)
    }
  }
})

test('offset strokes can still reach every screen edge without jumps or reversed movement',()=>{
  for (const [width,height] of screens) {
    const rect={left:10,top:51,width,height}
    const map=wristOffset(rect,.30,12.65)
    const edge={clientX:rect.left,clientY:rect.top}
    let previous=map(edge)
    assert.deepEqual(previous,edge)
    for (let i=1;i<=100;i++) {
      const p=map({clientX:rect.left+width*i/100,clientY:rect.top+height*i/100})
      assert.ok(p.clientX>previous.clientX && p.clientX-previous.clientX<width*.026)
      assert.ok(p.clientY>previous.clientY && p.clientY-previous.clientY<height*.026)
      previous=p
    }
    assert.deepEqual(previous,{clientX:rect.left+width,clientY:rect.top+height})
  }
})
