import { MToonMaterial } from '@pixiv/three-vrm-materials-mtoon';
import { Color } from 'three';

// MToon expects one UV set. Keep separate alpha maps and mixed UV sets
// on the standard path instead of silently dropping a coordinate channel.
function supportsMToon(src,edit){
 if(edit.alphaMap||(edit.alphaMap!==null&&src.alphaMap))return false;
 const channel=k=>edit.sampling?.[k]?.uv??src[k]?.channel??0;
 const has=k=>edit[k]!==null&&(edit[k]||src[k]);
 const main=has('map')?channel('map'):0;
 return ['normalMap','emissiveMap'].every(k=>!has(k)||channel(k)===main)
}
function clothingPass(m,{maps}){
 const names=Object.keys(maps);
 for(const k of [...names,'lineWidth','shadow','rim','cap','cap2'])m.uniforms['ca_'+k]={value:maps[k]??0};
 const read=(k,at,otherwise)=>maps[k]?'texture2D(ca_'+k+', '+at+').rgb':otherwise;
 const declarations=names.map(k=>'uniform sampler2D ca_'+k+';').join('\n');
 // UV0 detail masks from the registered renderer. Keep the line and shade
 // response separate from the baked, colour-editable diffuse texture.
 const detail=`
  vec3 caD=${read('clothDetail','vUv','vec3(0.)')};
  float caW=${read('clothExtra','vUv','vec3(.5)')}.b;
  float caInk = clamp(caD.r * (.65+ca_lineWidth*(.75+caW)),0.,.93);
  float caFold = clamp(caD.g * ca_shadow,0.,1.);
  float caFacing = clamp(abs(dot(normal,viewDir)),0.,1.);
  vec2 caCoord = vec2(normal.x,-normal.y)*.5+.5;
  vec2 caMetal=${read('clothCapMask','vUv','vec3(0.)')}.rg;
  vec3 caSpec1=${read('clothCap','caCoord','vec3(0.)')};
  vec3 caSpec2=${read('clothCap2','caCoord','vec3(0.)')};
  col *= (1.-caInk)*(1.-.32*caFold)*(.94+.06*caFacing);
  col += (caSpec1*caMetal.x*ca_cap+caSpec2*caMetal.y*ca_cap2)*(1.-caInk);
  col += caD.b*ca_rim*pow(1.-caFacing,2.)*diffuseColor.rgb;
 `;
 m.fragmentShader=declarations+'\nuniform float ca_lineWidth,ca_shadow,ca_rim,ca_cap,ca_cap2;\n'+
  m.fragmentShader.replace('col += totalEmissiveRadiance;',detail+'\n col += totalEmissiveRadiance;');
}
function createMToon(hair,cloth){
 const m=new MToonMaterial({fog:false});
 if(cloth)clothingPass(m,cloth);
 // Imported materials may use a non-default GLB texture channel.
 m.vertexShader=m.vertexShader.replace('vUv = uv;',`
      #ifdef MAP_UV
        vUv = MAP_UV;
      #else
        vUv = uv;
      #endif
 `);
 // MToon 3.7 reads tangent varyings in its normal-map fragment path
 // but only writes vNormal. Match the Three.js r180 skinned vertex basis.
 m.vertexShader=m.vertexShader.replace('varying vec3 vNormal;',`
  varying vec3 vNormal;
  #ifdef USE_TANGENT
  varying vec3 vTangent;
  varying vec3 vBitangent;
  #endif
 `).replace('vNormal = normalize( transformedNormal );','#include <normal_vertex>');
 if(hair){
  // The preset's strand mask is authored on UV1. Use it to delimit the
  // view-dependent MToon matcap without multiplying the diffuse colour.
  const target='rim += matcapFactor * matcap;';
  if(!m.fragmentShader.includes(target))throw Error('MToon 材质版本不匹配');
  m.uniforms.caStrand={value:null};m.uniforms.caStrandSize={value:1};
  m.vertexShader=`#ifndef USE_UV1
attribute vec2 uv1;
#endif
varying vec2 caGlossUV;
`+m.vertexShader.replace('void main() {','void main() {\n caGlossUV = uv1;');
  m.fragmentShader='uniform float caStrandSize; uniform sampler2D caStrand;\nvarying vec2 caGlossUV;\n'+
   m.fragmentShader.replace(target,`
    float strand = texture2D(caStrand,vec2(caGlossUV.x,clamp(.5+(caGlossUV.y-.5)/caStrandSize,.001,.999))).r;
    float facing = smoothstep(.42,.88,abs(dot(viewDir,normal)));
    rim += matcapFactor * matcap * strand * facing;
   `);
 }
 return m
}
const shade={skin:0xf19d92,hair:0x8a7384,clothes:0xb4b4d2,standard:0xbcb4cf};
const white=new Color(0xffffff);
function applyMToon(m,light,role,hair,cloth){
 if(cloth)for(const [key,val] of Object.entries({...cloth.maps,...cloth.params}))m.uniforms['ca_'+key].value=val;
 m.ignoreVertexColor=!m.vertexColors;
 m.shadeMultiplyTexture=m.map;
 m.shadeColorFactor.set(shade[role]??shade.standard).lerp(new Color(light.shade),.22)
  .lerp(white,1-light.stylize).multiply(m.color);
 m.shadingToonyFactor=1-light.softness;
 m.shadingShiftFactor=-light.threshold;
 m.giEqualizationFactor=.9;
 m.parametricRimColorFactor.set(light.rimColor).multiplyScalar(light.edge*light.rim*(role==='skin'?.52:.32));
 m.parametricRimFresnelPowerFactor=4;
 m.rimLightingMixFactor=.35;
 if(hair){
  m.uniforms.caStrand.value=hair.hairGloss;
  m.uniforms.caStrandSize.value=.25+1.5*(hair.size??.5);
  m.matcapTexture=hair.hairCap;
  m.matcapFactor.set(hair.color||'#ffffff').multiplyScalar(1.4);
 }
 m.uniforms.alphaTest.value=m.alphaTest;
 m.update(0);
}

export { applyMToon, createMToon, supportsMToon };
