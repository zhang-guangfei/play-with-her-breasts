import camera from '../../DefaultData/Camera/default.json.mjs';
import postProcessing from '../../DefaultData/System/render.json.mjs';
import { defaultStudio, normalizeBackground, studios } from '../Renderer/Lighting/studios.mjs';
import { svsPoses } from '../Engine/Motion/clip-list.mjs';
import { checkPose, checkMotion, checkLook } from '../Engine/Motion/motion-data.mjs';
import { checkFacials } from '../Engine/Expression/face-pose.mjs';
import { checkSV } from '../IO/Cards/Codec/sv.mjs';
import { normalizeRenderStyle, renderStyles } from '../../Shaders/Registry/styles.mjs';

// A saved assembly is data only. Source binaries live independently in the library.
const slots=[
 ['base','基础模型','Box','主体'],['head','头部','ScanFace','主体'],['eyes','眼部','Eye','主体'],
 ['front','前发','Scissors','头发'],['back','后发','Scissors','头发'],['side','侧发','Scissors','头发'],
 ['otherHair','其他发件','Scissors','头发'],
 ['top','上装','Shirt','穿戴'],['bottom','下装','Layers','穿戴'],['shoes','鞋履','Footprints','穿戴'],
 ['innerTop','内搭上装','Shirt','穿戴'],['innerBottom','内搭下装','Layers','穿戴'],
 ['gloves','手套','Layers','穿戴'],['legwear','腿部配件','Layers','穿戴'],['socks','袜子','Footprints','穿戴'],
 ...Array.from({length:20},(_,i)=>['item'+i,'饰品 '+(i+1),'Gem','穿戴'])
];
const slotKeys=slots.map(s=>s[0]);
const slotName=k=>slots.find(s=>s[0]===k)?.[1]||k;
const target='0000',format='charaAuto.Assembly';
const standardLight={environment:1.55,key:2.15,fill:1.15,rim:1.35,exposure:1,azimuth:35,elevation:42,
 keyColor:'#fff4ec',fillColor:'#d9ebff',rimColor:'#f0f8ff',tone:'neutral',embedded:true,background:defaultStudio,
 fov:camera.fov,style:'svs',shade:'#b9a9ca',threshold:.08,softness:.055,edge:.18,stylize:.75,outline:.3431069254875183,shadowMode:'custom',backgroundColor:'#d7eaf7'};
const lightLimits={outline:[0,3,.05],environment:[0,5,.05],key:[0,8,.05],fill:[0,8,.05],rim:[0,8,.05],exposure:[.1,3,.01],azimuth:[-180,180,1],elevation:[-90,90,1],fov:[15,80,1],threshold:[-0.9,.9,.01],softness:[.005,.5,.005],edge:[0,1,.01],stylize:[0,1,.01]};
const texKeys=['map','normalMap','roughnessMap','metalnessMap','aoMap','emissiveMap','alphaMap'];
const roles={standard:'通用',skin:'皮肤',eyes:'眼睛',hair:'头发',lashes:'眉睫',clothes:'服装'};
const hairChannels=['hairGloss','hairCap','hairRamp','hairExtra','hairPigment'];
const clothChannels=['clothDetail','clothExtra','clothCap','clothCap2','clothCapMask'];
const resourceChannels=[...texKeys,'layerMask',...clothChannels,...hairChannels];
const empty=()=>({format,version:1,target,name:'角色 0',parts:[],light:{...standardLight},card:null,profile:null,values:{},bindings:[]});
const piece=(slot,asset)=>({slot,asset,visible:true,mode:'world',anchor:'',sculpt:null,position:[0,0,0],rotation:[0,0,0],scale:1,morphs:{},materials:{},hidden:[]});
const idPattern=/^[a-f0-9]{64}\.(glb|gltf|obj|png|jpg|jpeg|webp|json)$/;
const validId=id=>typeof id==='string'&&idPattern.test(id);
const demand=(v,m)=>{if(!v)throw Error(m)};
const isObject=x=>x!=null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const num=(x,min,max)=>typeof x==='number'&&Number.isFinite(x)&&x>=min&&x<=max;
const simple=s=>typeof s==='string'&&s.length<=240&&!/[\p{Cc}\p{Cf}]/u.test(s);
const hex=s=>typeof s==='string'&&/^#[a-f0-9]{6}$/i.test(s);
const index=k=>/^(?:0|[1-9]\d{0,5})$/.test(k);
const isParam=k=>typeof k==='string'&&/^(?:face|body)(?:-?\d{1,3}|\.[a-zA-Z][a-zA-Z0-9._-]{0,63})$/.test(k);
const logicalId=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9._-]{0,95}$/.test(s);
const only=(o,keys,label)=>demand(isObject(o)&&Object.keys(o).every(k=>keys.includes(k)),label+' 含未知字段或格式无效。');
const texture=id=>validId(id)&&/\.(png|jpe?g|webp)$/.test(id);
function references(doc){
 const ids=new Set([doc.card,doc.profile].filter(Boolean));
 for(const part of doc.parts){
  ids.add(part.asset);
  for(const mat of Object.values(part.materials)){
   for(const k of resourceChannels)if(mat[k])ids.add(mat[k]);
  }
 }
 return [...ids].sort()
}
const svsDefaults={...postProcessing};
function checkLighting(light){
 only(light,[...Object.keys(standardLight),...Object.keys(svsDefaults)],'灯光配置');
 const q={...svsDefaults,...light};
 demand([1,2,4,8].includes(q.svsSamples)&&typeof q.svsPost==='boolean'&&num(q.svsBloom,0,3)&&num(q.svsSharpen,0,1)&&num(q.svsWet,0,1)&&num(q.svsSweat,0,1),'SVS 渲染设置无效。');
 const final={...standardLight,...light};
 final.style=normalizeRenderStyle(final.style);
 final.background=normalizeBackground(final.background);
 for(const [k,[lo,hi]] of Object.entries(lightLimits))demand(num(final[k],lo,hi),'灯光参数超出范围 · '+k);
 for(const k of ['keyColor','fillColor','rimColor','shade','backgroundColor'])demand(hex(final[k]),'光源颜色无效。');
 demand(typeof final.embedded==='boolean'&&typeof final.style==='string'&&Object.hasOwn(renderStyles,final.style)&&['neutral','aces','none'].includes(final.tone)&&typeof final.background==='string'&&(Object.hasOwn(studios,final.background)||final.background==='custom'||/^svs0[0-5]$/.test(final.background))&&['custom','sharp','blur','soft','none'].includes(final.shadowMode),'渲染配置不受支持。');
 return final
}
function checkOutfitAccessory(slot,source){
 only(source,['previous','digest'],'套装饰物');
 demand(/^item\d+$/.test(slot)&&source.previous?.type===120&&typeof source.digest==='string'&&/^[a-f0-9]{64}$/.test(source.digest),'套装饰物记录无效。');
 checkSV({slots:{[slot]:source.previous}});
}
function checkPart(part){
 only(part,[...Object.keys(piece('base','')),'prefab','axisScale','outfitAccessory'],'部件');
 if(part.outfitAccessory!==undefined)checkOutfitAccessory(part.slot,part.outfitAccessory);
 if(part.prefab!==undefined)demand(logicalId(part.prefab),'预制体逻辑编号无效。');
 demand(slotKeys.includes(part.slot)&&validId(part.asset)&&/\.(glb|gltf|obj)$/.test(part.asset),'未识别的部件或模型。');
 demand(typeof part.visible==='boolean'&&['world','socket','skin'].includes(part.mode)&&simple(part.anchor),'装配模式有误。');
 demand(part.sculpt==null||Number.isInteger(part.sculpt)&&num(part.sculpt,0,8191),'手动调形网格无效。');
 demand(part.slot!=='base'||part.mode==='world','基础模型必须使用场景坐标。');
 demand(part.mode!=='socket'||part.anchor.trim(),'缺少骨骼挂点。');
 for(const k of ['position','rotation'])demand(Array.isArray(part[k])&&part[k].length===3&&part[k].every(v=>num(v,-1e4,1e4)),'变换数据有误。');
 if(part.axisScale!==undefined)demand(part.mode==='socket'&&Array.isArray(part.axisScale)&&part.axisScale.length===3&&part.axisScale.every(v=>num(v,.000099,1e4)),'挂点轴向缩放无效。');
 demand(num(part.scale,.0001,1e4),'缩放超出范围。');
 demand(Array.isArray(part.hidden)&&part.hidden.length<=8192&&part.hidden.every(i=>Number.isInteger(i)&&num(i,0,8191)),'网格隐藏列表有误。');
 demand(isObject(part.morphs)&&Object.entries(part.morphs).every(([k,v])=>index(k)&&num(v,-100,100)),'形态权重无效。');
 demand(isObject(part.materials),'材质清单无效。');
 for(const [id,m] of Object.entries(part.materials)){
  demand(index(id),'材质编号无效。');only(m,['color','roughness','metalness','alphaTest','opacity','side','unlit','role','normalScale','alphaMode','emissive','emissiveIntensity','tints','sampling','definition','label','glossColor','glossSize','clothParams',...resourceChannels],'材质');
  for(const [k,v] of Object.entries(m)){
   if(resourceChannels.includes(k))demand(v===null||texture(v),'贴图引用无效。');
   else if(k==='clothParams'){
    only(v,['lineWidth','shadow','rim','cap','cap2'],'衣物材质参数');
    demand(Object.values(v).every(x=>num(x,0,5)),'衣物参数超界。');
   }
   else if(k==='glossSize')demand(num(v,0,1),'高光大小无效。');
   else if(k==='glossColor')demand(hex(v),'高光颜色无效。');
   else if(k==='color'||k==='emissive')demand(hex(v),'材质颜色无效。');
   else if(k==='label')demand(simple(v),'材质名称无效。');
   else if(k==='definition')demand(logicalId(v),'材质编号无效。');
   else if(k==='role')demand(typeof v==='string'&&Object.hasOwn(roles,v),'材质语义无效。');
   else if(k==='alphaMode')demand(['opaque','mask','blend'].includes(v),'材质透明模式无效。');
   else if(k==='normalScale')demand(num(v,0,4),'法线强度无效。');
   else if(k==='emissiveIntensity')demand(num(v,0,16),'自发光强度无效。');
   else if(k==='sampling'){
    only(v,resourceChannels,'贴图采样');
    for(const a of Object.values(v)){
     only(a,['uv','scale','offset','wrap','mipmaps','filter','anisotropy'],'采样设置');
     demand(Number.isInteger(a.uv)&&num(a.uv,0,3)&&[a.scale,a.offset].every(p=>Array.isArray(p)&&p.length===2&&p.every(n=>num(n,-1e5,1e5)))&&
      Array.isArray(a.wrap)&&a.wrap.length===2&&a.wrap.every(w=>['repeat','clamp','mirror'].includes(w))&&
      typeof a.mipmaps==='boolean'&&['nearest','bilinear','trilinear'].includes(a.filter)&&Number.isInteger(a.anisotropy)&&num(a.anisotropy,1,16),
      '贴图采样参数无效。');
    }
   }
   else if(k==='tints')demand(Array.isArray(v)&&v.length===3&&v.every(hex),'分区颜色无效。');
   else if(k==='side')demand([0,1,2].includes(v),'面方向无效。');
   else if(k==='unlit')demand(typeof v==='boolean','发光参数无效。');
   else demand(num(v,0,1),'材质数值超出范围。');
  }
 }
}
function checkBindings(list){
 demand(Array.isArray(list)&&list.length<=2048,'联动规则数量无效。');
 const assigned=new Map();
 for(const b of list){
  only(b,['key','slot','kind','target','axis','low','center','high','curve','mix'],'联动规则');
  demand(slotKeys.includes(b.slot)&&isParam(b.key)&&['morph','position','rotation','scale'].includes(b.kind),'联动字段无效。');
  if(b.kind==='morph')demand(Number.isInteger(b.target)&&num(b.target,0,999999),'形态键编号无效。');
  else demand(simple(b.target)&&b.target.length>0&&['x','y','z'].includes(b.axis),'骨骼或轴无效。');
  const target=JSON.stringify([b.slot,b.kind,b.target,b.kind==='morph'?null:b.axis]);
  // All contributors must opt in. Bone offsets add and relative scales
  // multiply, as in the rest-relative assembly pass. Morphs are absolute.
  demand(b.mix===undefined||b.mix===true&&b.kind!=='morph','仅骨骼轴可叠加。');
  const prior=assigned.get(target);
  if(prior){
   demand(prior.mix&&b.mix&&!prior.keys.has(b.key)&&prior.keys.size<8,'同一驱动目标出现了重复联动。');
   prior.keys.add(b.key);
  }else assigned.set(target,{mix:b.mix,keys:new Set([b.key])});
  const valid=v=>num(v,b.kind==='scale'?.01:-360,360);
  if(b.curve!==undefined){
   const c=b.curve;
   demand(!['low','center','high'].some(k=>Object.hasOwn(b,k))&&Array.isArray(c)&&c.length>=2&&c.length<=64&&
    c.every((p,i)=>Array.isArray(p)&&p.length===2&&num(p[0],0,1)&&valid(p[1])&&(!i||p[0]>c[i-1][0]))&&
    c[0][0]===0&&c.at(-1)[0]===1,'曲线需含首尾 0 和 1，横坐标严格递增。');
  }else for(const k of ['low','center','high'])demand(valid(b[k]),'联动范围无效。');
 }
 return list
}
// Legacy type 03 applied these ratios to type 01 at evaluation time.
// Fold them into ordinary sliders once, after validating the original data.
function migrateShortHead({headVariant,...doc}){
 const values={...doc.values};
 const ratios={face2:.505,face30:.85,face37:.954,face8:.26,face11:.36,face13:1.26,face16:1.45,face39:2.2};
 for(const [key,ratio] of Object.entries(ratios)){
  const x=values[key]??.5;
  if(x>0&&x<1)values[key]=ratio*x/(1-x+ratio*x);
 }
 demand(Object.keys(values).length<=512,'卡片数值过多。');
 return {...doc,values}
}
function checked(doc){
 only(doc,[...Object.keys(empty()),'library','labels','expressions','expression','sv','pose','motion','facials','clip','look','inactiveAccessories','headVariant','bodyCoverPreview'],'装配单');
 if(doc.bodyCoverPreview!==undefined)demand(typeof doc.bodyCoverPreview==='boolean','衣物体型修正预览设置无效。');
 if(doc.headVariant!==undefined)demand(doc.headVariant==='short'&&doc.library?.id==='samples-0000'&&doc.sv?.face?.headId===0,'头型预设与基础头型不匹配。');
 if(doc.inactiveAccessories!==undefined){
  only(doc.inactiveAccessories,['0','1','2'],'其他搭配的套装饰物');
  for(const slots of Object.values(doc.inactiveAccessories)){
   demand(isObject(slots)&&Object.keys(slots).length<=2,'套装饰物数量无效。');
   for(const [slot,source] of Object.entries(slots))checkOutfitAccessory(slot,source);
  }
 }
 if(doc.pose!==undefined)checkPose(doc.pose);
 if(doc.motion!==undefined)checkMotion(doc.motion);
 if(doc.look!==undefined)checkLook(doc.look);
 if(doc.facials!==undefined)checkFacials(doc.facials);
 if(doc.clip!==undefined)demand(svsPoses.some(c=>c.id===doc.clip)&&!doc.motion?.id,'动作编号无效。');
 if(doc.sv!==undefined)checkSV(doc.sv);
 if(doc.labels!==undefined)demand(isObject(doc.labels)&&Object.keys(doc.labels).length<=512&&
   Object.entries(doc.labels).every(([key,label])=>isParam(key)&&simple(label)&&label.trim()&&label.length<=80),'参数名称无效。');
 if(doc.library!==undefined){
  only(doc.library,['id','revision'],'资产库');
  demand(logicalId(doc.library.id)&&typeof doc.library.revision==='string'&&/^[0-9a-f]{64}$/.test(doc.library.revision),'资产库版本无效。');
 }
 if(doc.expressions!==undefined||doc.expression!==undefined){
  demand(Array.isArray(doc.expressions)&&doc.expressions.length<=128,'表情清单无效。');
  const ids=new Set();
  for(const p of doc.expressions){
   only(p,['id','name','targets'],'表情');
   demand(logicalId(p.id)&&!ids.has(p.id)&&simple(p.name)&&p.name.trim()&&Array.isArray(p.targets)&&p.targets.length&&p.targets.length<=1024,'表情名称或目标无效。');
   ids.add(p.id);const keys=new Set();
   for(const t of p.targets){
    only(t,['slot','target','value'],'表情目标');const key=t.slot+'/'+t.target;
    demand(!keys.has(key)&&slotKeys.includes(t.slot)&&Number.isInteger(t.target)&&num(t.target,0,999999)&&num(t.value,-100,100),'表情目标重复或超出范围。');keys.add(key);
   }
  }
  if(doc.expression!==undefined){
   only(doc.expression,['id','weight'],'当前表情');
   demand((doc.expression.id===''||ids.has(doc.expression.id))&&num(doc.expression.weight,0,1),'表情选择或强度无效。');
  }
 }
 demand(doc.format===format&&doc.version===1&&doc.target===target,'装配单格式或角色编号不匹配。');
 demand(simple(doc.name)&&doc.name.trim()&&doc.name.length<=64,'请输入有效的角色名称。');
 demand(Array.isArray(doc.parts)&&doc.parts.length<=slots.length,'部件数量无效。');
 doc.parts.forEach(checkPart);
 demand(new Set(doc.parts.map(p=>p.slot)).size===doc.parts.length,'同一槽位存在重复部件。');
 demand(doc.card===null||validId(doc.card)&&doc.card.endsWith('.png'),'卡片引用无效。');
 demand(doc.profile===null||validId(doc.profile)&&doc.profile.endsWith('.json'),'配置文件引用无效。');
 demand(isObject(doc.values)&&Object.keys(doc.values).length<=512&&Object.entries(doc.values).every(([k,v])=>isParam(k)&&num(v,-1e4,1e4)),'卡片数值有误。');
 checkBindings(doc.bindings);
 const light=checkLighting(doc.light);
 if(doc.headVariant==='short')doc=migrateShortHead(doc);
 const patch={};
 for(const key of ['style','background'])if(doc.light[key]!==undefined&&doc.light[key]!==light[key])patch[key]=light[key];
 return Object.keys(patch).length?{...doc,light:{...doc.light,...patch}}:doc
}
function strictJSON(text){
 demand(typeof text==='string'&&text.length<=1024*1024,'装配单内容过大。');
 let data;
 try{data=JSON.parse(text);}catch{throw Error('文件不是有效的 JSON。')}
 const stack=[];
 for(const [part] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)){
  if(part==='{'){stack.push(new Set());demand(stack.length<=32,'文档嵌套过深。');}
  else if(part==='}')stack.pop();
  else if(part.endsWith(':')){
   const key=JSON.parse(part.slice(0,-1)),set=stack.at(-1);
   demand(!set.has(key)&&key!=='__proto__'&&key!=='constructor'&&key!=='prototype','存在重复或不支持的字段。');set.add(key);
  }
 }
 return data
}
function parseProject(text){
 const data=strictJSON(text);
 demand(isObject(data),'无法识别装配单。');
 const {resources,...raw}=data;
 const doc=checked(raw);
 demand(JSON.stringify(resources)===JSON.stringify(references(doc)),'资源引用与清单不一致。');
 doc.light=checkLighting(doc.light);return doc
}

export { checkBindings, checkLighting, checked, clothChannels, demand, empty, format, hairChannels, idPattern, isObject, lightLimits, normalizeRenderStyle, num, parseProject, piece, references, renderStyles, resourceChannels, roles, slotKeys, slotName, slots, standardLight, strictJSON, svsDefaults, target, texKeys, validId };
