import { Vector3 } from 'three'
import { createHands } from './hands.mjs'
import { createHandMotion } from './hand-motion.mjs'
import { createBodyTouch } from './body-touch.mjs'
import { wristOffset } from './touch-offset.mjs'
import { createTouchGesture } from './touch-gesture.mjs'
import { createHeatmap } from '../render/heatmap.mjs'
import { createFriction, FRICTION_PROFILES } from '../physics/friction.mjs'
import { createSequence, rollCue } from './sequence.mjs'
import { fromBelow, supportProbes, isGather, gatherProbes, gatherLoad } from './support.mjs'
import { createPicker } from './picking.mjs'
import { createContactLayer } from '../physics/contact.mjs'

const $ = id => document.getElementById(id)
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const ease = t => clamp(t,0,1)**2 * (3-2*clamp(t,0,1))
const sides = ['L','R']
const names = {thumb:'拇', index:'食', middle:'中', ring:'环', little:'小', palm:'掌', web:'虎口', thenar:'拇根'}
export const gatherSites = [['web','虎口'],['thenar','拇指根'],['palm','掌心'],['index','食指'],['ring','无名指']]
const loadedDepth = .00005
// Maximum normal travel in metres for a manual, pressure-controlled stroke.
const strokeDepth = {single:.016,multi:.013,hold:.014}
// Keep an arc even if friction saturates, without bypassing low-load slip.
const orbitShare=action=>action==='palmRoll' ? .48 : action==='circle'||action==='roll' ? .27 : 0

// Count individual pads as before. A finger can touch with more than one
// phalanx, so count it only once per side for the gather readout.
export function countContacts(hits) {
  const count={tip:0,distal:0,middle:0,base:0,palm:0,web:0,thenar:0,index:0,ring:0}
  for (const h of hits) {
    if (h.depth>loadedDepth && h.part in count) count[h.part]++
  }
  for (const side of sides) {
    for (const finger of ['index','ring']) {
      if (hits.some(h=>h.side===side && h.finger===finger && h.depth>loadedDepth)) count[finger]++
    }
  }
  return count
}

export function createDriver({canvas, camera, orbit, model, physics, scene, resume, invalidate, report, frame, playbackChanged, pressureChanged}) {
  const hands = createHands(model)
  const motion = createHandMotion()
  let bodyTouch, bodyFeedback
  scene.add(hands.root)
  let contact, surface, heatmap, heat=false, drag, hover, force = '', tool='hold', pressure=.65
  let opacity=.50, contactLock=false
  let handMode=null, lastSide='L', touchOffset=false
  const gesture=createTouchGesture(orbit,()=>{ if (drag?.touch) stop() })
  let targets = {}, clock=0, start=0, hits=[], preview=false, lastMeter=''
  const spread=.8
  let grip=0, manualTool=tool, damping=.040
  let flight=.075, actorCount=0, actorActive=false
  const touch={}
  function setTouch({approachMs,localWeight,localRadius,handDamping}) {
    if (Number.isFinite(handDamping)) damping=clamp(handDamping,0,120)/1000
    if (Number.isFinite(approachMs)) flight=clamp(approachMs,20,250)/1000
    if (Number.isFinite(localWeight)) touch.localWeight=localWeight
    if (Number.isFinite(localRadius)) touch.localRadius=localRadius
    contact?.configure(touch)
    invalidate()
  }
  const presence={L:0,R:0}
  // A side can disappear and re-enter during one pointer capture. Start
  // it on the new surface instead of dragging it from its previous pose.
  const strokes={L:null,R:null}
  const multipliers=Object.fromEntries(Object.entries(FRICTION_PROFILES).map(([id,p])=>[id,p.coefficient]))
  const friction={}, slides={L:null,R:null}
  const activeInput=()=>!!((drag&&!drag.release)||force||sequence.running)
  const forceLoop=()=>force && force!=='pulse' ? force : null
  const field=$('friction')
  function wheelHint() {
    const active=activeInput()||actorActive
    $('wheelHint').classList.toggle('active',active)
    $('wheelHint').textContent=active?'滚轮调力度 · 每格 5%':'滚轮缩放 · 操作时调力度'
  }
  function resetSlip() {
    for (const side of sides) {
      friction[side].reset()
      slides[side]=null
    }
  }
  const sequence=createSequence({
    select:$('routine'), button:$('runRoutine'), playAll:$('playAll'), caption:$('routineNow'),
    begin(clip) {
      targets={}
      hits=[]
      resetSlip()
      selectTool(clip.tool)
      showForce(sequence.loop)
      for (const side of sides) {
        if (clip.side==='both'||side===clip.side) targets[side]=surface.center(side,clip.id)
      }
    },
    end:stop, changed:playbackChanged,
  })
  const vels = {L:[0,0,0], R:[0,0,0]}
  const buttons = [...document.querySelectorAll('[data-force]')]
  const tools = [...document.querySelectorAll('[data-tool]')]
  const allowed = side => physics.options['enabled'+side]
  function showForce(action) {
    for (const b of buttons) {
      const on=b.dataset.force===action
      b.classList.toggle('active',on)
      if (b.dataset.force!=='pulse') b.setAttribute('aria-pressed',String(on))
    }
  }

  function showPeak(peak) {
    // Wait through the spring's last small overshoot before reporting
    // an idle heatmap. The ordinary meter can still hide subpixel motion.
    const resting=!lastMeter && (heat ? peak===0 : peak<.00003)
    $('contacts').hidden=!heat && resting
    $('contactDetails').hidden=!lastMeter
    $('heatHint').hidden=!heat || !resting
    const value = (peak*1000).toFixed(2)+' mm'
    if ($('maxDent').textContent!==value) $('maxDent').textContent=value
  }
  function meter(peak=0, closure=0) {
    const count=countContacts(hits)
    const labelDepth=drag?.locked?'施力深度':'接触深度'
    if ($('depthLabel').textContent!==labelDepth) $('depthLabel').textContent=labelDepth
    const pushing=isGather(sequence.action||force)
    const rows = sides.map(side => {
      const fingers=new Map()
      for (const h of hits) {
        if (h.side!==side) continue
        fingers.set(h.finger,Math.max(fingers.get(h.finger)??0,h.appliedDepth??h.depth))
      }
      if (!fingers.size) return ''
      const cells = Array.from(fingers,([key,d])=>'<span class="'+(d>loadedDepth?'loaded':'')+'">'+
        (pushing && key==='ring'?'无名':names[key])+'<b>'+(d*1000).toFixed(1)+'</b></span>')
      return '<div data-contact="'+side+'"><strong>'+side+'</strong>'+cells.join('')+'</div>'
    }).join('')
    if (rows!==lastMeter) {
      $('depths').innerHTML=rows
      lastMeter=rows
    }
    showPeak(peak)
    const parts=$('parts')
    parts.hidden=!rows
    for(const key in count) if (+parts.dataset[key]!==count[key]) parts.dataset[key]=count[key]
    const label = actorCount?'':tool==='multi'?'抓取':tool==='single'||pushing||!closure?'':fromBelow(sequence.action||force)?'捧托':'握持'
    const bend=hits.length>actorCount && !pushing ? hands.flexion(hits[actorCount].side) : null
    const info=(pushing?'<span class="gather-sites">'+gatherSites.map(([key,name])=>
      '<span>'+name+' '+count[key]+'</span>').join('')+'</span>':tool==='single'&&!actorCount?'':'指腹 '+count.tip+' · 末节 '+count.distal+' · 中节 '+count.middle+
      '<span>近节 '+count.base+' · 掌心 '+count.palm+'</span>')+
      (bend?'<span id="flexion">食指关节 ① '+bend.distal+'° · ② '+bend.middle+'°</span>':'')+
      (label?'<em>'+label+' '+Math.round(closure*100)+'%</em>':'')
    if (parts.innerHTML!==info) parts.innerHTML=info
    const slip=$('slip')
    const trace=sides.map(side=>{
      const sample=slides[side]
      if(!sample) return ''
      return '<span>'+side+' '+(sample.sliding?'滑动':'黏着')+' · 累计 '+(sample.distance*1000).toFixed(1)+' mm</span>'
    }).join('')
    if (trace!==slip.innerHTML) slip.innerHTML=trace
    slip.hidden=!trace
  }

  function stop(keepSequence=false) {
    gesture.discard()
    if (sequence.running && !keepSequence) sequence.stop()
    if (!keepSequence || !forceLoop()) force=''
    if (!sequence.running && !force && tool!==manualTool) selectTool(manualTool)
    bodyFeedback=null
    resetSlip()
    grip=0
    if (drag && !drag.touch && !drag.release && canvas.hasPointerCapture(drag.id)) canvas.releasePointerCapture(drag.id)
    drag=hover=null
    wheelHint()
    targets={}
    orbit.enabled=true
    showForce(force || sequence.loop)
    playbackChanged?.()
    canvas.style.cursor=''
    invalidate()
  }
  function clear(keepSequence=false) {
    stop(keepSequence)
    vels.L.fill(0); vels.R.fill(0)
    actorCount=0
    hits=[]
    hands.hide()
    presence.L=presence.R=0
    for(const side of sides) motion.forget(hands.mesh(side))
    contact?.reset()
    heatmap?.refresh(heat)
    meter()
  }
  function unbind(keepSequence=false) {
    clear(keepSequence)
    heatmap?.dispose()
    contact?.dispose()
    bodyTouch?.dispose()
    bodyTouch=null
    heatmap=surface=contact=null
  }
  function bind() {
    if (contact) return
    contact=createContactLayer(model)
    contact.configure(touch)
    surface=createPicker(model,canvas,camera)
    bodyTouch=createBodyTouch(model,canvas,camera)
    heatmap=createHeatmap(model.clothed ? model.top : model.body,contact)
  }
  // Heat is drawn at order 14, before the hand's depth and colour passes
  // at 19/20. Leave the heat colours legible even at maximum hand opacity.
  function applyOpacity() {
    hands.setOpacity(opacity * (heat ? .55 : 1),heat)
    invalidate()
  }
  function setHeat(enabled) {
    heat=enabled
    $('heatmap').setAttribute('aria-pressed',String(heat))
    $('contacts').classList.toggle('heat',heat)
    $('key').hidden=!heat
    if (heat && $('portrait').getAttribute('aria-pressed')==='true') frame('focus')
    showPeak(heatmap?.refresh(heat)??0)
    applyOpacity()
  }
  $('heatmap').onclick=()=>setHeat(!heat)
  window.addEventListener('keydown',e=>{
    if (e.code==='KeyH' && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) $('heatmap').click()
  })
  function selectTool(next) {
    tool=next
    for (const side of sides) {
      friction[side]=createFriction(FRICTION_PROFILES[tool])
      slides[side]=null
    }
    field.value=multipliers[tool]
    showFriction()
    for (const b of tools) b.setAttribute('aria-pressed',String(b.dataset.tool===next))
    updateDragHint()
    invalidate()
  }
  function updateDragHint() {
    $('dragHint').textContent = contactLock ? '防脱手 · 松键放手' : ({
      single:'左键滑压', multi:'左键抓取', hold:'左键握持',
    })[tool]+' · 右键联动'
  }
  for (const b of tools) b.onclick=()=>{
    stop()
    manualTool=b.dataset.tool
    selectTool(manualTool)
  }
  selectTool(manualTool)
  $('routine').onchange=()=>{ if (sequence.running) stop() }
  function loopClip(id) {
    if (!contact || $('runRoutine').disabled) return
    stop()
    $('routine').value=id
    sequence.start(false,true)
    wheelHint()
    invalidate()
  }
  $('playAll').onclick=()=>{
    if (!contact) return
    const playing=sequence.continuous
    stop()
    if (playing) return
    sequence.start(true)
    wheelHint()
    resume()
  }
  for (const [key,direction] of [['prevRoutine',-1],['nextRoutine',1]]) {
    $(key).onclick=()=>{
      if (!contact) return
      const running=sequence.running
      if (!running) stop()
      sequence.skip(direction,physics.hz,allowed)
      wheelHint()
      if (!running) resume()
      invalidate()
    }
  }
  $('runRoutine').onclick=()=>{
    if (!contact) return
    const running=sequence.running
    stop()
    if (running) return
    const side=$('routine').selectedOptions[0].dataset.side
    if (side && side!=='both' && !allowed(side)) {
      report('当前动作需要启用'+(side==='L'?'左':'右')+'侧')
      return
    }
    sequence.start()
    wheelHint()
    resume()
  }
  function showFriction() {
    $('frictionVal').textContent=(+field.value).toFixed(2)
    field.style.setProperty('--fill',+field.value*50+'%')
    invalidate()
  }
  field.oninput=()=>{
    multipliers[tool]=+field.value
    showFriction()
  }
  function setPressure(value) {
    pressure=clamp(Math.round(value*100),0,100)/100
    $('strength').value=Math.round(pressure*100)
    $('strengthVal').textContent=$('strength').value+'%'
    $('strength').style.setProperty('--fill',$('strength').value+'%')
    pressureChanged?.()
    invalidate()
  }
  $('strength').oninput=()=>setPressure(+$('strength').value/100)
  setPressure(pressure)
  $('contactLock').onclick=()=>{
    contactLock=!contactLock
    $('contactLock').setAttribute('aria-pressed',String(contactLock))
    updateDragHint()
    invalidate()
  }
  function wheel(e) {
    if (!(activeInput()||actorActive) || !contact || $('strength').disabled || !e.deltaY) return
    e.stopImmediatePropagation()
    e.preventDefault()
    setPressure(pressure-Math.sign(e.deltaY)*.05)
  }
  // Capture before OrbitControls only while a contact or a routine owns input.
  $('workspace').addEventListener('wheel',wheel,{passive:false,capture:true})
  // Pointer capture does not capture a wheel over the adjacent panel.
  window.addEventListener('wheel',e=>{
    if (drag?.locked && !drag.release) wheel(e)
  },{passive:false,capture:true})

  function hit(e,locked=contactLock,includeBody=false,requireBody=false) {
    if (!surface) return
    const h=manualTool!=='single' ? surface.pickSupport(e) : surface.pick(e)
    if (includeBody) {
      const body=bodyTouch.pick(e)
      if (requireBody && !body) return null
      // Respect a foreground arm or hair. The raised chest solver keeps
      // its own rim and rib supports, including virtual lateral overhang.
      if (body && allowed(body.side) && (!h || (h.overhang ? !drag || drag.body :
        body.distance+.012<camera.position.distanceTo(surface.sample(h).position)))) return body
    }
    if (!h || !allowed(h.side)) return null
    if (locked && !surface.canLoad(h)) return null
    return h
  }
  function aim(h, mirror) {
    targets={[h.side]:h}
    if (mirror) targets[h.side==='L'?'R':'L']=surface.mirror(h)
  }
  function setHandMode(next) {
    handMode=next
    if (drag && !drag.release && !drag.body) mirrorDrag(handMode==='two' || drag.secondary)
    invalidate()
  }
  canvas.addEventListener('contextmenu',e=>e.preventDefault())
  canvas.addEventListener('pointerdown',e=>{
    const touch=e.pointerType==='touch'
    if (touch && !gesture.down(e.pointerId)) return
    if (drag?.release) stop()
    if (drag || force || (e.button!==0 && e.button!==2)) return
    const map=touch && touchOffset
      ? wristOffset(canvas.getBoundingClientRect(),camera.position.distanceTo(orbit.target),camera.fov)
      : null
    const cursor=map ? map(e) : {clientX:e.clientX,clientY:e.clientY}
    const h=hit(cursor,contactLock,e.button===0,touch)
    hover=null
    if (!h) return
    if (touch) gesture.contact(()=>beginContact(e,h,cursor,map,true),sequence.running)
    else {
      e.stopImmediatePropagation()
      beginContact(e,h,cursor,map,false)
    }
  },true)
  function beginContact(e,h,cursor,map,touch) {
    if (sequence.running) stop()
    if (!touch) {
      orbit.enabled=false
      canvas.setPointerCapture(e.pointerId)
    }
    const mirror=!h.bodyTouch && (handMode==='two' || e.button===2)
    lastSide=h.side
    aim(h,mirror)
    const {position,normal}=h.bodyTouch?bodyTouch.sample(h):surface.sample(h)
    const d=camera.position.distanceTo(position)
    const {right,up}=tangents(normal)
    start=clock
    drag={id:e.pointerId,touch,right,up,side:h.side,x:cursor.clientX,y:cursor.clientY,vector:[0,0],mirror,secondary:e.button===2,flight,inside:true,reach:1,
      cursor,map,live:{},locked:contactLock&&!h.bodyTouch,body:!!h.bodyTouch,
      mpp:2*Math.tan(camera.fov*Math.PI/360)*d/canvas.clientHeight}
    wheelHint()
    canvas.style.cursor='grabbing'
    resume()
  }
  // Pointer events only send down/up for the first/last mouse button.
  // Also handle the second button changing without any cursor movement.
  function syncButtons(e) {
    if (!drag || drag.release) return
    if (!(e.buttons & 3)) return release(e)
    if (drag.body) return
    drag.secondary=!!(e.buttons & 2)
    mirrorDrag(handMode==='two' || drag.secondary)
  }
  function mirrorDrag(mirror) {
    if (drag.mirror===mirror) return
    drag.mirror=mirror
    aim(targets[drag.side],mirror)
    const opposite=drag.side==='L'?'R':'L'
    if (mirror && drag.live[drag.side]) drag.live[opposite]=surface.mirror(drag.live[drag.side])
    else delete drag.live[opposite]
    friction[opposite].reset()
    slides[opposite]=null
  }
  function release(e) {
    if (drag.release) return
    // A short click still plays one gentle tap. Let the hand decelerate,
    // release the tissue, and lift before returning input to hover.
    const at=Math.max(clock,start+drag.flight+stroke()*.45)
    drag.release={at,load:ease((at-start-drag.flight)/stroke())}
    drag.pending=null
    hover=e.pointerType==='touch' ? null : hit(e)
    orbit.enabled=true
    if (!drag.touch && canvas.hasPointerCapture(drag.id)) canvas.releasePointerCapture(drag.id)
    canvas.style.cursor=hover?'crosshair':'grab'
    wheelHint()
    invalidate()
  }
  canvas.addEventListener('mousedown',syncButtons,true)
  canvas.addEventListener('mouseup',syncButtons,true)
  canvas.addEventListener('pointermove',e=>{
    if (!drag || drag.release) {
      if (e.pointerType==='touch' || e.buttons || force || sequence.running) return
      hover=hit(e)
      canvas.style.cursor=hover?'crosshair':'grab'
      invalidate()
      return
    }
    if (e.pointerId!==drag.id) return
    if (e.pointerType==='mouse') syncButtons(e)
    if (drag.release) return
    drag.pending=drag.map ? drag.map(e) : {clientX:e.clientX,clientY:e.clientY}
  })
  // Resolve large pointer jumps in metric increments on the simulation
  // clock. A handoff changes the anchor and friction spring, not the load
  // envelope. The released side decays through the ordinary velocity filter.
  function trackPointer(dt) {
    if (!drag?.pending || !dt) return
    const cursor=drag.cursor
    const dx=drag.pending.clientX-cursor.clientX, dy=drag.pending.clientY-cursor.clientY
    const distance=drag.mpp*Math.hypot(dx,dy)
    const easeStep=damping && distance>.0004 ? -Math.expm1(-dt/(damping*.60)) : 1
    const t=Math.min(easeStep,(drag.body?3.8:1.65)*dt/Math.max(1e-8,distance))
    cursor.clientX+=t*dx
    cursor.clientY+=t*dy
    if (t===1) drag.pending=null
    let h=hit(cursor,drag.locked,!drag.mirror && !drag.locked)
    if (h?.bodyTouch) {
      if (!drag.body) resetSlip()
      drag.body=true
      drag.side=h.side
      drag.inside=true
      drag.vector=[0,0]
      drag.live={}
      aim(h,false)
      return
    }
    if (drag.body) {
      drag.inside=!!h
      if (!h) return
      drag.body=false
      drag.locked=contactLock
      drag.side=h.side
      drag.x=cursor.clientX
      drag.y=cursor.clientY
      Object.assign(drag,tangents(surface.sample(h).normal))
      drag.mirror=handMode==='two' || drag.secondary
      aim(h,drag.mirror)
      resetSlip()
    }
    if(!drag.locked && tool!=='single') drag.inside=!!h
    // The centre seam can straddle a few pixels as the springs rebound.
    // A new hand takes over only after reaching the opposite patch.
    if (h && h.side!==drag.side && Math.abs(model.root.worldToLocal(surface.sample(h).position).x)<.004) h=null
    // Keep the last triangle and its friction displacement together. A
    // ray miss, including the centre seam, cannot pull on the held spot.
    if (drag.locked && !h) {
      // Discard the unused part of an off-surface jump. Re-entering must
      // not require dragging back through a long queue of empty space.
      // Keep traversing a seam if the destination is a valid other side.
      if (!drag.pending || !hit(drag.pending,true)) {
        cursor.clientX-=t*dx
        cursor.clientY-=t*dy
        drag.pending=null
      }
      return
    }
    if (h && h.side!==drag.side) {
      drag.side=h.side
      drag.swapUntil=clock+.07
      drag.x=cursor.clientX
      drag.y=cursor.clientY
      Object.assign(drag,tangents(surface.sample(h).normal))
      aim(h,drag.mirror)
      resetSlip()
    }
    if (h) {
      lastSide=h.side
      drag.live={[h.side]:h}
      if (drag.mirror) drag.live[h.side==='L'?'R':'L']=surface.mirror(h)
    }
    // In lock mode use the two material points in the same posed frame.
    // Only motion along the surface reaches the tangential spring, even
    // when the view is almost parallel to the surface.
    const d=drag.locked
      ? surface.sample(h).position.sub(surface.sample(targets[drag.side]).position)
      : new Vector3(cursor.clientX-drag.x,drag.y-cursor.clientY,0).multiplyScalar(drag.mpp).applyQuaternion(camera.quaternion)
    drag.vector=[d.dot(drag.right), d.dot(drag.up)]
  }
  canvas.addEventListener('pointerleave',()=>{hover=null; invalidate()})
  for (const event of ['pointerup','pointercancel','lostpointercapture']) {
    canvas.addEventListener(event,e=>{
      if (e.pointerType==='touch') gesture.end(e.pointerId,event==='pointerup')
      if(drag?.id!==e.pointerId || drag.release)return
      // Chromium can release capture when the context button goes up
      // even while the primary button is still down over the canvas.
      if (event==='lostpointercapture' && (e.buttons&3) && e.pointerType==='mouse') {
        canvas.setPointerCapture(e.pointerId)
        syncButtons(e)
        return
      }
      if(event==='pointerup') release(e)
      else stop()
    },true)
  }
  window.addEventListener('blur',()=>{
    gesture.reset()
    if (drag||force==='pulse') stop()
  })
  function bindForce() {
    for (const side of sides) if (allowed(side)) targets[side]=surface.center(side,force)
  }
  for (const b of buttons) {
    const action=b.dataset.force
    b.title=action==='pulse'?'点击拍打一次，观察释放回弹':'点击循环播放，再次点击停止'
    b.onclick=()=>{
      if (!surface || b.disabled) return
      if (action!=='pulse' && (force===action || sequence.loop===action)) {
        stop()
        return
      }
      stop()
      force=action
      if(fromBelow(action)||isGather(action)||action==='pulse'||action==='palmRoll') selectTool('hold')
      wheelHint()
      start=clock
      bindForce()
      showForce(action)
      playbackChanged?.()
      resume()
    }
  }

  function tangents(normal) {
    const right=new Vector3(1,0,0).projectOnPlane(normal)
    if (right.lengthSq()<1e-6) right.set(0,0,1).projectOnPlane(normal)
    right.normalize()
    return {right,up:normal.clone().cross(right)}
  }
  // A slap has a short free approach, contact, then a longer recoil.
  function tap() {
    const t=clock-start
    const rise=clamp((t-.075)/.045,0,1)
    const release=clamp((t-.12)/.075,0,1)
    return {p:rise*(1-release), hover:.048*Math.max(0,1-t/.075,(t-.195)/.15)}
  }
  // Free travel, load, unload and lift use the same fixed-step clock as
  // the surface. A paused frame must not change the force or silhouette.
  const stroke=()=>tool==='single' ? .110 : tool==='multi' ? .155 : .135
  const lifted=()=>drag?.release ? ease((clock-drag.release.at-.105)/.12) : 0
  function approach() {
    const release=drag?.release
    if (release && clock>=release.at) return release.load*(1-ease((clock-release.at)/.105))
    return ease((clock-start-(drag?.flight??flight))/stroke())
  }
  function command(side,q) {
    if (!targets[side] || !allowed(side)) return [0,0,0]
    const a=+$('amplitude').value
    if (q) return [(q.x+q.u)*a,(q.y+q.v)*a,q.z]
    if (drag) {
      const [x,y]=drag.vector
      const carry=ease(((drag.release?.load??approach())-.45)/.55)
      return [(side===drag.side?x:-x)*carry,y*carry,tool==='hold'?-.012-.005*grip:tool==='single'?-.009:-.015]
    }
    switch (force) {
      case 'pulse': return [0,-.013*tap().p,-.023*tap().p]
      default: return [0,0,0]
    }
  }
  // The local surface response uses each fingertip independently in Core/contact.
  function sampleAction(side) {
    const t=clock-start, sign=side==='L'?1:-1
    if (force==='lift') {
      const entry=ease(t/.22), lift=.5-.5*Math.cos(t*2*Math.PI/1.85)
      const p=entry*(.48+.52*lift)
      return {x:0,y:entry*(.003+.036*lift),z:.003*p,u:0,v:0,p,grip:0,hover:.04*(1-entry)}
    }
    if (force==='gather') {
      // Keep the web seated while easing back between pushes.
      const phase=t%1.7
      const push=ease((phase-.055)/.34)*(1-ease((phase-.78)/.74))
      const entry=ease(t/.14), p=entry*(.54+.46*push)
      return {x:-sign*(.003+.018*push)*entry,y:0,z:-.005*p,u:0,v:0,p,
        grip:0,hover:.045*(1-entry)+.003*(1-push)}
    }
    if (force==='circle') {
      const phase=t*2*Math.PI/1.45, p=ease((t-.07)/.16)
      const r=.023*ease((t-.10)/.23)
      return {x:sign*r*Math.cos(phase),y:r*Math.sin(phase),z:-.010*p,u:0,v:0,
        grip:tool==='hold'?.75*p:tool==='multi'?pressure*p:0,p,hover:.025*(1-ease(t/.12))}
    }
    return force==='palmRoll'?rollCue(t,side):sequence.sample(side)
  }
  function drive(dt,points) {
    clock+=dt
    if (lifted()>=1) {
      const next=hover
      stop()
      hover=next
      if (hover) canvas.style.cursor='crosshair'
    }
    if (force==='pulse' && clock-start>.345) stop()
    if (!contact) return
    trackPointer(dt)
    if(drag) drag.reach=clamp(drag.reach+(drag.inside?1:-1)*dt/.07,0,1)
    sequence.advance(physics.hz)
    const manual=drag&&!drag.body||force==='circle'
    const close=manual ? approach()*(tool==='multi'?pressure:tool==='hold'?Math.min(1,pressure/.65):0) : 0
    grip+=(close-grip)*(1-Math.exp(-16*dt))
    if(Math.abs(close-grip)<.0001) grip=close
    for (const [i,side] of sides.entries()) {
      const v=vels[side], tip=points[i*2+1]
      if (!tip || !allowed(side) || drag?.body) {
        v.fill(0)
        friction[side].reset()
        slides[side]=null
        continue
      }
      const q=sampleAction(side), action=sequence.action||force
      const contacts=hits.filter(h=>h.side===side)
      const maxDepth=Math.max(0,...contacts.map(h=>h.depth))
      const ramp=drag?approach()*ease(drag.reach):1
      const coupling=drag?.locked ? Number(maxDepth>0) : isGather(action)?gatherLoad(contacts):Math.min(1,maxDepth/.003)
      const load=coupling*pressure*ramp/.65
      const goal=command(side,q)
      // Leave part of the stroke for surface travel even at full friction.
      const rolling=orbitShare(action)
      goal[0]*=1-rolling
      goal[1]*=1-rolling
      // For a lift and a web push the commanded stroke is along the load
      // normal. Front-facing tools instead split the tangent stroke into
      // relative slip and transport of the original material point.
      const rubbing=targets[side] && (drag||force||q) && !fromBelow(action) && !isGather(action) && force!=='pulse'
      if(rubbing) {
        const radius=.052+.042*(1-pressure)**2
        const scale=radius/Math.max(radius,Math.hypot(goal[0],goal[1]))
        // A curled finger may intersect a curved flank before most of the
        // hand is loaded. Bound its contribution by the commanded travel
        // so one deep pad cannot lock the whole patch during a light rub.
        const applied=pressure*(q?.p??ramp)
        const normalDepth=Math.min(maxDepth,FRICTION_PROFILES[tool].fullDepth*applied)
        const state=friction[side].step(dt,{
          x:goal[0]*scale, y:goal[1]*scale,
          pressure:applied, depth:normalDepth, coefficient:multipliers[tool],
        })
        slides[side]=state
        goal[0]=state.stickX
        goal[1]=state.stickY
      } else slides[side]=null
      const engine=goal.map((x,k)=>{
        const max=[.044,.05,.024][k]
        const transfer=rubbing && k<2 ? 1 : load
        const desired=clamp(x,-max,max)*transfer
        // Limit only the inward command after pressure scaling. Let the
        // spring settle naturally and preserve the other two components.
        const target=k===0 && isGather(action) ? clamp(desired,-.032,.032) : desired
        v[k]+=(target-v[k])*(1-Math.exp(-36*dt))
        const direction=Math.sign(v[k])
        const over=(tip.position[k]-tip.base[k])*direction-Math.abs(v[k])*1.15
        const brake=(force||drag||sequence.running)&&over>0 ? direction*over*7+tip.velocity[k]*.09 : 0
        return v[k]*5.1-brake*Math.min(1,Math.abs(v[k])/.008)
      })
      if (engine.some(v=>Math.abs(v)>1e-6)) physics.impulse(side,engine)
    }
  }
  function update(dt,showBoth,actorProbes=[],displayDt=dt) {
    preview=showBoth
    hands.hide()
    if (!contact) return
    if (!dt) contact.restore()
    bodyFeedback=null
    // A character-driven side can suppress its own spring without losing
    // its skin contacts. Only external tools are gated by allowed(side).
    const probes=actorProbes.slice(), follow=[], resting=[]
    actorCount=probes.length
    const active=!!drag||activeInput()
    let closure=0
    const action=sequence.action||force
    const below=fromBelow(action)
    const entry=clamp((clock-start)/.13,0,1)
    const wrapped=tool!=='single' && !drag?.body && (action==='palmRoll' || drag || (!active && (preview || hover)))
    let restShell
    for (const side of sides) {
      if (!allowed(side)) {
        strokes[side]=null
        continue
      }
      const showPreview=preview && (handMode!=='one' || side===(hover?.side ?? lastSide) || !allowed(lastSide))
      const target=active?targets[side]:hover?.side===side?hover:showPreview?(targets[side]??=surface.center(side)):null
      if (!wrapped || !target) strokes[side]=null
      else if (!strokes[side] || strokes[side].drag!==drag || strokes[side].action!==action) strokes[side]={drag,action}
      // Keep the last placed hand during a short fade-out. It has no
      // probes once released, so the residual image never applies force.
      const fadeTime=drag?.swapUntil>clock ? .065 : target ? Math.min(.12,drag?.flight??.12) : .105
      if (dt) presence[side]=clamp(presence[side]+(target?dt:-dt)/fadeTime,0,1)
      const fade=ease(presence[side])
      hands.fade(side,fade)
      if (!target) {
        if (fade>0) {
          hands.mesh(side).visible=true
          resting.push(side)
        }
        else motion.forget(hands.mesh(side))
        continue
      }
      if (target.bodyTouch) {
        const {position,normal}=bodyTouch.sample(target)
        const weight=approach()*ease(drag.reach)
        if (weight>0) bodyFeedback={action:'touch',pressure:.25,contact:.32*weight,position,panX:side==='L'?.32:-.32}
        const height=.0004+.023*(1-ease((clock-start)/drag.flight)+lifted()+1-drag.reach)
        hands.pose(side,'single',position.clone().addScaledVector(normal,height),normal,0)
        continue
      }
      const q=sampleAction(side)
      if (isGather(action)) {
        probes.push(...gatherProbes(hands,surface,target,pressure*(q?.p??entry),q?.hover??(.045*(1-entry)),spread))
        continue
      }
      if (below) {
        const p=pressure*(q?.p??entry)
        const pads=supportProbes(hands,surface,target,action,p,q?.hover??(.038*(1-entry)),
          spread,(q?.grip??0)*Math.min(1,pressure/.65))
        closure=Math.max(closure,pads[0]?.grip??0)
        probes.push(...pads)
        continue
      }
      let {position,normal}=surface.sample(target)
      let overhang=target.overhang??0
      // Stage a manual grasp even when starting with the strength at 100%.
      // Contact progresses from the distal pad to the middle phalanx.
      const strike=force==='pulse'?tap():null
      const p=active?pressure*(q?.p??strike?.p??approach())*(drag?ease(drag.reach):1):0
      const g=q?q.grip*Math.min(1,pressure/.65):grip
      const slide=slides[side]
      const slip=slide && Math.abs(slide.slipX)+Math.abs(slide.slipY)>1e-7
      let roll=0
      const live=drag?.live[side]
      const rolling=orbitShare(action)
      if (live || slip || rolling) {
        const {right,up}=tangents(normal)
        let sample
        if (live) {
          // Short strokes retain static friction. Once slipping or beyond
          // a spring's travel, follow the actual ray around the curved
          // flank instead of clipping motion on the touchdown tangent.
          const point=surface.sample(live)
          const travel=Math.hypot(...drag.vector)
          const sliding=slide?Math.hypot(slide.slipX,slide.slipY):0
          const carry=live.overhang || overhang ? 1 :
            Math.max(ease((travel-.035)/.025),Math.min(1,sliding/Math.max(.0001,travel)))
          overhang=live.overhang??0
          sample=carry>=1?point:surface.slide(target,point.position.sub(position).multiplyScalar(carry),{position,normal})
        } else {
          const direct=rolling*+$('amplitude').value
          const u=(slide?.slipX??0)+(q?.x??0)*direct
          const v=(slide?.slipY??0)+(q?.y??0)*direct
          const offset=right.clone().multiplyScalar(u).addScaledVector(up,v)
          sample=surface.slide(target,offset,{position,normal})
        }
        roll=clamp(.15*sample.normal.dot(up)+.05*sample.normal.dot(right)*(side==='L'?1:-1),-.12,.12)
        position=sample.position
        normal=sample.normal
      }
      // Near the seam the opposing surface can block the thumb. Fit both
      // sides of the hand to the real skin yet load only the picked side.
      const inner=tool!=='single' && Math.abs(model.root.worldToLocal(position.clone()).x)<.061
      if (inner) {
        const axis=surface.axes()
        const distance=Math.abs(position.clone().sub(axis.mid).dot(axis.right))
        normal.addScaledVector(axis.right,-normal.dot(axis.right)*ease((.061-distance)/.029)).normalize()
      }
      const fit=tool!=='single'&&!wrapped?surface.fit(side,inner):undefined
      const gap=active?1-ease((clock-start)/(drag?.flight??flight))+lifted():1
      const transfer=drag?.swapUntil>clock
      // The mobile preview breathes above the surface. It carries no load
      // until a pointer actually takes control.
      const idleLift=handMode && preview && !active && !hover ? .002*(1-Math.cos(clock*Math.PI/2)) : 0
      const height=q?.hover??strike?.hover??(.013*gap+idleLift+(transfer?0:.022*(1-fade)))
      if(!wrapped) position.addScaledVector(normal,height)
      // The curved hand has pads below its reference plane. Hold the wrist
      // back through first contact, then let the full fitted pose take over.
      const air=drag && tool!=='single' ? .007*(1-gap)*(1-ease(approach()/.52)) : 0
      const mode=tool==='hold'?'palm':tool
      const pads=wrapped?hands.wrap(side,mode,position,normal,p,restShell??=surface.clearance(),
        {grip:g,spread,dt,stroke:strokes[side],lateral:target.extended,overhang,bank:q?.bank,
          hover:height+air+(drag ? .015*(1-drag.reach) : 0)})
        :hands.pose(side,mode,position,normal,p,fit,{grip:g,spread,restPhase:clock,air,roll})
      if ((wrapped || hands.root.visible) && !strike) follow.push(side)
      if (p>0) {
        closure=Math.max(closure,g)
        // The contact patch becomes load bearing as the wrist descends.
        // Limit first impact even on steep slopes with early finger contact.
        const engagement=drag&&tool!=='single'?Math.min(1,1.45*p):1
        const targetDepth=drag?.locked ? strokeDepth[tool]*p : undefined
        for (const pad of pads) probes.push({...pad,side,grip:g,engagement,targetDepth})
      }
    }
    hits=contact.update(dt,probes)
    // On the rigid border a resting palm may carry no deforming pads.
    if (drag && !drag.body && !drag.release && drag.inside && !hits.some(h=>h.depth>loadedDepth)) {
      const at=drag.live[drag.side]??targets[drag.side]
      if (at?.support && !at.overhang && pressure>0) bodyFeedback={action:'touch',pressure:.25,
        contact:.32*approach(),position:surface.sample(at).position,panX:drag.side==='L'?.32:-.32}
    }
    // Collision and spring feedback run at 90 Hz. Only the last substep
    // of a frame needs a displayed hand, heat map or DOM measurements.
    if (displayDt===null) return
    if (follow.length) {
      const shell=surface.clearance()
      for (const side of follow) {
        if(wrapped) hands.followWrap(side,shell,displayDt)
        else hands.settle(side,shell,displayDt,hits.some(h=>h.side===side && h.depth>loadedDepth),hits)
      }
    }
    for(const side of sides) {
      const mesh=hands.mesh(side)
      if (!mesh.visible || !presence[side]) continue
      const visibility=motion.show(mesh,displayDt,damping,resting.includes(side))
      if (visibility<1) hands.fade(side,ease(presence[side])*visibility)
    }
    meter(heatmap.refresh(heat),closure)
  }
  function enable(on,actor=false) {
    actorActive=actor
    for (const b of [...buttons,...tools,$('contactLock'),$('friction'),$('playAll'),$('routine'),$('prevRoutine'),$('nextRoutine'),$('runRoutine')]) b.disabled=!on
    $('heatmap').disabled=$('strength').disabled=$('quickStrength').disabled=!(on||actor)
    if (!on && !actor && heat) setHeat(false)
    if (!on) clear()
    wheelHint()
  }
  return {
    bind, unbind, drive, update, clear, enable, setTouch, setHandMode, setPressure, loopClip,
    rebindSequence() {
      if (forceLoop()) bindForce()
      else sequence.rebind()
    },
    setTouchOffset(on) { touchOffset=on },
    setOpacity(value) { if (Number.isFinite(value)) {opacity=clamp(value,0,1); applyOpacity()} },
    // Both sound and expression follow measured contact. Use one side for
    // travel so mirrored motion does not cancel out at the midline.
    get feedback() {
      if (bodyFeedback) return bodyFeedback
      let left=0,right=0,primary=null
      for (const hit of hits) {
        const depth=hit.appliedDepth??hit.depth
        if (depth<=loadedDepth) continue
        if (hit.side==='L') left=Math.max(left,depth)
        else right=Math.max(right,depth)
        if (!primary) primary=hit.point
      }
      const weight=drag&&!actorCount?Math.min(1,pressure*approach()*1.9):1
      return {action:sequence.action||force||(actorCount?'circle':''),pressure,position:primary,
        panX:right&&left ? 0 : left ? .35 : -.35,contact:Math.min(weight,Math.max(left,right)/.014)}
    },
    restore() { contact?.restore() },
    get strongest() { return contact?.strongest },
    get running() { return sequence.running || !!forceLoop() },
    get loop() { return sequence.loop || forceLoop() },
    get continuous() { return sequence.continuous },
    get flexion() { return hits.length>actorCount ? hands.flexion(hits[actorCount].side) : preview ? hands.flexion('L') : null },
    get spread() { return spread },
    get tool() { return tool },
    get frictionByTool() { return {...multipliers} },
    get pressure() { return pressure },
    get contactLock() { return contactLock },
    dispose() { gesture.reset(); unbind(); hands.dispose() },
  }
}
