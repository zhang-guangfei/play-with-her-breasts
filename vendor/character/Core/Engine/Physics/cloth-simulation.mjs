import { Matrix4, Quaternion, MathUtils, Vector3 } from 'three';

const {clamp,degToRad}=MathUtils;
const hz=60,step=1/hz,maxSteps=6;
const collisionRadiusScale=.5;
const vec=()=>new Vector3();

// Depth is measured along the original chain. Magica stores endpoints with
// curvature, DynamicBone uses Unity AnimationCurve tangents (cubic Hermite).
function magica([a,b,c],t){
 return a+(b-a)*clamp(t+c*t*(1-t),0,1)
}
function dynamic([value,keys],t){
 if(!keys.length)return value;
 const i=keys.findIndex(([x])=>x>=t);
 if(i<=0)return value*keys[i===0?0:keys.length-1][1];
 const [x0,y0,,out]=keys[i-1],[x1,y1,into]=keys[i],h=x1-x0,u=(t-x0)/h;
 return value*(y0+(y1-y0)*u*u*(3-2*u)+h*u*(1-u)*(out*(1-u)-into*u))
}
function parameters(g,t){
 if(g.type==='DynamicBone'){
  const stiffness=clamp(dynamic(g.stiffness,t),0,1);
  return {radius:dynamic(g.radius,t),mass:1,damping:dynamic(g.damping,t),
   move:dynamic(g.inert,t),rotation:dynamic(g.inert,t),restore:dynamic(g.elasticity,t),
   gravity:vec().fromArray(g.gravity).add(vec().fromArray(g.force)),
   angle:Math.acos(1-.5*(1-stiffness)**2),friction:.1,staticFriction:0,limit:3}
 }
 return {radius:magica(g.radius,t),mass:Math.max(.01,magica(g.mass,t)),
  damping:magica(g.drag,t),move:magica(g.move,t),rotation:magica(g.rotation,t),
  gravity:vec().fromArray(g.direction).multiplyScalar(magica(g.gravity,t)),
  restore:magica(g.restore,t),angle:degToRad(magica(g.angle,t)),
  friction:g.friction,staticFriction:g.staticFriction,limit:g.maxVelocity?magica(g.maxVelocity,t):6}
}

function collider(c,base){
 const bone=base.names.get(c.anchor),a=vec(),line=vec();
 const pa=vec().fromArray(c.a),pb=vec().fromArray(c.b);
 const fromA=vec(),fromB=vec(),toA=vec(),toB=vec();
 return {a,line,
  read(){
   const m=bone.matrixWorld,scale=m.getMaxScaleOnAxis();
   toA.copy(pa).applyMatrix4(m);toB.copy(pb).applyMatrix4(m);
   this.radius=c.radii[0]*scale;
   this.change=(c.radii[1]-c.radii[0])*scale;
   this.max=Math.max(...c.radii)*scale;
  },
  update(t){
   a.lerpVectors(fromA,toA,t);line.lerpVectors(fromB,toB,t).sub(a);
   const l2=line.lengthSq();
   this.invLengthSq=l2>1e-12?1/l2:0;
   this.bound=Math.sqrt(l2)+this.max;
  },
  commit(){fromA.copy(toA);fromB.copy(toB);}
 }
}

// The supplied DynamicBone components have empty local collider arrays. Use
// their matching avatar proxies, mirroring Magica's mergeAvatarCollider flag.
function build(rigs,physics,base,collisions){
 const points=[],links=[],pool=new Map();
 function proxies(type){
  if(!pool.has(type))pool.set(type,physics.colliders.filter(c=>
   (c.type==='DynamicBoneCollider')===(type==='DynamicBone')).map(c=>collider(c,base)));
  return pool.get(type)
 }
 for(const rig of rigs)for(const g of rig.data.groups){
  const particles=[],byNode=new Map();
  const bodies=collisions&&g.collision!==false?proxies(g.type):[];
  for(let i=0;i<g.nodes.length;i++){
   const id=g.nodes[i],parent=particles[g.parents[i]],depth=g.depth[i],settings=parameters(g,depth);
   const p={...settings,bone:rig.bones[id],rest:rig.rest[id],parent,bodies,depth,
    pos:vec(),old:vec(),velocity:vec(),from:vec(),to:vec(),target:vec(),travel:vec(),output:vec(),
    fixed:!parent||g.selection?.[i]===2};
   p.root=parent?.root??p;
   p.invMass=p.fixed?0:1/p.mass;
   p.cos=Math.cos(p.angle);p.sin=Math.sin(p.angle);
   // Small restoring damping complements authored drag on very light tips.
   p.attenuation=clamp(1-p.damping-.32*Math.sqrt(Math.max(0,p.restore)),0,.985);
   points.push(p);particles.push(p);byNode.set(id,p);
  }
  // Parent-child lengths are enforced exactly. Across a connected skirt,
  // preserve the authored circumferential and diagonal distance constraints.
  for(const [i,j,length] of g.links??[]){
   const a=byNode.get(i),b=byNode.get(j);
   if(a.parent===b||b.parent===a||!a.invMass&&!b.invMass)continue;
   links.push({a,b,length,stiffness:magica(g.stiffness,(a.depth+b.depth)*.5)});
  }
 }
 return {points,links,bodies:[...pool.values()].flat()}
}

// In the deep forward lean these skirts follow the waist far enough that
// the front chains start behind the thighs. Give the collision solver a
// hanging target on the correct side, keeping every waistband anchor fixed.
function skirtClearance(assembly,points){
 const rig=assembly.units.get('bottom')?.cloth;
 if(!['Default_Loop_000','Default_Loop_001'].includes(assembly.doc.clip)||assembly.doc.motion?.clearance===false||
    !['p_cf_bot_neat','p_cf_bot_skirt_flare00','p_cf_bot_yamato00'].includes(rig?.data.root))return;
 const base=assembly.units.get('base'),waist=base.names.get('cf_j_waist01');
 if(!waist)return;
 const down=vec(),tilt=vec(),swing=new Quaternion(),front=new Quaternion(),back=new Quaternion();
 const linked=rig.data.root==='p_cf_bot_yamato00'&&assembly.doc.clip==='Default_Loop_001';
 const skirt=points.filter(p=>!p.fixed&&rig.bones.includes(p.bone)).map(p=>{
  const forward=/^cf_j_sk_(00|01|07)_/.test(p.root.bone.userData.svsBone);
  // The linked hakama panels otherwise pull the very soft front chains
  // through the thighs again after a few frames of continuous playback.
  if(linked&&forward)p.restore=Math.max(p.restore,.3);
  return {p,rotation:forward?front:back}
 });
 return ()=>{
  down.set(0,-1,0).transformDirection(base.node.matrixWorld);
  tilt.set(0,-1,0).transformDirection(waist.matrixWorld);
  swing.setFromUnitVectors(tilt,down);
  // Let the rear panels follow the hips more closely than the front.
  front.identity().slerp(swing,linked?1.35:1.25);
  back.identity().slerp(swing,.12);
  for(const {p,rotation} of skirt)p.to.sub(p.root.to).applyQuaternion(rotation).add(p.root.to);
 }
}

// The long Yamato panels are authored with the arms extended. Their
// collision-disabled chains otherwise point through the waist when lowered.
// Keep the sewn anchors and lengths. Swing the free fabric towards gravity
// and give it room to clear the sash, tapering the offset at the hem.
function sleeveClearance(assembly,points){
 const rig=assembly.units.get('gloves')?.cloth;
 if(rig?.data.root!=='p_cf_gloves_yamato00'||assembly.doc.motion?.clearance===false||
    !assembly.units.get('gloves').meshes.some(m=>m.visible))return;
 const base=assembly.units.get('base'),side=vec(),down=vec(),front=vec(),direction=vec();
 const sleeves=points.filter(p=>!p.fixed&&rig.bones.includes(p.bone)).map(p=>{
  const sign=p.root.bone.parent.userData.svsBone.includes('_L_')?1:-1;
  return {p,sign,restore:p.restore}
 });
 return ()=>{
  down.set(0,-1,0).transformDirection(base.node.matrixWorld);
  side.set(1,0,0).transformDirection(base.node.matrixWorld);
  front.set(0,0,1).transformDirection(base.node.matrixWorld);
  for(const {p,sign,restore} of sleeves){
   direction.subVectors(p.to,p.root.to);
   const length=direction.length();
   if(length<1e-7)continue;
   const weight=MathUtils.smoothstep(-sign*direction.dot(side)/length,.05,.65);
   p.restore=Math.max(restore,.25*weight);
   if(!weight)continue;
   direction.multiplyScalar(1/length).lerp(down,weight).addScaledVector(side,sign*(.54-.60*p.depth)*weight)
    .addScaledVector(front,(.76-.37*p.depth)*weight).normalize();
   p.to.copy(p.root.to).addScaledVector(direction,length);
  }
 }
}

// Both sailor scarf tails run down one chain. Body colliders leave a gap
// at the centre of the blouse. Sample the shirt under the knot and tips
// so the clearance follows both body edits and bends at the waist.
function scarfClearance(assembly,points){
 const top=assembly.units.get('top'),rig=top?.cloth;
 if(rig?.data.root!=='p_cf_top_sailor_00'||assembly.doc.motion?.clearance===false)return;
 const chain=points.filter(p=>rig.bones.includes(p.bone));
 if(chain.length!==5)return;
 const mesh=top.meshes[0],{position,skinIndex}=mesh.geometry.attributes;
 const upper=[],lower=[];
 // Locate two narrow strips in the bind mesh, excluding the moving
 // scarf itself. The two surfaces share one mesh and material.
 for(let i=0;i<position.count;i++){
  if(rig.bones.includes(mesh.skeleton.bones[skinIndex.getX(i)]))continue;
  const x=Math.abs(position.getX(i)),y=position.getY(i),z=position.getZ(i);
  if(x<.04&&y>1.245&&y<1.28&&z>.09)upper.push(i);
  if(x<.022&&y>1.105&&y<1.15&&z>.07)lower.push(i);
 }
 if(!upper.length||!lower.length)return;
 const forward=vec(),normal=vec(),v=vec();
 const [root,first,second,third,tip]=chain;
 const depth=indices=>{
  let z=-Infinity;
  for(const i of indices)z=Math.max(z,mesh.getVertexPosition(i,v).applyMatrix4(mesh.matrixWorld).sub(root.to).dot(forward));
  return z
 };
 // Keep the original link length. The first two links follow the slope
 // of the shirt. Below the fold only limit motion into the fabric.
 let slope;
 for(const p of [first,second,third,tip]){
  const upperLink=p===first||p===second;
  const axis=upperLink?normal:forward;
  p.clearScarf=(dir,length)=>{
   const min=upperLink?slope:clamp((p.front-v.subVectors(p.parent.pos,root.pos).dot(forward))/length,-1,.8);
   const d=dir.dot(axis);
   if(d<min)dir.addScaledVector(axis,-d).setLength(Math.sqrt(1-min*min)).addScaledVector(axis,min);
  };
 }
 return ()=>{
  const spine=rig.roots[0].anchor.matrixWorld;
  forward.set(0,0,1).transformDirection(spine);
  normal.subVectors(second.to,root.to).cross(v.set(1,0,0).transformDirection(spine)).normalize();
  const reach=v.subVectors(second.to,root.to).dot(forward);
  // The upper span is two 50 mm links. Scale the offsets from the
  // skinned fabric to the chain along with the character.
  const span=second.to.distanceTo(root.to),scale=span/.1;
  const chest=depth(upper),waist=depth(lower);
  slope=clamp((chest-reach+.004*scale)/span,.025,.32);
  third.front=chest+.012*scale;
  tip.front=waist+.016*scale;
 }
}

function clothSimulation(assembly,physics){
 const rigs=[];
 for(const unit of assembly.units.values())if(unit.cloth){
  unit.cloth.restore();
  const active=unit.cloth.data.patches.some(p=>unit.meshes[p.mesh].visible&&!unit.meshes[p.mesh].userData.hemRenderer);
  for(const {bone} of unit.cloth.roots)bone.visible=active;
  if(active&&unit.cloth.data.groups.length)rigs.push(unit.cloth);
 }
 if(!rigs.length)return null;
 const motion=assembly.doc.motion??{},enabled=motion.physics!==false;
 const {points,links,bodies}=build(rigs,physics,assembly.units.get('base'),motion.clearance!==false);
 const settleSkirt=skirtClearance(assembly,points);
 const settleSleeves=sleeveClearance(assembly,points);
 const settleScarf=scarfClearance(assembly,points);
 const stats={enabled,chains:points.filter(p=>p.fixed&&points.some(c=>c.parent===p&&!c.fixed)).length,
  nodes:points.length,colliders:bodies.length,links:links.length,steps:0,contacts:0,resets:0,maxOffset:0};
 const diff=vec(),dir=vec(),axis=vec(),temp=vec(),inverse=new Matrix4(),rotation=new Quaternion();
 let last=null,remainder=0;
 // Positions and distances are in posed world units. The authored local
 // translation and scale of each bone remain unchanged, including on export.
 function limit(p){
  const origin=p.parent.pos;
  axis.subVectors(p.target,p.parent.target);
  const length=axis.length();
  if(length<1e-7){p.pos.copy(origin);return}
  axis.divideScalar(length);
  dir.subVectors(p.pos,origin);
  if(dir.lengthSq()<1e-12)dir.copy(axis);
  else dir.normalize();
  const dot=dir.dot(axis);
  if(dot<p.cos){
   dir.addScaledVector(axis,-dot).normalize().multiplyScalar(p.sin).addScaledVector(axis,p.cos).normalize();
  }
  p.clearScarf?.(dir,length);
  p.pos.copy(origin).addScaledVector(dir,length);
 }
 function collide(p){
  let hit=false;
  for(const c of p.bodies){
   diff.subVectors(p.pos,c.a);
   if(diff.lengthSq()>(c.bound+p.radius)**2)continue;
   const t=clamp(diff.dot(c.line)*c.invLengthSq,0,1);
   diff.addScaledVector(c.line,-t);
   // The particle center is already offset from the garment surface by the
   // authored bone skinning. Adding the full cloth radius again makes the
   // pelvis collider push the upper skirt too far out. Keep half as a small
   // collision margin so the cloth still clears the body without the balloon
   // silhouette at the hips.
   const radius=c.radius+c.change*t+p.radius*collisionRadiusScale,distSq=diff.lengthSq();
   if(distSq>=radius*radius)continue;
   if(distSq<1e-14)diff.set(0,0,1);
   const distance=Math.sqrt(distSq);
   p.pos.addScaledVector(diff.normalize(),radius-distance);
   hit=true;
  }
  return hit
 }
 function tick(t){
  for(const c of bodies)c.update(t);
  for(const p of points){
   temp.lerpVectors(p.from,p.to,t);
   p.travel.subVectors(temp,p.target);p.target.copy(temp);
   if(p.fixed||!enabled){p.pos.copy(p.target);continue}
   p.old.copy(p.pos);
   p.pos.addScaledVector(p.root.travel,p.move)
    .addScaledVector(diff.subVectors(p.travel,p.root.travel),p.rotation)
    .addScaledVector(p.velocity,p.attenuation).addScaledVector(p.gravity,step*step);
   p.pos.lerp(p.target,p.restore);
  }
  for(let iteration=0;iteration<3;iteration++){
   for(const {a,b,length,stiffness} of links){
    diff.subVectors(a.pos,b.pos);
    const distance=diff.length();
    if(distance<1e-8)continue;
    const scale=a.root.bone.matrixWorld.getMaxScaleOnAxis();
    const k=(distance-length*scale)*stiffness/(distance*(a.invMass+b.invMass));
    a.pos.addScaledVector(diff,-k*a.invMass);b.pos.addScaledVector(diff,k*b.invMass);
   }
   for(const p of points)if(!p.fixed){
    limit(p);
    if(collide(p)){
     limit(p);
     if(iteration===2){p.contact=true;stats.contacts++;}
    }
   }
  }
  for(const p of points)if(enabled&&!p.fixed){
   p.velocity.subVectors(p.pos,p.old).addScaledVector(p.root.travel,-p.move)
    .addScaledVector(diff.subVectors(p.travel,p.root.travel),-p.rotation).clampLength(0,p.limit*step);
   if(p.contact){
    if(p.velocity.length()<p.staticFriction*step)p.velocity.setScalar(0);
    else p.velocity.multiplyScalar(1-p.friction);
    p.contact=false;
   }
  }
 }
 function pose(){
  let furthest=0;
  for(const p of points){
   // Carry the unresolved fraction of the host motion between fixed ticks.
   p.output.subVectors(p.pos,p.target).add(p.to);
   if(p.fixed)continue;
   furthest=Math.max(furthest,p.pos.distanceToSquared(p.target));
   const parent=p.parent.bone;
   inverse.copy(parent.parent.matrixWorld).invert();
   dir.subVectors(p.output,p.parent.output).transformDirection(inverse);
   axis.copy(p.bone.position).multiply(parent.scale).applyQuaternion(p.parent.rest).normalize();
   if(axis.lengthSq()&&dir.lengthSq()){
    rotation.setFromUnitVectors(axis,dir);
    parent.quaternion.copy(p.parent.rest).premultiply(rotation).normalize();
    parent.updateMatrix();
    parent.matrixWorld.multiplyMatrices(parent.parent.matrixWorld,parent.matrix);
   }
  }
  stats.maxOffset=Math.sqrt(furthest);
  for(const rig of rigs)for(const {bone} of rig.roots)bone.updateMatrixWorld(true);
 }
 function sample(seconds,period=0){
  stats.steps=stats.contacts=0;
  // With dynamics off, clearance can still project a static pose without
  // inheriting velocity from the preceding frame or advancing a clock.
  if(!enabled&&!bodies.length)return stats;
  for(const p of points)p.to.setFromMatrixPosition(p.bone.matrixWorld);
  settleSkirt?.();
  settleSleeves?.();
  settleScarf?.();
  for(const c of bodies)c.read();
  const dt=last===null?0:seconds-last+(period&&seconds<last?period:0);
  // Do not try to integrate an arbitrary timeline seek or a long tab stall.
  if(!enabled||last===null||dt<0||dt>maxSteps*step+1e-7||points.some(p=>p.fixed&&p.from.distanceToSquared(p.to)>.09)){
   remainder=0;if(enabled)stats.resets++;
   for(const p of points){
    p.pos.copy(p.to);p.target.copy(p.to);p.from.copy(p.to);p.velocity.setScalar(0);
   }
   tick(1);stats.steps=enabled?1:0;
   // A correction on a seek is not a swing impulse.
   if(settleScarf)for(const p of points)if(p.clearScarf)p.velocity.setScalar(0);
  }else {
   const total=remainder+dt;
   const ticks=Math.min(maxSteps,Math.floor(total*hz+1e-7));
   if(ticks){
    for(let i=1;i<=ticks;i++)tick(clamp((i*step-remainder)/dt,0,1));
   }
   remainder=Math.max(0,total-ticks*step);
   stats.steps=ticks;
  }
  last=seconds;
  for(const p of points)p.from.copy(p.to);
  for(const c of bodies)c.commit();
  pose();
  return stats
 }
 // Read-only by convention, consumed synchronously by the optional developer
 // overlay. Keep solver objects out of character documents and frame stats.
 return {sample,stats,inspect:()=>({points,links,bodies,step}),restore(){for(const rig of rigs)rig.restore();}}
}

export { clothSimulation };
