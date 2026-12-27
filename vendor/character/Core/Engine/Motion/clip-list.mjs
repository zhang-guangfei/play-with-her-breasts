import clips from './svs-pose-data.mjs';

const svsPoses=Object.freeze(clips.map(({id,name,sourceId,duration})=>
 Object.freeze({id,name,sourceId,duration})));

export { svsPoses };
