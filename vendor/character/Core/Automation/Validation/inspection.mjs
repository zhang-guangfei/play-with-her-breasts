import { demand } from '../../Shared/document.mjs';
import { imageSize } from '../../IO/Models/models.mjs';

// Stable references point into the unchanged source instead of copying its raw arrays.

const extension=name=>String(name).split('.').pop().toLowerCase();
const mimeFor=ext=>({jpeg:'image/jpeg',jpg:'image/jpeg',png:'image/png',webp:'image/webp',json:'application/json',glb:'model/gltf-binary',gltf:'model/gltf+json',obj:'text/plain'}[ext]||'application/octet-stream');
const shortName=(s,n=200)=>String(s??'').replace(/[\p{Cc}\p{Cf}]/gu,'').slice(0,n);
const indexed=(s,p,i)=>shortName(s)||p+' '+(i+1);

function indexScene(model){
 const meshes=[],materials=[],bones=[],lights=[],cameras=[],textures=[],nodes=[];
 const mats=new Set(),tex=new Set();
 model.root.traverse(n=>{
  nodes.push(n);
  if(n.isBone)bones.push(n);
  if(n.isLight)lights.push(n);
  if(n.isCamera)cameras.push(n);
  if(!n.isMesh)return;
  meshes.push(n);
  for(const m of [n.material].flat()){
   if(mats.has(m))continue;
   mats.add(m);materials.push(m);
   for(const v of Object.values(m))if(v?.isTexture&&!tex.has(v)){tex.add(v);textures.push(v);}
  }
 });
 return {meshes,materials,bones,lights,cameras,textures,nodes}
}

async function decodeTexture(file){
 const ext=extension(file.name),type=mimeFor(ext);
 demand(file.size>0&&file.size<=32*1024*1024,'贴图需要在 32 MiB 以内。');
 const [w,h]=imageSize(new Uint8Array(await file.arrayBuffer()),type);
 demand(w>0&&h>0&&w<=8192&&h<=8192&&w*h<=33554432,'图片尺寸过大，最长边 8192 像素，最多 3200 万像素。');
 const image=new Image(),url=URL.createObjectURL(file);
 try{
  image.src=url;await image.decode();
  demand(image.naturalWidth===w&&image.naturalHeight===h,'图片方向或尺寸有误，请先导出为正向图片。');
  return image
 }finally{URL.revokeObjectURL(url);}
}

export { decodeTexture, extension, indexScene, indexed, mimeFor, shortName };
