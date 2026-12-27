import { BufferAttribute } from 'three';
import { unzlibSync } from 'three/addons/libs/fflate.module.js';
import { assetBytes, bytesOf } from '../../IO/Packages/assets.mjs';
import hems from './shirt-hems.generated.mjs';

const states=new WeakMap();
const downloads=new WeakMap();
function decode(spec,original){
 const bytes=unzlibSync(bytesOf(spec.data));
 const result={};
 for(const [name,[offset,size]] of Object.entries(spec.layout)){
  const source=original[name],Type=source.array.constructor;
  const array=new Type(bytes.buffer,bytes.byteOffset+offset,size/Type.BYTES_PER_ELEMENT);
  result[name]=new BufferAttribute(array,source.itemSize,source.normalized);
 }
 return result
}

async function prepareHem(entry){
 if(entry.variants)return entry;
 if(!downloads.has(entry)){
  const pending=assetBytes(entry).then(bytes=>JSON.parse(new TextDecoder().decode(bytes)));
  downloads.set(entry,pending);
  pending.catch(()=>downloads.delete(entry));
 }
 return downloads.get(entry)
}

function resolveHemMode(spec,{shirtType,hasBottom,skirtType}){
 const hasIn=spec.defaultMode==='in'||!!spec.variants?.in;
 const hasOut=spec.defaultMode==='out'||!!spec.variants?.out;
 const hasSkout=spec.defaultMode==='skout'||!!spec.variants?.skout;
 const isInOrder=hasBottom&&shirtType===0;
 const outMode=hasBottom&&skirtType===1&&hasSkout?'skout':hasOut?'out':hasSkout?'skout':'in';
 if(isInOrder)return hasIn?'in':outMode;
 return (hasOut||hasSkout)?outMode:'in'
}

function swapStreams(mesh,g,streams){
 g.dispose();
 for(const key of Object.keys(g.attributes))if(!(key in streams))g.deleteAttribute(key);
 for(const [key,attr] of Object.entries(streams)){
  if(key==='index')g.setIndex(attr);
  else g.setAttribute(key,attr);
 }
 g.computeBoundingBox();g.computeBoundingSphere();
}

function applyHem(mesh,spec,mode){
 if(!spec||mesh.name!==spec.replaces)return false;
 const g=mesh.geometry;
 let state=states.get(mesh);
 if(!state){
  state={original:{...g.attributes,index:g.index},id:mesh.userData.sourceMeshID,
   defaultMode:spec.defaultMode,mode:spec.defaultMode,decoded:{}};
  states.set(mesh,state);
 }
 if(state.mode===mode)return mode!==spec.defaultMode;
 const isDefault=mode===spec.defaultMode;
 const streams=isDefault?state.original:(state.decoded[mode]??=decode(spec.variants[mode],state.original));
 swapStreams(mesh,g,streams);
 if(isDefault){
  mesh.userData.sourceMeshID=state.id;
  delete mesh.userData.hemRenderer;
 }else {
  const v=spec.variants[mode];
  mesh.userData.sourceMeshID=v.pathID;
  mesh.userData.hemRenderer=v.renderer;
 }
 state.mode=mode;
 return !isDefault
}

function resetHem(unit){
 for(const mesh of unit.meshes){
  const state=states.get(mesh);
  if(!state)continue;
  if(state.mode!==state.defaultMode){
   swapStreams(mesh,mesh.geometry,state.original);
   mesh.userData.sourceMeshID=state.id;
   delete mesh.userData.hemRenderer;
  }
  states.delete(mesh);
 }
}

// Keep the mesh name and geometry identity used by the SVS material, ink
// and shadow passes. The loader remains the owner of this one geometry.
// The actual renderer and source mesh ID travel with the exported GLB.
function looseHem(mesh,asset,loose){
 const spec=hems[asset];
 if(!spec||mesh.name!==spec.replaces)return false;
 const g=mesh.geometry;
 let state=states.get(mesh);
 if(!state){
  state={original:{...g.attributes,index:g.index},id:mesh.userData.sourceMeshID,loose:false};
  states.set(mesh,state);
 }
 if(state.loose===loose)return loose;
 if(loose)state.outer??=decode(spec,state.original);
 const streams=loose?state.outer:state.original;
 g.dispose();
 for(const [key,attr] of Object.entries(streams)){
  if(key==='index')g.setIndex(attr);
  else g.setAttribute(key,attr);
 }
 mesh.userData.sourceMeshID=loose?spec.pathID:state.id;
 if(loose)mesh.userData.hemRenderer=spec.renderer;
 else delete mesh.userData.hemRenderer;
 state.loose=loose;
 g.computeBoundingBox();g.computeBoundingSphere();
 return loose
}

export { applyHem, looseHem, prepareHem, resetHem, resolveHemMode };
