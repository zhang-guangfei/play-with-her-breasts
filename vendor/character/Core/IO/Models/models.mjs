import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { sharedSkinWriter } from '../../Engine/Skeleton/shared-skin.mjs';
import { bakedTexture } from '../../Renderer/Materials/compositor.mjs';

/* Standalone, local-only model I/O. Binary guards and disposal logic adapted
 * from this workspace's original studio/scene/asset.mjs. */

// GLTFLoader returns a Group for the active glTF scene. Restore that boundary
// when saving it, without flattening arbitrary authored groups or changing TRS.
const loadedScenes=new WeakSet();

const MiB=1024*1024;
const ensure=(v,msg)=>{if(!v)throw new Error(msg)};
const uint=x=>Number.isSafeInteger(x)&&x>=0;
const inRange=(i,max)=>uint(i)&&i<max;
const channels={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT2:4,MAT3:9,MAT4:16};
const sizes={5120:1,5121:1,5122:2,5123:2,5125:4,5126:4};

// Read dimensions before any browser image decoder allocates a pixel buffer.
function imageSize(bytes,mime){
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
 const u16=i=>v.getUint16(i);
 const u32=i=>v.getUint32(i);
 if(mime==='image/png'&&bytes.length>=33&&u32(0)===0x89504e47&&u32(4)===0x0d0a1a0a&&u32(8)===13&&u32(12)===0x49484452)
  return [u32(16),u32(20)];
 if(mime==='image/jpeg'&&bytes.length>=12&&u16(0)===0xffd8){
  let at=2;
  while(at+4<=bytes.length&&bytes[at]===255){
   while(bytes[at]===255)at++;
   const marker=bytes[at++];
   if(at+2>bytes.length||marker===0xda||marker===0xd9)break;
   const length=u16(at);
   if(length<2||at+length>bytes.length)break;
   if(length>=8&&marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker))
    return [u16(at+5),u16(at+3)];
   at+=length;
  }
 }
 if(mime==='image/webp'&&bytes.length>=30&&u32(0)===0x52494646&&u32(8)===0x57454250){
  const kind=u32(12);
  if(kind===0x56503858)return [v.getUint16(24,true)+65536*bytes[26]+1,v.getUint16(27,true)+65536*bytes[29]+1];
  if(kind===0x56503820)return [v.getUint16(26,true)&16383,v.getUint16(28,true)&16383];
  if(kind===0x5650384c&&bytes[20]===47){
   const size=v.getUint32(21,true);
   return [(size&16383)+1,((size>>>14)&16383)+1]
  }
 }
 throw Error('GLB 纹理须为有效的内嵌 PNG、JPEG 或 WebP')
}

function checkTree(x,images,depth=0){
 ensure(depth<=100,'GLB 数据嵌套过深');
 if(typeof x==='number')ensure(Number.isFinite(x),'GLB 含无效数值');
 if(!x||typeof x!=='object')return;
 for(const [k,value] of Object.entries(x)){
  ensure(k!=='__proto__','GLB 元数据键不支持');
  if(k==='uri'){
   const inline=images.has(x)&&typeof value==='string'&&/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/]+=*$/.test(value);
   ensure(inline,'GLB 含外部资源，请将缓存和纹理嵌入模型后重新导出');
  }
  checkTree(value,images,depth+1);
 }
}

function preflight(bytes){
 ensure(bytes instanceof Uint8Array&&bytes.byteLength>=28,'请选择完整的二进制 GLB 文件');
 ensure(bytes.byteLength<=128*MiB,'GLB 文件不能超过 128 MiB');
 const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const read=i=>data.getUint32(i,true);
 ensure(read(0)===0x46546c67&&read(4)===2&&read(8)===bytes.length,'GLB 文件头、版本或长度无效');
 const jsonLen=read(12),header=20+jsonLen,bin=header+8;
 ensure(read(16)===0x4e4f534a&&jsonLen<=16*MiB&&jsonLen%4===0&&bin<=bytes.length,'GLB 的 JSON 块无效或超过 16 MiB');
 ensure(read(header+4)===0x004e4942&&read(header)%4===0&&bin+read(header)===bytes.length,'需要仅含 JSON 和一个内嵌 BIN 块的 GLB');
 let file;
 try{file=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(20,header)));}
 catch{throw Error('GLB 描述数据无法解析')}
 ensure(file?.asset?.version==='2.0','仅支持 glTF 2.0 二进制模型');
 const list=(name,limit)=>{
  const entries=file[name]??[];
  ensure(Array.isArray(entries)&&entries.length<=limit&&entries.every(e=>e&&typeof e==='object'&&!Array.isArray(e)),'GLB 列表无效或超限 · '+name);
  return entries
 };
 const images=list('images',256),buffers=list('buffers',1),views=list('bufferViews',65536);
 const accessors=list('accessors',65536),nodes=list('nodes',20000),meshes=list('meshes',8192);
 const scenes=list('scenes',512),skins=list('skins',1024);
 list('textures',1024);list('materials',4096);
 checkTree(file,new Set(images));
 ensure(buffers.length===1&&buffers[0].uri===undefined,'GLB 必须包含一个内嵌二进制缓存');
 const length=buffers[0].byteLength;
 ensure(uint(length)&&length>0&&uint(read(header)-length)&&read(header)-length<=3,'GLB 缓存长度不符');
 const ext=file.extensionsUsed??[];
 ensure(Array.isArray(ext)&&ext.every(x=>typeof x==='string'),'GLB 扩展声明错误');
 ensure(!ext.some(e=>['KHR_draco_mesh_compression','EXT_meshopt_compression','KHR_texture_basisu'].includes(e)),
  '请将 GLB 导出为无 Draco、Meshopt、KTX2 压缩的版本');
 let viewBytes=0,expanded=0,pixels=0;
 for(const view of views){
  const {buffer,byteOffset=0,byteLength,byteStride}=view;
  ensure(buffer===0&&uint(byteOffset)&&uint(byteLength)&&byteLength>0&&byteOffset+byteLength<=length,'GLB 缓存区间越界');
  if(byteStride!==undefined)ensure(uint(byteStride)&&byteStride>=4&&byteStride<=252&&byteStride%4===0,'GLB 顶点步长无效');
  viewBytes+=byteLength;
  ensure(viewBytes<=256*MiB,'GLB 缓存区间总量超限');
 }
 const region=(id,offset,count,step)=>{
  ensure(inRange(id,views.length)&&uint(offset),'GLB 属性区间无效');
  const view=views[id],stride=view.byteStride??step;
  ensure(stride>=step&&offset+(count-1)*stride+step<=view.byteLength,'GLB 属性长度越界');
  return view
 };
 for(const a of accessors){
  const {count,type,componentType,byteOffset=0,bufferView,sparse}=a;
  const size=sizes[componentType]*channels[type];
  ensure(uint(size)&&size&&uint(count)&&count>0&&count<=12000000,'GLB 属性类型或数量无效');
  expanded+=size*count;
  ensure(expanded<=384*MiB,'GLB 展开的属性数据超限');
  if(bufferView!==undefined)region(bufferView,byteOffset,count,size);
  if(sparse){
   const {indices,values,count:n}=sparse;
   ensure(uint(n)&&n>0&&n<=count&&[5121,5123,5125].includes(indices?.componentType)&&values,'GLB 稀疏属性无效');
   const unit=sizes[indices.componentType],offset=indices.byteOffset??0;
   const view=region(indices.bufferView,offset,n,unit);
   region(values.bufferView,values.byteOffset??0,n,size);
   let last=-1;
   for(let i=0;i<n;i++){
    const pos=bin+(view.byteOffset??0)+offset+i*unit;
    const index=unit===1?data.getUint8(pos):unit===2?data.getUint16(pos,true):read(pos);
    ensure(index>last&&index<count,'GLB 稀疏索引无效');last=index;
   }
  }
 }
 for(const image of images){
  let content,mime=image.mimeType;
  if(image.uri!==undefined){
   ensure(image.bufferView===undefined,'GLB 纹理有冲突来源');
   const [prefix,b64]=image.uri.split(',');
   mime=prefix.slice(5,-7);
   content=Uint8Array.from(atob(b64),ch=>ch.charCodeAt(0));
  }else {
   ensure(inRange(image.bufferView,views.length),'GLB 纹理缺少嵌入内容');
   const view=views[image.bufferView],at=bin+(view.byteOffset??0);
   content=bytes.subarray(at,at+view.byteLength);
  }
  const [w,h]=imageSize(content,mime);
  pixels+=w*h;
  ensure(w>0&&h>0&&w<=8192&&h<=8192&&pixels<=96000000,'纹理边长不能超过 8192，总像素不能超过 9600 万');
 }

 ensure(nodes.length&&meshes.length&&scenes.length&&inRange(file.scene??0,scenes.length),'GLB 缺少可用场景');
 const parents=new Int32Array(nodes.length).fill(-1);
 let primitiveCount=0,morphTexels=0;
 const sizesByMesh=meshes.map(mesh=>{
  ensure(Array.isArray(mesh.primitives)&&mesh.primitives.length>0,'GLB 网格没有图元');
  let total=0;
  for(const p of mesh.primitives){
   const pos=accessors[p.attributes?.POSITION],targets=p.targets??[];
   ensure(pos?.type==='VEC3'&&pos.count<=4000000,'GLB 顶点数量或位置无效');
   const idx=accessors[p.indices];
   if(p.indices!==undefined)ensure(idx?.type==='SCALAR'&&[5121,5123,5125].includes(idx.componentType),'GLB 网格索引类型无效');
   ensure(Array.isArray(targets)&&targets.length<=256,'单个网格最多支持 256 个形态键');
   for(const attrs of [p.attributes,...targets]){
    for(const id of Object.values(attrs))ensure(accessors[id]?.count===pos.count,'GLB 顶点与形态属性数量不一致');
   }
   const layers=targets.some(t=>t.COLOR_0!==undefined)?3:targets.some(t=>t.NORMAL!==undefined)?2:1;
   morphTexels+=targets.length*pos.count*layers;
   total+=idx?.count??pos.count;
   ensure(++primitiveCount<=8192&&morphTexels<=24e6,'GLB 图元或形态数据量超限');
  }
  return total
 });
 let drawn=0;
 for(const [id,node] of nodes.entries()){
  const children=node.children??[];
  ensure(Array.isArray(children),'GLB 节点子级无效');
  for(const child of children){
   ensure(inRange(child,nodes.length)&&parents[child]===-1,'GLB 层级引用无效');
   parents[child]=id;
  }
  if(node.mesh!==undefined){
   ensure(inRange(node.mesh,meshes.length),'GLB 节点指向未知网格');
   const inst=node.extensions?.EXT_mesh_gpu_instancing?.attributes;
   const instances=inst?accessors[Object.values(inst)[0]]?.count:1;
   ensure(uint(instances)&&instances<=65536,'GLB 实例数量超限');
   drawn+=sizesByMesh[node.mesh]*instances;
   ensure(drawn<=24e6,'GLB 可绘制图元过多');
  }
 }
 for(let i=0;i<nodes.length;i++){
  let depth=0;
  for(let p=parents[i];p!==-1;p=parents[p])ensure(++depth<160,'GLB 节点循环引用或嵌套过深');
 }
 for(const s of scenes)ensure((s.nodes??[]).every(i=>inRange(i,nodes.length)&&parents[i]===-1),'GLB 场景根节点无效');
 for(const skin of skins){
  ensure(Array.isArray(skin.joints)&&skin.joints.length<=4096&&skin.joints.every(i=>inRange(i,nodes.length)),'GLB 骨骼引用无效');
  if(skin.inverseBindMatrices!==undefined){
   const matrices=accessors[skin.inverseBindMatrices];
   ensure(matrices?.type==='MAT4'&&matrices.count>=skin.joints.length,'GLB 骨骼绑定矩阵无效');
  }
 }
 return file;
}

function collectResources(root){
 const objects=new Set(),materials=new Set(),textures=new Set(),bones=new Set();
 root.traverse(node=>{
  if(node.isBone)bones.add(node);
  if(node.geometry)objects.add(node.geometry);
  if(node.isInstancedMesh)objects.add(node);
  if(node.skeleton){
   objects.add(node.skeleton);
   for(const b of node.skeleton.bones)bones.add(b);
  }
  if(node.material)for(const m of [node.material].flat())materials.add(m);
 });
 for(const m of materials){
  for(const item of Object.values(m))if(item?.isTexture)textures.add(item);
 }
 function clear(){
  root.removeFromParent();
  for(const obj of objects)obj.dispose();
  for(const m of materials)m.dispose();
  for(const t of textures){t.dispose();t.image?.close?.();}
  objects.clear();materials.clear();textures.clear();bones.clear();root.clear();
 }
 return {materials,textures,bones,clear}
}

function validateMesh(mesh,seen){
 const g=mesh.geometry,p=g.getAttribute('position');
 ensure(p?.count>0&&p.itemSize===3,'GLB 网格位置无效');
 if(!seen.has(g)){
  seen.add(g);
  const index=g.getIndex();
  if(index){
   for(let i=0;i<index.count;i++)ensure(inRange(index.getX(i),p.count),'GLB 网格索引越界');
  }
  for(const attr of [...Object.values(g.attributes),...Object.values(g.morphAttributes).flat()]){
   ensure(attr&&attr.count===p.count,'GLB 网格属性数量不一致');
   const array=attr.array;
   if(array instanceof Float32Array)for(let i=0;i<array.length;i++){
    if(!Number.isFinite(array[i]))throw Error('GLB 顶点或形态含无效数值')
   }
  }
  g.computeBoundingBox();g.computeBoundingSphere();
  ensure(Number.isFinite(g.boundingSphere.radius),'GLB 网格范围无效');
 }
 if(mesh.isSkinnedMesh){
  const skeleton=mesh.skeleton,index=g.getAttribute('skinIndex'),weight=g.getAttribute('skinWeight');
  ensure(skeleton&&index?.itemSize===4&&weight?.itemSize===4,'GLB 缺失骨骼绑定数据');
  ensure(skeleton.boneInverses.every(m=>m.elements.every(Number.isFinite)),'GLB 骨骼矩阵数值无效');
  for(let i=0;i<index.count;i++)for(let j=0;j<4;j++){
   ensure(inRange(index.getComponent(i,j),skeleton.bones.length),'GLB 关节编号越界');
  }
 }
}

async function loadBinary(bytes){
 preflight(bytes);
 const data=bytes.buffer instanceof ArrayBuffer&&bytes.byteOffset===0&&bytes.byteLength===bytes.buffer.byteLength?
  bytes.buffer:new Uint8Array(bytes).buffer;
 const manager=new T.LoadingManager(),urls=new Set();
 let failed=false;
 manager.onError=()=>{failed=true;};
 manager.setURLModifier(url=>{
  // Preflight excluded all provided blob URLs. Only blobs created locally by
  // GLTFLoader from this BIN and validated inline image data can reach here.
  if(url.startsWith('blob:'))urls.add(url);
  else ensure(/^data:image\/(png|jpeg|webp);base64,/.test(url),'GLB 外部资源被拒绝');
  return url
 });
 const loader=new GLTFLoader(manager);
 loader.register(parser=>{
  // ImageBitmapLoader would fetch() blob URLs, forbidden by connect-src 'none'.
  // TextureLoader decodes locally through an <img> under img-src blob: data:.
  parser.textureLoader=new T.TextureLoader(manager);
  return {name:'CharaAuto_EmbeddedImages'}
 });
 let gltf;
 try{
  gltf=await loader.parseAsync(data,'');
 }catch{
  throw Error('无法解析 GLB 网格或材质，请确认模型完整且资源已内嵌')
 }finally{
  for(const url of urls)URL.revokeObjectURL(url);
 }
 const root=gltf.scene;
 loadedScenes.add(root);
 const all=new T.Group();
 all.add(...gltf.scenes);
 const resources=collectResources(all);
 root.removeFromParent();
 root.animations=gltf.animations;
 try{
  ensure(!failed,'GLB 纹理无法解码，请检查图片是否损坏');
  const model=inspect(root,resources,gltf.animations);
  model.sourceJSON=gltf.parser.json;
  model.associations=gltf.parser.associations;
  return model
 }catch(error){
  resources.clear();throw error
 }
}

// Pack self-contained JSON glTF as a single GLB. This allows one validation
// path, including bounds checks before decode. Never resolve relative URIs.
function packText(bytes) {
  let doc;
  try {
    doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw Error('无法读取 glTF JSON。请选择完整的自包含文件。');
  }
  ensure(doc?.asset?.version === '2.0', '仅支持 glTF 2.0。');
  ensure(Array.isArray(doc.buffers) && doc.buffers.length > 0 && doc.buffers.length <= 256,
    'glTF 缺少内嵌缓存或缓存数量过多。');
  ensure(Array.isArray(doc.bufferViews) && doc.bufferViews.length <= 65536, 'glTF 缓存视图无效。');
  const align = n => Math.ceil(n / 4) * 4;
  const offsets = [], streams = [];
  let length = 0;
  function decode(uri, prefix) {
    ensure(typeof uri === 'string' && prefix.test(uri),
      '请使用内嵌缓存和图片的 glTF，或先将模型另存为 GLB。');
    let text;
    try { text = atob(uri.slice(uri.indexOf(',') + 1)); }
    catch { throw Error('glTF 内嵌数据编码错误。'); }
    ensure(text.length && length + text.length <= 128 * MiB, 'glTF 内嵌内容为空或过大。');
    streams.push({ text, offset:length });
    length += align(text.length);
    return text.length;
  }
  for (const b of doc.buffers) {
    offsets.push(length);
    const n = decode(b?.uri, /^data:application\/(?:octet-stream|gltf-buffer);base64,/i);
    ensure(n === b.byteLength, 'glTF 缓存长度与内容不匹配。');
  }
  for (const v of doc.bufferViews) {
    const start = v?.byteOffset ?? 0;
    ensure(inRange(v?.buffer, offsets.length) && uint(start) && uint(v.byteLength) &&
      start + v.byteLength <= doc.buffers[v.buffer].byteLength, 'glTF 缓存范围无效。');
    v.byteOffset = offsets[v.buffer] + start;
    v.buffer = 0;
  }
  ensure(!doc.images || (Array.isArray(doc.images) && doc.images.length <= 256), 'glTF 图片数量无效。');
  for (const img of doc.images ?? []) {
    if (img.uri === undefined) continue;
    ensure(img.bufferView === undefined, 'glTF 图片来源重复。');
    const byteOffset = length;
    const n = decode(img.uri, /^data:image\/(?:jpeg|png|webp);base64,/i);
    img.mimeType = img.uri.slice(5, img.uri.indexOf(';')).toLowerCase();
    img.bufferView = doc.bufferViews.push({ buffer:0, byteOffset, byteLength:n }) - 1;
    delete img.uri;
  }
  doc.buffers = [{ byteLength:length }];
  const json = new TextEncoder().encode(JSON.stringify(doc));
  const size = align(json.length);
  ensure(size + length + 28 <= 128 * MiB, 'glTF 内嵌数据超过 128 MiB。');
  const packed = new Uint8Array(size + length + 28);
  const dv = new DataView(packed.buffer);
  const put = (i,v) => dv.setUint32(i,v,true);
  put(0,0x46546c67); put(4,2); put(8,packed.length); put(12,size); put(16,0x4e4f534a);
  packed.set(json,20);
  packed.fill(32,20+json.length,20+size);
  put(20+size,length); put(24+size,0x004e4942);
  for (const { text,offset } of streams) {
    for (let i=0; i<text.length; i++) packed[28+size+offset+i] = text.charCodeAt(i);
  }
  return packed;
}

function loadObj(bytes) {
  const source = new TextDecoder().decode(bytes).replace(/\\\r?\n/g, '');
  // Only polygonal surfaces. Neither MTL nor referenced images are fetched.
  let triangles = 0, vertices = 0, parts = 0;
  const lines = source.split(/\r?\n/);
  for (let i=0; i<lines.length; i++) {
    const line = lines[i].split('#',1)[0].trim();
    ensure(line.length < 512 * 1024, 'OBJ 单行过长。');
    if (/^f\s/.test(line)) {
      const n = line.split(/\s+/).length - 1;
      ensure(n >= 3 && n <= 8192, 'OBJ 多边形的边数不支持。');
      triangles += n-2;
    } else if (/^v\s/.test(line)) vertices++;
    else if (/^[og]\s/.test(line)) parts++;
    else if (!/^(vn|vt|s)\s/.test(line)) { lines[i]=''; continue; }
    ensure(vertices <= 3000000 && triangles <= 1200000 && parts <= 8192, 'OBJ 模型过大，请先精简网格。');
    lines[i] = line.replace(/\t/g,' ');
  }
  ensure(vertices && triangles, 'OBJ 文件需要包含顶点和三角形或多边形。');
  const root = new OBJLoader().parse(lines.join('\n'));
  const resources = collectResources(root);
  try {
    return inspect(root, resources, []);
  } catch (error) {
    resources.clear(); throw error;
  }
}

function inspect(root, resources, clips) {
  const stats = { meshes:0, vertices:0, triangles:0, bones:0 };
  const morphs = [];
  const geometryChecked = new Set(), bones = new Set(), labels = new Set();
  let disposed = false;
  root.updateMatrixWorld(true);
  root.traverse(mesh => {
    ensure(mesh.matrixWorld.elements.every(Number.isFinite), '模型包含无效的变换矩阵。');
    if (mesh.isLight) mesh.visible=false;
    if (mesh.isBone) bones.add(mesh);
    if (!mesh.isMesh) return;
    validateMesh(mesh, geometryChecked);
    if (mesh.skeleton) for (const bone of mesh.skeleton.bones) bones.add(bone);
    stats.meshes++;
    const g = mesh.geometry;
    const count = mesh.isInstancedMesh ? mesh.count : 1;
    stats.vertices += g.attributes.position.count * count;
    stats.triangles += Math.floor((g.index?.count ?? g.attributes.position.count) / 3) * count;
    const weights = mesh.morphTargetInfluences;
    if (!weights?.length) return;
    ensure(weights.every(Number.isFinite), '模型的形态权重无效。');
    const names = [];
    for (const [k,i] of Object.entries(mesh.morphTargetDictionary ?? {})) names[i] = k;
    for (let i=0; i<weights.length; i++) {
      const base = names[i] || '形态 ' + (i+1);
      let name = base;
      if (labels.has(name)) name = (mesh.name || '网格 ' + stats.meshes) + ' · ' + base;
      const prefix = name;
      for (let j=2; labels.has(name); j++) name = prefix + ' (' + j + ')';
      labels.add(name);
      morphs.push({
        name,
        get value() { return weights[i]; },
        set(value) {
          ensure(!disposed && Number.isFinite(value), '模型已释放或形态权重无效。');
          weights[i] = value;
          if (mesh.isSkinnedMesh) mesh.boundingBox = mesh.boundingSphere = null;
        }
      });
    }
  });
  stats.bones = bones.size;
  ensure(stats.meshes && stats.triangles, '模型没有可显示的三角网格。');
  const box = new T.Box3().setFromObject(root);
  const span = box.getSize(new T.Vector3());
  ensure([...box.min,...box.max].every(v=>Number.isFinite(v) && Math.abs(v)<1e9)
    && Math.max(...span)>1e-8, '模型尺寸为空或超出有效范围。');
  return { root, clips, stats, morphs,
    dispose() {
      if (disposed) return;
      disposed=true;
      root.removeFromParent();
      resources.clear();
      root.clear();
    }
  };
}

async function readModel(file) {
  const ext = file?.name?.split('.').pop()?.toLowerCase();
  ensure(['glb','gltf','obj'].includes(ext), '请选择 GLB、自包含 glTF 或 OBJ 文件。');
  const limit = ext === 'obj' ? 48 : 128;
  ensure(file.size > 0 && file.size <= limit*MiB, '文件为空或超过 ' + limit + ' MiB。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (ext === 'obj') return loadObj(bytes);
  return loadBinary(ext === 'gltf' ? packText(bytes) : bytes);
}

// glTF has a single base-colour / opacity texture. A separate Three.js alpha
// map uses its green channel. Combine the two at export without changing either
// source, and reject inputs for which no single sampling transform exists.
function combineOpacity(m,tracked){
 const mask=m.alphaMap,base=m.map;
 if(!mask)return;
 const reference=base||mask;
 if(base){
  ensure(base.channel===mask.channel&&base.wrapS===mask.wrapS&&base.wrapT===mask.wrapT&&
   base.rotation===mask.rotation&&base.center.equals(mask.center)&&base.offset.equals(mask.offset)&&
   base.repeat.equals(mask.repeat)&&base.flipY===mask.flipY,'基础色和透明贴图的 UV 或采样方式不一致，请导出完整移交包。');
 }
 const canvas=document.createElement('canvas');
 const w=canvas.width=Math.max(mask.image.width,base?.image.width||0);
 const h=canvas.height=Math.max(mask.image.height,base?.image.height||0);
 ensure(w>0&&h>0&&w*h<=33554432,'合成透明通道的分辨率过大。');
 const ctx=canvas.getContext('2d',{willReadFrequently:true});
 ctx.drawImage(mask.image,0,0,w,h);
 const alpha=ctx.getImageData(0,0,w,h).data;
 ctx.clearRect(0,0,w,h);
 if(base)ctx.drawImage(base.image,0,0,w,h);
 else {ctx.fillStyle='white';ctx.fillRect(0,0,w,h);}
 const result=ctx.getImageData(0,0,w,h);
 for(let i=3;i<result.data.length;i+=4)result.data[i]=Math.round(result.data[i]*alpha[i-2]/255);
 ctx.putImageData(result,0,0);
 const map=reference.clone();map.source=new T.Source(canvas);
 map.colorSpace=T.SRGBColorSpace;map.name=base?.name||'color_alpha';map.needsUpdate=true;
 tracked.add(map);m.map=map;m.alphaMap=null;
}

// Snapshot editable glTF material inputs and keep preview-only wireframe out of exports.
function materialForExport(source, textures, tracked) {
  let m;
  if (source.isMeshStandardMaterial || source.isMeshBasicMaterial) {
    m = source.clone();
  } else {
    m = new T.MeshStandardMaterial({ roughness:.82 });
    for (const key of ['side','color','opacity','alphaTest','transparent','map','alphaMap',
                       'normalMap','vertexColors','emissive','emissiveMap','emissiveIntensity']) {
      if (source[key] === undefined) continue;
      if (source[key]?.isColor) m[key].copy(source[key]);
      else m[key] = source[key];
    }
    if (source.uniforms?.base?.value?.isColor) m.color.copy(source.uniforms.base.value);
  }
  tracked.add(m);
  m.name=source.name;
  m.wireframe=false;
  // The editor can repaint while the asynchronous exporter is encoding PNGs.
  // Snapshot each canvas only once and leave the live texture untouched.
  for (const [k, tex] of Object.entries(m)) {
    if (tex?.isRenderTargetTexture) {
      if (!textures.has(tex)) {
        const baked=bakedTexture(tex);
        ensure(baked,'该渲染目标无法烘焙为贴图。');
        textures.set(tex,baked);tracked.add(baked);
      }
      m[k]=textures.get(tex);continue
    }
    if (!tex?.isCanvasTexture) continue;
    if (!textures.has(tex)) {
      const image = document.createElement('canvas');
      image.width = tex.image.width;
      image.height = tex.image.height;
      image.getContext('2d').drawImage(tex.image,0,0);
      const next = tex.clone();
      // A cloned Texture normally shares its Source with the original.
      next.source = new T.Source(image);
      tracked.add(next);
      textures.set(tex,next);
    }
    m[k] = textures.get(tex);
  }
  combineOpacity(m,tracked);
  return m;
}

function portableAttributes(g,material) {
  // r180 prefixes custom attributes with "_". Remove only our import prefix
  // on this throwaway copy so the source-vertex key survives repeated GLBs.
  if(g.attributes._sss_vertex){
    ensure(!g.attributes.sss_vertex,'原顶点映射属性冲突。');
    g.setAttribute('sss_vertex',g.attributes._sss_vertex);
    g.deleteAttribute('_sss_vertex');
  }
  // Shader-driven highlights can exceed the glTF COLOR_0 range. Work on
  // the export clone so changing formats never changes the live preview.
  const {color,normal}=g.attributes;
  if (color) for (let i=0; i<color.count; i++) for (let j=0; j<color.itemSize; j++) {
    const value=color.getComponent(i,j);
    if (value<0 || value>1) color.setComponent(i,j,T.MathUtils.clamp(value,0,1));
  }
  if (normal) for (let i=0; i<normal.count; i++) {
    const x=normal.getX(i), y=normal.getY(i), z=normal.getZ(i);
    const len=Math.hypot(x,y,z);
    if (!len) normal.setXYZ(i,0,1,0);
    else if (Math.abs(len-1)>1e-6) normal.setXYZ(i,x/len,y/len,z/len);
  }
  // A normal map can be attached after import. Keep the original mesh untouched,
  // but give GLB readers an explicit tangent basis instead of relying on derivatives.
  const map=[material].flat().find(m=>m?.normalMap)?.normalMap;
  if(map&&!g.attributes.tangent){
    const uv=g.attributes.uv,channel=map.channel||0,active=g.attributes[channel?'uv'+channel:'uv'];
    ensure(active,'导出法线贴图需要对应的 UV 通道。');
    if(!g.attributes.normal)g.computeVertexNormals();
    const indexed=!!g.index;
    if(!indexed){
      const count=g.attributes.position.count;
      const ids=count<65536?new Uint16Array(count):new Uint32Array(count);
      for(let i=0;i<count;i++)ids[i]=i;
      g.setIndex(new T.BufferAttribute(ids,1));
    }
    g.setAttribute('uv',active);g.computeTangents();
    if(!indexed)g.setIndex(null);
    if(uv)g.setAttribute('uv',uv);else g.deleteAttribute('uv');
    const t=g.attributes.tangent,n=new T.Vector3(),dir=new T.Vector3();
    for(let i=0;i<t.count;i++){
      dir.fromBufferAttribute(t,i);
      if(!Number.isFinite(dir.lengthSq())||dir.lengthSq()<1e-12){
        n.fromBufferAttribute(g.attributes.normal,i);
        if(Math.abs(n.x)<.8)dir.set(1,0,0);else dir.set(0,1,0);
        dir.cross(n).normalize();t.setXYZW(i,dir.x,dir.y,dir.z,1);
      }
    }
  }
}

function snapshotModel(root, tracked, forGlb=true) {
  const copy = clone(root);
  const materials = new Map(), geometries = new Map(), textures = new Map();
  function material(m) {
    if (!materials.has(m)) materials.set(m,materialForExport(m,textures,tracked));
    return materials.get(m);
  }
  // Keep references for animations which bind unnamed nodes by UUID.
  const original = [];
  root.traverse(n => original.push(n));
  let index=0, count=0;
  copy.traverse(node => {
    node.uuid = original[index++].uuid;
    if (node.isSkinnedMesh) {
      ensure(node.skeleton.bones.every(Boolean), '导出时需要包含完整的骨骼层级。');
      tracked.add(node.skeleton);
    }
    if (!forGlb || !node.isMesh || !node.visible) return;
    const source = node.geometry;
    // GLTFExporter caches meshes by geometry + material, including their
    // weights. Separate copies are necessary for independently posed morphs.
    const key = node.morphTargetInfluences?.length ? node : source;
    if (!geometries.has(key)) {
      const g=source.clone();
      tracked.add(g);
      portableAttributes(g,node.material);
      geometries.set(key,g);
    }
    node.geometry = geometries.get(key);
    node.material = Array.isArray(node.material) ? node.material.map(material) : material(node.material);
  });
  copy.traverseVisible(n => { if (n.isMesh) count++; });
  ensure(count > 0, '没有可导出的可见网格。');
  copy.updateMatrixWorld(true);
  return copy;
}

// OBJ has no rig or morph channels. Save its evaluated shape and first UV
// channel using only the model's own transform, excluding viewport framing.
function objBlob(root) {
  const chunks = ['# charaAuto | OBJ\n'];
  const v = new T.Vector3(), mat = new T.Matrix4(), world = new T.Matrix4();
  let posBase=1, uvBase=1, nBase=1, objects=0;
  root.traverseVisible(node => {
    if (!node.isMesh) return;
    const g=node.geometry, pos=g.attributes.position, uv=g.attributes.uv;
    const indices=g.index, total=indices?.count ?? pos.count;
    const copies=node.isInstancedMesh ? node.count : 1;
    ensure(posBase+pos.count*copies<=3000001,'OBJ 导出最多支持 300 万顶点，请改用 GLB。');
    ensure(total % 3 === 0, 'OBJ 导出仅支持三角形网格。');
    const current = new T.BufferGeometry();
    current.setIndex(indices);
    const xyz = new T.Float32BufferAttribute(new Float32Array(pos.count*3),3);
    current.setAttribute('position',xyz);
    for (let inst=0; inst<copies; inst++) {
      if (node.isInstancedMesh) {
        node.getMatrixAt(inst,mat);
        world.multiplyMatrices(node.matrixWorld,mat);
      } else world.copy(node.matrixWorld);
      const flip = world.determinant() < 0;
      const id = ++objects;
      const name = (node.name || 'Mesh').replace(/[\s#\\]+/g,'_');
      let text = 'o '+name+'_'+id+'\n';
      const line = str => {
        text+=str+'\n';
        if (text.length > 262144) { chunks.push(text); text=''; }
      };
      for (let i=0;i<pos.count;i++) {
        node.getVertexPosition(i,v).applyMatrix4(world);
        xyz.setXYZ(i,v.x,v.y,v.z);
        line('v '+v.x+' '+v.y+' '+v.z);
      }
      if (uv) for (let i=0;i<pos.count;i++) line('vt '+uv.getX(i)+' '+uv.getY(i));
      // Recalculate from deformed positions to match the baked pose.
      current.computeVertexNormals();
      for (let i=0;i<pos.count;i++) {
        v.fromBufferAttribute(current.attributes.normal,i);
        if (flip) v.negate();
        line('vn '+v.x+' '+v.y+' '+v.z);
      }
      const ref = i => {
        const a = indices ? indices.getX(i) : i;
        return (posBase+a)+'/'+(uv ? uvBase+a : '')+'/'+(nBase+a);
      };
      for (let i=0;i<total;i+=3) {
        line('f '+ref(i)+' '+ref(i+(flip?2:1))+' '+ref(i+(flip?1:2)));
      }
      chunks.push(text);
      posBase+=pos.count; nBase+=pos.count;
      if (uv) uvBase+=pos.count;
    }
    current.dispose();
  });
  return new Blob(chunks,{type:'model/obj'});
}

// r180 rounds image views up to four bytes as well as aligning the BIN data.
// Keep the padding between views so strict PNG/JPEG readers receive the exact file.
function exactImageLengths(writer) {
  const encode=writer.processBufferViewImage.bind(writer);
  writer.processBufferViewImage=async blob=>{
    const index=await encode(blob);
    const view=writer.json.bufferViews[index];
    ensure(view.byteLength>=blob.size&&view.byteLength-blob.size<=3,'GLB 图像缓存区长度异常。');
    view.byteLength=blob.size;
    return index;
  };
  return {};
}

async function encodeGLB(scene, animations=[], maxTextureSize=8192) {
  const bytes=await new GLTFExporter().register(sharedSkinWriter).register(exactImageLengths).parseAsync(scene,{
    binary:true, onlyVisible:true, animations, maxTextureSize
  });
  ensure(bytes?.byteLength > 28, '模型导出失败。');
  return new Blob([bytes],{type:'model/gltf-binary'});
}

async function writeModel(root, format, clips=[]) {
  ensure(root?.isObject3D && (format==='glb'||format==='obj'), '请选择有效的模型与导出格式。');
  const tracked=new Set();
  try {
    const copy=snapshotModel(root,tracked,format==='glb');
    if (format==='obj') return objBlob(copy);
    let scene=copy;
    if(loadedScenes.has(root)&&copy.matrix.equals(new T.Matrix4())){
      scene=new T.Scene();
      scene.name=copy.name;scene.uuid=copy.uuid;scene.userData=copy.userData;
      scene.add(...copy.children.slice());
      scene.updateMatrixWorld(true);
    }
    return await encodeGLB(scene,clips);
  } finally {
    for (const item of tracked) item.dispose();
  }
}

export { encodeGLB, imageSize, packText, preflight, readModel, snapshotModel, writeModel };
