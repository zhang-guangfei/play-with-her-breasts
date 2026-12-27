import neutral from '../../../DefaultData/Expression/neutral.json.mjs';
import patterns from '../../../DefaultData/Expression/patterns.json.mjs';

// Card values through 1.7 used our own ordering. Keep those IDs stable while
// exposing the corresponding Unity PtnSet indices to the preview and tools.
const facialSourceIds={
 brow:[0,3,1,5,8,2,7,6,9,10,4],
 eyes:[0,3,2,5,6,9,7,10,11,8,12,1,4,13,14,15,16,17,18,19,20,21,22,23,24],
 mouth:[0,2,1,5,7,9,12,24,19,20,21,22,23,3,4,6,8,10,11,13,14,15,16,17,18,25,26,27]
};
const facialGroups={
 brow:['自然','生气','微笑','难过','为难','紧张','无奈','疑问','左挑眉','右挑眉','低眉'],
 eyes:['自然','微笑','笑眯眯','生气','难过','自信','不满','左眨眼','右眨眼','疑问',
  '夸张 > <','闭眼','笑着闭眼','一字眼','大哭','斜视','发愣','圆眼','旋涡','椭圆眼','闪光','爱心','火焰','夸张右眨眼','夸张左眨眼'],
 mouth:['自然','浅笑','欢笑','生气','认真','难过','自信','猫嘴','啊','咿','呜','诶','哦',
  '紧张','微紧张','微怒','严肃','慌张','不满','吐舌','向左吐舌','向右吐舌','张圆嘴','嘟嘴','伸舌','三角嘴','灿笑','张口']
};
const faceDefaults={...neutral};
const source=(key,id)=>facialSourceIds[key][id??0];
const isGagEyes=facials=>source('eyes',facials?.eyes)>=12;
function fixedFacial(key,id){
 // Eyebrows have independent blink correction. The eyelids alone decide
 // whether changing the eye opening has an effect.
 const rows=patterns[key][source(key,id)];
 // Lateral tongue poses keep the lips still but still move the teeth.
 return key==='eyes'?rows[0][0]===rows[0][1]:rows.every(([closed,open])=>closed===open)
}
function checkFacials(opts){
 if(!opts||Object.getPrototypeOf(opts)!==Object.prototype)throw Error('表情配置无效。');
 for(const [key,v] of Object.entries(opts)){
  if(!Object.hasOwn(faceDefaults,key)||!Number.isFinite(v)||
   (facialGroups[key]?(!Number.isInteger(v)||!facialGroups[key][v]):v<0||v>1))throw Error('表情通道无效 · '+key)
 }
}

// Resolve by morph name, not by index. Mouth patterns independently animate
// lips, upper/lower teeth, canines and tongue. Several patterns use the same
// shape at both ends, and some switch to another expression's open shape.
const names=new Set(Object.values(patterns).flat(3));
function blend(weights,rows,amount){
 for(const [closed,open] of rows){
  weights.set(closed,closed===open?1:1-amount);
  if(closed!==open)weights.set(open,amount);
 }
}
function eyes(f,id,open){
 const weights=new Map();
 blend(weights,patterns.eyes[id],open);
 const brow=patterns.brow[source('brow',f.brow)][0][0];
 weights.set(brow,1);
 return weights
}

// The close target is pattern-specific. Both smiles and winks blink into a
// smiling lid. Fixed patterns, including animated eye overlays, never blink.
function facialBlink(head,facials){
 if(fixedFacial('eyes',facials.eyes))return [];
 const weights=eyes(facials,source('eyes',facials.eyes),0);
 return head.source.morphs.flatMap(m=>{
  if(!m.name.includes('.eye_f00_'))return [];
  const closed=weights.get(m.name)??0;
  return closed===m.value?[]:[{m,base:m.value,closed}]
 })
}

function applyFacials(assembly){
 const opts=assembly.doc.facials,head=assembly.units.get('head');
 if(!opts||!head)return;
 const f={...faceDefaults,...opts};
 // A reimport lacking the overlay mesh falls back to ordinary closed eyes.
 const id=isGagEyes(f)&&!head.gagActive?1:source('eyes',f.eyes);
 const weights=eyes(f,id,fixedFacial('eyes',f.eyes)?1:f.eyeOpen);
 blend(weights,patterns.mouth[source('mouth',f.mouth)],f.mouthOpen);
 for(const target of head.source.morphs){
  if(!names.has(target.name))continue;
  assembly.expressionRestore.push([target,target.value]);
  target.set(weights.get(target.name)??0);
 }
}

export { applyFacials, checkFacials, faceDefaults, facialBlink, facialGroups, facialSourceIds, fixedFacial, isGagEyes };
