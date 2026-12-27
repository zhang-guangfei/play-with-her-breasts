import {clips, cue, seconds, palmRoll} from './score.mjs'

// The shortcut and no. 31 share the exact same load and motion tracks.
export const rollCue=(elapsed,side)=>palmRoll(elapsed,side,true)

// Use the same time base as the physics step. Rendering and the browser's
// wall clock never advance a clip, so pause, frame-step and slow motion agree.
export function createSequence({select, button, playAll, caption, begin, end, changed}) {
  const number=c=>String(c.number).padStart(2,'0')+'  '+c.title
  for (const clip of clips) {
    const option=new Option(number(clip),clip.id)
    option.dataset.side=clip.side
    select.add(option)
  }
  const bar=caption.querySelector('i')
  let list=[], clip, tick=0, index=0, time=0, repeating=false
  function enter() {
    clip=list[index]
    select.value=clip.id
    begin(clip)
    caption.dataset.clip=clip.id
    caption.querySelector('b').textContent=number(clip)
    caption.querySelector('span').textContent=clip.note
    bar.style.width='0%'
    changed?.()
  }
  function stop() {
    clip=null
    repeating=false
    caption.hidden=true
    delete caption.dataset.clip
    button.setAttribute('aria-pressed','false')
    playAll.setAttribute('aria-pressed','false')
    button.textContent='播放动作'
    changed?.()
  }
  function start(all=false, repeatOne=false) {
    // Only the three single-clip shortcuts repeat. A full playlist always ends.
    repeating=!all && repeatOne
    list=all?clips:clips.filter(c=>c.id===select.value)
    tick=index=time=0
    button.setAttribute('aria-pressed','true')
    playAll.setAttribute('aria-pressed',String(all))
    button.textContent='停止动作'
    caption.hidden=false
    enter()
  }
  function skip(direction,hz,allowed) {
    const continuous=clip && list===clips
    let from=clip?.number??(select.selectedIndex+1)
    for(let n=0;n<clips.length;n++) {
      from=(from-1+direction+clips.length)%clips.length+1
      const target=clips[from-1]
      if (target.side!=='both' && !allowed(target.side)) continue
      if (continuous) {
        index=from-1
        tick=index*seconds*hz
        time=0
        enter()
      } else {
        select.value=target.id
        start()
      }
      return
    }
  }
  function advance(hz) {
    if (!clip) return
    tick++
    // Keep the original skin anchors, grip and friction through every turn.
    // Only the progress indicator wraps for a continuous roll.
    if (repeating && clip.id==='palmRoll') {
      time=tick/hz
      bar.style.width=(time%seconds*100/seconds).toFixed(1)+'%'
      return
    }
    if (repeating && tick>=hz*seconds) {
      tick=time=0
      enter()
      return
    }
    const next=Math.floor(tick/(hz*seconds))
    if (next>=list.length) return end()
    if (next!==index) {
      index=next
      enter()
    }
    time=tick/hz-index*seconds
    bar.style.width=(time*100/seconds).toFixed(1)+'%'
  }
  stop()
  return {start, stop, advance, skip, get action(){return clip?.id}, get running(){return !!clip}, get continuous(){return !!clip && list===clips},
    rebind() { if (clip) begin(clip) },
    get loop(){return repeating ? clip?.id : null},
    sample(side){
      if (!clip) return null
      return repeating && clip.id==='palmRoll' ? rollCue(time,side) : cue(clip,time,side)
    }}
}
