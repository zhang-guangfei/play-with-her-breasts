import { unzlibSync } from 'three/addons/libs/fflate.module.js';
import { restoreModel } from './model-filter.mjs';

// The offline page embeds bytes. HTTP builds load only the registered assets
// needed by the current outfit. Both paths end at the same file validators.
function bytesOf(text){
 if(text instanceof Uint8Array)return text;
 if(Uint8Array.fromBase64)return Uint8Array.fromBase64(text);
 const decoded=atob(text),bytes=new Uint8Array(decoded.length);
 for(let i=0;i<bytes.length;i++)bytes[i]=decoded.charCodeAt(i);
 return bytes
}

function embedded(url){
 const id=/^app\/library\/([a-f0-9]{64})\.(?:bin|png)$/.exec(url)?.[1];
 const block=id&&document.getElementById('sss-'+id);
 if(!block)throw Error('离线文件缺少内置资源 · '+url);
 return block.textContent
}

// A new maker character needs several files per garment. Start requests
// together, but let the existing serial installer verify and own each file.
const pending=new WeakMap();
async function assetBytes(entry){
 if(typeof entry==='string'||entry instanceof Uint8Array)return bytesOf(entry);
 if(pending.has(entry)){
  const request=pending.get(entry);pending.delete(entry);return request
 }
 let data;
 if(entry.url&&globalThis.location?.protocol==='file:'){
  data=bytesOf(embedded(entry.url));
 }else if(entry.url&&globalThis.charaSite?.tracks(entry.url)){
  data=await globalThis.charaSite.load(entry);
 }else if(entry.url){
  const response=await fetch(entry.url,{mode:'same-origin',redirect:'error',integrity:entry.integrity});
  if(!response.ok)throw Error('未能读取内置资源 · '+(entry.name??entry.url));
  data=new Uint8Array(await response.arrayBuffer());
 }else data=bytesOf(entry.content);
 if(!entry.codec)return data;
 if(entry.codec==='glb-delta-1')return restoreModel(unzlibSync(data));
 if(entry.codec!=='deflate')throw Error('未知内置资源编码');
 return inflateBytes(data)
}
async function inflateBytes(data){
 if(typeof DecompressionStream==='undefined')return unzlibSync(data);
 const stream=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'));
 return new Uint8Array(await new Response(stream).arrayBuffer())
}

// Pixel prediction is bytewise and reversible, including RGB under zero alpha.
function restorePixels(bytes,filter){
 if(!filter)return bytes;
 if(filter==='delta'){
  for(let i=4;i<bytes.length;i++)bytes[i]+=bytes[i-4];
  return bytes
 }
 if(filter!=='planes'||bytes.length%4)throw Error('未知贴图编码');
 const rgba=new Uint8Array(bytes.length),size=bytes.length/4;
 for(let i=0,j=0;i<size;i++,j+=4){
  rgba[j]=bytes[i];rgba[j+1]=bytes[i+size];
  rgba[j+2]=bytes[i+size*2];rgba[j+3]=bytes[i+size*3];
 }
 return rgba
}
// Keep compressed data only, scoped to this catalog. SVS reads a selected
// mask synchronously during drawing, after the assembly has prepared it.
const pixels=new WeakMap();
async function preparePixels(value){
 if(!value?.url||pixels.has(value))return;
 pixels.set(value,await assetBytes(value));
}
function maskPixels(value){
 if(typeof value==='string')return unzlibSync(bytesOf(value));
 if(value.url&&!pixels.has(value))throw Error('内置贴图尚未加载');
 if(value.url)return restorePixels(unzlibSync(pixels.get(value)),value.filter);
 return restorePixels(unzlibSync(bytesOf(value.data)),value.filter)
}

export { assetBytes, bytesOf, maskPixels, preparePixels, restorePixels };
