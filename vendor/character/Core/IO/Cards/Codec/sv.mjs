// A bounded, serializable view of the active SVChara coordinate. The original
// PNG remains the source for every unedited field and the two other outfits.

const hairSlots=['back','front','side','otherHair'];
const clothesSlots=['top','bottom','innerTop','innerBottom','gloves','legwear','socks','shoes'];
const face='Custom · 面部',body='Custom · 身体';
const schemas=new Map();
const unit=v=>Number.isFinite(v)&&v>=0&&v<=1;
const shirtType=v=>v===0||v===1;
const id=v=>Number.isInteger(v)&&v>=0&&v<=0x7fffffff;
const offset=v=>Number.isFinite(v)&&Math.abs(v)<=1e4;
const scale=v=>offset(v)&&v>=Math.fround(.0001);
const bool=v=>typeof v==='boolean';
const color=v=>typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v);
const coordinate=v=>Number.isInteger(v)&&v>=0&&v<3;
const record=v=>v!==null&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype;
const ensure=(v,message)=>{if(!v)throw Error(message)};
const capital=s=>s[0].toUpperCase()+s.slice(1);
const axes=['X','Y','Z'],vectors=['position','rotation','scale'];
const component=(key,layer,axis)=>key+(layer?'2':'')+axis;

// A single schema controls decoding, project validation and targeted writing.
function group(name,section,path=[],prefix=''){
 if(!schemas.has(name))schemas.set(name,new Map());
 const fields=schemas.get(name);
 function field(key,kind,...parts){
  const external=prefix?prefix+capital(key):key;
  const route=path.concat(parts.length?parts:[key]);
  fields.set(external,{section,path:route,kind});
  if(kind===color)fields.set(external+'Alpha',{section,path:route.concat(3),kind:unit});
 }
 function add(kind,keys){for(const key of keys.split(' '))field(key,kind);}
 return {field,add}
}
{
 const f=group('face',face);
 f.add(id,'headId skinId detailId eyebrowId noseId eyelidId whiteId eyelineUpId eyelineDownId lipLineId foregroundEyes foregroundEyebrow pupilEditType');
 f.add(unit,'detailPower eyelidRotation eyelidSize eyeX eyeY eyeWidth eyeHeight pupilWidth pupilHeight eyelineUpWeight');
 f.add(color,'detailColor eyebrowColor eyebrowColor2 eyelidColor whiteBaseColor whiteSubColor eyelineColor eyelineColor2 eyelineColor3');
 f.add(bool,'doubleTooth');
 f.field('eyelidX',unit,'eyelidPos',0);
 f.field('eyelidY',unit,'eyelidPos',1);
 f.field('moleId',id,'moleInfo','ID');
 f.field('moleColor',color,'moleInfo','color');
 for(const [i,side] of ['left','right'].entries()){
  const eye=group('face',face,['pupil',i],side);
  eye.add(id,'id overId gradMaskId');
  eye.add(unit,'gradBlend gradOffsetY gradScale eyeGradPosition eyeGradSize');
  eye.add(color,'baseColor subColor eyeGradColor eye01Color eye02Color eye03Color pupil01Color pupil02Color pupil03Color');
  for(let j=0;j<3;j++){
   const h=group('face',face,['pupil',i,'highlightInfos',j],side+'Highlight'+(j+1));
   h.add(id,'id');h.add(unit,'x y width height rotation');h.add(color,'color');
  }
 }
 const m=group('face','面妆');
 m.add(id,'eyeshadowId cheekId lipId');
 m.add(color,'eyeshadowColor cheekColor cheekHighlightColor lipColor lipHighlightColor');
 m.add(unit,'cheekRotation cheekSize');
 m.field('cheekX',unit,'cheekPos',0);
 m.field('cheekY',unit,'cheekPos',1);
 const b=group('body',body);
 b.add(id,'skinId detailId nipId underhairId');
 b.add(unit,'detailPower nipGlossPower');
 b.add(color,'skinMainColor skinHighlightColor skinShadowColor nipColor nipColor2 underhairColor');
 b.add(bool,'drawAddLine drawBustShadow');
 for(let i=0;i<3;i++)b.field('skinDetailColor'+(i+1),color,'skinDetailColors',i);
 const makeup=group('body','指甲与身体彩绘');
 for(const [name,key] of [['hand','nailInfo'],['foot','nailLegInfo']]){
  makeup.field(name+'NailId',id,key,'ID');
  makeup.field(name+'NailGloss',unit,key,'glossPower');
  for(let i=0;i<3;i++)makeup.field(name+'NailColor'+(i+1),color,key,'colors',i);
 }
 for(let i=0;i<3;i++){
  const prefix='paint'+(i+1);
  makeup.field(prefix+'Id',id,'paintInfos',i,'ID');
  makeup.field(prefix+'LayoutId',id,'paintInfos',i,'layoutID');
  makeup.field(prefix+'Color',color,'paintInfos',i,'color');
  for(const [j,key] of ['X','Y','Rotation','Size'].entries())makeup.field(prefix+key,unit,'paintInfos',i,'layout',j);
 }
 const hair=group('hair','发型');
 hair.add(id,'kind glossId');hair.add(unit,'glossSize');
 for(const [i,slot] of hairSlots.entries()){
  const h=group(slot,'发型',['parts',i]);
  h.add(id,'id');h.field('color',color,'baseColor');
  h.add(color,'startColor endColor outlineColor glossColor meshColor innerColor shadowColor');
  h.add(bool,'useMesh useInner');
  for(let j=0;j<4;j++)h.field('accessoryColor'+(j+1),color,'acsColor',j);
 }
 for(const [i,slot] of clothesSlots.entries()){
  const c=group(slot,'衣物',['parts',i]);
  c.add(id,'id emblemeId emblemeId2 sleevesType');
  for(let j=0;j<2;j++)c.field('hideOpt'+(j+1),bool,'hideOpt',j);
  for(let j=0;j<4;j++)c.field('color'+(j?j+1:''),color,'colorInfo',j,'baseColor');
  group(slot,'Status').field('visible',bool,'clothesState',i);
 }
 group('top','衣物').field('shirtType',shirtType,'shirtType');
 for(let i=0;i<20;i++){
  const slot='item'+i,a=group(slot,'饰物',['parts',i]);
  a.add(id,'type id parentKeyType hideCategory');a.add(bool,'noShake');
  for(const layer of [0,1])for(const [v,vector] of vectors.entries())for(const [j,axis] of axes.entries()){
   a.field(component(vector,layer,axis),vector==='scale'?scale:offset,'addMove',2,layer*3+v,j);
  }
  for(let j=0;j<4;j++)a.field('color'+(j?j+1:''),color,'color',j);
  group(slot,'Status').field('visible',bool,'showAccessory',i);
 }
}
const areas=['face','body','hair'];
const local=name=>areas.includes(name);
const getGroup=(sv,name)=>local(name)?sv[name]:sv.slots?.[name];
// Signed shape IDs include the four independent body fields. Other keys
// and unclamped extension values survive in the original MessagePack.
const coverKey=key=>/^body(?:-[1-4]|[0-9]|[1-3][0-9])$/.test(key);
function checkSV(sv){
 ensure(record(sv)&&Object.keys(sv).every(k=>local(k)||k==='slots'||k==='coordinate'||k==='bodyCovers'),'SVS 外观数据无效');
 if(Object.hasOwn(sv,'coordinate'))ensure(coordinate(sv.coordinate),'SVS 搭配序号必须为 0、1 或 2');
 if(Object.hasOwn(sv,'bodyCovers')){
  ensure(coordinate(sv.coordinate)&&record(sv.bodyCovers),'衣物体型修正表无效');
  for(const [slot,entry] of Object.entries(sv.bodyCovers)){
   ensure(clothesSlots.includes(slot)&&record(entry)&&Object.keys(entry).every(k=>['id','asset','values'].includes(k))&&
    id(entry.id)&&entry.id>0&&(!Object.hasOwn(entry,'asset')||typeof entry.asset==='string'&&/^[0-9a-f]{64}\.glb$/.test(entry.asset))&&
    record(entry.values)&&Object.entries(entry.values).every(([key,value])=>coverKey(key)&&unit(value)),'衣物体型修正无效 · '+slot);
  }
 }
 if(Object.hasOwn(sv,'slots'))ensure(record(sv.slots)&&Object.keys(sv.slots).every(k=>!local(k)&&schemas.has(k)),'未知 SVS 槽位');
 for(const name of [...areas,...Object.keys(sv.slots??{})]){
  const group=getGroup(sv,name);
  if(group===undefined&&local(name)&&!Object.hasOwn(sv,name))continue;
  ensure(record(group),'SVS 外观分组无效 · '+name);
  const fields=schemas.get(name);
  for(const [key,value] of Object.entries(group))
   ensure(fields.get(key)?.kind(value),'SVS 外观字段无效 · '+name+'.'+key);
 }
 return sv
}

export { checkSV };
