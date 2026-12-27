import { orientBaseMaterials, applySVSBase } from './Shared/base-material.mjs';

// Registered characters use an additional portrait pass, unmatched parts
// keep a standard material that also works in model exports.
const svs=Object.freeze({
 id:'svs', portrait:true, clothZones:true, orient:orientBaseMaterials,
 apply(material,light,role,slot,hair,cloth){
  applySVSBase(material,light,role,slot,hair,cloth);
 }
});

export { svs };
