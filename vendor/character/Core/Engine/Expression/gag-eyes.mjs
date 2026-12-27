import * as T from 'three';
import { unzlibSync } from 'three/addons/libs/fflate.module.js';
import { bytesOf } from '../../IO/Packages/assets.mjs';

// cha_eyeset 23 and 24 mix two pictures. Stack them in a single material so
// model exports retain both halves without custom shaders or extra meshes.
function eyeTexture(catalog,style){
 const {left,right}=style,a=catalog.textures[left],b=catalog.textures[right];
 const rgba=unzlibSync(bytesOf(a.pixels));
 let pixels=rgba,height=a.height;
 if(left!==right){
  pixels=new Uint8Array(rgba.length*2);
  pixels.set(rgba);pixels.set(unzlibSync(bytesOf(b.pixels)),rgba.length);
  height*=2;
 }
 const map=new T.DataTexture(pixels,a.width,height);
 map.name=left===right?left:left+'_'+right;
 map.colorSpace=T.SRGBColorSpace;map.generateMipmaps=true;
 map.minFilter=T.LinearMipmapLinearFilter;map.magFilter=T.LinearFilter;map.needsUpdate=true;
 return map
}

// The source defines axes, rotation directions, pulsing flags and atlas grid.
// Drive the phase from the editor clock so pause, seeking and exports agree.
// Rates and the small pulse scale are preview approximations.
function setupUV(uv,data,style){
 const [columns,rows,rate]=style.tile,[speed,width]=style.pulse;
 const rotating=style.rotation.some(Boolean),split=style.left!==style.right;
 const animated=rotating||speed||rate;
 const sample=seconds=>{
  const phase=seconds*2*Math.PI;
  const scale=1+width*.09*(1-Math.cos(phase*speed));
  const frame=Math.floor(seconds*rate*columns*rows)%(columns*rows);
  const c=scale*Math.cos(rotating?phase:0),s=scale*Math.sin(rotating?phase:0);
  for(let i=0;i<uv.count;i++){
   // The source vertex red channel marks left, green marks right.
   const side=data.color[i*4]?0:1;
   const x=data.uv[2*i]-.5,y=data.uv[2*i+1]-.5,sine=s*style.rotation[side];
   const u=x*c-y*sine+.5,v=x*sine+y*c+.5;
   uv.setXY(i,(u+frame%columns)/columns,split?(v+side)*.5:(v+Math.floor(frame/columns))/rows);
  }
  uv.needsUpdate=true;
 };
 sample(0);
 return animated?sample:null
}

function create(head,data){
 const face=head.meshes.find(m=>m.name==='cf_O_face');
 if(!face?.isSkinnedMesh)return null;
 const joints=data.joints.map(name=>face.skeleton.bones.findIndex(b=>b.name===name));
 if(joints.some(i=>i<0))return null;
 const geometry=new T.BufferGeometry();
 geometry.setAttribute('position',new T.Float32BufferAttribute(data.position,3));
 geometry.setAttribute('uv',new T.Float32BufferAttribute(data.uv,2));
 geometry.setAttribute('skinIndex',new T.Uint16BufferAttribute(data.skinIndex.map(i=>joints[i]),4));
 geometry.setAttribute('skinWeight',new T.Float32BufferAttribute(data.skinWeight,4));
 geometry.setIndex(data.index);geometry.computeVertexNormals();
 const material=new T.MeshBasicMaterial({name:'cf_m_gageye_00',toneMapped:false,
  transparent:true,depthWrite:false,alphaTest:.01});
 const mesh=new T.SkinnedMesh(geometry,material);
 mesh.name='cf_O_gag_eye_00';mesh.frustumCulled=false;
 mesh.bindMode=face.bindMode;mesh.bind(face.skeleton,face.bindMatrix);
 const normal=head.meshes.filter(m=>/^cf_O_(?:hitomi_[LR]|eyelid|eyelash_up|namida_[SML])$/.test(m.name));
 return {mesh,face,normal,select(catalog,style){
  if(this.id===style.id)return;
  const map=eyeTexture(catalog,style);
  material.map?.dispose();material.map=map;material.needsUpdate=true;
  this.animate=setupUV(geometry.attributes.uv,data,style);
  this.id=style.id;
 },dispose(){
  mesh.removeFromParent();geometry.dispose();material.map?.dispose();material.dispose();
 }}
}

// Called after applying the document's per-mesh visibility. Returning to a
// regular expression therefore respects the user's hidden mesh selection.
function updateGagEyes(head,catalog,id,wireframe){
 if(!head)return;
 const style=catalog?.styles?.[id];
 if(style&&!head.gag&&catalog.heads[head.id])head.gag=create(head,catalog.heads[head.id]);
 const gag=head.gag;
 head.gagActive=!!(style&&gag);
 if(!gag)return;
 if(head.gagActive){
  gag.select(catalog,style);
  if(!style.overlay)for(const m of gag.normal)m.visible=false;
  gag.mesh.material.wireframe=wireframe;
  if(!gag.mesh.parent)gag.face.add(gag.mesh);
 }else gag.mesh.removeFromParent();
}

export { updateGagEyes };
