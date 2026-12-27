import { applySvsPose } from '../Motion/svs-poses.mjs';
import { createMotion } from '../Motion/motion.mjs';
import { prepareCloth } from '../Physics/cloth-rig.mjs';
import { clothSimulation } from '../Physics/cloth-simulation.mjs';
import { facialSourceIds, applyFacials } from '../Expression/face-pose.mjs';
import { updateGagEyes } from '../Expression/gag-eyes.mjs';
import { prepareStamps, syncNails } from '../Body/makeup.mjs';
import { preparePixels } from '../../IO/Packages/assets.mjs';
import { prepareStyleMasks } from '../Character/styles.mjs';
import { applyCoverage, fittedTop } from '../Parameters/coverage.mjs';
import { prepareHem, resetHem } from '../Clothes/shirt-hems.mjs';
import { garmentContact } from '../Collision/garment-contact.mjs';
import * as T from 'three';
import { textureKey, textureFor, applyAppearance } from '../../Renderer/Materials/appearance.mjs';
import { checkLayers } from '../../Renderer/Materials/compositor.mjs';
import { poseLayer } from '../Expression/pose.mjs';
import { sculptTarget } from '../Body/deform.mjs';
import { readModel, writeModel } from '../../IO/Models/models.mjs';
import { decodeTexture, indexScene, indexed } from '../../Automation/Validation/inspection.mjs';
import { checked, demand, resourceChannels, slotName } from '../../Shared/document.mjs';
import { solveParameters, blendExpression } from '../Parameters/parameters.mjs';
import { effectiveBodyValues } from '../Parameters/wear-values.mjs';
import { svsPoses } from '../Motion/clip-list.mjs';

const radians=T.MathUtils.degToRad;
const identity=p=>p.scale===1&&[...p.position,...p.rotation].every(v=>v===0);
const nearMatrix=(a,b)=>a.elements.every((v,i)=>Math.abs(v-b.elements[i])<=1e-4*(1+Math.abs(v)));
const parentBone=o=>{for(let p=o.parent;p;p=p.parent)if(p.isBone)return p;return null};
const nameOf=o=>o?.userData?.name||o?.name||'';

function makeUnit(source,part,compositor){
 const node=new T.Group(),{root,morphs}=source;
 node.name='slot_'+part.slot;node.add(root);node.updateMatrixWorld(true);
 const index=indexScene(source),{meshes,bones,materials}=index;
 const names=new Map(),rest=new Map(),skins=new Map(),originals=new Map(),inverses=new Map();
 // A rig may also expose unweighted rotation pivots above the weighted
 // joints. Keep those out of skin matching and the bone count.
 const controls=new Set(bones),weightedNames=new Set(bones.map(nameOf));
 for(const b of bones)for(let p=b.parent;p&&p!==node;p=p.parent){
  const id=p.userData.transformPathID;
  if(!p.isBone&&!weightedNames.has(nameOf(p))&&(p.userData.charaAutoJoint===true||
    typeof id==='string'&&/^-?\d{1,19}$/.test(id)))controls.add(p);
 }
 for(const b of controls){
  const name=nameOf(b);
  if(name)names.set(name,names.has(name)?null:b);
  rest.set(b,{position:b.position.clone(),quaternion:b.quaternion.clone(),scale:b.scale.clone(),world:b.matrixWorld.clone()});
 }
 for(const m of meshes){
  originals.set(m,m.material);
  if(m.isSkinnedMesh){
   const s=m.skeleton;
   skins.set(m,s);
   s.bones.forEach((b,i)=>{
    const list=inverses.get(b)||[];list.push(s.boneInverses[i]);inverses.set(b,list);
   });
   m.frustumCulled=false;
  }
 }
 const settings=materials.map((m,i)=>({
  id:i,name:indexed(m.name,'材质',i),source:m,active:m,unlit:!!m.isMeshBasicMaterial,keys:Object.keys(m).filter(k=>m[k]?.isTexture)
 }));
 const defaults=morphs.map(m=>m.value);
 const unit={id:part.asset,slot:part.slot,node,source,...index,names,rest,skins,inverses,originals,settings,defaults,linked:[],sculpt:null,sculptIndex:null,
  get anchors(){return [...names.keys()].filter(key=>names.get(key))},
  detach(){
   resetHem(unit);
   unit.cloth?.detach();unit.cloth=null;
   node.removeFromParent();
   for(const [mesh,s] of skins)mesh.skeleton=s;
   for(const s of unit.linked)s.dispose();unit.linked=[];
  },
  releaseMaterials(){
   for(const m of settings){
    compositor?.release(m);
    if(m.active!==m.source){m.active.dispose();m.active=m.source;}
   }
   for(const [mesh,original] of originals)mesh.material=original;
  },
  dispose(){
   unit.detach();unit.sculpt?.reset();unit.gag?.dispose();
   if(unit.nails)for(const n of unit.nails.values())n.dispose();
   unit.releaseMaterials();
   source.dispose();node.clear();
  }
 };
 return unit
}
function linkPlan(u,base,p){
 if(p.mode==='world')return {};
 demand(base,'请先载入基础模型。');
 if(p.mode==='socket'){
  const bone=base.names.get(p.anchor);
  demand(bone,'基础模型找不到唯一挂点「'+p.anchor+'」。');
  return {parent:bone}
 }
 demand(identity(p),'共享骨架使用基础模型的坐标，请先重置该部件的变换。');
 demand(u.skins.size>0&&base.skins.size>0,'共享骨架需要两个带蒙皮的模型。');
 const bindings=[];
 for(const [mesh,s] of u.skins){
  const joints=s.bones.map((b,i)=>{
   const name=nameOf(b),dst=base.names.get(name);
   demand(dst&&u.names.get(name)===b,'骨骼缺失或重名 · '+(name||'未命名骨骼'));
   demand(nameOf(parentBone(b))===nameOf(parentBone(dst)),'骨骼父级不同 · '+name);
   demand(nearMatrix(u.rest.get(b).world,base.rest.get(dst).world),'骨骼初始姿态不同 · '+name);
   demand(base.inverses.get(dst)?.some(m=>nearMatrix(m,s.boneInverses[i])),'逆绑定矩阵不同 · '+name);
   return dst
  });
  bindings.push({mesh,joints,inverses:s.boneInverses});
 }
 return {bindings}
}

class Assembly {
 constructor(lib,looks){
  this.looks=looks;
  this.physics=looks?.physics;
  this.hems=looks?.hems;
  this.skirtTypes=new Map(looks?.catalog?.filter(r=>r.slot==='bottom'&&r.skirtType).map(r=>[r.p.asset,r.skirtType])??[]);
  this.gagEyes=looks?.gagEyes;
  this.coverage=looks?.coverage;
  this.fullLength=new Set(looks?.catalog?.filter(r=>r.coversBottom).map(r=>r.p.asset));
  this.openHems=new Set(looks?.catalog?.filter(r=>r.openHem).map(r=>r.p.asset));
  this.layerOver=new Map(looks?.catalog?.filter(r=>r.layerOver).map(r=>[r.p.asset,r.layerOver]));
  this.garmentOptions=new Map(looks?.catalog?.filter(r=>r.options?.some(list=>list.length)).map(r=>[r.p.asset,r.options])??[]);
  this.lib=lib;this.group=new T.Group();this.group.name='charaAuto';
  this.units=new Map();this.textures=new Map();this.wireframe=false;this.serial=0;
  this.warnings=[];this.doc=null;this.rig={};
  // Light-space shadows depend on the posed assembly, never the viewer.
  this.poseRevision=0;this.managedSkins=new WeakSet();
 }
 get visible(){
  let found=false;this.group.traverseVisible(n=>{if(n.isMesh)found=true;});return found
 }
 get stats(){
  const count={meshes:0,vertices:0,triangles:0,bones:0,morphs:0};
  const bones=new Set();
  for(const u of this.units.values()){
   count.morphs+=u.source.morphs.length;
   if(u.cloth)for(const bone of u.cloth.bones)bones.add(bone);
   if(!u.linked.length)for(const bone of u.bones)bones.add(bone);
  }
  // Count the geometry exported after outfit visibility and body coverage are applied.
  this.group.traverseVisible(mesh=>{
   if(!mesh.isMesh)return;
   const g=mesh.geometry,n=mesh.isInstancedMesh?mesh.count:1;
   count.meshes++;
   count.vertices+=g.attributes.position.count*n;
   count.triangles+=Math.floor((g.index?.count??g.attributes.position.count)/3)*n;
  });
  count.bones=bones.size;return count
 }
 // Decode into a candidate graph first. A rejected change never replaces the last good scene.
 async sync(doc){
  checked(doc);this.lib.check(doc);
  const tag=++this.serial,next=new Map(),textures=new Map(),fresh=[],plans=new Map(),sculpts=new Map();
  const cache=this.garments,borrowed=new Map();
  const images=new Map([...this.textures.values()].map(t=>[t.id,t.texture.source]));
  const guard=()=>demand(tag===this.serial,'已跳过旧的加载任务。');
  try{
   if(doc.sv){
    // A restored project can bypass paintSkin entirely. The SVS pass
    // still consumes the active alternate style's two-channel mask.
    const style=this.looks?.skin?.styles?.[doc.sv.body?.detailId];
    await Promise.all([prepareStyleMasks(this.looks,doc.sv),prepareStamps(doc.sv.body,this.looks?.female),
     style?.id!==1&&preparePixels(style?.mask)]);
    guard();
   }
   const ordered=[...doc.parts].sort((a,b)=>Number(b.slot==='base')-Number(a.slot==='base'));
   for(const p of ordered){
    let u=this.units.get(p.slot);
    if(!u||u.id!==p.asset){
     const cached=cache?.lookup(p);
     if(cached){
      u=cached.unit;borrowed.set(u,cached.textures);
      if(cached.images)for(const [id,image] of cached.images)images.set(id,image);
      else for(const t of cached.textures.values())images.set(t.id,t.texture.source);
     }else {
      const obj=await readModel(await this.lib.file(p.asset,'model'));
      u=makeUnit(obj,p,this.compositor);fresh.push(u);guard();
     }
    }
    if(p.sculpt!=null){
     const target=p.sculpt===u.sculptIndex?u.sculpt:sculptTarget(u.meshes[p.sculpt]);
     demand(target,'调形需要一个有宽度、高度和深度的独立网格。');
     sculpts.set(p.slot,{target,index:p.sculpt});
    }
    demand(p.hidden.every(i=>u.meshes[i]),'隐藏的网格编号无效。');
    demand(Object.keys(p.morphs).every(i=>u.source.morphs[i]),'形态键编号超出范围。');
    next.set(p.slot,u);
    const base=next.get('base'),plan=linkPlan(u,base,p);
    if(plan.bindings&&this.physics?.base===base.id&&this.physics.rigs[u.id]){
     plan.cloth=await prepareCloth(this.physics.rigs[u.id],u,base,plan.bindings);
     guard();
    }
    if(p.slot==='top'&&this.hems?.[u.id]&&!u.hem){
     u.hem=await prepareHem(this.hems[u.id]);guard();
    }
    plans.set(p.slot,plan);
    for(const [idx,edit] of Object.entries(p.materials)){
     const m=u.settings[idx];demand(m,'材质编号超出范围。');
     const channels=resourceChannels.filter(ch=>edit[ch]);
     // Limit concurrent decode allocations even on imported 8K images.
     const missing=[...new Set(channels.map(ch=>edit[ch]).filter(id=>!images.has(id)))];
     for(let i=0;i<missing.length;i+=3){
      await Promise.all(missing.slice(i,i+3).map(async id=>{
       const image=await decodeTexture(await this.lib.file(id,'texture'));guard();
       images.set(id,new T.Source(image));
      }));
     }
     for(const ch of channels){
      const id=edit[ch];
      const key=textureKey(p,idx,ch),old=(borrowed.get(u)??this.textures).get(key);
      const sampling=edit.sampling?.[ch],signature=JSON.stringify(sampling);
      if(sampling&&ch!=='layerMask')for(const [mesh,material] of u.originals){
       if([material].flat().includes(m.source))demand(mesh.geometry.attributes[sampling.uv?'uv'+sampling.uv:'uv'],'材质贴图缺少指定的 UV 通道。');
      }
      if(old?.id===id&&old.unit===u&&old.signature===signature)textures.set(key,old);
      else {
       const transform=m.source[ch]||(['alphaMap','layerMask'].includes(ch)?m.source.map:null);
       const texture=textureFor(images.get(id),transform,ch,!u.source.sourceJSON,sampling);
       textures.set(key,{id,texture,unit:u,signature});
      }
     }
     if(edit.layerMask){
      const map=edit.map?textures.get(textureKey(p,idx,'map')).texture:edit.map===null?null:m.source.map;
      checkLayers(map,textures.get(textureKey(p,idx,'layerMask')).texture,this.compositor?.renderer.capabilities.maxTextureSize);
     }
    }
   }
   guard();
  }catch(e){
   for(const u of fresh)u.dispose();
   for(const [key,v] of textures)if(v!==(borrowed.get(v.unit)??this.textures).get(key))v.texture.dispose();
   throw e
  }
  this.stop();
  // No changes to live or cached units until the candidate has passed all
  // checks. Retain existing shared skeletons when their joints are unchanged.
  const held=new Set(),attached=new Set(),sameBase=next.get('base')===this.units.get('base');
  for(const [u,entries] of borrowed){
   cache.take(u);
   for(const [key,v] of entries)if(v!==textures.get(key))v.texture.dispose();
  }
  for(const [slot,u] of this.units){
   const plan=plans.get(slot);
   if(next.get(slot)===u&&sameBase&&u.node.parent===(plan.parent||this.group)&&
      u.linked.length===(plan.bindings?.length??0)&&
      (!u.linked.length||plan.bindings.every(({mesh,joints})=>joints.every((b,i)=>mesh.skeleton.bones[i]===b)))){
    attached.add(u);
   }else u.detach();
  }
  for(const [slot,u] of this.units)if(u!==next.get(slot)){
   if(sameBase&&cache?.retain(u,this.textures))held.add(u);
   else u.dispose();
  }
  for(const [key,v] of this.textures)if(v!==textures.get(key)&&!held.has(v.unit))v.texture.dispose();
  cache?.trim(!sameBase);
  this.units=next;this.textures=textures;
  for(const [key,u] of next){
   const brush=sculpts.get(key);
   if(u.sculpt!==brush?.target){
    u.sculpt?.reset();u.sculpt=brush?.target||null;u.sculptIndex=brush?.index??null;
   }
   if(attached.has(u))continue;
   const {parent,bindings,cloth}=plans.get(key);
   (parent||this.group).add(u.node);
   if(cloth){u.cloth=cloth;cloth.attach();}
   for(const {mesh,joints,inverses} of bindings||[]){
    const s=new T.Skeleton(joints,inverses);
    u.linked.push(s);mesh.skeleton=s;
   }
  }
  this.indexRig();
  this.apply(doc);
 }
 indexRig(){
  // Only this adapter knows how a loader represents bones and morphs.
  this.rig=Object.fromEntries([...this.units].map(([slot,u])=>[slot,{
   asset:u.id,joints:[...u.names.keys()].filter(name=>u.names.get(name)),
   shared:!!u.linked.length,morphCount:u.source.morphs.length
  }]));
  for(const unit of Object.values(this.rig))Object.defineProperty(unit,'jointIndex',{value:new Set(unit.joints)});
  // Three counts each shadow, garment and host render as a new frame.
  // The editor controls every pose mutation. Share the palette across passes
  // and camera-only frames, without changing skeletons in the public API.
  if(this.cachePalettes)for(const unit of this.units.values())for(const mesh of unit.skins.keys()){
   const skin=mesh.skeleton;
   if(this.managedSkins.has(skin))continue;
   this.managedSkins.add(skin);
   const update=skin.update.bind(skin);
   let revision=-1;
   skin.update=()=>{
    if(revision===this.poseRevision&&skin.boneTexture)return;
    update();revision=this.poseRevision;
   };
  }
 }
 relight(doc){
  this.doc=doc;
  for(const p of doc.parts){
   const u=this.units.get(p.slot);
   for(const lamp of u.lights)lamp.visible=p.visible&&doc.light.embedded;
   applyAppearance(u,p,this.textures,this.wireframe,doc.light,this.compositor,doc.sv?.slots?.[p.slot]);
  }
 }
 apply(doc,solved,shapeOnly=false){
  this.poseRevision++;
  this.doc=doc;this.warnings=[];
  const base=doc.parts.find(p=>p.slot==='base');
  for(const p of doc.parts){
   const u=this.units.get(p.slot),node=u.node;
   const transform=p.mode==='skin'?base:p;
   node.position.fromArray(transform.position);
   node.rotation.set(...transform.rotation.map(radians));
   node.scale.setScalar(transform.scale);
   if(transform.axisScale)node.scale.fromArray(transform.axisScale).multiplyScalar(transform.scale);
   const opts=doc.library?.id==='samples-0000'&&doc.sv?.slots?.[p.slot]?this.garmentOptions.get(u.id):null;
   const svSlot=opts?doc.sv.slots[p.slot]:null;
   const hidden=new Set(p.hidden);
   for(const [i,m] of u.meshes.entries()){
    let show=!hidden.has(i);
    if(show&&opts&&((svSlot.hideOpt1&&opts[0].includes(m.name))||(svSlot.hideOpt2&&opts[1].includes(m.name))))show=false;
    m.visible=show;
    if(m.isSkinnedMesh)m.boundingBox=m.boundingSphere=null;
   }
   for(const l of u.lights)l.visible=p.visible&&doc.light.embedded;
   for(const [b,t] of u.rest){b.position.copy(t.position);b.quaternion.copy(t.quaternion);b.scale.copy(t.scale);}
   for(const [i,m] of u.source.morphs.entries())m.set(p.morphs[i]??u.defaults[i]);
   if(u.sculpt){
    const values={...doc.values};
    for(const b of doc.bindings)if(b.slot===p.slot)delete values[b.key];
    u.sculpt.apply(values);
   }
   if(!shapeOnly)applyAppearance(u,p,this.textures,this.wireframe,doc.light,this.compositor,doc.sv?.slots?.[p.slot]);
  }
  updateGagEyes(this.units.get('head'),this.gagEyes,facialSourceIds.eyes[doc.facials?.eyes],this.wireframe);
  // A single-part preview keeps mesh edits, garment options and expression
  // switches, even when the part as a whole is hidden or covered below.
  for(const p of doc.parts){
   const u=this.units.get(p.slot);
   u.partMeshes??=new Set();
   u.partMeshes.clear();
   for(const m of u.meshes)if(m.visible){
    u.partMeshes.add(m);
    m.visible=p.visible;
   }
  }
  // Occlusion affects the draw list, never the user's saved wear switches.
  // A skirt or a summer dress remains open at its hem. Keep lower layers
  // beneath it and let the actual surfaces occlude each other.
  if(doc.library?.id==='samples-0000'){
   const visible=slot=>this.units.get(slot)?.meshes.some(m=>m.visible);
   const hide=slot=>{for(const mesh of this.units.get(slot)?.meshes??[])mesh.visible=false;};
   const upper=visible('top')?'top':'innerTop',top=this.units.get(upper);
   const layered=(outer,inner)=>this.layerOver.get(this.units.get(outer)?.id)?.includes(this.units.get(inner)?.id);
   if(upper==='top'&&!layered('top','innerTop'))hide('innerTop');
   if(visible(upper)&&this.fullLength.has(top.id)){
    if(upper==='top')hide('bottom');
    if(!this.openHems.has(top.id))hide('innerBottom');
   }
   if(visible('bottom')&&!this.openHems.has(this.units.get('bottom').id)){
    hide('innerBottom');hide('legwear');
   }
   if(visible('socks')&&!layered('socks','legwear'))hide('legwear');
  }
  syncNails(this,doc);
  this.covered=applyCoverage(this.units,doc,this.coverage,this.skirtTypes);
  const plan=this.plan=solved??solveParameters(doc,this.rig);
  this.bodyValues=plan.bodySprings?effectiveBodyValues(doc):null;
  for(const item of plan.issues){
   this.warnings.push(item.reason==='missing-expression'?'表情缺少目标 · '+item.slot+' #'+item.target:
    slotName(item.slot)+' · '+item.key+' 未找到独立目标 '+item.target);
  }
  const angles=new T.Euler();
  for(const b of plan.drives){
   const u=this.units.get(b.slot);
   const channel=b.kind==='morph'?u.source.morphs[b.target]:u.names.get(b.target);
   const v=b.value;
   if(b.kind==='morph')channel.set(v);
   else if(b.kind==='rotation'&&b.order){
    angles.setFromQuaternion(channel.quaternion,b.order);
    angles[b.axis]+=radians(v);
    channel.quaternion.setFromEuler(angles);
   }else if(b.kind==='rotation')channel.rotation[b.axis]+=radians(v);
   else if(b.kind==='scale')channel.scale[b.axis]=b.additive?channel.scale[b.axis]+v:channel.scale[b.axis]*v;
   else channel.position[b.axis]+=v;
  }
  const eyeShift=plan.drives.find(b=>b.target==='cf_J_Eye_tx_L'&&b.kind==='position'&&b.axis==='y')?.value;
  if(eyeShift)for(const p of doc.parts)if(p.prefab==='samples.glasses')this.units.get(p.slot).node.position.y+=eyeShift;
  this.express();
  this.cloth=clothSimulation(this,this.physics);
  this.motionLayer=this.performanceLayer();
  this.group.updateMatrixWorld(true);
  this.cloth?.sample(0);
 }
 performanceLayer(){
  const {clip,motion={},values}=this.doc;
  if(!clip)return createMotion(this);
  const native=svsPoses.find(o=>o.id===clip),base=this.units.get('base');
  const {strength=1,speed=1}=motion;
  if(!native||!base||!applySvsPose(base,clip,0,strength,values['body.pose']??1)){
   this.warnings.push('动作与当前骨架不匹配。');return createMotion(this)
  }
  const fit=motion.clearance===false?undefined:fittedTop(this.units);
  // Keep a single hair solver and contact probe set for the whole loop.
  const pose=t=>applySvsPose(base,clip,t*speed,strength,values['body.pose']??1);
  return createMotion(this,{period:native.duration/speed,pose,fit,
   clearance:()=>garmentContact(this.group,base,fit,clip,strength)})
 }
 get lookActive(){return !!(this.headFollow?.active||this.motionLayer?.eyesMoving)}
 setViewpoint(point,sampling=false,lookDelta=0){
  const cameraChanged=point?!this.viewpoint?.equals(point):!!this.viewpoint;
  if(!cameraChanged&&!this.lookActive)return;
  if(cameraChanged)this.viewpoint=point?(this.viewpoint??new T.Vector3()).copy(point):null;
  if(!sampling&&!this.mixer&&this.motionLayer?.retarget?.(lookDelta,cameraChanged))this.poseRevision++;
 }
 sample(time,looping=false,lookDelta=0){
  this.poseRevision++;
  this.cloth?.restore();
  const frame=this.motionLayer?.sample(time,lookDelta);
  if(this.cloth&&frame)frame.cloth={...this.cloth.sample(time,looping?this.motionLayer.period:0)};
  return frame
 }
 express(){
  this.expressionRestore=[];
  if(this.doc.facials){applyFacials(this);return}
  for(const t of this.plan.blend){
   const m=this.units.get(t.slot).source.morphs[t.target];
   this.expressionRestore.push([m,m.value]);
   m.set(blendExpression(m.value,t));
  }
 }
 animate(dt){
  if(!this.mixer)return;
  this.poseRevision++;
  for(const [m,value] of this.expressionRestore||[])m.set(value);
  this.cloth?.restore();
  this.pose.restore();this.mixer.update(dt);this.pose.apply();
  this.express();this.group.updateMatrixWorld(true);
  this.cloth?.sample(this.mixer.time);
 }
 setWire(v){
  this.wireframe=v;
  for(const u of this.units.values()){
   for(const m of u.settings)m.active.wireframe=v;
   if(u.gag)u.gag.mesh.material.wireframe=v;
  }
 }
 play(slot,index){
  this.stop();const unit=this.units.get(slot),clip=unit?.source.clips[index];
  demand(clip,'没有可播放的动作。');
  demand(!unit.linked.length,'共享骨架跟随基础模型，请播放基础模型的动作。');
  for(const [m,value] of this.expressionRestore||[])m.set(value);
  this.motionLayer?.restore();
  this.pose=poseLayer(unit,clip);
  this.mixer=new T.AnimationMixer(unit.source.root);this.mixer.clipAction(clip).play();this.playing={slot,index};
  this.animate(0);
 }
 stop(){
  if(this.mixer){this.mixer.stopAllAction();this.mixer.uncacheRoot(this.mixer.getRoot());this.mixer=null;this.playing=null;this.pose=null;
   if(this.doc)this.apply(this.doc);}
 }
 async export(type){
  this.stop();demand(this.visible,'请先显示至少一个网格。');
  const one=this.units.size===1?[...this.units.values()][0]:null;
  const root=one&&identity(this.doc.parts[0])?one.source.root:this.group;
  const clips=one&&!this.doc.parts[0].hidden.length?one.source.clips:[];
  const blob=await writeModel(root,type,clips);
  const check=await readModel(new File([blob],'roundtrip.'+type));
  try{demand(check.stats.triangles>0,'导出回读失败。');}finally{check.dispose();}
  return blob
 }
 dispose(){
  this.serial++;this.stop();this.garments?.trim(true);
  this.cloth=null;
  for(const u of this.units.values())u.detach();
  for(const u of this.units.values())u.dispose();
  for(const v of this.textures.values())v.texture.dispose();
  this.units.clear();this.rig={};this.plan=null;this.textures.clear();this.group.clear();this.compositor?.dispose();
 }
}

export { Assembly };
