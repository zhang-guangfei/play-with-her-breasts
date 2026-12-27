import { preparePixels } from '../../IO/Packages/assets.mjs';

// Adapter from editable card fields to the same RGBA painters as the build.
// The packer, live canvas painter and restored SVS scenes must agree on
// which rows a card selects, including independently styled eyes.
function maskIds(f,side){
 return {brow:f.eyebrowId,lash:f.eyelineUpId,lower:f.eyelineDownId,lid:f.eyelidId,eye:f[side+'Id'],
  hiA:f[side+'Highlight1Id'],hiB:f[side+'Highlight2Id'],hiC:f[side+'Highlight3Id'],
  grade:f[side+'GradMaskId'],pupil:f[side+'OverId'],white:f.whiteId,nose:f.noseId,
  shadow:f.eyeshadowId,lip:f.lipId,cheek:f.cheekId,line:f.lipLineId}
}
const catalogKey=k=>k==='hiB'||k==='hiC'?'hiA':k;
function selectedStyleMasks(looks,{face,body}){
 const selected=new Set();
 if(face){
  for(const side of ['left','right'])for(const [k,id] of Object.entries(maskIds(face,side))){
   const rows=looks.masks?.[catalogKey(k)];
   selected.add((rows?.[id]??rows?.[0])?.[0][2]);
  }
  if(face.detailId===1)selected.add(looks.female?.eyeShade?.pixels);
  selected.add(looks.heads?.find(h=>h.id===face.headId)?.detailMap?.pixels);
 }
 if(body)for(const field of ['nipId','underhairId'])selected.add(looks.bodyLayers?.[field]?.[body[field]]?.pixels);
 selected.delete(undefined);
 return selected
}
async function prepareStyleMasks(looks,sv){
 if(!looks?.deferredStyles||!sv)return;
 await Promise.all([...selectedStyleMasks(looks,sv)].filter(m=>m?.url).map(preparePixels));
}

export { prepareStyleMasks, selectedStyleMasks };
