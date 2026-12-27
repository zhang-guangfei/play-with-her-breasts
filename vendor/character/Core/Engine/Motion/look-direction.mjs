import { Vector3, Matrix4, Quaternion, Euler, MathUtils } from 'three';

const {clamp,degToRad,smoothstep}=MathUtils;
const neutralUV=new WeakMap();
// EyeLookCalc's camera state has leapSpeed 38. Use the same exponential
// approximation as the neck, with a small UV cutoff to end paused redraws.
const eyeTolerance=.00005;
// Each hitomi surface carries both the sclera and the iris. Rotating its
// single weighted bone would expose the rim of the mesh through the lid.
// Store the original UVs once, including across a pose or material change.
function eyeSurface(mesh){
 const uv=mesh.geometry.attributes.uv;
 if(!uv)return;
 if(neutralUV.has(uv))return neutralUV.get(uv);
 const rest=new Float32Array(uv.count*2);
 for(let i=0;i<uv.count;i++){rest[2*i]=uv.getX(i);rest[2*i+1]=uv.getY(i);}
 const eye={x:0,y:0,move(x,y,gain=1){
  const dx=x-this.x,dy=y-this.y;
  const moving=(1-gain)*Math.max(Math.abs(dx),Math.abs(dy))>eyeTolerance;
  if(moving){x=this.x+gain*dx;y=this.y+gain*dy;}
  if(this.x!==x||this.y!==y){
   this.x=x;this.y=y;
   for(let i=0;i<uv.count;i++)uv.setXY(i,rest[2*i]-x,rest[2*i+1]+y);
   uv.needsUpdate=true;
  }
  return moving
 }};
 neutralUV.set(uv,eye);
 return eye
}

// The two look controls belong to the preview, not to permanent eye shape
// or motion data. Solve relative to the posed spine, then the turned head.
// The camera position is an optional world point supplied by the host.
function createLookDirection(assembly,neck,head){
 const unit=assembly.units.get('head'),settings=assembly.doc.look;
 const eyes=unit?.meshes?.filter(m=>/^cf_O_hitomi_[LR]$/.test(m.name))??[];
 const surfaces={};
 for(const mesh of eyes){
  const surface=eyeSurface(mesh);
  if(surface)surfaces[mesh.name.endsWith('_L')?'eyeL':'eyeR']=surface;
 }
 const smoothing=assembly.headFollow;
 const rigged=!!neck?.parent&&head?.parent===neck;
 if(!rigged)smoothing?.reset();
 const followHead=rigged&&settings?.head==='camera';
 const turning=()=>followHead||smoothing?.active||smoothing?.tracking;
 const canGaze=!!(!unit?.gagActive&&head&&surfaces.eyeL&&surfaces.eyeR);
 const followEyes=canGaze&&settings?.eyes==='camera';
 let eyesMoving=!!(canGaze&&smoothing&&Object.values(surfaces).some(eye=>eye.x||eye.y));
 let eyesStarted=false;
 if(!followEyes&&!eyesMoving)for(const eye of Object.values(surfaces))eye.move(0,0);
 if(!turning()&&!followEyes&&!eyesMoving)return;
 const left=unit?.names.get('cf_J_Eye_rz_L'),right=unit?.names.get('cf_J_Eye_rz_R');
 const aim=assembly.units.get('base')?.names.get('cf_s_head')??head;
 const dir=new Vector3(),origin=new Vector3(),inv=new Matrix4();
 const local=new Quaternion(),half=new Quaternion(),angles=new Euler(0,0,0,'YXZ');
 const fade=(angle,start,end)=>1-smoothstep(Math.abs(angle),degToRad(start),degToRad(end));
 const yawOf=v=>Math.atan2(v.x,v.z);
 const pitchOf=v=>Math.atan2(v.y,Math.hypot(v.x,v.z));
 function aimAt(target){
  aim.updateWorldMatrix(true,false);
  origin.set(0,.0701,0).applyMatrix4(aim.matrixWorld);
  dir.subVectors(target,origin);
  if(dir.lengthSq()<1e-10)return;
  dir.transformDirection(inv.copy(neck.parent.matrixWorld).invert());
  const yaw=yawOf(dir),pitch=pitchOf(dir);
  // NeckLookCalcVer2 has two stages of 40° yaw and 25° pitch.
  // Release to the authored pose outside the frontal cone. Avoid a
  // left/right flip at the back and an undefined yaw directly overhead.
  const weight=fade(yaw,90,100)*fade(pitch,80,90);
  if(!weight)return;
  local.multiplyQuaternions(neck.quaternion,head.quaternion);
  angles.setFromQuaternion(local,'YXZ');
  angles.x=-clamp(pitch,-degToRad(50),degToRad(50));
  angles.y=clamp(yaw,-degToRad(80),degToRad(80));
  // Split a single corrective swing in the parent's coordinate system.
  // Keep pose roll. Manual adjustments are applied by the caller afterwards.
  half.setFromEuler(angles).multiply(local.invert());
  if(half.w<0)half.set(-half.x,-half.y,-half.z,-half.w);
  half.slerp(local.identity(),1-weight*.5);
 }
 function turn(target,dt){
  if(!target||!turning())return;
  // An out-of-range camera and 'follow pose' both request zero offset.
  // Smooth the return as well, including when the eyes are set to front.
  half.identity();
  if(followHead)aimAt(target);
  if(smoothing)half.copy(smoothing.solve(half,followHead,dt));
  if(half.w===1)return;
  local.copy(neck.quaternion).invert().multiply(half).multiply(neck.quaternion);
  neck.quaternion.premultiply(half);
  head.quaternion.premultiply(local);
 }
 function gaze(target,dt=0){
  if(!followEyes&&!eyesMoving)return;
  let x=0,y=0;
  if(followEyes&&target){
   if(left&&right)origin.setFromMatrixPosition(left.matrixWorld)
    .lerp(dir.setFromMatrixPosition(right.matrixWorld),.5);
   else origin.set(0,.057,.056).applyMatrix4(head.matrixWorld);
   dir.subVectors(target,origin);
   if(dir.lengthSq()>1e-10){
    dir.transformDirection(inv.copy(head.matrixWorld).invert());
    const yaw=yawOf(dir),pitch=pitchOf(dir);
    const weight=fade(yaw,100,110)*fade(pitch,70,80);
    // EyeLookCalc scales the remaining angle by 0.4. The signed limits
    // below are the material travel limits, converted to the GLB UV axes.
    x=.4*yaw*weight/degToRad(36)*.18;
    y=.4*pitch*weight/degToRad(66)*.20;
   }
  }
  // A zero-time resample can request a transition before the first draw.
  // Don't count the preceding idle interval as time spent looking around.
  if(!eyesStarted&&dt>.05)dt=1/60;
  const gain=smoothing&&target?-Math.expm1(-38*dt):1;
  const vertical=clamp(y,-0.2,.07);
  const movingL=surfaces.eyeL.move(clamp(x,-0.05,.18),vertical,gain);
  const movingR=surfaces.eyeR.move(clamp(x,-0.18,.05),vertical,gain);
  eyesMoving=movingL||movingR;
  eyesStarted=eyesMoving&&(eyesStarted||dt>0);
 }
 return {turn,gaze,surfaces,get followHead(){return !!turning()},get eyesMoving(){return eyesMoving}}
}

export { createLookDirection };
