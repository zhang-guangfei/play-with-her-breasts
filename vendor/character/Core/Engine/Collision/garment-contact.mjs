import { MathUtils, Quaternion, Vector3 } from 'three';

// Additive clearance poses for fitted, explicitly identified SVS garments.
// In degrees: shoulder abduction in model space, forward reach, then elbow
// extension along the current bend plane. No change to clip or skin data.
const crossed={L:[1,6],R:[1,1,7]};
// Folded arms need two distinct depths at the wrists. Long cuffs
// need extra room to clear the opposite forearm.
const folded={L:[8,5,12],R:[6,8,12]};
const waist={L:[2,-1]};
const hip={R:[5,-1.2]};
const closeFit={
 f_pose_00_01:{L:[4],R:[4]},Default_Loop_001:{L:[4,-1]},
 Default_Loop_002:{L:[3],R:[5,-1]},f_pose_00_02:{R:[4]},
 f_pose_00_04:{L:[6.5,2],R:[5,2]}
};
const shortSleeve={
 ...closeFit, Default_Loop_000:{R:[1,1.5]},f_pose_00_02:{L:[0,0,4],R:[4]},
 f_pose_00_03:crossed,f_pose_00_04:{L:[4,2,4],R:[4,2,4]},
 f_pose_00_05:{L:[0,0,4],R:[0,0,4]}
};
const ease={
 // The detached sleeve anchors must clear the sash before the free
 // fabric can hang. Only the wide Yamato sleeves need this arm clearance.
 yamatoSleeves:{
  f_pose_00_01:{L:[18],R:[18]},Idle_f_00_00:{L:[15],R:[15]},
  Default_Loop_000:{L:[18,12],R:[8,8]},Default_Loop_001:{L:[18,12],R:[14]},
  Default_Loop_002:{L:[19]}
 },
 knit:{
  ...closeFit,action_f_00_22:{L:[2],R:[2]},
  Default_Loop_003:{L:[4.5]},Default_Loop_005:{L:[10,1],R:[10,2]},
  Default_Loop_006:{R:[4.5]},Default_Loop_007:{R:[6,6]},
  Default_Loop_008:{L:[12]},Default_Loop_009:{L:[10,5,12],R:[10,8,12]},
  f_pose_00_06:{L:[0,4],R:[0,-6]}
 },
 inner:closeFit,vest:shortSleeve,security:shortSleeve,
 sport:shortSleeve,hoodie:shortSleeve,blouse:shortSleeve,
 suit:{
  Default_Loop_000:{R:[1,1.5]},Default_Loop_001:waist,Default_Loop_002:hip,
  Default_Loop_004:{L:[3,3],R:[3,3]},
  Default_Loop_005:{L:[0,16,10],R:[2,7,2]},
  Default_Loop_007:{L:[0,0,23],R:[0,11]},
  Default_Loop_008:{R:[0,0,2]},Default_Loop_009:{L:[6,5,17],R:[6,13,16]},
  f_pose_00_02:{L:[0,0,6]},f_pose_00_03:{L:[1,9.5],R:[1,1,15]},
  f_pose_00_04:{L:[5,3],R:[5,3]},f_pose_00_05:{L:[0,0,6],R:[0,0,6]}
 },
 tshirt:{
  action_f_00_22:{L:[1],R:[1]},
  Default_Loop_001:waist,Default_Loop_002:hip,Default_Loop_005:{L:[2,1],R:[0,2]},
  Default_Loop_007:{L:[0,0,18],R:[0,3]},Default_Loop_008:{R:[0,0,2]},
  Default_Loop_009:folded,f_pose_00_03:{R:[0,0,9]},f_pose_00_06:{L:[-1,-2]}
 },
 swimTop:{
  Default_Loop_005:{L:[11,-5],R:[5,1]},Default_Loop_007:{R:[6,1]},
  Default_Loop_009:folded,f_pose_00_03:{L:[2.5],R:[2.5]},f_pose_00_04:{L:[8.5,2],R:[7,2]}
 }
};

function garmentContact(group,base,fit,clip,strength){
 const correction=ease[fit]?.[clip];
 const amount=MathUtils.smoothstep(strength,.60,1);
 if(!correction||!amount)return;
 const q=new Quaternion(),axis=new Vector3(),a=new Vector3(),b=new Vector3(),c=new Vector3();
 const model=group.getWorldQuaternion(new Quaternion());
 function rotate(joint,angle){
  joint.parent.getWorldQuaternion(q).invert();
  axis.normalize().applyQuaternion(q);
  joint.quaternion.premultiply(q.setFromAxisAngle(axis,amount*MathUtils.degToRad(angle)));
 }
 // On the crossed-leg clip the shins graze through the high socks. Open
 // the depth of the crossing, compensating at the knee to hold the ankle.
 if(clip==='f_pose_00_03'&&['suit','vest','security'].includes(fit)){
  for(const [joint,angle] of [['thigh00',2.2],['leg01',-3.75]]){
   const bone=base.names.get('cf_j_'+joint+'_L');
   if(bone){
    axis.set(1,0,0).applyQuaternion(model);
    rotate(bone,angle);
   }
  }
 }else if(clip==='Default_Loop_005'&&fit==='tshirt'){
  // Keep the right ankle clear of the sneaker collar while the toes turn out.
  const foot=base.names.get('cf_j_foot_R');
  if(foot){
   axis.set(-1.5,0,-1).applyQuaternion(model);
   rotate(foot,axis.length());
  }
 }else if((clip==='Default_Loop_005'&&fit==='knit')||
          (clip==='Default_Loop_008'&&['suit','tshirt','knit'].includes(fit))){
  // Separate the leading thigh from the skirt's inner hem and the
  // trailing toe from the opposite heel. Keep the stance centred.
  const spread=fit==='knit'?.65:1.5;
  for(const side of ['L','R']){
   const thigh=base.names.get('cf_j_thigh00_'+side);
   if(thigh){
    axis.set(0,0,1).applyQuaternion(model);
    rotate(thigh,side==='L'?spread:-spread);
   }
  }
 }
 for(const [side,[out=0,forward=0,open=0]] of Object.entries(correction)){
  const get=k=>base.names.get('cf_j_'+k+'_'+side);
  const arm=get('arm00'),elbow=get('forearm01'),hand=get('hand');
  if(!arm||!elbow||!hand)continue;
  // Derive the bend axis anew after retargeting. Seeking any sample must
  // produce the same pose as playing forward from the start of the clip.
  if(open){
   hand.getWorldPosition(c);
   b.setFromMatrixPosition(elbow.matrixWorld);
   a.setFromMatrixPosition(arm.matrixWorld);
   axis.crossVectors(c.sub(b),b.sub(a));
   if(axis.lengthSq()>1e-10)rotate(elbow,open);
  }
  if(out||forward){
   axis.set(-forward,0,side==='L'?out:-out).applyQuaternion(model);
   rotate(arm,Math.hypot(out,forward));
  }
 }
}

export { garmentContact };
