import { PropertyBinding } from 'three';

// Keep separate shape deltas for channels the active clip can overwrite.
// Restore the raw animated value before update because the mixer may skip a
// write for a constant track or for two identical consecutive samples.
function poseLayer(unit,clip){
 const layers=[],installed=new Set(),offsets=new Map();
 let first=0;
 for(const mesh of unit.meshes){
  offsets.set(mesh,first);
  first+=mesh.morphTargetInfluences?.length??0;
 }
 for(const track of clip.tracks){
  const spec=PropertyBinding.parseTrackName(track.name);
  const node=PropertyBinding.findNode(unit.source.root,spec.nodeName);
  if(!node)continue
  const kind=spec.propertyName,key=node.uuid+'/'+kind;
  if(installed.has(key))continue
  installed.add(key);
  if(kind==='morphTargetInfluences'&&node.morphTargetInfluences&&offsets.has(node)){
   const current=node.morphTargetInfluences,raw=current.slice();
   const delta=current.map((v,i)=>v-unit.defaults[offsets.get(node)+i]);
   if(delta.every(v=>v===0))continue
   layers.push({
    restore(){for(let i=0;i<raw.length;i++)current[i]=raw[i];},
    apply(){for(let i=0;i<raw.length;i++){raw[i]=current[i];current[i]+=delta[i];}}
   });
   continue
  }
  const rest=unit.rest.get(node)?.[kind],live=node[kind];
  if(!rest||!live||!['position','quaternion','scale'].includes(kind)||rest.equals(live))continue
  const raw=live.clone();
  const delta=kind==='quaternion'?rest.clone().invert().multiply(live):live.clone();
  if(kind==='position')delta.sub(rest);
  if(kind==='scale')for(const axis of ['x','y','z'])delta[axis]=rest[axis]?delta[axis]/rest[axis]:1;
  layers.push({
   restore(){live.copy(raw);},
   apply(){
    raw.copy(live);
    if(kind==='position')live.add(delta);
    else live.multiply(delta);
   }
  });
 }
 return {restore(){for(const layer of layers)layer.restore();},apply(){for(const layer of layers)layer.apply();}}
}

export { poseLayer };
