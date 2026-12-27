// Procedural contact sounds and optional embedded short voice takes.
// The loop models friction, with short filtered noise bursts for impacts.
export const audioDefaults=Object.freeze({audioOn:true,voiceOn:true,ambientVolume:.20,voiceVolume:.50})
export function createFoley(onVoice) {
  let ctx, master, ambientBus, voiceBus, rustle, fabric, pan, filter, noise
  let ambient=audioDefaults.ambientVolume, speech=audioDefaults.voiceVolume
  let enabled=true, busyUntil=0, last=0, motion=0, previous=null
  const decoded=new Map()
  let generation=0, current=null
  function stopVoice() {
    generation++
    if (!current) return
    fade(current.gain.gain,0,.012)
    current.node.stop(ctx.currentTime+.065)
    current=null
  }
  async function voice(take,rate=1) {
    if (!enabled || !speech || ctx?.state!=='running') return
    stopVoice()
    const id=generation
    if (!decoded.has(take.name)) {
      const bytes=Uint8Array.from(atob(take.data),c=>c.charCodeAt(0))
      decoded.set(take.name,ctx.decodeAudioData(bytes.buffer))
    }
    const buffer=await decoded.get(take.name)
    if (!enabled || id!==generation || ctx.state!=='running') return
    const node=ctx.createBufferSource(), gain=ctx.createGain()
    node.buffer=buffer
    node.playbackRate.value=rate
    gain.gain.value=.63
    node.connect(gain).connect(voiceBus)
    current={node,gain}
    node.onended=()=>{
      if (current?.node===node) current=null
      node.disconnect()
      gain.disconnect()
    }
    node.start()
    onVoice?.(take.name)
  }
  const fade=(param,target,seconds=.025)=>param.setTargetAtTime(target,ctx.currentTime,seconds)
  function graph() {
    ctx=new AudioContext()
    master=ctx.createGain()
    master.gain.value=0
    const limiter=ctx.createDynamicsCompressor()
    limiter.threshold.value=-13
    limiter.ratio.value=5
    ambientBus=ctx.createGain()
    voiceBus=ctx.createGain()
    ambientBus.gain.value=ambient
    voiceBus.gain.value=speech
    pan=ctx.createStereoPanner()
    pan.connect(ambientBus).connect(master)
    voiceBus.connect(master)
    master.connect(limiter).connect(ctx.destination)
    noise=ctx.createBuffer(1,ctx.sampleRate*2,ctx.sampleRate)
    const data=noise.getChannelData(0)
    for (let i=0;i<data.length;i++) data[i]=Math.random()*2-1
    fabric=ctx.createBufferSource()
    fabric.buffer=noise
    fabric.loop=true
    filter=ctx.createBiquadFilter()
    filter.type='bandpass'
    filter.Q.value=.68
    rustle=ctx.createGain()
    rustle.gain.value=0
    fabric.connect(filter).connect(rustle).connect(pan)
    fabric.start()
  }

  function tap(energy,sharp=false,cloth=true) {
    if (!enabled || !ambient || ctx?.state!=='running') return
    const t=ctx.currentTime
    if (t<busyUntil) return
    busyUntil=t+.055
    function burst(frequency,amplitude,length,resonance) {
      const source=ctx.createBufferSource(), tone=ctx.createBiquadFilter(), gain=ctx.createGain()
      source.buffer=noise
      tone.type='lowpass'
      tone.Q.value=resonance
      tone.frequency.setValueAtTime(frequency,t)
      tone.frequency.exponentialRampToValueAtTime(frequency*.45,t+length)
      gain.gain.setValueAtTime(0,t)
      gain.gain.linearRampToValueAtTime(amplitude*energy,t+.003)
      gain.gain.exponentialRampToValueAtTime(.0001,t+length)
      source.connect(tone).connect(gain).connect(pan)
      source.start(t,Math.random())
      source.stop(t+length+.01)
      source.onended=()=>{ source.disconnect(); tone.disconnect(); gain.disconnect() }
    }
    burst(sharp?310:205,sharp?1.05:.72,sharp ? .21 : .17,4)
    burst(sharp?2600:cloth?1600:950,sharp ? .42 : .22,cloth ? .145 : .095,.4)
  }
  function hush() {
    last=motion=0
    previous=null
    if (rustle) fade(rustle.gain,0,.013)
  }
  async function toggle(on,preview=false) {
    if (!on) {
      enabled=false
      stopVoice()
      hush()
      if (master) fade(master.gain,0,.012)
      return
    }
    if (!ctx) graph()
    enabled=true
    if (ctx.state!=='running') await ctx.resume()
    if (!enabled) return
    fade(master.gain,1,.008)
    if (preview) { busyUntil=0; tap(.74,true) }
  }
  function update(dt,{contact,position,action,panX,pressure},clothed) {
    if (!enabled || !ambient || !dt || ctx?.state!=='running') return
    if (!position || !contact) {
      if (last || previous) hush()
      return
    }
    const speed=previous?Math.min(1,position.distanceTo(previous)/(.18*dt)):0
    previous=position
    motion+=(speed-motion)*-Math.expm1(-17*dt)
    const tapMode=['pulse','patBoth','patAlternate'].includes(action)
    if (contact>.035 && last<=.035) tap(.24+.72*pressure,tapMode,clothed)
    last=contact
    fade(pan.pan,panX,.06)
    fade(filter.frequency,(clothed?800:410)+motion*(clothed?1400:740),.04)
    // Fade at rest even if a slow or backgrounded tab skips the release.
    fade(rustle.gain,(clothed ? .22 : .12)*motion*Math.sqrt(contact),.04)
  }
  return {
    toggle,update,voice,stopVoice,
    get unlocked(){return ctx?.state==='running'},
    hush(){hush();stopVoice()},
    get enabled(){return enabled},
    mix({audioOn,voiceOn,ambientVolume,voiceVolume}) {
      ambient=audioOn?ambientVolume:0
      speech=voiceOn?voiceVolume:0
      if (!ambient) hush()
      if (!speech) stopVoice()
      if (ambientBus) fade(ambientBus.gain,ambient,.012)
      if (voiceBus) fade(voiceBus.gain,speech,.012)
    },
    dispose(){enabled=false;stopVoice();decoded.clear();fabric?.stop();ctx?.close()},
  }
}
