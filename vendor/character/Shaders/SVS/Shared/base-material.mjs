import { MathUtils, Color, Vector3 } from 'three';

// SVS base materials for unmatched meshes and portable export, Three r180. The skinned TBN, normal maps, depth, coverage,
// shadow-map lookup, output transfer and tone mapping stay in the Three pipeline.
// Colour arithmetic here is linear. See docs/SVS-RENDER.md for the source passes.

const uniforms=new WeakMap();
function orientBaseMaterials(units,sun,fill){
 for(const unit of units.values())for(const mesh of unit.meshes){
  const materials=Array.isArray(mesh.material)?mesh.material:[mesh.material];
  for(const m of materials){
   const u=uniforms.get(m)?.u;
   if(u){u.caSun.value.copy(sun);u.caFillDir.value.copy(fill);}
  }
 }
}
const common=`
 uniform vec3 caSun,caLight,caShade,caEdge,caFill,caFillDir;
 uniform float caAmbient,caStrength,caWidth,caShift;
 float caSat(float v){return clamp(v,0.,1.);}
 vec3 caSafe(vec3 v){return v*inversesqrt(max(dot(v,v),1.e-9));}
`;
// Eye PNGs already contain sclera, iris, gradients and all three sparkle layers.
// Keep those layers readable through the light transition and avoid another spec lobe.
const eyes=`
 vec3 caN=caSafe(caEyeNormal);
 vec3 caL=mat3(viewMatrix)*caSun;
 float caNL=dot(caN,caL);
 vec3 caC=outgoingLight;
 float caGleam=smoothstep(.58,.95,min(caC.r,caC.g));
 vec3 caCool=vec3(.686578,.797912,1.);
 vec3 caHue=(caC+caCool)*caCool;
 caHue/=max(.001,max(caHue.r,max(caHue.g,caHue.b)));
 float caShadeEye=caSat(1.-caNL)*(.63-.18*caAmbient)*(1.-.5*caGleam);
 vec3 caLitEye=.75*caLight+.25+caAmbient*.11;
 vec3 caEye=caC*mix(caLitEye,.42+.46*caHue,caSat(caShadeEye));
 caEye+=caGleam*vec3(.026,.016,.032)*caSat(caNL);
 outgoingLight=mix(caC,caEye,caStrength);
`;

const begin=`
 vec3 caV=isOrthographic?vec3(0.,0.,1.):caSafe(vViewPosition);
 vec3 caL=mat3(viewMatrix)*caSun;
 vec3 caN=normal;
 float caNV=caSat(dot(caV,caN)),caNL=dot(caL,caN);
 float caUp=dot(mat3(viewMatrix)[1],caN);
 float caSoft=max(caWidth,.85*fwidth(caNL)+.001);
 float caBand=1.-smoothstep(caShift-caSoft,caShift+caSoft,caNL);
 float caShadow=1.-smoothstep(.30,.70,getShadowMask());
 float caRim=.5*smoothstep(.05,.10,pow(max(1.-caNV,0.),10.));
 vec3 caH=caSafe(caV+caL);
 float caNH=caSat(dot(caN,caH));
 vec3 caC=diffuseColor.rgb;
 vec3 caBright=.75*caLight+.25+caAmbient*vec3(.12,.13,.15);
 vec3 caBounce=caFill*caSat(dot(caN,mat3(viewMatrix)*normalize(caFillDir)));
 vec3 caDark=mix(caShade,vec3(.54,.56,.74),.66);
 vec3 caGlint=vec3(0.);
 float caWeight=caSat(caBand+caShadow);
`;
const skin=`
 // Soft wrap on cheeks, a steeper secondary ramp on downward-facing normals.
 float caLower=1.-smoothstep(-.1-caSoft,.18+caSoft,.8*caNL+caUp);
 float caWrap=1.-smoothstep(caShift-.12-caSoft,caShift+.1+caSoft,caNL);
 caWeight=caSat(max(caWrap,.42*caLower)+caShadow);
 caDark=mix(vec3(.96,.55,.46),caShade,.19);
 caBright*=vec3(1.0,1.09,1.069);
 caGlint=vec3(.027,.021,.018)*pow(caNH,35.)*(1.-caWeight)*caLight;
 caGlint+=vec3(.10,.016,.008)*caC*(4.*caWrap*(1.-caWrap));
 caRim*=.65;
`;
const hairVertex=`
 #ifndef USE_UV1
 attribute vec2 uv1;
 #endif
 #ifndef USE_TANGENT
 attribute vec4 tangent;
 #define USE_TANGENT
 #endif
 varying vec2 caStrandUv;
 varying vec3 caT,caB;
`;
const hairDecl=`
 varying vec2 caStrandUv;
 varying vec3 caT,caB;
 uniform sampler2D caStrands,caCap,caRamp,caDetail;
 uniform float caLength,caInner,caFront;
 uniform vec3 caHighlight;
`;
const hairShader=`
 // Forward 0389, tangent-space movement on the second UV set.
 vec2 caTV=vec2(dot(caT,caV),-dot(caB,caV));
 vec2 caTravel=vec2(-.01*(caTV.x+caSun.x),.10*caTV.y+.05*caSun.y);
 vec2 caUV=caStrandUv+caTravel*mix(vec2(1.,0.),vec2(.5),caFront);
 float caScale=caLength<=.5?2.-2.*caLength:1.5-caLength;
 caUV.y=clamp(.44+(caUV.y-.44)*caScale,.001,.999);
 float caFree=1.-caInner*texture2D(caDetail,vMapUv).r;
 float caStrand=texture2D(caStrands,caUV).r*caFree;
 float caGloss=caStrand*(1.-caSat(mix(3.5,3.25,caFront)*pow(1.-caNV,1.3)));
 vec3 caTarget=texture2D(caCap,caN.xy*vec2(.5,-.5)+.5).rgb*caHighlight;
 float caRampU=caSat((caNL-.33-caShift)*(.13/caSoft)+.33);
 float caRampV=caSat(.5*(.8*caNL+caUp)+.3);
 float caRoot=max(texture2D(caRamp,vec2(caRampU,1.-caRampU)).g,
                   .35*texture2D(caRamp,vec2(caRampV,1.-caRampV)).b);
 caWeight=mix(caBand,caRoot,.76);
 caDark=mix(vec3(.37,.35,.46),caShade,.20);
 caC=mix(caC,clamp(caTarget,0.,1.),.95*caGloss);
 caBright*=vec3(1.005,.90,.84);
 caGlint=caC*.035*pow(caNH,38.)*caFree;
 caRim*=caFree*(1.-caWeight);
`;

function fabric(maps){
 const read=(id,def,uv='vMapUv')=>maps[id]?'texture2D(ca_'+id+','+uv+')':def;
 return `
  // Dry cloth 0547/96/97. Red carries ink and green carries self-shade.
  vec3 caD=${read('clothDetail','vec4(0.)')}.rgb;
  float caLift=${read('clothExtra','vec4(0.)')}.r;
  vec2 caCapUv=vec2(caN.x,-caN.y)*.5+.5;
  vec2 caMask=${read('clothCapMask','vec4(0.)')}.rg;
  vec4 caCap1=${read('clothCap','vec4(0.)','caCapUv')};
  vec4 caCap2=${read('clothCap2','vec4(0.)','caCapUv')};
  caC=clamp(caC+(2.*caCap1.rgb-1.)*caSat(caMask.r*ca_cap*caCap1.a),0.,1.);
  caC=clamp(caC+(2.*caCap2.rgb-1.)*caSat(caMask.g*ca_cap2*caCap2.a),0.,1.);
  float caFold=caD.g*ca_shadow;
  float caDir=(caNL+.25*caLift)*(1.-caFold);
  float caRoll=1.-smoothstep(caShift+.11-caSoft,caShift+.11+caSoft,caDir);
  float caUnder=1.-smoothstep(-.23,.08,.8*caDir+caUp);
  caWeight=caSat(max(caRoll,.58*caUnder)+1.65*caFold);
  caDark=mix(vec3(.4,.53,.78),caShade,.22);
  caBright*=.91+.09*caSat(.6*caNL+.4);
  float caInk=caSat(caD.r*(.8+ca_lineWidth));
  caC*=mix(vec3(1.),vec3(.10,.11,.19),caInk);
  caGlint=caC*.09*pow(caNH,18.)*(1.-caWeight);
  caRim*=(.65+ca_rim)*(1.-caFold)*(1.-caInk);
 `
}
const finish=`
 vec3 caAmbientShade=caDark*(.71*caLight+.29*caAmbient);
 vec3 caSurface=caC*(mix(caBright,caAmbientShade,caWeight)+caBounce);
 caSurface+=caGlint+caEdge*caRim*(.5*caC+.5);
 outgoingLight=mix(outgoingLight,caSurface+totalEmissiveRadiance,caStrength*(1.-metalnessFactor));
`;

function configure(m,key,role,hair,cloth,eye){
 const u={};
 for(const name of ['caSun','caLight','caShade','caEdge','caFill','caAmbient','caStrength','caWidth','caShift'])u[name]={value:0};
 for(const name of ['caShade','caEdge','caFill','caLight'])u[name].value=new Color();
 u.caSun.value=new Vector3();
 u.caFillDir={value:new Vector3(.8,.24,.55)};
 let decl=common,body=begin;
 if(hair){
  for(const k of ['caStrands','caCap','caRamp','caDetail','caLength','caInner','caFront','caHighlight'])u[k]={value:null};
  u.caHighlight.value=new Color();decl+=hairDecl;body+=hairShader;
 }else if(cloth){
  for(const k of Object.keys(cloth.maps)){
   u['ca_'+k]={value:null};decl+='uniform sampler2D ca_'+k+';\n';
  }
  for(const k of ['lineWidth','shadow','rim','cap','cap2']){
   u['ca_'+k]={value:0};decl+='uniform float ca_'+k+';\n';
  }
  body+=fabric(cloth.maps);
 }else if(role==='skin')body+=skin;
 if(eye){decl+='varying vec3 caEyeNormal;\n';body=eyes;}
 else body+=finish;
 m.customProgramCacheKey=()=>key;
 m.onBeforeCompile=shader=>{
  Object.assign(shader.uniforms,u);
  if(eye){
   shader.vertexShader='varying vec3 caEyeNormal;\n'+shader.vertexShader
    .replace('#if defined ( USE_ENVMAP ) || defined ( USE_SKINNING )','#if 1')
    .replace('#include <defaultnormal_vertex>','#include <defaultnormal_vertex>\ncaEyeNormal=transformedNormal;');
  }else {
   shader.fragmentShader=shader.fragmentShader.replace('#include <shadowmap_pars_fragment>',
    '#include <shadowmap_pars_fragment>\n#include <shadowmask_pars_fragment>');
   if(hair)shader.vertexShader=hairVertex+shader.vertexShader.replace('#include <defaultnormal_vertex>',`
    #include <defaultnormal_vertex>
    caStrandUv=uv1;
    caT=transformedTangent*inversesqrt(max(dot(transformedTangent,transformedTangent),1.e-8));
    caB=cross(normalize(transformedNormal),caT)*tangent.w;
   `);
  }
  shader.fragmentShader=decl+shader.fragmentShader.replace('#include <opaque_fragment>',body+'\n#include <opaque_fragment>');
 };
 m.needsUpdate=true;m.isSVSBaseMaterial=true;
 uniforms.set(m,{key,u});return u
}
function applySVSBase(m,light,role,slot,hair,cloth){
 const eye=role==='eyes'&&slot==='head';
 if(light.shadowMode==='none'||!m.isMeshStandardMaterial&&!eye)return;
 const key='charaAuto.SVSBase.1.'+[role,eye?'eye':hair?'hair':cloth?Object.keys(cloth.maps).join('|'):''].join('.');
 const record=uniforms.get(m);
 const u=record?.key===key?record.u:configure(m,key,role,hair,cloth,eye);
 const a=MathUtils.degToRad(light.azimuth),b=MathUtils.degToRad(light.elevation);
 u.caSun.value.set(-Math.cos(b)*Math.sin(a),Math.sin(b),Math.cos(b)*Math.cos(a));
 u.caLight.value.set(light.keyColor).multiplyScalar(light.key*.535);
 u.caShade.value.set(light.shade);
 u.caFill.value.set(light.fillColor).multiplyScalar(light.fill*.16);
 u.caEdge.value.set(light.rimColor).multiplyScalar(light.edge*light.rim*3);
 u.caAmbient.value=light.environment;
 u.caStrength.value=light.stylize;
 u.caWidth.value=light.softness;u.caShift.value=light.threshold;
 if(hair){
  u.caStrands.value=hair.hairGloss;u.caCap.value=hair.hairCap;u.caRamp.value=hair.hairRamp;
  u.caDetail.value=hair.hairExtra||hair.hairCap;u.caLength.value=hair.size??.5;
  u.caInner.value=hair.hairExtra?1:0;u.caFront.value=hair.front?1:0;
  u.caHighlight.value.set(hair.color||'#ffffff').multiplyScalar(1.8);
 }
 if(cloth)for(const [k,v] of Object.entries({...cloth.maps,...cloth.params}))if(u['ca_'+k])u['ca_'+k].value=v;
}

export { applySVSBase, orientBaseMaterials };
