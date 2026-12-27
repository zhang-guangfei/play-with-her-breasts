import { svs } from '../SVS/index.mjs';
import { mtoon } from '../MToon/index.mjs';
import { normalizeRenderStyle, renderStyles } from './styles.mjs';

const implementations=new Map([svs,mtoon].map(shader=>[shader.id,shader]));
for(const id of Object.keys(renderStyles)){
 if(!implementations.has(id))throw Error('Missing shader implementation: '+id)
}
// Unstyled imported meshes use their original Three.js material.
const standard=Object.freeze({portrait:false,clothZones:false});
const shaderFor=style=>implementations.get(normalizeRenderStyle(style))??standard;

export { shaderFor };
