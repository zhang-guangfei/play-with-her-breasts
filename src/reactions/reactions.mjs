import { Euler, Quaternion, Vector3 } from 'three'
import { makePlaylist } from './voice-library.mjs'
export { makePlaylist }

const ease=t=>{t=Math.max(0,Math.min(t,1));return t*t*(3-2*t)}
const follow=(v,to,rate,dt)=>v+(to-v)*-Math.expm1(-rate*dt)
const keys=['MM_Idle','MM_WLoop1','MM_SLoop1']

// Closed-form critically damped response. The same elapsed time gives
// the same motion at different frame rates, with zero travel at dt=0.
function damp(axis,goal,dt) {
  const rate=10, decay=Math.exp(-rate*dt)
  const distance=axis.value-goal, drift=(axis.velocity+rate*distance)*dt
  axis.value=goal+(distance+drift)*decay
  axis.velocity=(axis.velocity-rate*drift)*decay
}

// Retarget only the *change* of the three SVS motion channels. The torso is
// intentionally fixed in this viewer. Transfer the missing upper-spine nod
// to the neck so the head keeps its original arc without moving the body.
function headMotion({bones,assembly},{motions,postures}={}) {
  const names=['cf_j_neck','cf_j_head']
  const joints=names.map(name=>bones.get(name))
  const identity=new Quaternion()
  const read=q=>new Quaternion().fromArray(q).normalize()
  const tracks=keys.map(key=>{
    if (!motions) return [[identity],[identity]]
    const {curves}=motions[key]
    function relative(name) {
      const inv=read(curves[name][0]).invert()
      return curves[name].map(q=>read(q).premultiply(inv))
    }
    const [neck,head]=names.map(relative)
    relative('cf_j_spine03').forEach((q,i)=>neck[i].premultiply(q))
    return [neck,head]
  })
  // The reaction clips have virtually no yaw or roll. Blend actual SVS
  // creator poses relative to the neutral stance. Timing is local to the lab.
  const attitudes=['natural','mild','relaxed','attentive'].map(key=>names.map((_,i)=>
    postures ? read(postures.rest[i]).invert().multiply(read(postures[key][i])) : identity))
  const mirrored=attitudes[0].map(({x,y,z,w})=>new Quaternion(x,-y,-z,w))
  const saved=joints.map(()=>new Quaternion())
  const offset=joints.map(()=>new Quaternion())
  const aimOffset=joints.map(()=>new Quaternion())
  const bind=joints.map(b=>b.getWorldQuaternion(new Quaternion()))
  const inverse=bind.map(q=>q.clone().invert())
  const yaw={value:0,velocity:0}, pitch={value:0,velocity:0}
  const rotation=new Quaternion(), angles=new Euler(0,0,0,'YXZ')
  const eye=new Vector3(), toward=new Vector3(), axis=new Vector3()
  let tracking=0
  function aimHead(dt,mode,aim) {
    const mouse=mode==='mouse'
    const active=aim?.camera && (mouse || mode==='screen')
    tracking=follow(tracking,active?1:0,7,dt)
    let horizontal=0,vertical=0
    if (active) {
      const {camera,x,y}=aim
      // Compare the viewer and a point just above the head joint in the
      // same space. Remove the torso's current rotation before limiting
      // the turn. This lets tracking compensate for a rotating body.
      joints[1].getWorldPosition(eye)
      rotation.copy(bind[1]).multiply(joints[1].getWorldQuaternion(tilt).invert())
      camera.getWorldPosition(toward).sub(eye)
      if (mouse) {
        const d=toward.length()
        toward.addScaledVector(axis.setFromMatrixColumn(camera.matrixWorld,0),d*x*.52)
        toward.addScaledVector(axis.setFromMatrixColumn(camera.matrixWorld,1),d*y*.38)
      }
      toward.applyQuaternion(rotation)
      toward.y-=.055
      toward.normalize()
      // Flatten the rear hemisphere rather than flipping across +/-pi.
      horizontal=Math.max(-.60,Math.min(.60,Math.atan2(toward.x,Math.max(.28,toward.z))))
      vertical=Math.max(-.32,Math.min(.34,-Math.asin(Math.max(-1,Math.min(1,toward.y)))))
    } else if (!motions) {
      horizontal=.09*Math.sin(time*1.03)
      vertical=.04*Math.sin(time*1.67)
    }
    damp(yaw,horizontal,dt)
    damp(pitch,vertical,dt)
    // Share the turn with the neck in bind-space, leaving the existing
    // SVS reaction layered on top without changing the host's rest pose.
    rotation.setFromEuler(angles.set(pitch.value,yaw.value,0,'YXZ'))
    for(let i=0;i<2;i++) {
      aimOffset[i].slerpQuaternions(identity,rotation,i===0?.38:.62)
        .premultiply(inverse[i]).multiply(bind[i])
    }
  }
  const idle=new Quaternion(), weak=new Quaternion(), strong=new Quaternion(), tilt=new Quaternion()
  function sample(out,frames,u) {
    const at=u*(frames.length-1), i=Math.floor(at)
    return out.slerpQuaternions(frames[i],frames[Math.min(i+1,frames.length-1)],at-i)
  }
  let time=0,phase=0,load=0,force=0,turn=0
  function reset() {
    time=phase=load=force=turn=tracking=0
    yaw.value=yaw.velocity=pitch.value=pitch.velocity=0
    for (const q of aimOffset) q.identity()
  }
  function update(dt,feedback,preview,mode,aim) {
    const target=Math.max(ease(feedback.contact*1.9),preview?.gain??0)
    load=follow(load,target,target>load?10:3.5,dt)
    force=follow(force,feedback.contact>0 ? (feedback.pressure??0) : (preview?.power??0),6,dt)
    turn=follow(turn,feedback.contact>0 ? (feedback.panX??0)/.35 : 0,4,dt)
    time+=dt
    aimHead(dt,mode,aim)
    phase=(phase+dt*(.29+load*(.23+.34*force)))%1
    const beat=time/3.65, pose=Math.floor(beat)%attitudes.length
    const next=(pose+1)%attitudes.length, blend=ease(beat%1)
    const breath=(time/3.9)%1
    for (let i=0;i<2;i++) {
      sample(idle,tracks[0][i],breath)
      sample(weak,tracks[1][i],phase)
      sample(strong,tracks[2][i],phase)
      weak.slerp(strong,ease(force))
      idle.slerp(weak,load)
      tilt.slerpQuaternions(attitudes[pose][i],attitudes[next][i],blend)
      // Yield toward the side of measured contact. No hand or active
      // voice is required for the breathing and weight shifts to continue.
      tilt.slerp(turn<0 ? attitudes[0][i] : mirrored[i],Math.min(1,Math.abs(turn))*.72*load)
      offset[i].slerpQuaternions(identity,tilt,ease(time/.9)*(.63+.09*load)*(1-.82*tracking)).multiply(idle)
    }
  }
  // The Assembly caches bone textures by poseRevision. Mark both the
  // temporary skinning pose and its restoration, even on a still body.
  function changed() {
    joints[0].updateWorldMatrix(true,true)
    if (assembly) assembly.poseRevision++
  }
  function render(draw,strength) {
    if (!time || !strength) return draw()
    for (let i=0;i<2;i++) saved[i].copy(joints[i].quaternion)
    try {
      for (let i=0;i<2;i++) {
        joints[i].quaternion.multiply(aimOffset[i]).multiply(tilt.slerpQuaternions(identity,offset[i],strength))
      }
      changed()
      return draw()
    } finally {
      for (let i=0;i<2;i++) joints[i].quaternion.copy(saved[i])
      changed()
    }
  }
  return {update,render,reset}
}

export function createReactions(model,data,sound,report) {
  const motion=headMotion(model,data??{})
  let takes=[], next
  function bind(sounds) {
    takes=sounds
    next=makePlaylist(sounds)
  }
  bind(data?.sounds??[])
  let take=null, elapsed=0, cooldown=0, ready=true, envelope=0, pose=null, nextRepeat=0
  function stopTake(){
    take=pose=null
    cooldown=envelope=elapsed=0
    ready=true
    sound.stopVoice()
  }
  function reset() {
    stopTake()
    motion?.reset()
  }
  function play(index,audible,rate=1) {
    if (!takes[index]) return
    take=takes[index]
    pose=null
    envelope=0
    elapsed=0
    cooldown=take.seconds+.35
    nextRepeat=take.seconds+.85+Math.random()*.8
    ready=false
    if (audible) sound.voice(take,rate).catch(()=>report('无法解码呼吸音，仍保留动作与表情'))
  }
  function choose(selection,{action,pressure=0}) {
    // Only the body surface picker emits "touch". Manual contact,
    // self-motion, shortcuts and routines all use the chest pressure.
    if (selection!=='auto') return +selection
    return next(action==='touch'?0:pressure)
  }
  function advance(dt,feedback,config,audible,rate,aim) {
    if (!dt) return
    if (config.reaction && takes.length) advanceVoice(dt,feedback,config,audible,rate)
    motion.update(dt,config.reaction?feedback:{contact:0},pose,config.headMode,aim)
  }
  function advanceVoice(dt,feedback,config,audible,rate) {
    cooldown=Math.max(0,cooldown-dt)
    if (feedback.contact<.01) ready=true
    // A fresh touch can respond sooner. Sustained contact leaves a longer
    // pause between phrases, and never starts a new voice over the old one.
    if (feedback.contact>.03 && !take && cooldown===0 && (ready || elapsed>=nextRepeat)) {
      const index=choose(config.take,feedback)
      if (index!==undefined) play(index,audible,rate)
    }
    elapsed+=dt
    if (!take) return
    const audio=take
    if (elapsed>=audio.seconds) { take=pose=null;return }
    const gain=ease(elapsed/.15)*ease((audio.seconds-elapsed)/.28)
    const u=elapsed/audio.seconds
    const rms=audio.envelope[Math.min(audio.envelope.length-1,Math.floor(elapsed/.02))]
    envelope+=(rms-envelope)*-Math.expm1(-dt*(rms>envelope?32:16))
    // The asset stores a sequence, not absolute key times. Place short
    // transitions between adjacent targets and derive lip motion from RMS.
    const targets=audio.faces, phase=Math.max(0,Math.min(targets.length-1,u*targets.length-.5))
    const i=Math.floor(phase)
    // Hold each authored expression long enough to read, especially a
    // closed eyelid. A whole-interval blend only reaches it for one frame.
    const transition=Math.min(1,.23*targets.length/audio.seconds)
    pose={a:targets[i],b:targets[Math.min(i+1,targets.length-1)],t:ease(.5+(phase-i-.5)/transition),gain,envelope,
      power:[.23,.58,.87,1][audio.tier??0]}
  }
  function render(draw,strength) {
    return motion ? motion.render(draw,strength) : draw()
  }
  return {get available(){return takes.length>0},choose,play,advance,render,reset,
    // Editing the voice list must not snap the neck back to its rest pose.
    replace(sounds){stopTake();bind(sounds)},
    get pose(){return pose},get active(){return take?.name??''}}
}
