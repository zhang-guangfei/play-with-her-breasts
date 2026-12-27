import { Color, DataTexture, DepthTexture, DirectionalLight, HemisphereLight, LinearFilter,
  LinearMipmapLinearFilter, Mesh, NearestFilter, PCFShadowMap, PlaneGeometry, RepeatWrapping,
  ShaderMaterial, Vector2, Vector3, Vector4, WebGLRenderTarget } from 'three'
import {handShadowField,handShader} from './hand-shadow.mjs'
import {faceReliefMap,faceOpticsMap} from './face-maps.mjs'
import {faceNormals,faceHeader,faceInput,faceLight} from './face-shading.mjs'

// Linear lighting. Only the key casts a full shadow map. The side light
// and back light are evaluated as broad lobes in the material itself.
const presets = {
  studio: { from:[-1.5, 2.15, 2.6], key:0xfff1e7, sky:0xe3eeff, ground:0xe0c4d3, power:2.52, fill:1.12, shade:.66, edge:.83 },
  soft:   { from:[ .85, 1.25, 3.2], key:0xfff8f3, sky:0xe7f0ff, ground:0xe0ced2, power:1.65, fill:1.73, shade:.44, edge:.53 },
  sun:    { from:[ 2.5, 1.84, 1.7], key:0xffdfba, sky:0xc4e0ff, ground:0xe3c6ce, power:3.12, fill:.98, shade:.76, edge:1.0 },
}

export const DEFAULT_FACE_FILL = 1
export const DEFAULT_SCATTER = .82

// The matching 00 head and neck edges use different bind origins. Both
// sides share normals there. Fade to the same low-frequency light response
// along the curved join, leaving the moving jaw and collar shadows intact.
const jawVertex = role => `
  vec3 jawP = position${role==='SKIN'?' - vec3(0.,1.466,-.046)':''};
  float dz = .038-jawP.z;
  float distanceToRing = abs(jawP.y+.031-dz*(.87-3.2*dz));
  labJoin = (1.-smoothstep(.003,.022,distanceToRing))*(1.-smoothstep(.036,.053,abs(jawP.x)))
    *smoothstep(-.054,-.034,jawP.y);
`
const joinLight = `
  vec3 neckAmbient=reflectedLight.indirectDiffuse/max(tint,vec3(.07));
  float softMask=mix(1.,shadow,.64);
  vec3 underJaw=labNeckBase*((neckAmbient+side+back)*mix(1.,cavity,.64)
    + key*(softMask*saturate((NL+.16)/1.16)+vec3(.12,.065,.05)*(1.-softMask)*labScatter)
    + labEdge*vec3(.119,.123,.132)*(.43+.57*facing));
  underJaw*=1.-underside*vec3(.135,.139,.145);
  col=mix(col,underJaw,labJoin);
`

// The face and body share the broad skin response, in linear light.
// Only the body samples the grain tile for local colour variation.
const skinTone = `
  const vec3 labNeckBase = vec3(.965,.699,.646);
  vec3 labSkinTone(float edge, float grazing, float hue) {
    float fresnel = edge*edge*(.40+.60*edge);
    float warmth = (.17+.50*fresnel+.23*grazing+.11*hue)*labScatter;
    vec3 dermis = mix(vec3(1.),vec3(1.,.65,.58),warmth);
    vec3 epidermis = mix(vec3(1.),vec3(1.04,1.07,1.08),.82*labScatter);
    return dermis*epidermis;
  }
`

// 0418 local A. The controller-to-uniform transfer follows SSStudio's
// two segments through the calibrated 0000 value. UV1 is shared with a
// second island, delimited by the original normalized Unity red channel.
const skinInput = `
  float layerMask=0.;
  if (labNipple>0.) {
    vec2 dp=labSkinUV.xy-.5;
    float amount=saturate((length(dp)+.15)*6.060606-1.);
    vec2 address=.5+dp*(1.-amount*(.08+.54*labSize));
    vec4 pigment=texture2D(labLayer,address);
    vec3 layer=mix(diffuseColor.rgb,labTint,pigment.r);
    layer=mix(layer,layer*labTint*labTint2,pigment.g);
    layerMask=pigment.a*(1.-labSkinUV.z)*labNipple;
    diffuseColor.rgb=mix(diffuseColor.rgb,layer,layerMask);
  }
`

// Adapt the StylizedPBR dual fibre response to 00's skinned MToon locks.
// Derive the longitudinal direction from the deformed surface, including
// mirrored fringe islands. Never pin the position of a glint to UV1.
const hairLight = `
  vec3 dx=dFdx(-vViewPosition), dy=dFdy(-vViewPosition);
  vec3 along=dy*dFdx(uv.x)-dx*dFdy(uv.x);
  along-=normal*dot(normal,along);
  along*=inversesqrt(max(1.e-22,dot(along,along)));
  vec3 up=viewMatrix[1].xyz;
  float pole=smoothstep(-.32,.32,dot(along,up))*2.-1.;
  float phase=uv.x*910.+.8*sin(uv.y*27.);
  float thread=cos(phase)*(1.-smoothstep(.9,3.7,fwidth(phase)));
  float shift=dot(along,H)+pole*.025*thread;
  float a=(shift+.135*pole)/.093;
  float b=(shift-.085*pole)/.22;
  float cover=smoothstep(.015,.40,NL)*smoothstep(.08,.55,facing)*shadow;
  vec3 lobes=vec3(.202,.169,.158)*exp(-.5*a*a)+.19*sqrt(max(tint,vec3(0.)))*exp(-.5*b*b);
  vec3 glint=mix(vec3(.112*pow(NH,20.)),lobes*NH*NH,smoothstep(.12,.76,dot(along,along)));
  col=mix(col,bounce+direct,.82)+vec3(.14,.10,.09)*veil
    +key*cover*labDetail*glint*(1.+.29*thread);
`

// A knitted column bends left and right at alternating stitches. Filter
// each frequency independently as it drops below a projected pixel.
const knit = `
  vec2 loops = uv * vec2(179., 212.);
  vec2 pixel = fwidth(loops);
  vec2 woven = 1. - smoothstep(vec2(.14), vec2(.52), pixel);
  float row = sin(6.28318 * loops.y) * woven.y;
  float rib = 6.28318 * loops.x + .52 * row;
  float stitch = (sin(rib) * .062 + .022*row) * woven.x;
  float thread = cos(2.*rib) * .026 * (1. - smoothstep(.07,.26,pixel.x));
  labFiber = (stitch + thread) * labDetail;
  #if defined(USE_NORMALMAP_TANGENTSPACE)
    normal = normalize(normal + tbn[0] * cos(rib) * woven.x * (.085 * labDetail));
  #endif
`

// One small deterministic, mipmapped grain tile. It follows the UVs during
// skinning and contact, and averages to neutral instead of sparkling at zoom.
function grainTile() {
  const size = 128, data = new Uint8Array(size * size * 4)
  let state = 329614
  for (let i = 0; i < data.length; i++) {
    state = (Math.imul(1664525,state) + 1013904223) >>> 0
    data[i] = state >>> 24
  }
  const texture = new DataTexture(data,size,size)
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.magFilter = LinearFilter
  texture.minFilter = LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  return texture
}

// One bounded prepass records the current *deformed* surface, before the
// MToon pass. Colour contains view normals and a coverage tag. No CPU
// readback, previous-frame cache or post-process blur of the final image.
function captureSurface(scene, renderer, uniforms, meshes, body, key) {
  const target = () => new WebGLRenderTarget(1,1,{
    minFilter:NearestFilter, magFilter:NearestFilter, depthTexture:new DepthTexture(1,1),
  })
  const buffer=target(), hands=handShadowField(), light=new WebGLRenderTarget(1,1,{depthBuffer:false})
  const active=[]
  const size = new Vector2()
  const capture = new ShaderMaterial({
    clipping:true, uniforms:{kind:{value:0}},
    vertexShader:`
      #include <common>
      #include <skinning_pars_vertex>
      #include <morphtarget_pars_vertex>
      #include <clipping_planes_pars_vertex>
      uniform float kind;
      varying vec3 labNormal;
      varying float exempt;
      void main(){
        #include <beginnormal_vertex>
        #include <morphnormal_vertex>
        if (kind == 2.) { ${faceNormals} }
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        #include <begin_vertex>
        #include <morphtarget_vertex>
        #include <skinning_vertex>
        #include <project_vertex>
        #include <clipping_planes_vertex>
        exempt = kind==1. ? step(.19,abs(position.x))*step(1.16,position.y) : 0.;
        labNormal = normalMatrix * objectNormal;
      }`,
    fragmentShader:`
      #include <clipping_planes_pars_fragment>
      uniform float kind;
      varying vec3 labNormal;
      varying float exempt;
      void main(){
        if (kind < -1.) discard;
        if (kind>=0. && exempt<.5) {
          #include <clipping_planes_fragment>
        }
        float tag = kind==0. ? .25 : kind==2. ? .65 : 1.;
        gl_FragColor = vec4(normalize(labNormal)*.5+.5,tag);
      }`,
  })
  capture.onBeforeRender = (_r,_s,_c,_g,mesh) => {
    let kind = -2 // exclude overlays, facial decals and the hand's depth-only twin
    if (mesh===body) kind=1
    else if (meshes.has(mesh)) kind=mesh.name==='cf_O_face'?2:0
    else if (mesh.name.startsWith('LabHand_') && mesh.material.uniforms.alpha.value>.001) active.push(mesh)
    capture.uniforms.kind.value=kind
    capture.uniformsNeedUpdate=true
  }
  uniforms.labLocal = {value:light.texture}
  uniforms.labDepth = {value:buffer.depthTexture}
  uniforms.labProjection = {value:new Vector4()}
  const pass = new ShaderMaterial({
    depthWrite:false,depthTest:false,
    uniforms:{
      labProjection:uniforms.labProjection,labDepth:uniforms.labDepth,labNormals:{value:buffer.texture},
      ...hands.uniforms,labSoft:uniforms.labSoft,labContact:uniforms.labContact,
      labKey:{value:new Vector3()},labAO:uniforms.labAO,
    },
    vertexShader:`varying vec2 at;
      void main(){at=uv;gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader:localPass,
  })
  const quad=new Mesh(new PlaneGeometry(2,2),pass)
  quad.frustumCulled=false
  const previous = scene.onBeforeRender
  scene.onBeforeRender = function(r,s,camera,output) {
    if (output===buffer) return
    previous.call(this,r,s,camera,output)
    if (r!==renderer || output || scene.overrideMaterial ||
        (!uniforms.labAO.value && !uniforms.labScatter.value && !uniforms.labContact.value)) return
    renderer.getDrawingBufferSize(size)
    const scale=Math.min(.82,960/Math.max(1,size.x,size.y))
    buffer.setSize(Math.max(1,Math.round(size.x*scale)),Math.max(1,Math.round(size.y*scale)))
    light.setSize(Math.max(1,Math.round(buffer.width*.65)),Math.max(1,Math.round(buffer.height*.65)))
    const p=camera.projectionMatrix.elements
    uniforms.labProjection.value.set(.5*p[0],.5*p[5],.5*(1-p[10]),.5*p[14])
    const shadows=renderer.shadowMap.enabled, auto=scene.matrixWorldAutoUpdate
    active.length=0
    try {
      scene.matrixWorldAutoUpdate=false
      scene.overrideMaterial=capture
      renderer.shadowMap.enabled=false
      renderer.setRenderTarget(buffer)
      // r180 updates shadow casters *after* incrementing its frame stamp.
      // Without a fresh stamp the next depth pass can borrow the previous
      // pose (and previous dynamic attributes) for exactly one frame.
      renderer.info.render.frame++
      renderer.render(scene,camera)
      // The transparent colour pass and its depth-only twin are excluded
      // from the receiver texture. Sample the actual posed fingers once.
      const u=pass.uniforms
      const strength=uniforms.labAO.value || uniforms.labContact.value ? uniforms.labHandStrength.value : 0
      hands.update(active,camera.matrixWorldInverse,strength)
      u.labKey.value.subVectors(key.position,key.target.position).transformDirection(camera.matrixWorldInverse)
      renderer.setRenderTarget(light)
      renderer.render(quad,camera)
    } finally {
      renderer.setRenderTarget(output)
      renderer.shadowMap.enabled=shadows
      scene.overrideMaterial=null
      scene.matrixWorldAutoUpdate=auto
    }
  }
  return () => {
    scene.onBeforeRender=previous
    quad.geometry.dispose()
    pass.dispose()
    light.dispose()
    capture.dispose()
    buffer.dispose()
  }
}

// Four oriented horizon directions, sampled on a 2x2 phase tile. Keep the
// highest attenuated elevation in each direction instead of counting every
// point behind the same occluder. Reuse the near field for skin diffusion.
const localPass = `
  varying vec2 at;
  uniform sampler2D labDepth, labNormals;
  uniform vec4 labProjection;
  uniform vec3 labKey;
  uniform float labAO, labContact, labSoft;
  ${handShader}
  float linearDepth(float d){return labProjection.w/(d-labProjection.z);}
  vec3 point(vec2 coord,float z) {
    return vec3((coord-.5)*z/labProjection.xy,-z);
  }
  float elevation(vec3 delta,vec3 N,float match) {
    float d2=max(dot(delta,delta),1.e-7);
    float cosine=dot(delta,N)*inversesqrt(d2);
    return max(0.,cosine-.10)*(1.-smoothstep(.000064,.00165,d2))
      *(1.-.78*smoothstep(.955,.999,match));
  }
  float depthGap(vec2 uv,float z) {
    return z-linearDepth(textureLod(labDepth,uv,0.).r);
  }
  // Only opaque receivers participate in the screen-space trace. Follow
  // the key to its first intersection, then interpolate within that step.
  // Reject disjoint foreground geometry instead of dragging it into a trail.
  float firstBlocker(vec3 P,vec3 N,vec2 slope) {
    if (labContact<=0. || dot(labKey,N)<.06) return 0.;
    vec3 start=P+.0016*N;
    float pixelsPerMetre=length((labKey.xy+labKey.z*P.xy/(-P.z))*slope*vec2(textureSize(labDepth,0)));
    float stride=clamp(3./max(1.,pixelsPerMetre),.0014,.004);
    float previous=0., previousGap=-.0016, t=.002;
    for (int j=0;j<10;j++) {
      if (t>.036) break;
      vec3 probe=start+t*labKey;
      vec2 uv=.5-labProjection.xy*probe.xy/probe.z;
      if (any(greaterThan(abs(uv-.5),vec2(.5)))) break;
      float gap=depthGap(uv,-probe.z);
      if (gap>.001) {
        float hit=mix(previous,t,clamp((.001-previousGap)/max(.00001,gap-previousGap),0.,1.));
        float fade=1.-smoothstep(.014,.036,hit);
        float strength=smoothstep(.001,.0035,gap)*(1.-smoothstep(.023,.042,gap));
        if (strength<=0.) return 0.;
        vec2 side=vec2(-labKey.y,labKey.x);
        side/=max(.01,length(side));
        vec2 width=slope*side*labSoft*(.0009+.19*hit);
        vec2 nearby=vec2(depthGap(uv-width,-probe.z),depthGap(uv+width,-probe.z));
        vec2 weight=smoothstep(vec2(.001),vec2(.0035),nearby)*(1.-smoothstep(vec2(.023),vec2(.042),nearby));
        return fade*mix(strength,.5*strength+.25*(weight.x+weight.y),labSoft);
      }
      previous=t;
      previousGap=gap;
      t+=stride+.17*t;
    }
    return 0.;
  }
  void main(){
    vec2 size=vec2(textureSize(labDepth,0));
    vec2 origin=(floor(at*size)+.5)/size;
    float depth=texture2D(labDepth,origin).r;
    if (depth>=1.) { gl_FragColor=vec4(0.); return; }
    vec4 info=texture2D(labNormals,origin);
    bool skin=info.a>.5, face=skin&&info.a<.8;
    vec3 N=normalize(info.xyz*2.-1.);
    float z=linearDepth(depth), base=max(0.,dot(N,labKey));
    vec3 P=point(origin,z);
    float cover=0., irradiance=base, sum=1.;
    vec2 tile=mod(floor(gl_FragCoord.xy),2.);
    float angle=dot(tile,vec2(.39269908,.78539816));
    vec2 dir=vec2(cos(angle),sin(angle)), slope=labProjection.xy/z;
    for(int sector=0;sector<4;sector++) {
      float horizon=0.;
      for(int i=0;i<3;i++) {
        float r=i==0 ? .0026 : i==1 ? .008 : .019;
        vec2 coord=(floor((origin+dir*slope*r)*size)+.5)/size;
        if (any(greaterThan(abs(coord-.5),vec2(.5)))) continue;
        vec4 nearInfo=textureLod(labNormals,coord,0.);
        float nearZ=linearDepth(textureLod(labDepth,coord,0.).r);
        vec3 delta=point(coord,nearZ)-P;
        vec3 sampleN=nearInfo.rgb*2.-1.;
        float match=dot(N,sampleN);
        horizon=max(horizon,elevation(delta,N,match));
        if (skin && i<2) {
          float weight=step(.5,nearInfo.a)*smoothstep(.24,.88,match)
            *(1.-smoothstep(.000004,.00017,dot(delta,delta)));
          irradiance+=weight*max(0.,dot(sampleN,labKey));
          sum+=weight;
        }
      }
      cover+=horizon;
      dir=vec2(-dir.y,dir.x);
    }
    float ambient=min(.8,cover*(face?.24:.51));
    float blocked=face?0.:.68*firstBlocker(P,N,slope);
    if (labCount>0) {
      vec2 hand=handShadow(P,N,labKey,labSoft);
      ambient+=hand.x*(1.-ambient);
      blocked=max(blocked,hand.y);
    }
    gl_FragColor=vec4(ambient,.5+.5*(irradiance/sum-base),blocked,1.);
  }
`

// Four bilinear taps form a 3x3 tent. Weight against the receiver's own
// depth to keep contact shadows local at silhouettes and during a drag.
const neighborhood = `
  uniform sampler2D labDepth, labLocal;
  uniform vec4 labProjection;
  uniform float labAO, labScatter, labContact;
  vec3 labNeighbors(vec3 eye,vec3 N,vec3 L) {
    float base=max(0.,dot(N,L));
    if (labAO==0. && labScatter==0. && labContact==0.) return vec3(1.,base,1.);
    vec2 origin=.5-labProjection.xy*eye.xy/eye.z;
    vec2 stepUV=.5/vec2(textureSize(labLocal,0));
    vec4 sum=vec4(0.);
    for(int i=0;i<4;i++){
      vec2 signUV=vec2(i<2?-1.:1.,(i==0||i==2)?-1.:1.);
      vec2 coord=origin+stepUV*signUV;
      vec4 light=texture2D(labLocal,coord);
      float z=labProjection.w/(texture2D(labDepth,coord).r-labProjection.z);
      float weight=1.-smoothstep(.004,.018,abs(eye.z-z));
      sum+=weight*light;
    }
    vec3 s=sum.rgb/max(.001,sum.a);
    float delta=sum.a>.1?2.*s.g-1.:0.;
    return vec3(1.-labAO*s.r,max(0.,base+delta),1.-labContact*s.b);
  }
`

// The existing MToon shader supplies the deformed normal basis, texture
// composite, silhouette, UV seams, garment masks and optional hair matcap.
// Keep those paths intact, replacing a fraction of the flat lit response.
const lighting = `
  #if NUM_DIR_LIGHTS > 0
    vec3 V = normalize(vViewPosition);
    vec3 L = directionalLights[0].direction;
    vec3 H = normalize(V+L);
    float NL = clamp(dot(normal,L),-1.,1.);
    float NH = saturate(dot(normal,H));
    float facing = saturate(dot(normal,V));
    float edge = 1.-facing;
    vec3 sideDir = mat3(viewMatrix)*labSide;
    vec3 rimDir = mat3(viewMatrix)*labRim;
    float underside = 1.-smoothstep(-.85,.06,dot(nonPerturbedNormal,viewMatrix[1].xyz));
    float veil = labEdge * pow(edge,2.5) * smoothstep(-.65,.75,dot(normal,rimDir));
    vec3 key = directionalLights[0].color * RECIPROCAL_PI;
    float wrap = saturate((NL + .25) / 1.25);
    vec3 tint = diffuseColor.rgb;
    vec3 localLight = labNeighbors(vViewPosition,nonPerturbedNormal,L);
    float cavity = localLight.x;
    shadow = min(shadow,localLight.z);
    vec3 side = labEdge * vec3(.116,.135,.163) * saturate(dot(normal,sideDir)*.86+.14);
    vec3 back = labEdge * vec3(.20,.185,.172) * pow(saturate(dot(normal,rimDir)),2.);
    vec3 bounce = (reflectedLight.indirectDiffuse + (side+back)*tint)*cavity;
    bounce *= 1. - underside * vec3(.19,.17,.135);
    vec3 direct = key * tint * shadow * wrap;
    #if defined(LAB_FACE)
      ${faceLight}
      ${joinLight}
    #elif defined(LAB_SKIN)
      vec2 grainUV = uv * vec2(20.,22.);
      float strength=labDetail*(1.-.93*labNeck);
      vec4 micro = (texture2D(labGrain,grainUV)-.5)*strength;
      vec4 fine = (texture2D(labGrain,grainUV*.31)-.5)*strength;
      float hue = (texture2D(labGrain,grainUV*.064).b-.5)*strength;
      float textureLight = dot(micro.xy*.15 + fine.xy*.063,L.xy);
      float grazing = 1.-smoothstep(.06,.84,abs(NL));
      // Red has a longer diffusion length. Use a weighted neighbourhood
      // near the terminator and less normal-map contrast at small scales.
      vec3 softened = mix(vec3(max(0.,NL)),vec3(localLight.y),vec3(.82,.47,.30));
      vec3 diffuse = mix(vec3(max(0.,NL)),softened + grazing*vec3(.22,.105,.068),labScatter);
      vec3 bleed = (1.-shadow)*labScatter*vec3(.156,.054,.038);
      vec3 directSkin = key*tint*(diffuse*shadow + bleed);
      vec3 spec = key * shadow * (.031 + .014*fine.w) * pow(NH,16.);
      vec3 skin = (bounce*vec3(1.04,.98,.97) + directSkin)*labSkinTone(edge,grazing,hue)
        + labDetail * spec * smoothstep(-.1,.3,NL)
        + veil * vec3(.145,.116,.103);
      skin *= mix(vec3(.57,.44,.43),vec3(1.),cavity);
      skin *= 1. + .58*textureLight + .044*micro.z + .021*fine.z + vec3(.010,.037,.042)*hue;
      skin += layerMask*labDetail*key*shadow*.028*pow(NH,24.);
      col = mix(col,skin,.94);
      ${joinLight}
      col = mix(col,underJaw,.65*labNeck*(1.-labJoin));
    #elif defined(LAB_HAIR)
      ${hairLight}
    #else
      vec3 sheen = vec3(.17,.21,.27) * edge * edge * (.32+.68*wrap) * labDetail;
      // A covered underside receives mostly cool reflected light.
      vec3 wool = bounce + direct * (1.-.31*underside)
        + key * pow(NH,11.) * shadow * (.045*labDetail)
        + sheen + vec3(.16,.19,.26) * veil;
      col = mix(col,wool,.94) * (1. + labFiber)*mix(.39,1.,cavity);
    #endif
  #endif
`

function enhance(material, role, uniforms) {
  const previous = material.onBeforeCompile, key = material.customProgramCacheKey
  const anchor = 'vec3 col = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;'
  if (!material.fragmentShader.includes(anchor)) return
  material.customProgramCacheKey = () => key.call(material) + '|lab-' + role
  material.onBeforeCompile = function(shader, renderer) {
    previous.call(this,shader,renderer)
    if (role==='TEETH' || role==='TONGUE') {
      // 0.8 inner-mouth attenuation. The lip gap otherwise reveals a
      // bright white line from the unshadowed teeth even at rest.
      const filter=role==='TEETH'?'vec3(.386,.235,.208)':'vec3(.635)'
      shader.fragmentShader=shader.fragmentShader.replace(anchor,anchor+'\n col *= '+filter+';')
      return
    }
    Object.assign(shader.uniforms,uniforms)
    if (role==='SKIN'||role==='FACE') {
      shader.vertexShader='varying float labJoin;\n'+shader.vertexShader.replace('void main() {','void main() {\n'+jawVertex(role))
      shader.fragmentShader='varying float labJoin;\n'+shader.fragmentShader
    }
    if (role==='FACE') shader.vertexShader = shader.vertexShader.replace('#include <morphnormal_vertex>','#include <morphnormal_vertex>\n'+faceNormals)
    if (role==='SKIN') {
      // 0000 has a single skinned body. Identify the outstretched arms in
      // the bind pose, so the waist plane does not cut off hanging hands.
      shader.vertexShader=`
        #ifndef USE_UV1
          attribute vec2 uv1;
        #endif
        attribute vec4 _unity_color;
        varying vec3 labSkinUV;
        varying float labArm,labNeck;
      `+shader.vertexShader.replace(
        '#include <clipping_planes_vertex>',
        `#include <clipping_planes_vertex>
         labArm=step(.19,abs(position.x))*step(1.16,position.y);
         labNeck=smoothstep(1.355,1.423,position.y)*(1.-smoothstep(.04,.072,abs(position.x)));
         labSkinUV=vec3(uv1,_unity_color.r);`)
      shader.fragmentShader='varying float labArm,labNeck; varying vec3 labSkinUV;\n'+shader.fragmentShader.replace(
        '#include <clipping_planes_fragment>',
        'if (labArm < .5) {\n #include <clipping_planes_fragment>\n }')
    }
    shader.fragmentShader = `#define LAB_${role}
      uniform float labDetail, labEdge;
      ${role==='FACE'?faceHeader:''}
      uniform vec3 labSide, labRim;
      ${neighborhood}
      ${role==='FACE'||role==='SKIN'?skinTone:''}
      #ifdef LAB_SKIN
        uniform sampler2D labGrain,labLayer;
        uniform vec3 labTint,labTint2;
        uniform float labNipple, labSize;
      #endif
    ` + shader.fragmentShader
      .replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale * (.4 + .76 * labDetail)' + (role==='SKIN'?'*(1.-.92*labNeck)':'') + ';')
      .replace('MToonMaterial material;', 'float labFiber = 0.;\n' + (role==='KNIT' ? knit : role==='FACE' ? faceInput : role==='SKIN'?skinInput:'') + '\n MToonMaterial material;')
      .replace('col += rimMix * rim;', role==='HAIR'?'':
        role==='FACE'||role==='SKIN'?'col += .18 * rimMix * rim;':'col += rimMix * rim;')
      // Roll highlights off in linear space so the upper slider range
      // retains detail in the red channel of skin and blue yarn.
      .replace('col += totalEmissiveRadiance;', `
        vec3 excess = max(vec3(0.),col-.77);
        col = min(vec3(.77),col) + .23*(1.-exp(-excess/.23));
        col += totalEmissiveRadiance;
      `)
      .replace(anchor, anchor + '\n' + lighting)
  }
  material.needsUpdate = true
  return () => {
    material.onBeforeCompile = previous
    material.customProgramCacheKey = key
    material.needsUpdate = true
  }
}

export function createSurface({model, scene, renderer}) {
  const key = new DirectionalLight(), fill = new HemisphereLight()
  const savedShadow = {enabled:renderer.shadowMap.enabled,type:renderer.shadowMap.type}
  Object.assign(renderer.shadowMap,{ enabled:true, type:PCFShadowMap })
  key.target.position.set(0,1.36,0)
  key.castShadow = true
  key.shadow.mapSize.set(1536,1536)
  Object.assign(key.shadow.camera,{left:-.61,right:.61,top:.61,bottom:-.61,near:1.5,far:5.8})
  key.shadow.camera.updateProjectionMatrix()
  Object.assign(key.shadow,{ bias:-.00015, normalBias:.0015, radius:3.5 })
  scene.add(key,key.target,fill)
  const uniforms = {labDetail:{value:.7},labFaceFill:{value:0},labEdge:{value:.75},labGrain:{value:grainTile()},
    labFaceRelief:{value:faceReliefMap()},labFaceOptics:{value:faceOpticsMap()},
    labSide:{value:new Vector3()},labRim:{value:new Vector3()},labScatter:{value:DEFAULT_SCATTER},labAO:{value:.55},
    labLayer:{value:model.localSkin??null},labTint:{value:new Color(model.assembly.doc.sv.body.nipColor)},
    labTint2:{value:new Color(model.assembly.doc.sv.body.nipColor2)},
    labNipple:{value:0},labSize:{value:1},labContact:{value:.5},labSoft:{value:.55},labHandStrength:{value:.55}}
  const options = {mode:'studio', light:.6, faceFill:DEFAULT_FACE_FILL, detail:.7, nipple:true, scatter:DEFAULT_SCATTER, ao:.55,contactShadow:.5,shadowSoftness:.55,handShadow:.55}
  function skinDetail() {
    uniforms.labNipple.value = options.nipple && !model.clothed && model.localSkin ? model.assembly.doc.sv.body.nipColorAlpha : 0
    const ref=model.originalShape['body-4'], value=model.shape['body-4']
    uniforms.labSize.value = value<ref ? .419*value/ref : .419+.581*(value-ref)/(1-ref)
  }
  const materials = new Map(), flags = new Map()
  const releaseCapture = captureSurface(scene,renderer,uniforms,flags,model.body,key)
  function refresh() {
    skinDetail()
    for (const [slot,unit] of model.assembly.units) {
      for (const mesh of unit.meshes) {
        for (const material of [mesh.material].flat()) {
          if (!material.isMToonMaterial) continue
          if (slot==='head' && ['cf_O_canine','cf_O_tooth','o_tango'].includes(mesh.name)) {
            const role=mesh.name==='o_tango'?'TONGUE':'TEETH'
            if (!materials.has(material)) materials.set(material,enhance(material,role,uniforms))
            continue
          }
          if (!material.map) continue
          if ((slot==='head' && mesh.name!=='cf_O_face') || (slot==='base' && mesh!==model.body)) continue
          const role = slot==='top'?'KNIT':
            slot==='front'||slot==='back'?'HAIR':slot==='head'?'FACE':'SKIN'
          if (!materials.has(material)) materials.set(material,enhance(material,role,uniforms))
          if (!flags.has(mesh)) flags.set(mesh,{castShadow:mesh.castShadow,receiveShadow:mesh.receiveShadow})
          mesh.castShadow = mesh.receiveShadow = true
        }
      }
    }
  }
  function update(changes={}) {
    Object.assign(options,changes)
    skinDetail()
    const p = presets[options.mode] ?? presets.studio
    const energy = 2**((options.light-.6)*(options.light>.6 ? .78 : 1.35))
    key.position.set(...p.from).add(key.target.position)
    key.color.setHex(p.key)
    key.intensity = p.power * energy
    key.shadow.intensity = p.shade
    fill.intensity = p.fill * energy
    fill.color.setHex(p.sky)
    fill.groundColor.setHex(p.ground)
    uniforms.labEdge.value = p.edge * energy
    uniforms.labFaceFill.value = options.faceFill * .34 * energy
    uniforms.labDetail.value = options.detail
    uniforms.labSide.value.set(-Math.sign(p.from[0]),.14,.64).normalize()
    uniforms.labRim.value.set(-p.from[0],1.04,-1.72).normalize()
    uniforms.labScatter.value = options.scatter
    uniforms.labAO.value = options.ao
    uniforms.labContact.value = options.contactShadow
    uniforms.labSoft.value = options.shadowSoftness
    uniforms.labHandStrength.value = options.handShadow
    key.shadow.radius = 1.3 + 4*options.shadowSoftness
  }
  function dispose() {
    for (const undo of materials.values()) undo?.()
    for (const [mesh,prev] of flags) Object.assign(mesh,prev)
    materials.clear()
    flags.clear()
    releaseCapture()
    scene.remove(key,key.target,fill)
    key.dispose()
    uniforms.labGrain.value.dispose()
    uniforms.labFaceRelief.value.dispose()
    uniforms.labFaceOptics.value.dispose()
    Object.assign(renderer.shadowMap,savedShadow)
  }
  refresh()
  update()
  return {update,refresh,dispose}
}
