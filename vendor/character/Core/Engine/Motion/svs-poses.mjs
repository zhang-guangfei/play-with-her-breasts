import { MathUtils, Euler, Quaternion } from 'three';
import { unzlibSync } from 'three/addons/libs/fflate.module.js';
import { bytesOf } from '../../IO/Packages/assets.mjs';
import clips from './svs-pose-data.mjs';

// Local-space retargeting for the 00 skeleton. The caller restores the
// parametric rig before this layer, then applies user pose and hair edits.
const byId=new Map(clips.map(clip=>[clip.id,clip]));
const decoded=new WeakMap(),bindings=new WeakMap();

function rotationBytes(clip){
 const raw=unzlibSync(bytesOf(clip.rotationsZ));
 if(raw.byteLength!==clip.hips.length*clip.joints.length*8)throw Error('动作旋转轨道长度不匹配 · '+clip.id);
 return raw
}

function rotations(clip){
 let data=decoded.get(clip);
 if(!data){
  const raw=rotationBytes(clip),view=new DataView(raw.buffer,raw.byteOffset,raw.byteLength);
  data=new Float32Array(raw.length/2);
  for(let i=0;i<data.length;i++)data[i]=view.getInt16(2*i,true)/32767;
  decoded.set(clip,data);
 }
 return data
}

function tracksFor(unit,clip){
 let bound=bindings.get(unit);
 if(!bound){bound=new Map();bindings.set(unit,bound);}
 if(!bound.has(clip)){
  const tracks=[];
  for(const [i,name] of clip.joints.entries()){
   const bone=unit.names.get(name),rest=unit.rest.get(bone);
   if(!rest)continue;
   const arm=name==='cf_j_arm00_L'?-1:name==='cf_j_arm00_R'?1:0;
   tracks.push({bone,rest,arm,index:4*i});
  }
  bound.set(clip,tracks);
 }
 return bound.get(clip)
}

const target=new Quaternion(),next=new Quaternion(),armRest=new Euler();
function applySvsPose(unit,id,time=0,weight=1,arms=1){
 const clip=byId.get(id);
 if(!clip||!unit?.names||!unit?.rest||![time,weight,arms].every(Number.isFinite))return false;
 const hips=unit.names.get('cf_j_hips'),origin=unit.rest.get(hips);
 if(!origin||!unit.names.get('cf_j_arm00_L')||!unit.names.get('cf_j_arm00_R'))return false;
 const tracks=tracksFor(unit,clip);
 if(tracks.length<clip.joints.length*.9)return false;
 const strength=MathUtils.clamp(weight,0,1);
 const phase=MathUtils.euclideanModulo(time,clip.duration)/clip.duration*clip.hips.length;
 const a=Math.floor(phase)%clip.hips.length,b=(a+1)%clip.hips.length,t=phase-Math.floor(phase);
 unit.groundLift=clip.lift?strength*MathUtils.lerp(clip.lift[a],clip.lift[b],t):0;
 const data=rotations(clip),stride=clip.joints.length*4;
 for(const {bone,rest,arm,index} of tracks){
  // The imported rotations are absolute. The arm control defines the
  // unposed endpoint, so full weight never lowers an arm twice.
  const current=bone.quaternion;
  if(arm){
   armRest.setFromQuaternion(rest.quaternion);
   armRest.z+=arm*MathUtils.degToRad(65)*MathUtils.clamp(arms,0,1);
   current.setFromEuler(armRest);
  }else current.copy(rest.quaternion);
  target.fromArray(data,a*stride+index).normalize();
  next.fromArray(data,b*stride+index).normalize();
  current.slerp(target.slerp(next,t),strength);
 }
 hips.position.copy(origin.position);
 for(let k=0;k<3;k++){
  const delta=MathUtils.lerp(clip.hips[a][k],clip.hips[b][k],t);
  hips.position.setComponent(k,hips.position.getComponent(k)+strength*delta);
 }
 return true
}

export { applySvsPose, rotationBytes };
