import { BufferAttribute, MathUtils, Vector3 } from 'three';
import { resolveHemMode, applyHem, looseHem } from '../Clothes/shirt-hems.mjs';
import { effectiveBodyValues } from './wear-values.mjs';

// The asset-level extras stay in the source JSON. GLB and OBJ exporters
// receive the actual visible indices, never the internal bit masks.

const states=new WeakMap(),fits=new WeakMap();
const ramp=(x,a,b)=>MathUtils.smoothstep(x,a,b);
// Symmetric seam allowance in metres (inward, down, forward). Null uses
// the original panel fit alone or its existing single-leg correction.
const raisedThigh=[.0075,.003,.003];
// Compression in metres where the left upper arm rests on the swimsuit.
const swimArm=new Map([['f_pose_00_03',.0005],['Default_Loop_005',.00025]]);
const suitArm=new Map([['Default_Loop_009',.0085],['f_pose_00_03',.014],['f_pose_00_04',.016]]);
const swimSeams=new Map([
 ['Default_Loop_000',null],['Default_Loop_001',null],['Default_Loop_003',raisedThigh],
 ['Default_Loop_004',[.004,.002,.002]],['Default_Loop_006',raisedThigh],
 ['Default_Loop_007',null],['Default_Loop_008',raisedThigh],
 ['f_pose_00_03',null],['f_pose_00_05',null],['f_pose_00_06',[.011,.002,.005]]
]);

function fittedTop(units){
 const gloves=units.get('gloves');
 if(gloves?.cloth?.data.root==='p_cf_gloves_yamato00'&&gloves.meshes.some(m=>m.visible))return 'yamatoSleeves';
 for(const slot of ['top','innerTop']){
  const m=units.get(slot)?.meshes.find(m=>m.visible);
  if(m)return fits.get(m)?.mode
 }
}

function load(base,extension){
 const spec=base.source?.sourceJSON?.asset?.extras?.charaAutoCoverage;
 const geometry=base.meshes[0]?.geometry,index=geometry?.index;
 if(spec?.version!==1||base.meshes.length!==1||!index||index.count!==spec.triangles*3||
    !Array.isArray(spec.rules)||spec.rules.length>64)return null;
 const rules=new Map();
 const extra=extension?.base===base.id&&extension?.triangles===spec.triangles?extension.rules:[];
 for(const rule of [...spec.rules,...extra]){
  if(typeof rule?.mask!=='string'||rule.mask.length!==4*Math.ceil(spec.triangles/24))continue;
  let bits;
  try{bits=atob(rule.mask);}catch{continue}
  if(bits.length!==Math.ceil(spec.triangles/8))continue;
  rules.set(rule.asset,{...rule,bits});
 }
 return {geometry,index,rules,signature:'',removed:0}
}

// Box-shaped blend weights across the two seam panels. The front and back
// runs are cut on the same grid, so coincident UV seam vertices stay welded.
const across=(x,a,b)=>MathUtils.clamp((x-a)/(b-a),0,1);
function easeSeam(p,i,pose,pressure,allowance){
 const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
 if(allowance){
  const ax=Math.abs(x);
  if(ax>=.068||y>=.97)return;
  const w=pressure*across(ax,.002,.014)*(1-across(ax,.045,.068))*(1-across(y,.941,.97))*across(z,-0.043,-0.015);
  const [inset,down,front]=allowance;
  p.setXYZ(i,x-Math.sign(x)*inset*w,y-down*w,z+front*w);
  return
 }
 if(x<=0||x>=.07||y>.97)return;
 if(pose==='Default_Loop_001'){
  const w=pressure*across(x,.003,.016)*(1-across(x,.05,.069))*(1-across(y,.941,.97))*across(z,-0.039,-0.014);
  p.setXYZ(i,x-.0072*w,y,z+.0032*w);
 }else if(pose==='f_pose_00_03'){
  const w=pressure*across(x,.001,.012)*(1-across(x,.039,.06))*(1-across(y,.929,.964))*across(z,-0.043,-0.012);
  p.setXYZ(i,x-.003*w,y-.0015*w,z);
 }
}

// In rest coordinates (metres) before skinning. Move the garment, not the
// skin, at open edges and closures. Never accumulate scale on reapply.
function fitMesh(mesh,mode,pose='',pressure=0,stretch=0){
 const previous=fits.get(mesh);
 if((previous?.mode??'')===mode&&(!mode||previous.pose===pose&&previous.pressure===pressure&&previous.stretch===stretch))return;
 const g=mesh.geometry;
 const {position,normal}=previous??g.attributes;
 g.dispose();
 if(!mode){
  g.setAttribute('position',position);
  if(normal)g.setAttribute('normal',normal);
  fits.delete(mesh);
 }else {
  const p=position.clone(),n=normal?.clone(),v=new Vector3();
  const allowance=mode==='swimBottomSeam'&&swimSeams.get(pose);
  const armInset=mode==='swimTop'&&swimArm.get(pose);
  const [sx,sy,sz,drop]=mode==='layer'?[1.10,1.20,1.03,.003]:[1.06,1.12,1.01,.002];
  for(let i=0;i<p.count;i++){
   const x=position.getX(i),y=position.getY(i),z=position.getZ(i);
   const ax=Math.abs(x),center=Math.sign(x)*.081;
   if(mode==='layer'||mode==='bare'){
    p.setXYZ(i,center+(x-center)*sx,y-drop+Math.max(0,y-.02)*(sy-1),z*sz);
    if(n){
     v.set(normal.getX(i)/sx,normal.getY(i)/(y>.02?sy:1),normal.getZ(i)/sz).normalize();
     n.setXYZ(i,v.x,v.y,v.z);
    }
   }else if(mode==='vest'||mode==='security'||mode==='blouse'){
    // Ease the sleeve around the wrist and the collar along the nape.
    // Only the inset tail reaches this step, never the loose out1 mesh.
    const cuff=mode==='blouse'?.12*ramp(ax,.445,.507):0;
    const tuck=ramp(z,.032,.066)*(1-ramp(y,1.098,1.138))*(1-ramp(ax,.045,.09));
    const collar=(1-ramp(ax,.018,.05))*ramp(y,1.301,1.348)*(1-ramp(z,-0.039,-8e-3));
    p.setXYZ(i,x,y+cuff*(y-1.34),z+cuff*(z+.047)-.004*tuck-.002*collar-(mode==='security'?.007*ramp(y,1.285,1.334)*(1-ramp(ax,.079,.107)):0));
   }else if(mode==='rolled'){
    const cuff=1-ramp(y,.85,.92),waist=ramp(y,1.01,1.08);
    p.setXYZ(i,x+(x-center)*.094*cuff+x*.04*waist,y+.007*waist+.004*ramp(y,1.06,1.085),z*(1+.08*waist+.04*cuff));
   }else if(mode==='hoodie'||mode==='sport'){
    const w=ramp(y,.965,1.005)*(1-ramp(y,1.09,1.124))*(1-ramp(ax,.035,.12))*ramp(z,.025,.06);
    p.setZ(i,z+(mode==='hoodie'?.016:.009)*w);
   }else if(mode==='sneakers'||mode==='trainer'){
    const w=ramp(y,.02,.064)*(mode==='trainer'?.66:1);
    p.setXYZ(i,x+(x-center)*.10*w,y+.015*w,z+(z+.035)*.06*w);
   }else if(mode==='loafer'){
    const w=1-ramp(y,.08,.119);
    p.setXYZ(i,x+(x-center)*.04*w,y+.002*w,z+(z+.018)*.032*w);
   }else if(mode==='sportSocks'||mode==='midSocks'||mode==='tuckedSock'){
    // Compress the sock inside the shoe collar, leaving its visible cuff
    // and the toes in their original positions.
    const w=ramp(y,.03,.07)*(1-ramp(y,.095,.14));
    const tight=mode==='tuckedSock'?.05:mode==='midSocks'?.16:.08;
    p.setXYZ(i,x-(x-center)*tight*w,y-.003*w,z-(z+.03)*tight*w);
   }else if(mode==='tshirt'){
    // Clear the thick rolled front waistband of the short denim bottoms.
    const w=ramp(y,.98,1.02)*(1-ramp(y,1.07,1.135));
    const arm=pose==='Default_Loop_005'?pressure*ramp(x,.059,.089)*(1-ramp(x,.115,.15))*
     ramp(y,1.22,1.255)*(1-ramp(y,1.295,1.33))*(1-ramp(Math.abs(z-.05),.013,.043)):0;
    p.setXYZ(i,x*(1+.04*w)-.0005*arm,y,z*(1+(.03+.205*ramp(z,-0.02,.04))*w));
   }else if(mode==='denim'){
    const w=ramp(y,1.025,1.067);
    p.setXYZ(i,x*(1+.018*w),y,z*(1+.018*w));
   }else if(mode==='suit'){
    const w=.06*ramp(ax,.315,.39);
    // Ease the V opening down slightly where it meets the chest. Keep the
    // lapel, sleeve fit and waistband outside this patch unchanged.
    const opening=(1-ramp(ax,.03,.067))*ramp(y,1.234,1.274)*(1-ramp(y,1.30,1.33))*ramp(z,.04,.065);
    // A small lift at the V opening on rebound. Fold the panel under the
    // forearms separately when they are crossed in front of the torso.
    const lift=pose==='action_f_00_22'?.0015*pressure*opening:0;
    const inset=suitArm.get(pose);
    const forearm=inset?inset*pressure*ramp(pose==='Default_Loop_009'?x:ax,.027,.049)*(1-ramp(ax,.093,.125))*
     ramp(y,1.144,1.18)*(1-ramp(y,1.29,1.324))*ramp(z,.04,.07):0;
    p.setXYZ(i,x,y+(y-1.345)*w-.0025*opening,z+(z+.047)*w+lift-forearm);
   }else if(mode==='skirt'){
    const w=pressure*(1-ramp(y,.82,.94));
    const back=w*(1-ramp(ax,.06,.12))*(1-ramp(z,-0.058,-0.025));
    p.setXYZ(i,x*(1+.02*w),y+.014*back,z*(1+.04*w)-.025*back);
   }else if(mode==='swimTop'){
    // The turned shoulder in standing pose 06 leaves less room at the nape.
    const depth=.004-(pose==='f_pose_00_06'?.0015*pressure:0);
    // The centre of the lower band follows different weights from the
    // neighbouring skin. Give the edge vertical room during rebound.
    const band=(1-ramp(ax,.052,.095))*(1-ramp(y,1.237,1.266))*ramp(z,.035,.065);
    const arm=armInset?armInset*pressure*ramp(x,.07,.097)*ramp(y,1.22,1.255)*
     (1-ramp(y,1.295,1.33))*(1-ramp(Math.abs(z-.028),.01,.035)):0;
    // At high volume the two inner edges converge. Draw the bridge
    // down over the fold, easing out towards the side panels.
    const edge=y-.0025*band;
    const ease=stretch*(1-ramp(edge,1.242,1.291))*ramp(z,-8e-3,.014);
    const outer=ramp(ax,.057,.089);
    p.setXYZ(i,x-arm+Math.sign(x)*.001*ease*outer,
     edge-ease*(.003+.0115*(1-ramp(ax,.028,.051))),
     z+.002*ease*(1-outer)-depth*ramp(y,1.35,1.39)*(1-ramp(z,-0.065,-0.04)));
   }else if(mode==='swimBottom'||mode==='swimBottomSeam'){
    const seam=mode==='swimBottomSeam'&&pose==='Default_Loop_001'?(1-ramp(y,.92,.968))*(1-ramp(ax,.044,.063)):0;
    // Ease the seam into the fold of the raised leg. Only affect a
    // narrow strip and leave the garment's side edges and waistband intact.
    const panel=pressure*(1-ramp(y,.945,.995))*(1-ramp(ax,.052,.085))*ramp(z,-0.05,-0.015);
    const back=(1-ramp(ax,.008,.036))*ramp(y,.88,.92)*(1-ramp(y,.985,1.007))*(1-ramp(z,-0.085,-0.065));
    const bend=pose==='f_pose_00_05',inset=bend?.004:pose==='Default_Loop_001'?.002:0;
    p.setXYZ(i,x*(1+.02*ramp(ax,.08,.118))-Math.sign(x)*inset*panel*ramp(ax,.006,.02),
     y-.003*seam*pressure-(bend?.002*panel:0),z-.0025*back+(bend?.008:.006)*panel*ramp(z,-0.025,.018));
    if(pressure)easeSeam(p,i,pose,pressure,allowance);
   }else if(mode==='flipflops'){
    const w=ramp(y,.021,.043);
    const strap=(1-ramp(Math.abs(z-.078),.005,.022))*(1-ramp(Math.abs(ax-.068),.004,.022));
    p.setXYZ(i,x,y+.003*w,z+.0016*strap);
   }
  }
  if(pressure>0&&(mode==='suit'||mode==='tshirt'))settleWaist(p,mode,pose,pressure,g);
  g.setAttribute('position',p);
  if(n)g.setAttribute('normal',n);
  fits.set(mesh,{mode,position,normal,pose,pressure,stretch});
 }
 g.computeBoundingBox();g.computeBoundingSphere();
}

// The suit stores both the jacket and its tucked shirt in one primitive.
// Identify the shirt's three connected panels by their hem and collar height
// once. Compressing both layers would push the tucked shirt into the skin.
const shirtPanels=new WeakMap();
function underlayer(geometry){
 if(shirtPanels.has(geometry))return shirtPanels.get(geometry);
 const p=geometry.attributes.position,idx=geometry.index.array;
 const roots=Uint32Array.from({length:p.count},(_,i)=>i);
 function root(i){
  while(i!==roots[i])i=roots[i]=roots[roots[i]];
  return i
 }
 for(let i=0;i<idx.length;i+=3){
  const a=root(idx[i]);
  roots[root(idx[i+1])]=a;
  roots[root(idx[i+2])]=a;
 }
 const bounds=new Map();
 for(let i=0;i<p.count;i++){
  const id=root(i),y=p.getY(i);
  if(!bounds.has(id))bounds.set(id,{min:y,max:y});
  const b=bounds.get(id);
  b.min=Math.min(b.min,y);b.max=Math.max(b.max,y);
 }
 const panels=Uint8Array.from(roots,(_,i)=>{
  const {min,max}=bounds.get(root(i));
  return min>1.04&&min<1.06&&max>1.38
 });
 shirtPanels.set(geometry,panels);
 return panels
}

// These three authored loops rest the arms on different sides of the waist.
// Model fabric compression only in the contact patch, blending it out
// towards the waistband. The bind mesh and body geometry stay intact.
function settleWaist(p,mode,pose,pressure,g){
 const inner=mode==='suit'&&underlayer(g);
 for(let i=0;i<p.count;i++){
  const x=p.getX(i),y=p.getY(i),z=p.getZ(i),ax=Math.abs(x);
  if(mode==='tshirt'&&pose==='Default_Loop_001'&&y>1.22){
   // The tucked-back arm compresses the left back panel below the sleeve.
   const w=ramp(y,1.22,1.28)*(1-ramp(y,1.34,1.405))*ramp(x,.035,.070)*
    (1-ramp(x,.117,.15))*(1-ramp(z,-0.065,-0.025));
   p.setZ(i,z+.010*pressure*w);
  }
  // Keep the lower front of the outer jacket clear of the skirt
  // as the left hand presses on the opposite side of the garment.
  if(mode==='suit'&&pose==='Default_Loop_001'&&y<1.05){
   const w=pressure*ramp(-x,.052,.09)*(1-ramp(y,1.01,1.05))*ramp(z,.003,.036);
   p.setXYZ(i,x-.002*w,y+.003*w,z+.001*w);continue
  }
  if(y<.99||y>1.23||ax<.04||ax>.20||inner[i])continue;
  if(pose==='Default_Loop_000'){
   const w=pressure*ramp(y,1.094,1.116)*(1-ramp(y,1.16,1.22))*ramp(ax,.043,.09)*
    (1-ramp(ax,.14,.17))*ramp(z,-0.035,.02);
   p.setXYZ(i,x-Math.sign(x)*.009*w,y,z-.0045*w);
  }else if(pose==='Default_Loop_001'){
   const w=pressure*(mode==='suit'?.55:1)*ramp(y,1,1.025)*(1-ramp(y,1.085,1.14))*ramp(x,.045,.098)*
    (1-ramp(x,.17,.2))*(1-ramp(z,-0.055,.005));
   p.setXYZ(i,x-.006*w,y,z+(mode==='suit'?.009:.006)*w);
  }else if(pose==='Default_Loop_002'){
   const w=pressure*ramp(y,1.012,1.046)*(1-ramp(y,1.10,1.15))*ramp(-x,.045,.095)*(1-ramp(-x,.17,.2));
   const suit=mode==='suit';
   p.setXYZ(i,x+(suit?.006:.0015)*w,y,z-(suit?.003:0)*Math.sign(z)*w*ramp(Math.abs(z),.01,.06));
  }
 }
}
function applyCoverage(units,doc,extension,skirtTypes){
 const base=units.get('base');
 if(base&&!states.has(base))states.set(base,load(base,extension));
 const state=states.get(base);
 const active=[];
 let layer=false;
 if(state)for(const p of doc.parts){
  const rule=state.rules.get(p.asset),u=units.get(p.slot);
  if(rule?.slot!==p.slot||!p.visible||p.mode!=='skin'||u?.id!==p.asset||!u.meshes.some(m=>m.visible))continue;
  if(rule.slot==='socks'||rule.slot==='legwear')layer=true;
  // Older body bundles and wardrobe extensions both baked an opaque
  // leg cutout for this dyeable mesh. Keep the skin and the shoe fit.
  if(rule.slot==='legwear'&&u.meshes.some(m=>m.name==='o_panst_a'))continue;
  active.push(rule);
 }
 const waistband=active.some(r=>r.slot==='bottom');
 const bottomUnit=units.get('bottom');
 const hasBottom=!!bottomUnit?.meshes.some(m=>m.visible);
 const skirtType=hasBottom?(skirtTypes?.get(bottomUnit.id)??0):0;
 const shirtType=doc.sv?.slots?.top?.shirtType;
 for(const [slot,u] of units){
  let mode=active.find(r=>r.slot===slot)?.fit??'';
  if(mode==='sandal03')mode=layer?'layer':'bare';
  if(['sneakers','trainer'].includes(mode)&&!layer)mode='';
  if(mode==='sportSocks'&&active.some(r=>r.fit==='loafer'))mode='tuckedSock';
  if(mode==='loafer'&&!active.some(r=>r.fit==='sportSocks'))mode='';
  if((mode==='sportSocks'||mode==='midSocks'||mode==='tuckedSock')&&!active.some(r=>['sneakers','trainer','loafer'].includes(r.fit)))mode='';
  const clip=doc.motion?.clearance===false?'':doc.clip;
  // Extra ease at the seat when a pose bends a thigh across the body.
  if(mode==='swimBottom'&&swimSeams.has(clip))mode='swimBottomSeam';
  if(mode==='skirt'&&clip!=='f_pose_00_03')mode='';
  if(mode==='tshirt'&&!active.some(r=>r.fit==='denim'))mode='';
  const contact=mode==='suit'||mode==='tshirt'&&clip!=='Default_Loop_000';
  const upper=mode==='swimTop'&&(swimArm.has(clip)||clip==='f_pose_00_06')||
   mode==='suit'&&(suitArm.has(clip)||clip==='action_f_00_22')||mode==='tshirt'&&clip==='Default_Loop_005';
  const pose=(mode==='skirt'||mode==='swimBottomSeam'||upper||contact&&/^Default_Loop_00[012]$/.test(clip))?clip:'';
  const pressure=pose?ramp(doc.motion?.strength??1,.72,1):0;
  const stretch=mode==='swimTop'&&doc.library?.id==='samples-0000'?ramp(effectiveBodyValues(doc).body3??.5,.62,1):0;
  const loose=!waistband&&(mode==='blouse'||mode==='security');
  const hemMode=slot==='top'&&u.hem&&doc.library?.id==='samples-0000'?
   resolveHemMode(u.hem,{shirtType:shirtType??(u.hem.defaultMode==='in'?0:1),hasBottom,skirtType}):null;
  for(const m of u.meshes){
   if(hemMode&&m.name===u.hem.replaces){
    if(hemMode!==u.hem.defaultMode){
     fitMesh(m,'');
     applyHem(m,u.hem,hemMode);
    }else {
     applyHem(m,u.hem,hemMode);
     fitMesh(m,mode,pose,pressure);
    }
   }else if(!hemMode&&slot==='top'){
    if(loose)fitMesh(m,'');
    if(looseHem(m,u.id,loose))fits.delete(m);
    else fitMesh(m,mode,pose,pressure);
   }else fitMesh(m,mode,pose,pressure,stretch);
  }
 }
 if(!state)return 0;
 const signature=active.map(r=>r.asset).join('/');
 if(state.signature===signature)return state.removed;
 const {geometry,index}=state;
 let next=index;
 if(active.length){
  const src=index.array,visible=new src.constructor(src.length);
  let length=0;
  for(let i=0,t=0;i<index.count;i+=3,t++){
   if(active.some(r=>r.bits.charCodeAt(t>>3)&(1<<(t&7))))continue;
   visible[length++]=src[i];visible[length++]=src[i+1];visible[length++]=src[i+2];
  }
  if(length>0&&length<index.count)next=new BufferAttribute(visible.slice(0,length),1);
 }
 // Drop any VAO and previous GPU index buffer before changing the attribute.
 geometry.dispose();geometry.setIndex(next);
 state.signature=signature;state.removed=(index.count-next.count)/3;
 return state.removed
}

export { applyCoverage, fittedTop };
