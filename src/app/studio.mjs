import {createSurface,DEFAULT_FACE_FILL,DEFAULT_SCATTER} from '../render/surface.mjs'
import {createExpressions} from '../reactions/expression.mjs'
import {createFoley,audioDefaults} from '../reactions/foley.mjs'
import {createRefinement} from '../render/refine.mjs'
import {createReactions} from '../reactions/reactions.mjs'
import {createVoiceEditor,voiceTiers} from '../reactions/voice-library.mjs'

const $ = id => document.getElementById(id)
const defaults = Object.freeze({
  mode:'studio', light:.6, faceFill:DEFAULT_FACE_FILL, detail:.7, scatter:DEFAULT_SCATTER, refine:true, nipple:true,
  ao:.55, contactShadow:.50, shadowSoftness:.55, handShadow:.55, transparency:.50,
  face:'natural', expression:.82, follow:true, headMode:'natural', ...audioDefaults, reaction:!!LAB_REACTIONS, take:'auto',
})

const levels=[
  ['light','光照强度','lighting'],
  ['faceFill','面部补光','lighting','只提亮面部，重点减淡刘海投影。调到 0% 可对照原光照'],
  ['detail','材质细节','lighting'],
  ['scatter','次表面散射','lighting','调节皮肤在明暗交界处透出的暖色'],
  ['ao','环境遮蔽','shadows','控制表面凹处和邻近物体间的环境光衰减，调到 0% 关闭'],
  ['contactShadow','接触阴影','shadows','调节相邻表面之间的近距离投影，调到 0% 关闭'],
  ['shadowSoftness','阴影柔度','shadows','向右拖动，让阴影边缘过渡更柔和'],
  ['handShadow','手部阴影','handEffects','同时调节操作手产生的环境遮蔽和接触阴影，调到 0% 只关闭手部阴影'],
  ['transparency','手部透明度','handEffects','向右拖动使操作手更透明，调到 100% 隐藏操作手'],
  ['expression','表情幅度','expressions'],
  ['voiceVolume','人声音量','levels'],
  ['ambientVolume','环境音量','levels'],
]

export function createStudio({model,scene,renderer,camera,driver,icon,report,fill,invalidate,frame,resume}) {
  const surface=createSurface({model,scene,renderer,camera})
  const expressions=createExpressions(model)
  const sound=createFoley(name=>voices.markRecent(name))
  const reactions=createReactions(model,LAB_REACTIONS,sound,report)
  const geometry=createRefinement(model)
  const settings={...defaults}
  const aim={camera,x:0,y:0}
  let clock=0,portrait=false
  const panel=$('studioPane')
  function face(dt=0,contact=driver.feedback.contact) {
    expressions.update(dt,{mode:settings.face,strength:settings.expression,contact,time:clock,reaction:reactions.pose,
      gazeX:settings.follow?aim.x:0,gazeY:settings.follow?aim.y:0})
  }
  function showSound() {
    const on=sound.enabled
    $('sound').innerHTML=icon(on?'speaker':'mute')
    $('sound').setAttribute('aria-pressed',String(on))
    $('sound').title=on?'全部静音':'解除全部静音'
    $('sound').setAttribute('aria-label',$('sound').title)
  }
  function mix() {
    sound.mix(settings)
    $('audioOn').checked=settings.audioOn
    $('voiceOn').checked=settings.voiceOn
    $('audition').disabled=!settings.audioOn || !settings.ambientVolume
    $('voiceList').classList.toggle('muted',!settings.voiceOn || !settings.voiceVolume)
  }
  async function toggle(on,preview=false) {
    try {
      await sound.toggle(on,preview)
    } catch (error) {
      await sound.toggle(false)
      report('无法开启音效，请检查浏览器的音频权限')
    }
    showSound()
  }
  // Defer creating the graph until a user gesture. A first touch can
  // unlock audio on pointerup instead of pointerdown on mobile browsers.
  const gestures=new AbortController()
  function unlock() {
    if (sound.enabled && !sound.unlocked) toggle(true)
  }
  for (const event of ['pointerdown','pointerup','keydown']) {
    window.addEventListener(event,unlock,{capture:true,signal:gestures.signal})
  }
  showSound()
  mix()
  $('sound').disabled=false
  $('sound').onclick=()=>toggle(!sound.enabled)
  for (const id of ['audioOn','voiceOn']) $(id).onchange=()=>{
    settings[id]=$(id).checked
    mix()
  }
  $('audition').onclick=()=>toggle(true,true)
  $('follow').onchange=()=>{ settings.follow=$('follow').checked }
  $('nipple').onchange=()=>{settings.nipple=$('nipple').checked;surface.update(settings);invalidate()}
  $('reaction').onchange=()=>{
    settings.reaction=$('reaction').checked
    reactions.reset()
    style()
  }
  $('take').onchange=()=>{settings.take=$('take').value}
  const embedded=LAB_REACTIONS?.sounds??[]
  function voiceOptions({sounds,unavailable=[]},modified=false) {
    const select=$('take')
    reactions.replace(sounds)
    settings.take='auto'
    $('demoTake').dataset.active=''
    select.length=1
    for (const [index,sample] of sounds.entries()) {
      const label=voiceTiers[sample.tier??index]
      select.add(new Option(label+' · '+sample.name.slice(-3)+'　'+sample.seconds.toFixed(1)+' s',String(index)))
    }
    $('resetVoices').disabled=!modified
    const counts=voiceTiers.map((label,i)=>label+' '+sounds.filter(s=>s.tier===i).length).join(' · ')
    const message=unavailable.length?'。已跳过未打包的 '+unavailable.length+' 条语音（#'+
      unavailable.slice(0,5).join('、#')+(unavailable.length>5?' 等':'')+'），需重新打包才能加入。':''
    $('voiceStatus').textContent=(modified?'自定':'内置')+' · '+counts+' · 停用 '+(embedded.length-sounds.length)+message
    $('voiceStatus').title=unavailable.length?'未打包 #'+unavailable.join('、#'):'胸部按力度分档，其他部位只用轻档。自动预览按当前力度选声，手选样本不受力度限制。'
    syncReaction()
  }
  const voices=createVoiceEditor(embedded,{$,report,apply:voiceOptions,preview:async sample=>{
    if (!settings.voiceOn || !settings.voiceVolume) return report('请开启人声并调高人声音量')
    await toggle(true)
    await sound.voice(sample)
  }})
  $('demoTake').onclick=async()=>{
    if (!reactions.available) return
    await toggle(true,false)
    const i=reactions.choose(settings.take,{pressure:driver.pressure})
    if (i===undefined) return report('当前力度对应的语音档为空，请调整力度或手选样本')
    settings.face='natural'
    settings.reaction=true
    if (!settings.expression) {settings.expression=defaults.expression;display('expression')}
    style()
    if (!portrait) frame('portrait')
    resume()
    reactions.play(i,true,+$('rate').value)
    report('SVS 反应 · '+reactions.active.slice(-3))
  }
  $('refine').onchange=()=>{settings.refine=$('refine').checked;invalidate()}
  $('seeFace').onclick=()=>frame(portrait?'home':'portrait')
  $('scene').addEventListener('pointermove',e=>{
    const box=$('scene').getBoundingClientRect()
    aim.x=Math.max(-1,Math.min(1,2*(e.clientX-box.left)/box.width-1))
    aim.y=Math.max(-1,Math.min(1,1-2*(e.clientY-box.top)/box.height))
  })
  $('scene').addEventListener('pointerleave',()=>{aim.x=aim.y=0})
  function display(id) {
    const el=$(id)
    el.value=Math.round(100*settings[id])
    fill(el)
    $(id+'Val').textContent=el.value+'%'
  }
  function syncReaction() {
    $('reaction').checked=settings.reaction
    $('reaction').disabled=!LAB_REACTIONS
    $('take').value=settings.take
    $('take').disabled=$('demoTake').disabled=!reactions.available
  }
  function style() {
    $('stage').dataset.light=settings.mode
    for (const b of panel.querySelectorAll('[data-light]')) {
      b.setAttribute('aria-pressed',String(b.dataset.light===settings.mode))
      if (b.dataset.light===settings.mode) $('lightTitle').textContent=b.textContent
    }
    for (const b of panel.querySelectorAll('[data-face]')) {
      b.setAttribute('aria-pressed',String(b.dataset.face===settings.face))
    }
    for (const b of panel.querySelectorAll('[data-head]')) {
      b.setAttribute('aria-pressed',String(b.dataset.head===settings.headMode))
    }
    $('follow').checked=settings.follow
    $('refine').checked=settings.refine
    $('nipple').checked=settings.nipple
    syncReaction()
    driver.setOpacity(1-settings.transparency)
    $('follow').disabled=$('expression').disabled=settings.face==='off'
    surface.update(settings)
    face()
    invalidate()
  }
  for (const [id,name,container,help] of levels) {
    $(container).insertAdjacentHTML('beforeend','<div class="param"><label for="'+id+'">'+name+
      '</label><input type="range" min="0" max="100" step="1" id="'+id+'"><output for="'+id+'" id="'+id+'Val"></output></div>')
    if (help) {
      $(id).parentElement.title=help
      $(id).setAttribute('aria-description',help)
    }
    display(id)
    $(id).oninput=()=>{
      settings[id]=+$(id).value/100
      display(id)
      if (id==='ambientVolume' || id==='voiceVolume') mix()
      else if (id==='transparency') driver.setOpacity(1-settings.transparency)
      else if (id==='expression') face()
      else surface.update(settings)
      invalidate()
    }
  }
  for (const b of panel.querySelectorAll('[data-light],[data-face],[data-head]')) b.onclick=()=>{
    if (b.dataset.light) settings.mode=b.dataset.light
    else if (b.dataset.head) settings.headMode=b.dataset.head
    else settings.face=b.dataset.face
    style()
  }
  voices.load()
  style()
  return {
    update(dt,time,audible) {
      clock=time
      const feedback=driver.feedback
      const visible=audible&&!document.hidden
      reactions.advance(dt,feedback,settings,visible,+$('rate').value,aim)
      if ($('demoTake').dataset.active!==reactions.active) $('demoTake').dataset.active=reactions.active
      face(dt,feedback.contact)
      if (visible) sound.update(dt,feedback,model.clothed)
    },
    view(name) {
      portrait=name==='portrait'
      $('seeFace').textContent=portrait?'返回全景':'查看特写'
    },
    resetMotion(){reactions.reset();expressions.reset();sound.hush()},
    refresh(){surface.refresh();surface.update(settings)},
    reset(){
      reactions.reset()
      Object.assign(settings,defaults)
      for (const [id] of levels) display(id)
      mix()
      toggle(true,false)
      style()
    },
    hush:sound.hush,
    render(wire) {
      reactions.render(()=>{
        model.captureBodyPose?.()
        geometry.render(renderer,scene,camera,settings.refine&&!wire&&$('heatmap').getAttribute('aria-pressed')!=='true')
      },.82)
    },
    get config(){return {...settings,sound:sound.enabled}},
    dispose(){gestures.abort();geometry.dispose();expressions.dispose();sound.dispose();surface.dispose()},
  }
}
