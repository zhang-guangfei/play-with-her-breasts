import test from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, TOUCH } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createTouchGesture } from '../src/interaction/touch-gesture.mjs'

// Send raw pointer coordinates to the actual camera controller after the
// contact handler has claimed or released the gesture in the capture phase.
test('a second touch takes over a moving body stroke without camera jumps',()=>{
  for (const firstUp of [1,2]) {
    const canvas=Object.assign(new EventTarget(),{
      style:{},clientHeight:708,getRootNode:()=>canvas,
      setPointerCapture(){},releasePointerCapture(){},
    })
    const camera=new PerspectiveCamera(14,374/708)
    camera.position.z=2
    const orbit=new OrbitControls(camera,canvas)
    orbit.touches.ONE=TOUCH.ROTATE
    orbit.touches.TWO=TOUCH.DOLLY_PAN
    let contact=false
    const gesture=createTouchGesture(orbit,()=>{contact=false})
    const send=(type,id,x,y,body=false)=>{
      if (type==='down' && gesture.down(id) && body) gesture.contact(()=>{contact=true},false)
      if (type==='up' || type==='cancel') gesture.end(id,type==='up')
      canvas.dispatchEvent(Object.assign(new Event('pointer'+type),{
        pointerType:'touch',pointerId:id,pageX:x,pageY:y,
      }))
    }
    const initial=camera.position.clone()
    send('down',1,90,330,true)
    send('move',1,140,390)
    assert.ok(contact)
    assert.deepEqual(camera.position,initial)
    send('down',2,240,390,true)
    assert.ok(!contact)
    assert.deepEqual(camera.position,initial)
    send('move',1,155,420)
    send('move',2,255,420)
    assert.ok(orbit.target.x<0 && orbit.target.y>0)
    assert.ok(Math.abs(orbit.getDistance()-2)<1e-8)
    send('move',1,135,420)
    send('move',2,275,420)
    assert.ok(Math.abs(orbit.getDistance()-2/1.4)<1e-8)
    const zoomed=camera.position.clone()
    send('up',firstUp)
    send('move',3-firstUp,170,380)
    assert.deepEqual(camera.position,zoomed)
    send('up',3-firstUp)
    send('down',3,25,100)
    send('move',3,60,100)
    assert.notDeepEqual(camera.position,zoomed)
    send('cancel',3)
    assert.equal(orbit.touches.ONE,TOUCH.ROTATE)
    orbit.dispose()
  }
})

test('two fingers leave playback running and a quick single tap still commits',()=>{
  const orbit={touches:{ONE:TOUCH.ROTATE}}
  const gesture=createTouchGesture(orbit,()=>{})
  let taps=0
  const tap=()=>gesture.contact(()=>taps++,true)
  gesture.down(1)
  tap()
  gesture.down(2)
  gesture.end(1,true)
  gesture.end(2,true)
  assert.equal(taps,0)
  gesture.down(3)
  tap()
  gesture.end(3,false)
  assert.equal(taps,0)
  gesture.down(4)
  tap()
  gesture.end(4,true)
  assert.equal(taps,1)
  assert.equal(orbit.touches.ONE,TOUCH.ROTATE)
})
