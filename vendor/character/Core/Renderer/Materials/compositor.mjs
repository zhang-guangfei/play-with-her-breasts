import * as T from 'three';
import { layerShader } from '../../../Shaders/Shared/layers.mjs';
import { demand } from '../../Shared/document.mjs';

// Materials with the same layers and sampling share an immutable render target. The mask always uses raw, linear data.

const readers=new WeakMap();
const white=['#ffffff','#ffffff','#ffffff'];
const dimensions=t=>[t?.image?.naturalWidth??t?.image?.width,t?.image?.naturalHeight??t?.image?.height];
function maskScale(w,h,mw,mh,limit=8192){
 const max=Math.min(limit,8192);
 demand([w,h,mw,mh].every(n=>Number.isInteger(n)&&n>0&&n<=max)&&mw*mh<=33554432,
  '分区遮罩或基础色尺寸无效，或超过贴图及设备限制。');
 // SVS includes small colour-zone maps (down to 4×4). Accept matching
 // aspect and exact powers of two without allocating an expanded texture.
 const divisor=w/mw;
 demand(mw*h===mh*w&&(divisor===.5||Number.isInteger(divisor)&&(divisor&(divisor-1))===0),
  '分区遮罩需要与基础色等比例，尺寸可为两倍、原尺寸或按 2 的整数次幂缩小。');
 return mw/w
}
function checkLayers(base,mask,limit){
 return maskScale(...dimensions(base),...dimensions(mask),limit)
}
function coordinates(dst,src){
 dst.channel=src.channel;dst.offset.copy(src.offset);dst.repeat.copy(src.repeat);dst.rotation=src.rotation;
 dst.center.copy(src.center);dst.wrapS=src.wrapS;dst.wrapT=src.wrapT;
 dst.generateMipmaps=src.generateMipmaps;dst.minFilter=src.minFilter;dst.magFilter=src.magFilter;dst.anisotropy=src.anisotropy;
}
// Called by the GLB exporter on a material snapshot. Leave the live target attached.
function bakedTexture(texture){
 return readers.get(texture)?.()
}
class Compositor{
 constructor(renderer){
  this.renderer=renderer;
  this.camera=new T.OrthographicCamera(-1,1,1,-1,0,1);
  this.uniforms={base:{value:null},mask:{value:null},scale:{value:1},cloth:{value:false},tints:{value:white.map(c=>new T.Color(c))}};
  this.quad=new T.Mesh(new T.PlaneGeometry(2,2),new T.ShaderMaterial({
   uniforms:this.uniforms,depthTest:false,depthWrite:false,blending:T.NoBlending,toneMapped:false,
   ...layerShader
  }));
  this.quad.frustumCulled=false;
  this.draws=0;this.targets=new Map();this.cache=new Map();
 }
 release(key){
  const t=this.targets.get(key);
  if(!t)return
  this.targets.delete(key);
  if(--t.users===0){
   readers.delete(t.target.texture);t.target.dispose();this.cache.delete(t.tag);
  }
 }
 reset(){
  for(const key of this.targets.keys())this.release(key);
 }
 compose(key,base,mask,colors=white,cloth=false){
  const scale=checkLayers(base,mask,this.renderer.capabilities.maxTextureSize);
  const [w,h]=dimensions(base);
  const descriptor=t=>[t.source.uuid,t.source.version,t.flipY,t.colorSpace,t.channel,...t.offset,...t.repeat,...t.center,t.rotation,
   t.wrapS,t.wrapT,t.minFilter,t.magFilter,t.anisotropy,t.generateMipmaps];
  const tag=JSON.stringify([w,h,scale,descriptor(base),descriptor(mask),...colors,cloth]);
  let record=this.targets.get(key);
  if(record?.tag===tag)return record.target.texture
  const ready=this.cache.get(tag);
  if(ready){
   this.release(key);ready.users++;this.targets.set(key,ready);return ready.target.texture
  }
  if(record&&(record.users>1||record.target.width!==w||record.target.height!==h)){
   this.release(key);record=null;
  }
  if(!record){
   const target=new T.WebGLRenderTarget(w,h,{depthBuffer:false,stencilBuffer:false,
    colorSpace:T.SRGBColorSpace,generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter});
   target.texture.name='TintComposite';
   record={target,tag:'',users:1};this.targets.set(key,record);
   readers.set(target.texture,()=>this.snapshot(target));
  }
  if(tag!==record.tag){
   this.cache.delete(record.tag);
   const renderer=this.renderer,before=renderer.getRenderTarget(),u=this.uniforms;
   u.base.value=base;u.mask.value=mask;u.scale.value=scale;u.cloth.value=cloth;colors.forEach((s,i)=>u.tints.value[i].set(s));
   const xr=renderer.xr.enabled;
   try{
    renderer.xr.enabled=false;coordinates(record.target.texture,base);
    renderer.setRenderTarget(record.target);renderer.render(this.quad,this.camera);
    record.tag=tag;this.cache.set(tag,record);this.draws++;
   }finally{
    renderer.setRenderTarget(before);renderer.xr.enabled=xr;
    u.base.value=null;u.mask.value=null;
   }
  }
  return record.target.texture
 }
 snapshot(target){
  const {width:w,height:h}=target,bytes=new Uint8Array(w*h*4);
  this.renderer.readRenderTargetPixels(target,0,0,w,h,bytes);
  const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
  const context=canvas.getContext('2d');
  context.putImageData(new ImageData(new Uint8ClampedArray(bytes.buffer),w,h),0,0);
  const result=new T.CanvasTexture(canvas);
  result.name='TintComposite';result.flipY=false;result.colorSpace=T.SRGBColorSpace;
  coordinates(result,target.texture);
  return result
 }
 dispose(){this.reset();this.quad.geometry.dispose();this.quad.material.dispose();}
}

export { Compositor, bakedTexture, checkLayers, dimensions, maskScale };
