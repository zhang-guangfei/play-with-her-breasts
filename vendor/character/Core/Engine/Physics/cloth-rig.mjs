import { Bone, Matrix4 } from 'three';
import { unzlibSync } from 'three/addons/libs/fflate.module.js';
import { assetBytes, bytesOf } from '../../IO/Packages/assets.mjs';
import { demand } from '../../Shared/document.mjs';

// Per-catalog lazy loading. A failed fetch can be retried and the same data
// can back multiple characters. Bones and vertex attributes are per instance.
const downloads=new WeakMap();
async function resolve(entry){
 if(entry.nodes)return entry;
 if(!downloads.has(entry)){
  const pending=assetBytes(entry).then(bytes=>JSON.parse(new TextDecoder().decode(bytes)));
  downloads.set(entry,pending);
  pending.catch(()=>downloads.delete(entry));
 }
 return downloads.get(entry)
}

function weights(mesh,patch,slots){
 const g=mesh.geometry,{skinIndex,skinWeight}=g.attributes,{vertices,count}=patch;
 demand(skinIndex.count===vertices&&skinWeight.count===vertices&&count<=vertices,'服装蒙皮与网格版本不符');
 const index=skinIndex.clone(),weight=skinWeight.clone();
 const raw=unzlibSync(bytesOf(patch.data));
 demand(raw.length===22*count,'服装蒙皮补丁长度无效');
 const view=new DataView(raw.buffer,raw.byteOffset,raw.byteLength);
 let previous=-1;
 for(let i=0;i<count;i++){
  const v=view.getUint16(i*2,true);
  demand(v>previous&&v<vertices,'服装蒙皮顶点无效');
  previous=v;
  let total=0;
  for(let k=0;k<4;k++){
   const joint=raw[2*count+4*i+k],w=view.getFloat32(6*count+16*i+4*k,true);
   demand(joint<slots&&w>=0&&w<=1.0001,'服装骨骼索引或权重无效');
   index.setComponent(v,k,joint);weight.setComponent(v,k,w);total+=w;
  }
  demand(Math.abs(1-total)<1e-4,'服装蒙皮总权重无效');
 }
 // Dispose GPU buffers before switching attributes. A retained, detached
 // unit must continue to work if later attached as a world-space model.
 return active=>{
  g.dispose();
  g.setAttribute('skinIndex',active?index:skinIndex);
  g.setAttribute('skinWeight',active?weight:skinWeight);
 }
}

async function prepareCloth(entry,unit,base,bindings){
 if(unit.cloth?.base===base)return unit.cloth;
 const data=await resolve(entry);
 const roots=[],bones=[],bind=[],world=[],rest=[];
 for(const [name,parent,transform] of data.nodes){
  const anchor=typeof parent==='string'?base.names.get(parent):null;
  const host=anchor||bones[parent];
  demand(host&&transform.length===16&&transform.every(Number.isFinite),'找不到服装挂点 '+parent);
  const bone=new Bone();
  bone.name=unit.slot+'_'+name;
  bone.userData.svsBone=name;
  bone.matrix.fromArray(transform).decompose(bone.position,bone.quaternion,bone.scale);
  bone.quaternion.normalize();bone.updateMatrix();
  // Never query live posed matrices when constructing an inverse bind.
  const origin=anchor?base.rest.get(anchor).world:world[parent];
  const matrix=new Matrix4().multiplyMatrices(origin,bone.matrix);
  world.push(matrix);bind.push(matrix.clone().invert());
  if(anchor)roots.push({anchor,bone});
  else host.add(bone);
  bones.push(bone);
  rest.push(bone.quaternion.clone());
 }
 const patches=data.patches.map(p=>{
  const mesh=unit.meshes[p.mesh],binding=bindings.find(b=>b.mesh===mesh);
  demand(binding?.joints.length===103,'基础骨架与服装不匹配');
  binding.joints=binding.joints.concat(bones);
  binding.inverses=binding.inverses.concat(bind);
  return weights(mesh,p,binding.joints.length)
 });
 return {base,data,bones,rest,roots,
  attach(){
   for(const {anchor,bone} of roots)anchor.add(bone);
   for(const apply of patches)apply(true);
  },
  detach(){
   for(const {bone} of roots)bone.removeFromParent();
   for(const apply of patches)apply(false);
  },
  restore(){
   for(let i=0;i<bones.length;i++)bones[i].quaternion.copy(rest[i]);
  }
 }
}

export { prepareCloth };
