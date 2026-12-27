import { Euler, Quaternion, Vector3, MathUtils } from 'three';
import { hairContact } from '../Collision/hair-contact.mjs';
import { facialBlink } from '../Expression/face-pose.mjs';
import { nativeHair } from '../Physics/hair-inertia.mjs';
import { bodySprings } from '../Physics/jump-response.mjs';
import { createLookDirection } from './look-direction.mjs';
import { checkMotion, checkPose, poseControls, motions } from './motion-data.mjs';

const {clamp,degToRad,radToDeg}=MathUtils;
const smooth=(lo,hi,x)=>MathUtils.smoothstep(x,lo,hi);
const turn=2*Math.PI;
const X=new Vector3(1,0,0),Y=new Vector3(0,1,0),Z=new Vector3(0,0,1);

// Procedural key poses. The time argument is in clip seconds, after speed.
// Close the lid quickly, hold briefly, then reopen more slowly.
function blink(t,at){
 return smooth(at-.083,at,t)*(1-smooth(at+.036,at+.174,t))
}
function frame(pose,id,duration,t,strength){
 const p={...pose},a=duration?t/duration*turn:0;
 let breath=0,eyes=0;
 if(id==='idle'){
  breath=.5-.5*Math.cos(a);
  p.torsoPitch-=.85*breath;
  p.headYaw+=3*Math.sin(a);
  p.headPitch+=1.5*breath;
  p.headRoll+=1.25*Math.sin(2*a);
  eyes=blink(t,2.15);
 }else if(id==='wave'){
  const amount=smooth(0,.82,t)*(1-smooth(2.38,3.2,t));
  const wave=Math.sin(3*a);
  p.headRoll+=6*amount;p.headYaw-=5*amount;
  p.torsoYaw-=5*amount;
  p.armRight+=(57-p.armRight+4*wave)*amount;
  p.elbowRight+=(100-p.elbowRight+9*wave)*amount;
  p.wristRight+=(19*Math.sin(3*a-.5)-p.wristRight)*amount;
  eyes=blink(t,2.58);
 }else if(id==='nod'){
  const nod=Math.sin(a)**2;
  p.headPitch+=nod*(13+3*Math.cos(a*.5));
  p.torsoPitch+=2.1*nod;eyes=blink(t,.48);
 }else if(id==='look'){
  p.headYaw+=34*Math.sin(a);
  p.torsoYaw+=8*Math.sin(a);
  p.headPitch+=3*Math.sin(2*a);
  p.headRoll-=2*Math.sin(a);
  eyes=Math.max(blink(t,.24),blink(t,2.68));
 }else if(id==='blink')eyes=blink(t,1);
 for(const {key,min,max} of poseControls)
  p[key]=clamp(pose[key]+(p[key]-pose[key])*strength,min,max);
 return {pose:p,blink:eyes*strength,breath:breath*strength}
}

// A cyclic damped angular spring evaluated on a fixed clock. Warm the spring
// for two periods, then interpolate its response. Seeking, frame skipping and
// offline capture give the same pose without replaying a character's history.
function spring(sample,period){
 const n=Math.ceil(period*100),dt=period/n;
 const targets=Array.from({length:n},(_,i)=>{
  const p=sample(period*i/n).pose;
  return [p.headPitch+p.torsoPitch,p.headYaw+p.torsoYaw,p.headRoll+p.torsoRoll]
 });
 const x=targets[0].slice(),v=[0,0,0],lag=new Float32Array(n*3);
 const omega=14,damping=.72;
 for(let loop=0;loop<3;loop++)for(let i=0;i<n;i++)for(let k=0;k<3;k++){
  const d=x[k]-targets[i][k];
  if(loop===2)lag[3*i+k]=d;
  v[k]-=dt*(omega*omega*d+2*damping*omega*v[k]);
  x[k]+=v[k]*dt;
 }
 return seconds=>{
  const t=(seconds%period)/period*n,i=Math.floor(t)%n,j=(i+1)%n;
  const f=t-Math.floor(t);
  return [0,1,2].map(k=>lag[3*i+k]*(1-f)+lag[3*j+k]*f)
 }
}

function hairChains(units){
 const strands=[];
 for(const slot of ['front','back','side','otherHair']){
  const unit=units.get(slot);
  if(!unit||unit.linked.length)continue;
  const chains=new Map();
  for(const [name,bone] of unit.names){
   const parts=/^(cf_J_hair[FBOS]_(?:\d+|ins))_(\d+)$/i.exec(name);
   if(!parts||!bone)continue;
   const key=parts[1];
   if(!chains.has(key))chains.set(key,[]);
   chains.get(key).push({bone,order:Number(parts[2])});
  }
  for(const chain of chains.values()){
   chain.sort((a,b)=>a.order-b.order);
   // Distribute a single capped deflection over a strand, leaving its
   // socket and rigid top untouched. Longer strands flex more at their tip.
   const total=chain.length*(chain.length+1)/2;
   chain.forEach(({bone},i)=>strands.push({bone,slot,weight:(i+1)/total,
    child:chain[i+1]?.bone,depth:(i+1)/(chain.length-1||1)}));
  }
 }
 return strands
}

function eyelids(assembly){
 const head=assembly.units.get('head');
 if(head?.gagActive)return [];
 if(head&&assembly.doc.facials)return facialBlink(head,assembly.doc.facials);
 const channels=assembly.units.get('head')?.source.morphs??[];
 const preset=assembly.doc.expressions?.find(e=>e.id==='blink');
 const targets=new Map((preset?.targets??[]).filter(t=>t.slot==='head').map(t=>[t.target,t.value]));
 if(!targets.size)return [];
 // Cross-fade the other eye shapes, including a smile's open-eye morph.
 // Mouth, brow style, body morphs and unrelated controls retain their values.
 return channels.flatMap((m,i)=>targets.has(i)||/\.eye_f00_/.test(m.name)&&m.value?
  [{m,base:m.value,closed:targets.get(i)??0}]:[])
}

// Capture the already-solved shape and expression. Recreate this layer
// whenever a part, the base pose, or the expression is edited.
function createMotion(assembly,native){
 const settings=checkMotion(assembly.doc.motion??{});
 const offsets=checkPose(assembly.doc.pose??{});
 const pose=Object.fromEntries(poseControls.map(({key})=>[key,offsets[key]??0]));
 const {id='',speed=1,strength=1,physics=true}=settings;
 // No motion and no preference keeps the original still image. An explicit
 // false schedules standalone blinking, true never suppresses a blink clip.
 const eyeUnit=assembly.units.get('head');
 const animateEyes=eyeUnit?.gagActive&&eyeUnit.gag?.animate;
 const automatic=!id&&settings.noBlink===false&&!eyeUnit?.gagActive;
 const duration=automatic?4.8:motions.find(c=>c.id===id)?.duration??(animateEyes?1:0);
 const period=native?.period??duration/speed;
 // Complete a whole number of UV cycles per body loop. An animated eye
 // pattern also plays by itself when the body track is set to still.
 const eyeCycles=Math.max(1,Math.round(period*speed));
 const evaluate=t=>{
  const time=period?(t%period)*speed:0,state=frame(pose,id,duration,time,strength);
  // Synchronise the short clip's blink independently of the hair/body clock.
  if(automatic)state.blink=blink(native?time-.66*period*speed+2.15:time,2.15)*strength;
  if(settings.noBlink&&id!=='blink')state.blink=0;
  return state
 };
 const rig=assembly.units.get('base')?.names;
 const joint=name=>rig?.get('cf_j_'+name);
 const neck=joint('neck'),head=joint('head'),lower=joint('spine02'),upper=joint('spine03');
 const look=createLookDirection(assembly,neck,head);
 const arms=['Left','Right'].map((side,i)=>{
  const suffix=side[0],sign=i?-1:1,arm=joint('arm00_'+suffix);
  const fingers=['thumb','index','middle','ring','little'].flatMap((name,k)=>
   [1,2,3].map((n,j)=>({bone:joint(name+'0'+n+'_'+suffix),thumb:k===0,
    flex:k===0?[.2,.32,.42][j]:[.79,1,.64][j]*[0,.89,.95,1,1][k]})).filter(o=>o.bone));
  return {side,sign,arm,
   elbow:joint('forearm01_'+suffix),wrist:joint('hand_'+suffix),fingers}
 });
 const eyes=period?eyelids(assembly):[];
 const strands=physics?hairChains(assembly.units):[];
 const contact=strands.length&&hairContact(assembly.units,!!native);
 const sway=native&&strength&&strands.length?nativeHair(native,assembly,strands,strength):null;
 const rest=new Map();
 for(const b of [neck,head,lower,upper,...arms.flatMap(a=>[a.arm,a.elbow,a.wrist,...a.fingers.map(f=>f.bone)]),...strands.map(s=>s.bone)])
  if(b)rest.set(b,b.quaternion.clone());
 const chestY=upper?.position.y;
 // BreastRoot is a pose correction on the shared pivot. It reads the
 // authored spine rotation before inertia, including for a paused frame.
 const pivot=assembly.plan?.chestRoot&&upper&&rig.get('cf_d_bust00');
 const pivotRest=pivot&&{position:pivot.position.clone(),rotation:pivot.quaternion.clone()};
 const euler=new Euler(),q=new Quaternion();
 let lag,lastTime=0;
 function turnJoint(b,x,y,z){
  if(b&&(x||y||z))b.quaternion.multiply(q.setFromEuler(euler.set(degToRad(x),degToRad(y),degToRad(z),'YXZ')));
 }
 function torso({pose:p,breath}){
  for(const [b,w] of [[lower,.55],[upper,.45]])turnJoint(b,p.torsoPitch*w,p.torsoYaw*w,p.torsoRoll*w);
  if(upper)upper.position.y=chestY+.0035*breath;
  if(pivot){
   // The source reads YZX, then writes a Unity Euler rotation (YXZ).
   // Reflection across X commutes with the common angular multiplier.
   euler.setFromQuaternion(upper.quaternion,'YZX');
   const pitch=radToDeg(euler.x);
   pivot.position.set(pivotRest.position.x,pivotRest.position.y-.0003*pitch,
    pivotRest.position.z+Math.abs(pitch)*(pitch>0?.0005:.0003));
   pivot.quaternion.copy(pivotRest.rotation).multiply(q.setFromEuler(euler.set(-0.3*euler.x,-0.3*euler.y,-0.3*euler.z,'YXZ')));
  }
 }
 // Sample only the authored torso. The response must not advance head
 // following, collision solvers, the editor clock or the eye animation.
 const body=bodySprings(assembly,native,period,t=>{
  if(native)native.pose(t);
  else for(const b of [lower,upper])if(b)b.quaternion.copy(rest.get(b));
  torso(evaluate(t));
 });
 function restore(){
  for(const [b,rotation] of rest)b.quaternion.copy(rotation);
  if(upper)upper.position.y=chestY;
  if(pivot){
   pivot.position.copy(pivotRest.position);
   pivot.quaternion.copy(pivotRest.rotation);
  }
  body?.restore();
  for(const {m,base} of eyes)m.set(base);
 }
 function sample(seconds,lookDelta=0){
  if(!Number.isFinite(seconds)||seconds<0)throw Error('动作时间必须为非负秒数。');
  lastTime=seconds;
  const state=evaluate(seconds),p=state.pose;
  restore();
  if(animateEyes)animateEyes((seconds%period)/period*eyeCycles);
  if(native){
   native.pose(seconds);native.clearance();
   for(const [bone,rotation] of rest)rotation.copy(bone.quaternion);
  }
  torso(state);
  look?.turn(assembly.viewpoint,lookDelta);
  for(const [b,w] of [[neck,.35],[head,.65]])turnJoint(b,p.headPitch*w,p.headYaw*w,p.headRoll*w);
  body?.sample(seconds);
  for(const {side,sign,arm,elbow,wrist,fingers} of arms){
   // Keep the existing arm-lowering parameter. Raising the arm changes
   // the elbow's bending plane, rotating the palm towards the viewer.
   const lift=p['arm'+side],bend=p['elbow'+side];
   const drop=arm&&lift?sign*radToDeg(arm.rotation.z):0;
   const angle=lift?clamp(drop+lift,-78,100)-drop:0;
   const twist=78*smooth(0,55,lift)*smooth(0,80,bend);
   if(arm&&angle)arm.rotateOnAxis(Z,degToRad(sign*angle));
   if(arm&&twist)arm.rotateOnAxis(X,degToRad(-0.55*twist));
   if(elbow&&bend){
    elbow.rotateOnAxis(X,degToRad(-0.45*twist));
    elbow.rotateOnAxis(Y,degToRad(-sign*bend));
   }
   if(wrist&&p['wrist'+side])wrist.rotateOnAxis(Y,degToRad(-sign*p['wrist'+side]));
   const curl=p['fingers'+side];
   if(curl)for(const {bone,thumb,flex} of fingers){
    // The mirrored phalanges have opposite local X travel and local Y
    // direction. Flexion is negative Z on both hands.
    if(thumb)bone.rotateOnAxis(Y,degToRad(curl*.16));
    bone.rotateOnAxis(Z,degToRad(-curl*flex));
   }
  }
  for(const {m,base,closed} of eyes)if(state.blink)m.set(base+(closed-base)*state.blink);
  if(strands.length){
   if(id&&strength&&id!=='blink')lag??=spring(evaluate,period);
   const [dx,dy,dz]=lag?.(seconds)??[0,0,0];
   const pitch=p.headPitch+p.torsoPitch,roll=p.headRoll+p.torsoRoll;
   for(const {slot,bone,weight} of strands){
    const front=slot==='front',cap=front?3:slot==='otherHair'?14:9;
    const x=clamp(.68*dx-.18*pitch,front?-4:-3,front?1.5:8);
    const y=.3*dy,z=.68*dz-.18*roll+(front?.33:-0.33)*dy;
    const scale=weight*cap/Math.max(cap,Math.hypot(x,y,z));
    turnJoint(bone,x*scale,y*scale,z*scale);
   }
   sway?.(seconds);
  }
  assembly.group.updateMatrixWorld(true);
  look?.gaze(assembly.viewpoint,lookDelta);
  // Native clips already contain neck rotations even when the manual
  // sliders all read zero. Re-evaluate contact on every deformed frame.
  state.contacts=contact?contact():0;
  return state
 }
 sample(0);
 return {sample,restore,period,eyeOffsets:look?.surfaces,get eyesMoving(){return !!look?.eyesMoving},
 retarget:look&&((lookDelta,cameraChanged=true)=>{
  // Camera-only changes must never advance the motion clock or cloth.
  if(look.followHead&&(cameraChanged||assembly.headFollow?.active)){sample(lastTime,lookDelta);return true}
  look.gaze(assembly.viewpoint,lookDelta);
  return false
 })}
}

export { checkMotion, checkPose, createMotion, motions, poseControls };
