import { applyHairTint } from '../../Engine/Hair/hair-tint.mjs';
import * as T from 'three';
import { shaderFor } from '../../../Shaders/Registry/index.mjs';
import { clothChannels, hairChannels, texKeys } from '../../Shared/document.mjs';

const textureKey=(part,index,key)=>[part.slot,index,key].join('|');

function activeMaterial(slot,edit,light,hair,cloth,shader){
 const src=slot.source,unlit=light.shadowMode==='none'||(edit.unlit??!!src.isMeshBasicMaterial);
 // Always keep the loaded material immutable. A physical material may have
 // extensions that would be lost by projecting it onto a standard one.
 const standard=!src.isMeshBasicMaterial&&!src.isMeshStandardMaterial;
 const toon=!unlit&&shader.supports?.(src,edit);
 // Rebuild the unlit outline passes together with their MToon surfaces.
 // Sorting opaque draws by material id must stay stable after a mode switch.
 let mode=toon?(hair?'mtoon-hair':cloth?'mtoon-'+Object.keys(cloth.maps).join('-'):'mtoon'):unlit?'unlit-'+light.style:'lit-'+light.style;
 if(shader.portrait)mode+=':'+(
  light.shadowMode==='none'?'off':edit.role+':'+(hair?'hair':cloth?'cloth:'+Object.keys(cloth.maps).join('-'):'base')
 );
 if(slot.active===src||slot.mode!==mode){
  if(slot.active!==src)slot.active.dispose();
  if(!toon&&(!unlit&&!standard&&src.isMeshStandardMaterial||unlit&&src.isMeshBasicMaterial))slot.active=src.clone();
  else {
   const m=toon?shader.create(hair,cloth):unlit?new T.MeshBasicMaterial():new T.MeshStandardMaterial();
   for(const k of ['name','vertexColors','color','opacity','transparent','alphaTest','side','depthWrite','flatShading',...texKeys]){
    if(k in m&&k in src)m[k]=src[k]?.isColor?src[k].clone():src[k];
   }
   slot.active=m;
  }
  slot.unlit=unlit;slot.mode=mode;
 }
 return slot.active
}
function applyAppearance(u,p,textures,wireframe,light,compositor,slotColors){
 // SVS keeps a portable base material for GLB export and unmatched parts.
 const materialMap=new Map(),shader=shaderFor(light.style);
 for(const m of u.settings){
  const edit=p.materials[m.id]||{},src=m.source;
  const hair=edit.role==='hair'&&edit.map&&edit.hairGloss&&edit.hairCap&&edit.hairRamp?
   {size:edit.glossSize??.5,front:p.slot==='front',color:edit.glossColor,...Object.fromEntries(hairChannels.map(k=>[k,textures.get(textureKey(p,m.id,k))?.texture]))}:null;
  const cloth=edit.role==='clothes'&&edit.map&&edit.clothParams?{
   params:edit.clothParams,maps:Object.fromEntries(clothChannels.filter(ch=>edit[ch]).map(ch=>[ch,textures.get(textureKey(p,m.id,ch)).texture]))
  }:null;
  const active=activeMaterial(m,edit,light,hair,cloth,shader);
  if(p.materials[0]?.role==='hair'&&p.prefab?.startsWith('samples.')){
   // The native eye and eyebrow passes tag only the visible fragments.
   // Use the same stencil rule on additional hairstyles in the host scene.
   active.stencilWrite=!!shader.portrait&&light.shadowMode!=='none';
   active.stencilFunc=T.GreaterStencilFunc;active.stencilRef=1;
   active.stencilFail=active.stencilZFail=active.stencilZPass=T.KeepStencilOp;
  }
  // Eye decals have their own silhouettes. The supplied hairstyles already
  // include a thin, inverted glTF shell. Expand only the real hair surface.
  active.caSkipOutline=edit.role==='lashes'||edit.role==='eyes'||
   (p.materials[0]?.role==='hair'&&m.id===1&&edit.unlit===true);
  const prior=[active.transparent,active.side,active.alphaTest>0,active.wireframe];
  if(edit.color)active.color.set(edit.color);else active.color.copy(src.color);
  for(const k of ['side','opacity','alphaTest'])active[k]=edit[k]??src[k];
  if(active.isMeshStandardMaterial){
   active.roughness=edit.roughness??src.roughness??.82;
   active.metalness=edit.metalness??src.metalness??0;
  }
  active.transparent=edit.alphaMode==='blend'||edit.alphaMode!=='mask'&&(active.opacity<1||(!edit.alphaMode&&src.transparent)||!!edit.alphaMap&&active.alphaTest===0);
  if(active.normalScale){
   if(edit.normalScale!==undefined)active.normalScale.set(edit.normalScale,edit.normalScale);
   else if(src.normalScale)active.normalScale.copy(src.normalScale);
   else active.normalScale.set(1,1);
  }
  active.depthWrite=src.depthWrite&&!(active.transparent&&!src.transparent);
  active.wireframe=wireframe;
  let rebuild=prior.some((v,i)=>v!==[active.transparent,active.side,active.alphaTest>0,active.wireframe][i]);
  for(const k of texKeys){
   if(!(k in active))continue;
   let tex=edit[k]?textures.get(textureKey(p,m.id,k)).texture:(edit[k]===null?null:src[k]??null);
   if(k==='map'&&compositor){
    if(edit.layerMask)tex=compositor.compose(m,tex,textures.get(textureKey(p,m.id,'layerMask')).texture,edit.tints,!!cloth&&shader.clothZones);
    else compositor.release(m);
   }
   if(tex!==active[k]){active[k]=tex;rebuild=true;}
  }
  if(edit.role==='hair')applyHairTint(active,edit,hair?.hairExtra,slotColors,textures.get(textureKey(p,m.id,'hairPigment'))?.texture);
  if(active.emissive){
   active.emissiveIntensity=edit.emissiveIntensity??src.emissiveIntensity??1;
   if(edit.emissive)active.emissive.set(edit.emissive);else if(src.emissive)active.emissive.copy(src.emissive);else active.emissive.set(0);
   if(!edit.emissive&&edit.emissiveMap&&active.emissive.getHex()===0)active.emissive.set(0xffffff);
  }
  if(rebuild)active.needsUpdate=true;
  shader.apply?.(active,light,edit.role,p.slot,hair,cloth);
  materialMap.set(src,active);
 }
 for(const [mesh,original] of u.originals){
  mesh.material=Array.isArray(original)?original.map(m=>materialMap.get(m)):materialMap.get(original);
 }
 // The portrait shadow camera follows the head. Restrict occluders and
 // receivers to the skin samples so imported models retain their own flags.
 const portrait=shader.portrait&&light.shadowMode!=='none';
 if(p.prefab==='samples.head'&&u.meshes[0])u.meshes[0].castShadow=portrait;
 if(p.prefab==='samples.base'&&u.meshes[0])u.meshes[0].receiveShadow=portrait;
}
function textureFor(image,source,channel,flipY,sampler){
 const tex=new T.Texture();tex.source=image;
 if(source){
  tex.channel=source.channel;tex.offset.copy(source.offset);tex.repeat.copy(source.repeat);tex.center.copy(source.center);
  tex.wrapS=source.wrapS;tex.wrapT=source.wrapT;tex.rotation=source.rotation;
 }
 if(sampler){
  const wrap={repeat:T.RepeatWrapping,clamp:T.ClampToEdgeWrapping,mirror:T.MirroredRepeatWrapping};
  tex.channel=sampler.uv;tex.offset.fromArray(sampler.offset);tex.repeat.fromArray(sampler.scale);tex.rotation=0;tex.center.set(0,0);
  tex.wrapS=wrap[sampler.wrap[0]];tex.wrapT=wrap[sampler.wrap[1]];
  const point=sampler.filter==='nearest';
  tex.magFilter=point?T.NearestFilter:T.LinearFilter;
  tex.generateMipmaps=sampler.mipmaps;tex.anisotropy=sampler.anisotropy;
  tex.minFilter=!sampler.mipmaps?tex.magFilter:point?T.NearestMipmapNearestFilter:
    sampler.filter==='trilinear'?T.LinearMipmapLinearFilter:T.LinearMipmapNearestFilter;
 }
 tex.flipY=sampler?false:source?.flipY??flipY;
 tex.colorSpace=['map','emissiveMap',...clothChannels].includes(channel)?T.SRGBColorSpace:T.NoColorSpace;
 tex.name=channel;tex.needsUpdate=true;return tex
}

export { applyAppearance, textureFor, textureKey };
