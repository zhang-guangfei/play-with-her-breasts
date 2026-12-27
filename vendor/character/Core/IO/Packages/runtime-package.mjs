import { unzipSync } from 'three/addons/libs/fflate.module.js';
import { demand, parseProject, references, resourceChannels, strictJSON, validId } from '../../Shared/document.mjs';
import { sha } from '../../Storage/library.mjs';
import { extension, shortName, mimeFor } from '../../Automation/Validation/inspection.mjs';

// The browser consumes this content-addressed subset. No Unity code or file paths are evaluated.
const MiB=1024*1024;
const decoder=new TextDecoder('utf8',{fatal:true});
const json=bytes=>{
 demand(bytes?.byteLength>0&&bytes.byteLength<=MiB,'运行包索引或装配单缺失或超过 1 MiB。');
 return strictJSON(decoder.decode(bytes))
};
const runtimePath=(kind,id)=>({model:'models/',texture:'textures/',profile:'configurations/'}[kind]||'')+id;
function archive(data,standard){
 demand(data.byteLength>=22&&data.byteLength<=256*MiB,'请选择 256 MiB 以内的 ZIP。');
 const seen=new Set();
 let total=0;
 const files=unzipSync(data,{filter:({name,size,originalSize,compression})=>{
  const [folder,id,...extra]=name.split('/');
  const allowed=['models','textures','configurations',...([])];
  demand(['manifest.json','assembly.json'].includes(name)||false||
   !extra.length&&allowed.includes(folder)&&validId(id),'包内文件路径不符合规范。');
  demand(!seen.has(name)&&seen.size<515,'包内文件重复或过多。');seen.add(name);
  demand(compression===0&&size===originalSize&&size>0&&size<=128*MiB&&(total+=size)<=256*MiB,'只支持本项目生成的未压缩 ZIP。');
  return true
 }});
 demand(Object.keys(files).length===seen.size,'包内索引有误。');
 return files
}
async function readRuntime(data,files=archive(data)){
 const manifest=json(files['manifest.json']);
 demand(manifest?.format==='SSS.RuntimeBundle'&&manifest.version===1&&Array.isArray(manifest.records),'请选择 SSS 标准化运行包。');
 const {manifestSHA256,...signedContent}=manifest;
 demand(manifestSHA256===await sha(new Blob([JSON.stringify(signedContent)])),'运行包登记表摘要不符。');
 const project=files['assembly.json'];
 demand(project&&await sha(new Blob([project]))===manifest.assemblySHA256,'装配单摘要不符。');
 const doc=parseProject(decoder.decode(project)),ids=references(doc);
 demand(!doc.card&&doc.parts.length&&doc.library?.revision===manifest.revision&&doc.library?.id===manifest.library&&doc.library,
  '运行包版本与装配单不匹配。');
 demand(ids.length===manifest.records.length&&Object.keys(files).length===ids.length+2,'运行包的文件清单与依赖不一致。');
 const models=new Set(doc.parts.map(p=>p.asset));
 const textures=new Set(doc.parts.flatMap(p=>Object.values(p.materials).flatMap(m=>resourceChannels.map(k=>m[k]).filter(Boolean))));
 const pending=new Map();
 for(const [i,id] of ids.entries()){
  const r=manifest.records[i],ext=extension(id);
  const kind=models.has(id)?'model':textures.has(id)?'texture':'profile';
  const bytes=files[runtimePath(kind,id)];
  demand(r?.id===id&&r.kind===kind&&r.bytes===bytes?.length&&bytes?.length>0&&
   (kind!=='model'||ext==='glb')&&typeof r.name==='string'&&r.name.length<=240,'标准化资产登记不匹配。');
  const name=shortName(r.name,240).replace(/[\\/:*?"<>|]/g,'_');
  const file=new File([bytes],extension(name)===ext?name:id,{type:mimeFor(ext)});
  demand(await sha(file)===id.slice(0,64),'运行包内容摘要不符 · '+file.name);
  demand(Array.isArray(r.sources)&&r.sources.length<=512&&r.sources.every(p=>typeof p==='string'&&p.length<=1024&&p.startsWith('Assets/')&&
   !/[\\:\p{Cc}]/u.test(p)&&p.split('/').every(v=>v&&v!=='.'&&v!=='..')),'运行包来源字段不合法。');
  pending.set(id,{file,kind,record:r});
 }
 demand(Array.isArray(manifest.prefabs)&&manifest.prefabs.length===doc.parts.length,'缺少预制体登记。');
 for(const [i,p] of doc.parts.entries()){
  const r=manifest.prefabs[i];
  demand(Number.isInteger(r?.morphCount)&&r.morphCount>=0&&Number.isInteger(r.materialCount)&&r.materialCount>0&&
   r.id===p.prefab&&r.id&&r.slot===p.slot&&r.model===p.asset&&Array.isArray(r.renderers)&&r.renderers.length&&
   r.renderers.every(e=>typeof e.id==='string'&&/^-?\d{1,19}$/.test(e.id)&&Array.isArray(e.meshes)&&e.meshes.length>0&&
    e.meshes.every(n=>Number.isInteger(n)&&n>=0)),'预制体与装配单不一致。');
 }
 return {doc,pending,manifest}
}

export { archive, readRuntime, runtimePath };
