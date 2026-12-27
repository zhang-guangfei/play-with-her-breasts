import table from '../../../DefaultData/Character/0000/body-curves.json.mjs';

// Corrections belong to the supplied skin and its original controller groups.
// A custom mapping on one parameter must not disable the other sliders.
function registered(doc){
 return doc.library?.id==='samples-0000'&&doc.parts.some(p=>p.slot==='base'&&p.asset===table.base)
}
function original(rule){
 const index=table.rules[rule.key]?.[rule.target+'/'+rule.kind+'/'+rule.axis];
 const expected=table.curves[index],c=rule.curve;
 if(!expected||c?.length!==expected.length)return false;
 for(let i=0;i<c.length;i++)if(c[i][0]!==i/(c.length-1)||c[i][1]!==expected[i])return false;
 return true
}

// Bind-relative samples with the short angular arc unwrapped. On this rig
// the opening angle is the only chest track whose midpoint differs from bind.
function sample(path,t){
 const a=table.delta[path],x=Math.min(1,Math.max(0,t??.5))*24,i=Math.min(23,Math.floor(x));
 return a[i]+(a[i+1]-a[i])*(x-i)
}
const kinds={P:'position',S:'scale',R:'rotation'};
const ruleCounts=Object.fromEntries(Object.entries(table.rules).map(([k,r])=>[k,Object.keys(r).length]));

// ShapeBodyInfoFemale.UpdateCorrect separates the three length pivots (t)
// from the skin radii (s). The middle skin bone has a maximum vertex weight
// of 0.494, so its authored scale over 3 is intentional. Do not apply it to
// a pivot, propagate it down the chain, or compress it to a smaller range.
function chestControls(values,use,add){
 const size=use(3),sharp=use(8),form=use(9);
 const track=(id,name,axis)=>sample(name+'/'+axis,values['body'+id]);
 function bind(id,src,target,axes,sign=1,offset=false){
  if(!use(id))return;
  for(const axis of axes.split(' ')){
   const flip=axis==='Px'||axis==='Ry'?-1:1;
   add(id,target,axis,flip*sign*track(id,src,axis),offset);
  }
 }
 const centre='cf_s_bust00_C';
 bind(3,'bust00_C_size',centre,'Pz Sx Sy Sz');
 bind(4,'bust00_C_ty',centre,'Py Pz');
 bind(5,'bust00_C_ry',centre,'Pz');
 bind(7,'bust00_C_rx',centre,'Py Pz Rx');
 bind(9,'bust00_C_shape1',centre,'Pz Sx Sy');
 bind(15,'bust00_C_aid03',centre,'Pz');
 for(const side of ['L','R']){
  const mirror=side==='L'?1:-1;
  const skin=n=>'cf_s_bust0'+n+'_'+side,link=n=>'cf_t_bust0'+n+'_'+side;
  bind(3,'bust01_size',link(1),'Py Pz Rx');
  bind(3,'bust01_size',link(1),'Ry',mirror);
  bind(3,'bust02_size',link(2),'Pz');
  bind(3,'bust03_size',link(3),'Pz');
  bind(3,'bust01_size',skin(1),'Sx Sy Sz');
  bind(3,'bust02_size',skin(2),'Sx Sy Sz');
  bind(3,'bust03_size',skin(3),'Sx Sy');
  for(const [stem,axes] of [['01','Pz Sx Sy Sz'],['02_root','Pz Sx Sy'],['02_tip','Pz']]){
   const name='bnip'+stem+'_bustsize_'+side;
   bind(3,name,'cf_s_'+name,axes);
  }
  bind(4,'bust_ty',skin(0),'Py Pz');
  bind(5,'bust_L_ry',skin(0),'Pz');
  bind(5,'bust_'+side+'_ry',link(1),'Ry');
  bind(6,'bust_'+side+'_tx',link(1),'Px');
  bind(7,'bust_rx',skin(0),'Py Pz Rx');
  if(sharp){
   const dz=track(8,'bust_tz','Pz');
   add(8,link(2),'Pz',dz/2);
   add(8,link(3),'Pz',dz/3);
   for(const axis of ['Sx','Sy','Sz']){
    const gain=size?1+track(3,'bust_tz_size',axis):1;
    const d=track(8,'bust_tz',axis)*gain;
    add(8,skin(axis==='Sz'?1:2),axis,d,true);
    add(8,skin(3),axis,d,true);
   }
  }
  // Only the centre multiplies scales. Shape and sharpness on the
  // paired segments are additive offsets from the size-dependent radius.
  if(form){
   bind(9,'bust01_shape1',skin(1),'Pz Rx');
   bind(9,'bust01_shape1',skin(1),'Ry',mirror);
   bind(9,'bust02_shape1',skin(2),'Pz');
   bind(9,'bust02_shape1',skin(2),'Ry',mirror);
   bind(9,'bust03_shape1',skin(3),'Pz Rx');
   for(const n of [1,2,3])bind(9,'bust0'+n+'_shape1',skin(n),n===1?'Sx Sy':'Sx Sy Sz',1,true);
  }
  bind(10,'bust01_shape2',skin(0),'Rx');
  bind(10,'bust01_shape2',link(1),'Py Pz');
  bind(10,'bust01_shape3',link(1),'Rx');
  bind(15,'bust00_aid03',skin(0),'Pz');
  bind(17,'bust00_aid02',skin(0),'Pz');
 }
}

function calibrateBody(doc,unit,values,drives){
 if(!unit||unit.asset!==table.base||!registered(doc))return {drives};
 const match=new Map();
 for(const r of doc.bindings){
  if(r.slot!=='base'||!Object.hasOwn(table.rules,r.key))continue;
  match.set(r.key,original(r)?(match.get(r.key)??0)+1:NaN);
 }
 const matched=key=>match.has(key)&&match.get(key)===ruleCounts[key];
 const use=id=>matched('body'+id);
 const bodySprings=use(-1)&&use(-2)&&use(-3);
 const materialSize=use(-4)&&doc.light?.style==='svs';
 // The indices and raw parameter values remain available to the card writer.
 // Gravity, spring equilibrium and local UV size each have a single owner.
 const result=[];
 const available=unit.jointIndex??new Set(unit.joints);
 // A saved, exclusive axis may also be a destination of a new size /
 // shape coupling that wasn't declared in the original card.
 const exclusive=new Set();
 for(const r of doc.bindings)if(r.slot==='base'&&!r.mix&&!matched(r.key)&&
   r.kind!=='morph'&&r.target.includes('_bust'))exclusive.add(r.target+'/'+r.kind+'/'+r.axis);
 function add(id,target,axis,d,offset=false){
  if(!available.has(target))return;
  const kind=kinds[axis[0]];
  if(exclusive.size&&exclusive.has(target+'/'+kind+'/'+axis[1]))return;
  // Canonicalise mirrored zero so the in-memory and JSON plans agree.
  const drive={key:'body'+id,slot:'base',target,axis:axis[1],kind,value:kind==='scale'&&!offset?1+d:d+0};
  if(offset)drive.additive=true;
  if(kind==='rotation'&&target.includes('_bust'))drive.order='YXZ';
  result.push(drive);
 }
 function apply(id,src,target,axes,gain){
  for(const axis of axes.split(' '))add(id,target,axis,gain*sample(src+'/'+axis,values['body'+id]));
 }
 const hip=use(26),waist=use(25);
 for(const d of drives){
  if(d.slot!=='base'){result.push(d);continue}
  if(bodySprings&&['body-1','body-2','body-3'].includes(d.key)||materialSize&&d.key==='body-4')continue;
  const {target,axis,kind}=d;
  if(matched(d.key)&&(/^body([3-9]|10)$/.test(d.key)||
    (d.key==='body15'||d.key==='body17')&&target.startsWith('cf_s_bust00_')))continue;
  if(hip&&d.key==='body26'){
   if(target==='cf_s_siri_C'){
    // The centre joins both sides and only has a depth channel.
    if(kind==='scale')continue;
    d.value*=.82/.48;
   }else if(kind==='scale'){
    d.value=1+(d.value-1)*(axis==='x'?1:axis==='y'?.85:.82)/.65;
    // Keep the inner edge supported while increasing lateral reach. The
    // source has no separate hip-width slider. Both sides use the same Sx.
    if(axis==='x')add(26,target,'Px',(target.endsWith('_L')?1:-1)*.021*(d.value-1));
   }else if(axis==='z')d.value*=.88/.65;
  }
  if(waist&&d.key==='body25'&&target==='cf_s_waist02'&&kind==='position'){
   for(const side of ['L','R','C'])add(25,'cf_s_siri_'+side,'Pz',d.value);
  }
  result.push(d);
 }
 chestControls(values,use,add);
 if(use(21)){
  apply(21,'berry','cf_s_spine01','Py Sx Sz',.45);
  apply(21,'berry','cf_s_waist01','Rx Sx Sz',.4);
 }
 if(use(28))apply(28,'siri_aid_thigh','cf_s_siri_C','Pz',.3);
 for(const side of ['L','R']){
  if(use(11))apply(11,'bnip01','cf_s_bnip01_'+side,'Sx Sy',.22);
  if(use(15))apply(15,'arm_'+side+'_aid03','cf_s_arm01_'+side,'Sz',.5);
  if(use(28))apply(28,'siri_aid_thigh','cf_s_siri_'+side,'Pz',.3);
  if(use(34))apply(34,'shoulder','cf_s_shoulder02_'+side,'Sz',.55);
 }
 const chestRoot=use(3)&&!doc.bindings.some(b=>b.slot==='base'&&b.target==='cf_d_bust00');
 return {drives:result,bodySprings,materialSize,chestRoot}
}

export { calibrateBody };
