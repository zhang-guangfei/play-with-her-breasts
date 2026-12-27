import { Vector3, Matrix3, Quaternion, MathUtils } from 'three';
import clips from '../Motion/svs-pose-data.mjs';
import { fittedTop } from '../Parameters/coverage.mjs';

// p_cf_sv_body_bone_00 / HumanMagicaSpringSetting. Per-side order is
// foundation, tip, hip. These are independent points, not a six-link chain.
// Limits are already reflected into GLB local axes (Unity X is reversed).
const {clamp,lerp}=MathUtils;
const unit=x=>clamp(x??.5,0,1);
const profiles=['L','R'].flatMap(side=>{
 const left=side==='L';
 return [
  {joint:'bust01_'+side,radius:.1,min:[left?-0.02:-0.1,-0.1,-0.02],max:[left?.1:.02,.1,.1]},
  {joint:'bust02_'+side,radius:.1,min:[-0.1,-0.1,-0.1],max:[.02,.02,.02],tip:true},
  {joint:'siri_'+side,radius:.022,hip:true}
 ]
});
const cached=new WeakMap();
const hz=90;
function coefficients(profile,values){
 if(profile.hip)return {power:.05,drag:.01};
 const softness=unit(values[profile.tip?'body-2':'body-1']);
 return {power:.1-.08*softness,drag:.08*(1-clamp(2*softness-1,0,1))}
}

// Coordinates in the hips' parent frame, measured in avatar metres. This
// includes the arc travelled on torso and pelvis turns exactly once. It
// excludes camera movement, model placement and any prior spring output.
function anchor(bone,root,out){
 out.copy(bone.position);
 for(let p=bone.parent;p!==root;p=p.parent)
  out.multiply(p.scale).applyQuaternion(p.quaternion).add(p.position);
 return out
}

// Solve for a periodic initial state instead of running settling frames
// on every slider edit. For each axis x is the lag and v is velocity * dt.
// One step has the same 2x2 linear part A at every phase. Starting at zero
// gives the forced response b after a cycle. (I - A^n) [x,v] = b closes it.
// Local, asymmetric travel limits are imposed on the final bone output.
function response(path,period,{power,drag}){
 const n=Math.ceil(hz*period),dt=period/n;
 const pull=(1-power)**(hz*dt),damp=(1-drag)**(hz*dt);
 const steps=new Float64Array(n*3),table=new Float32Array(n*3);
 const here=new Vector3(),delta=new Vector3(),previous=path[0].clone();
 let aa=1,ab=0,ba=0,bb=1;
 for(let i=0;i<n;i++){
  const phase=(i+1)/n*path.length,j=Math.floor(phase);
  here.lerpVectors(path[j%path.length],path[(j+1)%path.length],phase-j);
  // Half translation/rotation influence, with the prefab's 10 m/s cap.
  delta.subVectors(previous,here).clampLength(0,10*dt).multiplyScalar(.5).toArray(steps,3*i);
  previous.copy(here);
  const a=pull*(aa+damp*ba),b=pull*(ab+damp*bb);
  ba=a-aa;bb=b-ab;aa=a;ab=b;
 }
 const det=(1-aa)*(1-bb)-ab*ba;
 for(let axis=0;axis<3;axis++){
  let x=0,v=0;
  for(let pass=0;pass<2;pass++){
   if(pass){
    const start=((1-bb)*x+ab*v)/det;
    v=(ba*x+(1-aa)*v)/det;x=start;
   }
   for(let i=axis;i<steps.length;i+=3){
    if(pass)table[i]=x;
    const start=x+steps[i];
    x=pull*(start+v*damp);v=x-start;
   }
  }
 }
 return table
}

function tracks(base,root,points,period,drive,doc){
 const {clip,pose={},motion={}}=doc;
 const count=clips.find(c=>c.id===clip)?.hips.length??Math.ceil(period*(motion.speed??1)*24);
 const pos=new Vector3();
 const key=[clip,motion.id,motion.strength,period,pose.torsoPitch,pose.torsoRoll,pose.torsoYaw];
 for(const p of points)key.push(p.power,...anchor(p.bone,root,pos).toArray());
 const signature=key.join('/'),previous=cached.get(base);
 if(previous?.signature===signature)return previous.tables;
 const paths=points.map(()=>[]);
 for(let i=0;i<count;i++){
  drive(period*i/count);
  points.forEach(({bone},k)=>paths[k].push(anchor(bone,root,new Vector3())));
 }
 drive(0);
 const tables=points.map((p,i)=>response(paths[i],period,p));
 cached.set(base,{signature,tables});
 return tables
}

function bodySprings(assembly,native,period,drive){
 const base=assembly.units.get('base'),root=base?.names.get('cf_j_hips')?.parent;
 const {doc,bodyValues}=assembly,{id,physics=true,strength=1}=doc.motion??{};
 const moving=physics&&strength&&period&&(native||id&&id!=='blink');
 // A source clip matched to a bare calibration skeleton can also drive
 // inertia. Never stack it on top of a custom spring binding.
 if(!root)return;
 if(!bodyValues){
  if(doc.library?.id==='samples-0000'||!native||!moving)return;
  if(doc.bindings.some(b=>b.slot==='base'&&['body-1','body-2','body-3'].includes(b.key)))return
 }
 const values=bodyValues??doc.values;
 const gravity=bodyValues?-5*unit(values['body-3']):0;
 const blend=.001+.999*unit(values.body3);
 const swim=(native?.fit??fittedTop(assembly.units))==='swimTop';
 const points=[];
 for(const profile of profiles){
  const bone=base.names.get('cf_j_'+profile.joint);
  let p=bone?.parent;
  while(p&&p!==root)p=p.parent;
  if(!p)return;
  const {power,drag}=coefficients(profile,values);
  // Equilibrium of the gravity-loaded 90 Hz recurrence, relative to the
  // shaped rest pose. Pausing or disabling inertia never changes the shape.
  const sag=profile.hip?0:gravity*(1-power)/(power*hz*hz);
  points.push({...profile,bone,power,drag,sag,position:bone.position.clone(),rotation:bone.quaternion.clone()});
 }
 const tables=moving?tracks(base,root,points,period,drive,doc):null;
 const offset=new Vector3(),next=new Vector3(),local=new Matrix3(),frame=new Matrix3();
 const forward=new Vector3(0,0,1),turn=new Quaternion();
 return {
  restore(){
   for(const p of points){
    p.bone.position.copy(p.position);
    if(p.tip)p.bone.quaternion.copy(p.rotation);
   }
  },
  sample(seconds){
   const count=tables?tables[0].length/3:1;
   const phase=tables?seconds%period/period*count:0,i=Math.floor(phase);
   root.updateWorldMatrix(true,false);
   frame.setFromMatrix4(root.matrixWorld);
   for(let k=0;k<points.length;k++){
    const p=points[k],{bone,radius}=p;
    if(tables){
     offset.fromArray(tables[k],3*(i%count)).lerp(next.fromArray(tables[k],3*((i+1)%count)),phase-i);
    }else offset.set(0,0,0);
    offset.y+=p.sag;
    bone.parent.updateWorldMatrix(true,false);
    local.setFromMatrix4(bone.parent.matrixWorld).invert().multiply(frame);
    offset.applyMatrix3(local);
    if(p.min)for(let j=0;j<3;j++)offset.setComponent(j,clamp(offset.getComponent(j),p.min[j],p.max[j]));
    offset.clampLength(0,radius);
    if(!p.hip){
     offset.multiplyScalar(blend);
     // Ease against the swimsuit band, including lateral travel. Keep a
     // little angular clearance for the tip and its skinned descendants.
     if(swim&&offset.lengthSq()>.008**2)offset.setLength(.008+.002*Math.tanh((offset.length()-.008)/.002));
    }
    bone.position.copy(p.position).add(offset);
    if(p.tip){
     // Only the second point uses XYMove. Approximate the tilt from its
     // transverse offset and the prefab's .17 m spring radius.
     next.set(offset.x,offset.y,.17).normalize();
     turn.setFromUnitVectors(forward,next);
     bone.quaternion.copy(p.rotation).premultiply(turn);
    }
   }
  }
 }
}

export { bodySprings };
