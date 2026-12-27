import table from '../../../DefaultData/Character/0000/body-curves.json.mjs';

// Clothing corrections belong to the active garment on an SVS character.
// Keep them separate from the editable shape and never persist a solved pose.
function bodyCoverState(doc){
 const applied=new Map(),conflicts=new Set();
 const {sv,parts}=doc;
 if(sv?.bodyCovers&&doc.library?.id==='samples-0000'&&
    parts?.some(p=>p.slot==='base'&&p.prefab==='samples.base'&&p.asset===table.base)){
  for(const [slot,cover] of Object.entries(sv.bodyCovers)){
   const selection=sv.slots?.[slot];
   if(!cover.asset||selection?.id!==cover.id||selection.visible===false||
      !parts.some(p=>p.slot===slot&&p.mode==='skin'&&p.visible&&p.asset===cover.asset))continue;
   for(const [key,value] of Object.entries(cover.values)){
    if(!Object.hasOwn(doc.values,key)||conflicts.has(key))continue;
    const prior=applied.get(key);
    // The source does not tell us which garment wins. Equal values agree.
    if(prior&&prior.value!==value){
     applied.delete(key);conflicts.add(key);
    }else if(!prior)applied.set(key,{slot,value});
   }
  }
 }
 return {applied,conflicts}
}

function effectiveBodyValues(doc){
 const {values}=doc;
 if(!doc.sv?.bodyCovers||doc.bodyCoverPreview===false)return values;
 let result=values;
 for(const [key,{value}] of bodyCoverState(doc).applied){
  if(value===values[key])continue;
  if(result===values)result={...values};
  result[key]=value;
 }
 return result
}

export { bodyCoverState, effectiveBodyValues };
