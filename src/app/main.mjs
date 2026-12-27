import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { DEFAULTS, createChestPhysics, assemblyRig } from '../physics/index.mjs'
import { createMotionRig } from '../physics/motion.mjs'
import { loadModel, SHAPE_FIELDS } from '../render/model.mjs'
import { createDriver } from '../interaction/interaction.mjs'
import { createStudio } from './studio.mjs'
import { createTouchPanel } from './touch.mjs'
import { createScope, save } from './scope.mjs'
import { createMobileControls } from './mobile.mjs'
import { fieldOfView, torsoFrame, waistCut } from './framing.mjs'

const $ = id => document.getElementById(id)
const paths = {
  offset:'M7 8l5-5 5 5M12 3v9m0 2a4 4 0 1 1 0 8 4 4 0 1 1 0-8',
  hand:'M7 12V6a1.6 1.6 0 0 1 3.2 0v4-6a1.6 1.6 0 0 1 3.2 0v6-5a1.6 1.6 0 0 1 3.2 0v6-3a1.6 1.6 0 0 1 3.2 0v6a7 7 0 0 1-7 7c-3 0-5-1.3-7-4.5L3.3 12A1.7 1.7 0 0 1 6 10Z',
  shirt:'M8 3a4 4 0 0 0 8 0l6 3-2 5-3-1v11H7V10l-3 1-2-5Z',
  body:'M9 3c0 2-.6 2.8-3 3.5-2 .6-3 2-3 5M15 3c0 2 .6 2.8 3 3.5 2 .6 3 2 3 5M6 10c2 4 2 7 0 11h12c-2-4-2-7 0-11M12 17v.5',
  jump:'M14 4a2 2 0 1 1-4 0 2 2 0 0 1 4 0M4 4l5 5h6l5-5m-8 5v5m-8 0 4 4 4-4 4 4 4-4M8 22h8',
  pair:'M15 5a3 3 0 1 1-6 0 3 3 0 0 1 6 0M7 21l1-2-1-5m10 7-1-2 1-5M8 10H6l-4 6 7 2 1-3-3-1m9-4h2l4 6-7 2-1-3 3-1',
  lift:'M12 15V3M7 8l5-5 5 5M3 15q9 10 18 0',
  gather:'M2 12h7m-4-4 4 4-4 4m17-4h-7m4-4-4 4 4 4',
  roll:'M9 7a5.1 5.1 0 1 0 0 10c3-2 4-8 7-10a5.1 5.1 0 1 1 0 10c-3-2-4-8-7-10Z',
  prev:'M6 5v14M19 5 9 12 19 19Z', next:'M18 5v14M5 5 15 12 5 19Z',
  speaker:'M11 4 5 9H2v6h3l6 5zM15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14',
  mute:'M11 4 5 9H2v6h3l6 5zM16 9l6 6M16 15l6-6',
  expand:'M9 4H4v5m0-5 6 6m5 10h5v-5m0 5-6-6M15 4h5v5M4 15v5h5',
  collapse:'M4 4l6 6M5 10h5V5m10 15-6-6m5 0h-5v5M15 4h5v5M4 15v5h5',
  portrait:'M5 3h3m8 0h3q2 0 2 2v3m0 8v3q0 2-2 2h-3M8 21H5q-2 0-2-2v-3M3 8V5q0-2 2-2M9 8v2m6-2v2m-7 4q4 5 8 0',
  sun:'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0',
  play:'M6 4 20 12 6 20Z', pause:'M7 5v14M17 5v14',
  step:'M4 5 15 12 4 19ZM19 5v14',reset:'M3 11a9 9 0 1 1 2 7M3 4v7h7',
  sliders:'M3 6h6m4 0h8M3 12h12m4 0h2M3 18h3m4 0h11M9 4v4h4V4zM15 10v4h4v-4zM6 16v4h4v-4z',
  pulse:'M2 12h5l3-9 4 18 3-9h5', save:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  home:'M3 11 12 3 21 11M5 10v10h5v-6h4v6h5V10',
  upper:'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M3 20v-1c0-3 4-5 9-5s9 2 9 5v1Z',
  full:'M12 2a2 2 0 1 0 0 4 2 2 0 1 0 0-4ZM4 7l8 2 8-2M12 9v5m-4 8 4-8 4 8',
  heat:'M12 3C8 3 3 6 3 12s3 9 9 9 9-5 9-9-5-9-9-9ZM12 7c-3 0-5 2-5 5s2 5 5 5 5-2 5-5-2-5-5-5ZM12 11a1 1 0 1 0 0 2 1 1 0 1 0 0-2Z',
  playlist:'M3 5h17M3 11h9M3 17h7M15 12v9l7-4.5Z',
  focus:'M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0',
  trace:'M4 16 9 7 15 16 21 5M4 16a2 2 0 1 0 0 4 2 2 0 1 0 0-4M15 16a2 2 0 1 0 0 4 2 2 0 1 0 0-4M9 7a2 2 0 1 0 0-4 2 2 0 1 0 0 4',
  mesh:'M12 2 2 8 4 18 12 22 20 18 22 8ZM12 2 4 18H20L12 2M2 8h20L12 22Z',
  mouse:'M5 9a7 7 0 0 1 14 0v6a7 7 0 0 1-14 0ZM12 6v4',
}
const icon = key => '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="'+paths[key]+'"/></svg>'
for (const el of document.querySelectorAll('[data-icon]')) el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon))
let timer
function report(message) {
  $('feedback').textContent = message
  $('feedback').hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => $('feedback').hidden = true,1600)
}
function fill(input) {
  input.style.setProperty('--fill', 100*(+input.value-input.min)/(input.max-input.min)+'%')
}
const sliders = {
  softness:'基部柔软度', softness2:'前段柔软度', weight:'胸部重量', size:'胸部大小',
  inertia:'惯性', gravity:'重力', damping:'阻尼', limit:'位移限幅',
}
const presets = {
  default:{}, soft:{softness:.8,softness2:.87}, stiff:{softness:.14,softness2:.28,damping:1.5},
  zero:{gravity:0},
}
const sides = ['L','R']

async function start(bytes) {
  if (!globalThis.crypto?.subtle) throw new Error('浏览器无法校验角色数据。请下载后双击 HTML，或使用 HTTPS、localhost 打开。')
  let renderer
  try {
    renderer = new THREE.WebGLRenderer({canvas:$('scene'), alpha:true, antialias:true})
  } catch {
    throw new Error('无法启动 WebGL 2。请启用浏览器的硬件加速，或换用支持 WebGL 2 的新版浏览器。')
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio,2))
  let model
  try { model = await loadModel(bytes,renderer) }
  catch (error) { renderer.dispose(); throw error }
  const scene = new THREE.Scene()
  model.setClothed(false)
  scene.add(model.root)
  let studio, mobile, currentView='focus', torso=null
  const clip = new THREE.Plane(new THREE.Vector3(0,1,0))
  renderer.clippingPlanes = [clip]
  function updateCut() {
    model.cutY=waistCut(currentView,mobile?.compact,model.root.position.y)
    clip.constant=-model.cutY
  }
  const camera = new THREE.PerspectiveCamera(25,1,.025,12)
  const orbit = new OrbitControls(camera,$('scene'))
  orbit.minDistance=.30
  orbit.maxDistance=2.2
  orbit.minPolarAngle=1.05
  orbit.maxPolarAngle=2.05
  orbit.enablePan=true
  orbit.touches.ONE=THREE.TOUCH.ROTATE
  orbit.touches.TWO=THREE.TOUCH.DOLLY_PAN
  orbit.screenSpacePanning=true
  orbit.rotateSpeed=.7
  let dirty = true
  function invalidate() { dirty = true }
  orbit.addEventListener('change',invalidate)
  $('axis').onchange=invalidate
  function fitTorso() {
    const next=mobile?.compact ? torsoFrame(currentView,camera.aspect,model.shape.body3) : null
    orbit.maxDistance=model.fullBody ? 5.2 : next ? Math.max(4,next.distance*1.25) : 2.2
    if (next && torso && next.distance!==torso.distance) {
      // Preserve manual orbit and zoom relative to the fitted view on rotation.
      camera.position.sub(orbit.target).multiplyScalar(next.distance/torso.distance)
      orbit.target.y+=next.center-torso.center
      camera.position.add(orbit.target)
      orbit.update()
    }
    torso=next
  }
  function size() {
    const w = $('scene').clientWidth, h = $('scene').clientHeight
    if (!w || !h) return
    camera.aspect=w/h
    camera.fov=fieldOfView(currentView,camera.aspect,mobile?.compact)
    camera.updateProjectionMatrix()
    fitTorso()
    renderer.setSize(w,h,false)
    invalidate()
  }
  function frame(view) {
    currentView=view
    torso=null
    model.fullBody=view==='full'
    size()
    const close = view==='focus'
    updateCut()
    if (torso) {
      orbit.target.set(0,torso.center,0)
      camera.position.set(0,torso.center,torso.distance)
    } else if (view==='portrait') {
      orbit.target.set(0,1.522,.02)
      camera.position.set(.065,1.532,.765)
    } else if (model.fullBody) {
      orbit.target.set(0,.83,0)
      camera.position.set(.16,.86,4.15)
    } else if (close) {
      orbit.target.set(0,1.27,.06)
      camera.position.set(.1582,1.2974,.9193)
    } else {
      orbit.target.set(0,1.385,0)
      camera.position.set(.2475,1.3747,1.4675)
    }
    orbit.update()
    $('captionTitle').textContent = ({focus:'胸部特写',home:'上半身',portrait:'表情特写',full:'全身'})[view]
    studio?.view(view)
    for (const el of document.querySelectorAll('.tools [data-view]')) el.setAttribute('aria-pressed',String(el.id===view))
    mobile?.syncView(view)
    invalidate()
  }
  new ResizeObserver(size).observe($('scene'))
  // Resize the existing stage so the camera, tool and active clip survive.
  const focusMode=$('focusMode')
  const focusHint=focusMode.title
  let focused=false
  function setFocusMode(on) {
    focused=on
    mobile?.closeViews()
    document.body.classList.toggle('focus-mode',on)
    focusMode.setAttribute('aria-pressed',String(on))
    focusMode.title=on?'退出专注模式（Esc）':focusHint
    focusMode.innerHTML=icon(on?'collapse':'expand')
    invalidate()
  }
  focusMode.onclick=()=>setFocusMode(!focused)
  for (const view of ['home','portrait','full','focus']) {
    $(view).dataset.view=view
    $(view).onclick = () => frame(view)
  }
  const project = xyz => {
    const p = new THREE.Vector3().fromArray(xyz).project(camera)
    return [(p.x+1)*$('scene').clientWidth/2,(1-p.y)*$('scene').clientHeight/2]
  }
  const scope = createScope(project)
  const rig = assemblyRig(model.assembly)
  const physics = createChestPhysics().attach(rig)
  const initialShape = model.shape
  const makeMotion = () => createMotionRig({...model,top:model.clothed ? model.top : null})
  let motion = makeMotion()
  let wire = false
  const h = 1/physics.hz
  let mode = 'idle', settings={...DEFAULTS}, playing=true, track=false
  let time = 0, balance = 0, points = [], gates = {}, last = performance.now()
  let frames=0, epoch=last
  function play(on) {
    invalidate()
    playing = on
    mobile?.sync()
    if (!on) { $('fps').textContent = '暂停'; studio.hush() }
    $('play').innerHTML = icon(on?'pause':'play')
    last = performance.now()
    if (on) { frames=0; epoch=last; $('fps').textContent='' }
  }
  const driver = createDriver({
    canvas:$('scene'), camera, orbit, model, physics, scene, invalidate, report, frame,
    resume() { if (!playing) play(true) },
    playbackChanged() { mobile?.sync() },
    pressureChanged() { mobile?.syncPressure() },
  })
  studio = createStudio({model,scene,renderer,camera,driver,icon,report,fill,invalidate,frame,resume:()=>play(true)})
  driver.bind()
  const touch=createTouchPanel(driver,fill)
  let actorProbes=[]

  function syncGates(next) {
    for (const s of sides) {
      const id = 'enabled'+s, input = $(id)
      input.disabled = !next[id]
      input.checked = settings[id] && next[id]
      input.nextElementSibling.textContent = next[id] ? (s==='L'?'左侧 L':'右侧 R') : s+' · 动作'
    }
    gates = next
    physics.configure({...settings, enabledL: $('enabledL').checked, enabledR: $('enabledR').checked})
    driver.enable(physics.options.enabledL || physics.options.enabledR,mode==='left'||mode==='both')
  }

  function tick(dt,displayDt=dt) {
    invalidate()
    time += dt
    driver.restore()
    physics.restore()
    motion.restore()
    const next = motion.sample(mode==='manual'?'idle':mode,time,+$('amplitude').value,{pressure:driver.pressure})
    // The lab supplies its own animation pass in place of Assembly.sample().
    if (mode!=='idle' && mode!=='manual') rig.changed()
    if (gates.enabledL!==next.enabledL || gates.enabledR!==next.enabledR) syncGates(next)
    if (dt) driver.drive(dt,points)
    points = physics.update(dt).points
    actorProbes=motion.contacts()
    driver.update(dt,mode==='manual',actorProbes,displayDt)
    studio.update(dt,time,playing)
    if (dt) scope.record(time,points)
    updateCut()
  }

  function reset(rewind = true, refit) {
    studio.resetMotion()
    // Changing the visible surface invalidates anchors, not the clip clock.
    const keepSequence=!rewind && driver.running
    driver.clear(keepSequence)
    physics.reset()
    motion.restore()
    rig.changed()
    if (refit) {
      driver.unbind(keepSequence)
      motion.dispose()
      refit()
      studio.refresh()
      motion=makeMotion()
      settings.size=model.shape.body3
      fitTorso()
      write('size')
      writeShape()
      applyWire()
      driver.bind()
    }
    if (rewind) time=0
    balance=0
    scope.clear()
    gates={}
    if (keepSequence) driver.rebindSequence()
    tick(0)
  }
  function selectMode(next) {
    mode=next
    for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed',String(b.dataset.mode===next))
    reset()
    mobile?.sync()
  }
  for (const button of document.querySelectorAll('[data-mode]')) button.onclick=() => {
    selectMode(button.dataset.mode)
    play(true)
  }
  $('play').onclick=() => play(!playing)
  $('step').onclick=() => {play(false); tick(h)}
  $('replay').onclick=() => reset()
  window.addEventListener('keydown',e => {
    if (e.key==='Escape' && focused && !e.isComposing) {
      e.preventDefault()
      setFocusMode(false)
      focusMode.focus({preventScroll:true})
      return
    }
    if (e.code==='Space' && !e.repeat && !e.target.matches('input,select,button')) {
      e.preventDefault()
      play(!playing)
    }
  })
  $('track').onclick=() => {
    invalidate()
    track=!track
    $('track').setAttribute('aria-pressed',String(track))
    if (track) report('方框为基础位置，圆点为动态位置')
  }
  function applyWire() {
    for (const mesh of [model.body,model.top]) {
      for (const mat of [mesh.material].flat()) mat.wireframe=wire && (model.clothed ? mesh===model.top : mesh===model.body)
    }
  }
  $('wire').onclick=() => {
    invalidate()
    wire=!wire
    $('wire').setAttribute('aria-pressed',String(wire))
    applyWire()
  }
  $('amplitude').oninput = () => {
    fill($('amplitude'))
    $('ampVal').textContent = (+$('amplitude').value).toFixed(2)
    if (!driver.running) reset(false)
    else invalidate()
  }

  function write(id) {
    const input = $(id)
    input.value=settings[id]
    fill(input)
    $(id+'Val').textContent = settings[id].toFixed(3)
  }
  for (const [id, name] of Object.entries(sliders)) {
    const factor = ['inertia','gravity','damping','limit'].includes(id)
    $(factor?'tuning':'card').insertAdjacentHTML('beforeend',
      '<div class="param"><label for="'+id+'">'+name+'</label><input id="'+id+'" type="range" min="0" max="'+(factor?2:1)+'" step=".001"><output for="'+id+'" id="'+id+'Val"></output></div>')
    $(id).oninput = () => {
      settings[id]=+$(id).value
      $('preset').value='custom'
      write(id)
      if (id==='size') reset(false,()=>model.setSize(settings.size))
      else {syncGates(gates);tick(0)}
    }
    write(id)
  }
  for (const s of sides) {
    const id='enabled'+s
    $(id).onchange=() => {
      settings[id]=$(id).checked
      syncGates(gates)
      tick(0)
    }
  }
  function preset(restoreSize=false) {
    settings={...DEFAULTS,size:restoreSize ? initialShape.body3 : model.shape.body3,...presets[$('preset').value]}
    Object.keys(sliders).forEach(write)
    reset(false,restoreSize ? ()=>model.setSize(settings.size) : null)
  }
  $('preset').onchange = () => preset()
  function writeShape() {
    const values=model.shape
    for (const {key} of SHAPE_FIELDS) {
      $(key).value=values[key]
      fill($(key))
      $(key+'Val').textContent=values[key].toFixed(3)
    }
    $('dressed').setAttribute('aria-pressed',String(model.clothed))
    $('bare').setAttribute('aria-pressed',String(!model.clothed))
    $('clothingSwitch').setAttribute('aria-label',model.clothed?'脱衣':'穿衣')
    $('clothingSwitch').innerHTML=icon(model.clothed?'body':'shirt')
  }
  for (const {key,label,min,max,step,proxy,code} of SHAPE_FIELDS) {
    const group=['body11','body12','body13','body-4'].includes(key) ? 'shapeDetail' : 'shapeMain'
    const short=key==='body3'?label:label.replace(/^胸部/,'')
    $(group).insertAdjacentHTML('beforeend',
      '<div class="param" title="'+code+' · '+key+'"><label for="'+key+'">'+short+(proxy?'＊':'')+'</label><input id="'+key+'" type="range" min="'+min+'" max="'+max+'" step="'+step+'"><output for="'+key+'" id="'+key+'Val"></output></div>')
    $(key).oninput=()=>{
      const value=+$(key).value
      reset(false,()=>model.setShape({[key]:value}))
    }
  }
  writeShape()
  const tabs=['physics','shape','touch','studio']
  for (const tab of tabs) $(tab+'Tab').onclick=()=>{
    for (const id of tabs) {
      $(id+'Tab').setAttribute('aria-pressed',String(tab===id))
      $(id+'Pane').hidden=tab!==id
    }
    invalidate()
  }
  $('restoreCard').onclick=()=>reset(false,()=>model.setShape(model.originalShape))
  for (const id of ['dressed','bare']) $(id).onclick=()=>{
    if (model.clothed!==(id==='dressed')) reset(false,()=>model.setClothed(id==='dressed'))
  }
  $('clothingSwitch').onclick=() => $(model.clothed?'bare':'dressed').click()
  $('reset').onclick = () => {
    if (!$('touchPane').hidden) {
      touch.reset()
      report('触感设置已恢复默认')
      return
    }
    if (!$('studioPane').hidden) {
      studio.reset()
      report('视听设置已恢复默认')
      return
    }
    if (!$('shapePane').hidden) {
      reset(false,()=>model.setShape(initialShape))
      report('胸部形态已恢复默认')
      return
    }
    $('preset').value='default'
    preset(true)
    report('物理参数已恢复默认')
  }
  $('export').onclick=() => save('chest-physics.json',JSON.stringify({
    hz:physics.hz, ...settings, shape:model.shape, studio:studio.config, touch:touch.config,
    tool:driver.tool, pressure:driver.pressure, contactLock:driver.contactLock, spread:driver.spread, clothed:model.clothed,
    amplitude:+$('amplitude').value, friction:+$('friction').value, frictionByTool:driver.frictionByTool, routine:$('routine').value,
  },null,2))
  fill($('amplitude'))
  mobile=createMobileControls({driver,selectMode,currentMode:()=>mode,play,isPlaying:()=>playing,invalidate,report,icon,
    reframe:()=>frame(currentView)})
  if (mobile.compact) driver.setPressure(.35)
  frame('focus')
  selectMode('idle')
  play(true)
  function render(now) {
    if (!dirty && !playing) return
    if (playing && !document.hidden) {
      balance+=Math.min(.12,Math.max(0,(now-last)/1000))*+$('rate').value
      const count=Math.floor((balance+1e-10)/h)
      for (let i=1;i<=count;i++) tick(h,i===count?count*h:null)
      balance-=count*h
    }
    last=now
    orbit.update()
    if (!playing) driver.update(0,mode==='manual',actorProbes)
    dirty=false
    studio.render(wire)
    if (!focused && mobile.showDetails) {
      touch.draw()
      scope.draw(time,points,track)
    }
    $('time').textContent = time.toFixed(2)+' s'
    frames++
    if (playing && now-epoch>600) {
      $('fps').textContent = Math.round(1000*frames/(now-epoch))+' fps'
      frames=0; epoch=now
    }
  }
  render(performance.now())
  // Exclude the initial material compilation from the live frame rate.
  frames=0
  last=epoch=performance.now()
  $('loading').hidden=true
  focusMode.disabled=false
  document.querySelector('main').inert=false
  document.addEventListener('visibilitychange',() => {
    last=performance.now()
    studio.hush()
    if (!driver.running) driver.clear()
  })
  window.addEventListener('blur',studio.hush)
  renderer.setAnimationLoop(render)
  window.addEventListener('pagehide',e => {
    if (e.persisted) return
    renderer.setAnimationLoop(null)
    mobile.dispose()
    studio.dispose()
    driver.dispose()
    physics.dispose()
    motion.dispose()
    orbit.dispose()
    model.dispose()
    renderer.dispose()
  })
}

const script=$('lab-app')
const bytes=script.runtime
script.remove()
delete script.runtime
$('message').textContent='正在装配角色与材质…'
start(bytes).catch(error=>{
  console.error(error)
  document.querySelector('.spinner').hidden=true
  $('message').textContent='实验室启动失败'
  $('help').textContent=error?.message || '请重新下载完整的 HTML 文件。'
})
