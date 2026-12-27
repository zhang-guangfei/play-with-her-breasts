// Reversible prefilter for the built-in GLBs only. Leave the JSON, padding,
// and all other views byte-identical. Never round or reinterpret floats.
function transform(bytes,decode){
 const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const u32=offset=>data.getUint32(offset,true);
 if(bytes.length<28||u32(0)!==0x46546c67||u32(4)!==2||u32(8)!==bytes.length||u32(16)!==0x4e4f534a)
  throw Error('Invalid built-in GLB header');
 const bin=28+u32(12);
 if(bin>bytes.length||u32(bin-4)!==0x004e4942||bin+u32(bin-8)>bytes.length)
  throw Error('Invalid built-in GLB buffer');
 const {meshes=[],accessors=[],bufferViews=[]}=JSON.parse(new TextDecoder().decode(bytes.subarray(20,bin-8)));
 const tangents=new Set(meshes.flatMap(m=>m.primitives.map(p=>p.attributes.TANGENT)));
 const spans=[];
 let largest=0;
 for(const [index,a] of accessors.entries()){
  // Group the bytes of a triangle (3 ushort indices), UV pair or tangent.
  // Skinning weights and positions compress better in their original order.
  const stride=a.componentType===5123&&a.type==='SCALAR'?6:
   a.componentType===5126&&a.type==='VEC2'?8:tangents.has(index)?16:0;
  const view=bufferViews[a.bufferView];
  if(!stride||!view||view.buffer!==0||view.byteStride||a.byteOffset)continue;
  const {byteOffset=0,byteLength}=view;
  if(!Number.isSafeInteger(byteOffset)||byteOffset<0||!Number.isSafeInteger(byteLength)||
     byteLength<=0||byteOffset+byteLength>u32(bin-8))throw Error('Invalid built-in GLB view');
  spans.push([bin+byteOffset,byteLength,stride]);
  largest=Math.max(largest,byteLength);
 }
 // Reverse traversal also inverts a sequence of overlapping views.
 const scratch=new Uint8Array(largest);
 spans.reverse();
 for(const [offset,length,stride] of spans){
  const view=bytes.subarray(offset,offset+length);
  let cursor=0;
  for(let lane=0;lane<stride;lane++){
   let previous=0;
   {
    for(let i=lane;i<length;i+=stride){
     previous=(previous+view[cursor++])&255;
     scratch[i]=previous;
    }
   }
  }
  view.set(scratch.subarray(0,length));
 }
 return bytes
}
const restoreModel=bytes=>transform(bytes);

export { restoreModel };
