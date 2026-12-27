import { patterns, facialSourceIds } from '../../vendor/character/index.mjs'

const saturate = x => Math.max(0, Math.min(1, x))
const signed = x => Math.max(-1, Math.min(1, x))
const smooth = x => saturate(x)**2 * (3 - 2*saturate(x))
const ease = (a,b,rate,dt) => a+(b-a)*-Math.expm1(-rate*dt)

// Deterministic timing makes pause, step and replay reproducible. Closing
// is faster than opening, with an occasional shorter second blink.
function blink(t) {
  const phase = t % 18.7
  for (const start of [2.13,6.54,6.92,10.21,15.73]) {
    const d = phase-start
    if (d >= 0 && d < .225) return smooth(d/.072) * smooth((.225-d)/.13)
  }
  return 0
}

// Follow the SSS look-direction UV convention. Both sclera and iris share
// one surface. Rotating the eye bone would expose its outer edge.
function eyeSurface(mesh) {
  const uv = mesh.geometry.attributes.uv
  const rest = uv.clone()
  let x=0, y=0
  return (u,v) => {
    if (x===u && y===v) return
    x=u
    y=v
    for (let i=0;i<uv.count;i++) uv.setXY(i,rest.getX(i)-x,rest.getY(i)+y)
    uv.needsUpdate=true
  }
}

// Bind the head only. The caller restores this layer before re-fitting the
// card. No call to Assembly.sample(), no edits to the shared body pose.
export function createExpressions({assembly}) {
  const head=assembly.units.get('head')
  const eyes=(head?.meshes??[]).filter(mesh=>/^cf_O_hitomi_[LR]$/.test(mesh.name) &&
    mesh.geometry.attributes.uv).map(eyeSurface)
  const channels=head?.source.morphs??[]
  const indices=new Map(channels.map((m,i)=>[m.name,i]))
  const used=new Set()
  function program(group,id) {
    const rows=patterns[group][facialSourceIds[group][id]]
    const pairs=[]
    for (const [a,b] of rows) {
      const closed=indices.get(a), open=indices.get(b)
      if (closed===undefined || open===undefined) continue
      used.add(closed)
      used.add(open)
      pairs.push([closed,open])
    }
    return pairs
  }
  const lids=[0,1,3,9].map(id=>program('eyes',id))
  const brows=[2,1,7,4].map(id=>program('brow',id))
  const mouth=[0,1,2,4].map(id=>program('mouth',id))
  // The voice tables use the original PtnSet IDs. Cache only the targets
  // in the embedded samples, never reinterpret them as editor menu indices.
  const samples=new Map()
  function source(group,key) {
    const id=group+key
    if (!samples.has(id)) samples.set(id,program(group,facialSourceIds[group].indexOf(key)))
    return samples.get(id)
  }
  for (const r of (typeof LAB_REACTIONS!=='undefined' && LAB_REACTIONS?.sounds)||[]) {
    for (const row of r.faces) {
      source('brow',row[0]);source('eyes',row[1]);source('mouth',row[3])
    }
  }
  const weights=new Float64Array(channels.length)
  const rest=new Float64Array(channels.length)
  function mix(rows,weight,open=0) {
    for (const [a,b] of rows) {
      weights[a]+=weight*(1-open)
      weights[b]+=weight*open
    }
  }
  let active=false, disposed=false, lastMode, clock=0, load=0, startle=0, smile=0, focus=0, x=0, y=0
  function reset() {
    if (active) {
      for (const i of used) channels[i].set(rest[i])
      for (const gaze of eyes) gaze(0,0)
    }
    active=false
    lastMode=undefined
    clock=load=startle=smile=focus=x=y=0
  }
  function update(dt,{mode='natural',strength=1,contact=0,time=clock+dt,gazeX=0,gazeY=0,reaction=null}={}) {
    if (disposed) return
    if (mode==='off' || strength<=0) return reset()
    if (!active) {
      for (const i of used) rest[i]=channels[i].value
      active=true
    }
    const amount=saturate(strength), pressure=saturate(contact)
    clock=time
    const breath=.5+.5*Math.sin(time*1.55-.5)
    const engaged=mode==='natural' ? pressure : 0
    // A short brow lift follows sudden input. Sustained contact settles
    // into a watchful expression, then slowly releases into a half smile.
    if (dt>0) {
      startle=Math.max(startle*Math.exp(-7*dt),engaged-load)
      load=ease(load,engaged,engaged>load?12:4.8,dt)
    }
    // Match the half-realistic lab's actor.mjs. Its resting smile is the
    // small, closed-lip target. The separate portrait smile opens a little.
    const smileTarget=mode==='smile' ? .94 : mode==='focus' ? 0 : (.6+.06*Math.cos(time*Math.PI/4))*(1-load)
    const focusTarget=mode==='focus' ? .94 : mode==='smile' ? 0 : (.54+.13*breath)*load
    // Use one time constant for this pair so the blended weights always
    // stay inside the convex envelope. Zero-delta redraws keep a held pose.
    if (lastMode===undefined || (!dt && lastMode!==mode)) {
      smile=smileTarget
      focus=focusTarget
    } else if (dt>0) {
      smile=ease(smile,smileTarget,7,dt)
      focus=ease(focus,focusTarget,7,dt)
    }
    lastMode=mode
    const lift=startle*.76, soft=.18*smile*(1-lift), intent=.52*focus*(1-lift)
    const closing=blink(time)*smooth(amount*5)
    const open=(1-closing)*(1-amount*(.1+.12*breath)*focus)
    weights.fill(0)
    // Eyelid, lash and brow corrective targets must close together.
    const cue=mode==='natural' && reaction
    const shut=cue ? 1-saturate(cue.a[2]+(cue.b[2]-cue.a[2])*cue.t) : 0
    const eyeMix=amount+(1-amount)*Math.max(closing,shut*(cue?.gain??0)*smooth(amount*5))
    // The reference blinks into the neutral lid even during a smile.
    mix(lids[0],eyeMix*(1-intent-lift),open)
    mix(lids[0],-eyeMix*soft*open,1)
    mix(lids[1],eyeMix*soft*open,1)
    mix(lids[2],eyeMix*intent,open)
    mix(lids[3],eyeMix*lift,open)
    mix(brows[0],amount*.7*smile*(1-lift))
    const settle=mode==='natural' ? .38+.35*breath : 0
    mix(brows[1],amount*intent*(1-settle))
    mix(brows[3],amount*intent*settle)
    mix(brows[2],amount*lift)
    // Mouth patterns also supply the matching teeth, canines and tongue.
    const lip=smile*(1-lift), firm=focus*(1-lift)
    const part=.25*smooth((smile-.69)/.25)
    mix(mouth[0],amount*(1-lip-firm)*(1-part),.55*lift)
    mix(mouth[1],amount*lip*(1-part))
    mix(mouth[2],amount*part,1)
    mix(mouth[3],amount*firm*(1-part),.15*breath*load)
    if (cue) {
      const blend=cue.gain
      for (const i of used) weights[i]*=1-blend
      const target=(row,w)=>{
        const [brow,eyes,eyeOpen,lip,min,max]=row
        // Source brow 0 points to the neutral open-eye corrective, which
        // already moves with the eyelids. Adding it twice overdrives it.
        if (brow!==0) mix(source('brow',brow),amount*w)
        mix(source('eyes',eyes),eyeMix*w,(1-closing)*saturate(eyeOpen))
        const jaw=min*.63+Math.max(0,max-min)*.66*cue.envelope
        mix(source('mouth',lip),amount*w,saturate(jaw))
      }
      target(cue.a,blend*(1-cue.t))
      target(cue.b,blend*cue.t)
    }
    for (const i of used) {
      const w=weights[i]+rest[i]*(channels[i].name.includes('.eye_f00_') ? 1-eyeMix : 1-amount)
      if (channels[i].value!==w) channels[i].set(w)
    }
    // Small, spaced fixation shifts, with the cursor as the primary aim.
    const px=.042*signed(gazeX)+.006*Math.round(Math.sin(time*1.8)*.95)
    const py=.037*signed(gazeY)-.027*load+.004*Math.sin(time*.78)
    if (dt>0) {
      x=ease(x,amount*px,24,dt)
      y=ease(y,amount*py,21,dt)
    }
    for (const gaze of eyes) gaze(x,y)
  }
  return {update,reset,dispose(){reset();disposed=true}}
}
