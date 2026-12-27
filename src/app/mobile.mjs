import { pressureThresholds, pressureTier, voiceTiers } from '../reactions/voice-library.mjs'

const $ = id => document.getElementById(id)
const media = '(max-width:830px), (max-width:1100px) and (pointer:coarse), (max-width:1020px) and (max-height:540px)'
const clips = new Set(['lift','gather','palmRoll'])

export function createMobileControls({driver, selectMode, currentMode, play, isPlaying, invalidate, report, icon, reframe}) {
  const phone=matchMedia(media)
  const advanced=$('advanced')
  const main=document.querySelector('main')
  const actions=document.querySelectorAll('[data-quick]')
  const hands=$('quickHands')
  const offset=$('offsetSwitch')
  const clothing=document.querySelector('.view-options')
  const picker=$('viewPicker')
  const viewSwitch=$('viewSwitch')
  const views=$('viewOptions')
  const caption=$('routineNow')
  const pressure=$('strength')
  const quickPressure=$('quickStrength')
  const toggle=$('pressureSwitch')
  const rail=$('pressureRail')
  const viewTitles=new Map([...views.querySelectorAll('[data-view]')].map(b=>[b,b.title]))
  let handMode='two'
  const gauge=$('quickActions')
  const pressurePanels=[gauge,pressure.closest('.strength')]
  const [medium,heavy]=pressureThresholds
  for (const panel of pressurePanels) {
    panel.style.setProperty('--medium',medium*100+'%')
    panel.style.setProperty('--heavy',heavy*100+'%')
  }
  quickPressure.oninput=()=>driver.setPressure(+quickPressure.value/100)
  function syncPressure() {
    const tier=pressureTier(driver.pressure)
    for (const panel of pressurePanels) panel.dataset.tier=tier
    toggle.style.setProperty('--needle',(driver.pressure-.5)*220+'deg')
    quickPressure.value=pressure.value
    const description=pressure.value+'% · '+voiceTiers[tier]
    pressure.setAttribute('aria-valuetext',description)
    quickPressure.setAttribute('aria-valuetext',description)
  }
  toggle.onclick=()=>{
    rail.hidden=!rail.hidden
    toggle.setAttribute('aria-expanded',String(!rail.hidden))
    gauge.classList.toggle('adjusting',!rail.hidden)
  }
  offset.onclick=()=>{
    const on=offset.getAttribute('aria-pressed')!=='true'
    offset.setAttribute('aria-pressed',String(on))
    driver.setTouchOffset(on)
  }
  function expand(open) {
    document.body.classList.toggle('advanced',open)
    advanced.setAttribute('aria-expanded',String(open))
    main.scrollTop=0
    invalidate()
  }
  advanced.onclick=()=>expand(!document.body.classList.contains('advanced'))
  advanced.disabled=false
  function closeViews() {
    viewSwitch.setAttribute('aria-expanded','false')
  }
  function syncView(view) {
    $('viewIcon').innerHTML=icon($(view).dataset.icon)
    viewSwitch.setAttribute('aria-label','视角 · '+$(view).getAttribute('aria-label'))
    if (phone.matches && views.contains(document.activeElement)) viewSwitch.focus({preventScroll:true})
    closeViews()
  }
  viewSwitch.onclick=()=>{
    const open=viewSwitch.getAttribute('aria-expanded')!=='true'
    viewSwitch.setAttribute('aria-expanded',String(open))
    if (open) views.querySelector('[aria-pressed=true]')?.focus({preventScroll:true})
  }
  function dismiss(e) {
    if (viewSwitch.getAttribute('aria-expanded')!=='true' || picker.contains(e.target)) return
    closeViews()
    // A tap on the scene to close the menu should not also start a stroke.
    if (e.type==='pointerdown' && e.target===$('scene')) e.stopPropagation()
  }
  picker.addEventListener('keydown',e=>{
    if (e.key==='Escape' && viewSwitch.getAttribute('aria-expanded')==='true') {
      closeViews()
      viewSwitch.focus({preventScroll:true})
    }
  })
  document.addEventListener('pointerdown',dismiss,true)
  document.addEventListener('focusin',dismiss)
  function layout() {
    closeViews()
    document.body.classList.toggle('compact',phone.matches)
    $('home').innerHTML=icon(phone.matches?'upper':'home')
    document.querySelector('[data-mode=manual]').textContent=phone.matches?'魔手':'双手预览'
    document.querySelector('[data-mode=both]').textContent=phone.matches?'自揉':'双手自揉'
    for (const [b,title] of viewTitles) {
      if (phone.matches) b.removeAttribute('title')
      else b.title=title
    }
    // Move live controls instead of duplicating their state and handlers.
    if (phone.matches) {
      $('dock').prepend($('inspectTools'))
      picker.append(views)
      $('brand').append(caption)
      $('monitor').append($('contacts'))
    } else {
      clothing.after(caption)
      views.append($('inspectTools'))
      $('feedback').before(views)
      caption.after($('contacts'))
    }
    syncPressure()
    driver.setHandMode(phone.matches ? handMode : null)
    driver.setTouchOffset(phone.matches && offset.getAttribute('aria-pressed')==='true')
    expand(false)
  }
  layout()
  function changeLayout() {
    layout()
    reframe()
  }
  phone.addEventListener('change',changeLayout)
  function showHands() {
    const both=handMode==='two'
    hands.setAttribute('aria-pressed',String(both))
    hands.setAttribute('aria-label',both?'双手':'单手')
    hands.innerHTML=icon('hand').repeat(both?2:1)
  }
  showHands()
  hands.onclick=()=>{
    handMode=handMode==='one'?'two':'one'
    showHands()
    driver.setHandMode(handMode)
    const selected=active()
    if (selected!=='idle' && selected!=='manual') selectMode('idle')
    if (!isPlaying()) play(true)
  }
  function active() {
    if (driver.continuous) return 'all'
    if (driver.running) return driver.loop
    return currentMode()
  }
  function sync() {
    const selected=active()
    caption.classList.toggle('playlist',driver.continuous)
    hands.classList.toggle('active',selected==='manual' && isPlaying())
    for (const button of actions) {
      button.setAttribute('aria-pressed',String(selected===button.dataset.quick && isPlaying()))
    }
  }
  function activate(button) {
    const id=button.dataset.quick
    if (active()===id) {
      if (isPlaying()) selectMode('idle')
      else play(true)
      return
    }
    // Release actor-driven gates before trying to start a hand clip.
    const external=clips.has(id) || id==='all'
    selectMode(external ? 'idle' : id)
    if (external) {
      if ($('playAll').disabled) return report('请在高级设置中启用左侧或右侧')
      if (id==='all') $('playAll').click()
      else driver.loopClip(id)
    }
    play(true)
  }
  for (const button of actions) button.onclick=()=>activate(button)
  return {
    sync, syncPressure, syncView, closeViews,
    get compact() { return phone.matches },
    get showDetails() { return !phone.matches || document.body.classList.contains('advanced') },
    dispose() {
      phone.removeEventListener('change',changeLayout)
      document.removeEventListener('pointerdown',dismiss,true)
      document.removeEventListener('focusin',dismiss)
    },
  }
}
