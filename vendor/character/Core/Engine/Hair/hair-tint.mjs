import { CanvasTexture, Color } from 'three';

const linear=x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4;
const byte=x=>Math.max(0,Math.min(255,Math.round(255*(x<=.0031308?12.92*x:1.055*x**(1/2.4)-.055))));
const base=[.385342538,.283009171,.246782228].map(linear);
const start=[.259278268,.315686166,.320928305].map(linear);
const end=[.488405854,.488405854,.488405854].map(linear);
const skin=[1,.883376002,.845833897].map(linear);
const root=start.map((v,i)=>v-base[i]),tip=end.map((v,i)=>v-base[i]);
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const rr=dot(root,root),tt=dot(tip,tip),rt=dot(root,tip),denom=rr*tt-rt*rt;
const bound=(v,max)=>Math.max(0,Math.min(v,max));

// A compiled card may no longer have the offline colour masks. Approximate
// the two weights by projecting its linear RGB onto the original ramp at
// plausible shade levels. A direct 3x3 solve is unstable after PNG rounding.
// Keep the small residual (including the scalp blend) when applying edits.
function fit(r,g,b,a,scalp){
 const rgb=[linear(r/255),linear(g/255),linear(b/255)];
 const d=[0,0,0];
 let record,error=Infinity;
 for(let j=0;j<=26;j++){
  const shade=1-j*.01;
  for(let k=0;k<3;k++)d[k]=(rgb[k]/shade-scalp*skin[k])/(1-scalp)-base[k];
  const dr=dot(d,root),dt=dot(d,tip);
  const sr=bound((dr*tt-dt*rt)/denom,.32);
  const st=bound((dt-sr*rt)/tt,.32*(1-sr));
  let diff=0;
  for(let k=0;k<3;k++)diff+=(d[k]-sr*root[k]-st*tip[k])**2;
  // In a tie at 8-bit precision the source masks are much more likely
  // to be fully shaded/lit or at an endpoint than partially blended.
  if(j!==0&&j!==26)diff+=2e-6;
  if(st>.01&&st<.32*(1-sr)-.01)diff+=1e-6;
  const hair=shade*(1-scalp);
  if(diff<error){error=diff;record=[hair*(1-sr-st),hair*sr,hair*st];}
 }
 return {rgb,weights:record,a}
}

const caches=new WeakMap(),sources=new WeakMap();
function prepare(source,extra){
 const {width,height}=source.image;
 // Only the compact baked palettes use this path. Keep arbitrary user
 // images out of the colour-fitting loop and cap the temporary pixel budget.
 if(!width||!height||width*height>1024*1024)return null;
 const canvas=document.createElement('canvas');
 canvas.width=width;canvas.height=height;
 const ctx=canvas.getContext('2d',{willReadFrequently:true});
 let overlay;
 if(extra?.image){
  // Front pieces mix in the scalp colour via md2.B before shading.
  ctx.drawImage(extra.image,0,0,width,height);
  overlay=ctx.getImageData(0,0,width,height).data;ctx.clearRect(0,0,width,height);
 }
 ctx.drawImage(source.image,0,0);
 const image=ctx.getImageData(0,0,width,height),data=image.data;
 const codes=new Uint32Array(data.buffer),indices=new Uint16Array(codes.length);
 const palette=[],keys=new Map();
 for(let i=0;i<codes.length;i++){
  const blue=overlay?overlay[i*4+2]:0,code=codes[i]+blue*4294967296;
  let id=keys.get(code);
  if(id===undefined){
   if(palette.length>=16384)return null;
   const j=i*4;
   id=palette.length;keys.set(code,id);
   palette.push(fit(data[j],data[j+1],data[j+2],data[j+3],.19*blue/255));
  }
  indices[i]=id;
 }
 const map=new CanvasTexture(canvas);
 for(const k of ['channel','colorSpace','flipY','minFilter','magFilter','generateMipmaps','anisotropy','wrapS','wrapT','rotation'])
  map[k]=source[k];
 map.offset.copy(source.offset);map.repeat.copy(source.repeat);map.center.copy(source.center);
 map.name='HairTint';sources.set(map,source);
 const release=()=>{
  source.removeEventListener('dispose',release);caches.delete(source);sources.delete(map);map.dispose();
 };
 source.addEventListener('dispose',release);
 const lut=new Uint8ClampedArray(palette.length*4),packed=new Uint32Array(lut.buffer);
 let last;
 return tints=>{
  const key=tints.join('|');
  if(key===last)return map;
  const delta=tints.map((v,i)=>new Color(v).toArray().map((x,k)=>x-[base,start,end][i][k]));
  for(let i=0;i<palette.length;i++){
   const {rgb,weights:w,a}=palette[i];
   for(let k=0;k<3;k++)lut[i*4+k]=byte(rgb[k]+w[0]*delta[0][k]+w[1]*delta[1][k]+w[2]*delta[2][k]);
   lut[i*4+3]=a;
  }
  for(let i=0;i<codes.length;i++)codes[i]=packed[indices[i]];
  ctx.putImageData(image,0,0);map.needsUpdate=true;last=key;
  return map
 }
}

// Apply before MToon copies its shade texture. A CanvasTexture also follows
// the existing GLB exporter's snapshot path, without shader-only overrides.
function applyHairTint(active,edit,extra,slot,pigment){
 if(edit.role!=='hair'||!active.map||edit.layerMask)return;
 const source=sources.get(active.map)??active.map;
 active.map=source;
 if(edit.tints){
  if(!caches.has(source))caches.set(source,prepare(source,extra));
  const paint=caches.get(source);
  if(paint)active.map=paint(edit.tints);
 }
 if(!slot||!pigment?.image)return;
 const shadow=slot.shadowColor&&slot.shadowColor!=='#4f1d00'?slot.shadowColor:null;
 if(!slot.useMesh&&!slot.useInner&&!shadow)return;
 active.map=overlay(active.map,pigment,slot,shadow);
}

// Read the original R/A strand masks and the G shadow channel once per
// selected part. Edits never feed the last tinted surface back into itself.
const layers=new WeakMap();
function overlay(source,pigment,slot,shadow){
 const id=[source.version,pigment.uuid,slot.useMesh,slot.meshColor,slot.useInner,slot.innerColor,shadow].join('/');
 const prev=layers.get(source);
 if(prev?.id===id)return prev.map;
 const {width:w,height:h}=source.image;
 const canvas=prev?.map.image??document.createElement('canvas');
 canvas.width=w;canvas.height=h;
 const ctx=canvas.getContext('2d',{willReadFrequently:true});
 ctx.drawImage(pigment.image,0,0,w,h);
 const mask=ctx.getImageData(0,0,w,h).data;
 ctx.drawImage(source.image,0,0,w,h);
 const image=ctx.getImageData(0,0,w,h),dst=image.data;
 const colors=[slot.useMesh&&slot.meshColor,slot.useInner&&slot.innerColor,shadow];
 for(const [channel,hex] of colors.entries()){
  if(!hex)continue;
  const tint=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
  for(let i=0;i<dst.length;i+=4){
   const a=mask[i+channel]/255;
   if(!a)continue;
   for(let k=0;k<3;k++)dst[i+k]+=(tint[k]-dst[i+k])*a;
  }
 }
 ctx.putImageData(image,0,0);
 const map=prev?.map??new CanvasTexture(canvas);
 if(!prev){
  for(const key of ['colorSpace','flipY','minFilter','magFilter','wrapS','wrapT','anisotropy'])map[key]=source[key];
  map.name='HairHighlights';sources.set(map,sources.get(source)??source);
  const release=()=>{source.removeEventListener('dispose',release);layers.delete(source);map.dispose();};
  source.addEventListener('dispose',release);
 }
 map.needsUpdate=true;layers.set(source,{id,map});return map
}

export { applyHairTint };
