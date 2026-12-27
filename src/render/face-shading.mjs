// 00 head only. Adapted from the 0.8 StylizedPBR adapter-00 face guide,
// face atlas and skin-shading response for the lab's MToon light rig.
// Keep the same low-frequency normal in the depth prepass and colour pass.
export const faceNormals = `
  vec3 guide = normalize((position-vec3(0.,.054,-.038))*vec3(.97,.82,1.));
  float lower = 1.-smoothstep(.001,.023,position.y);
  float midline = exp(-pow(abs(position.x)*68.,2.));
  vec2 cheekDelta = (vec2(abs(position.x),position.y)-vec2(.049,.018))/vec2(.028,.022);
  float soften = .68*(.78+.50*lower+.52*midline)*(1.-.41*exp(-dot(cheekDelta,cheekDelta)));
  float jawHeight = position.y+.040-.79*(length(vec2(position.x,.016))-.016);
  float turnWidth = .027-.006*smoothstep(.026,.052,abs(position.x));
  float jaw = (1.-smoothstep(.001,turnWidth,jawHeight))*smoothstep(.015,.051,position.z);
  soften *= 1.-.48*jaw;
  objectNormal = normalize(mix(objectNormal,guide,min(.92,soften)*smoothstep(.012,.053,position.z)));
`

export const faceHeader = `
  uniform sampler2D labFaceRelief, labFaceOptics;
  uniform float labFaceFill;
  float faceSpot(vec2 p, vec2 center, vec2 width) {
    vec2 d = (p-center)/width;
    return exp(-dot(d,d));
  }
`

// Called before MToon evaluates indirect irradiance. UVs follow the
// expression shapes, including the fold where the lip turns into the mouth.
export const faceInput = `
  vec2 faceUV = vec2(abs(uv.x-.5),uv.y);
  vec4 relief = texture2D(labFaceRelief,uv)*255.-128.;
  vec4 optics = texture2D(labFaceOptics,uv);
  float cheeks = faceSpot(faceUV,vec2(.143,.649),vec2(.060,.032));
  float malar = faceSpot(faceUV,vec2(.132,.641),vec2(.046,.016));
  float tip = faceSpot(faceUV,vec2(0.,.655),vec2(.014,.010));
  float lips = faceSpot(faceUV,vec2(0.,.737),vec2(.035,.008));
  float skinZone = smoothstep(.40,.49,uv.y)*(1.-smoothstep(.79,.87,uv.y));

  // 00-face has a painted nose stroke, two painted cheek glints, a
  // highlight on the lower lip and a small grey mark below it. Remove
  // these locally before applying view-dependent lighting and a lip seam.
  float noseInk = faceSpot(faceUV,vec2(0.,.656),vec2(.006,.009));
  float lipInk = faceSpot(faceUV,vec2(0.,.739),vec2(.036,.024));
  float cheekInk = faceSpot(faceUV,vec2(.158,.623),vec2(.042,.018));
  #ifdef USE_MAP
    vec2 offset = vec2(.013,0.);
    vec3 nearby = .5*litFactor*(textureLod(map,mapUv-offset,2.).rgb+textureLod(map,mapUv+offset,2.).rgb);
    diffuseColor.rgb -= smoothstep(.05,.54,cheekInk)*max(diffuseColor.rgb-nearby,vec3(0.));
    diffuseColor.rgb = mix(diffuseColor.rgb,nearby,smoothstep(.06,.39,noseInk));
  #endif
  vec3 paint = mix(diffuseColor.rgb,litFactor*vec3(.946,.707,.645),smoothstep(.09,.43,lipInk));
  float level = dot(paint,vec3(.32,.55,.13));
  vec3 pale = mix(paint,vec3(level),.24)*vec3(1.055,1.013,1.010);
  paint = mix(paint,pale,skinZone);
  // Match the neck under the cheek tint. Keep dark linework and lips clear.
  float bodyMix = .10*skinZone*smoothstep(.24,.56,level)*(1.-smoothstep(.02,.32,lipInk));
  paint = mix(paint,labNeckBase,bodyMix);
  paint *= 1.-vec3(.002,.094,.068)*(.88*cheeks+.22*malar+.32*tip);
  paint *= mix(vec3(1.),vec3(1.015,.72,.76),lips);
  float taper = 1.-smoothstep(.028,.039,faceUV.x);
  float aa = clamp(.79*fwidth(uv.y),.00068,.011);
  float width = max(.0022*taper+.00029,min(.0055,.73*fwidth(uv.y))*taper);
  float seam = (1.-smoothstep(width-aa,width+aa,abs(uv.y-.7305)))*(1.-smoothstep(.034,.039,faceUV.x));
  seam = max(seam,.82*(1.-smoothstep(.0024,.00485,abs(uv.y-.7305)))*taper);
  diffuseColor.rgb = mix(paint,vec3(.142,.043,.048),.97*seam);

  // Recover the skinned tangent frame even if the base MToon material
  // has no normalMap. Preserve the sign on mirrored UV islands.
  vec3 dPdx = dFdx(-vViewPosition), dPdy = dFdy(-vViewPosition);
  vec2 dUdx = dFdx(uv), dUdy = dFdy(uv);
  float handed = sign(dUdx.x*dUdy.y-dUdy.x*dUdx.y);
  vec3 tangentU = handed*(dPdx*dUdy.y-dPdy*dUdx.y);
  vec3 tangentV = handed*(dPdy*dUdx.x-dPdx*dUdy.x);
  vec3 T = tangentU-normal*dot(normal,tangentU);
  T *= inversesqrt(max(1.e-20,dot(T,T)));
  vec3 B = cross(normal,T);
  B *= sign(dot(B,tangentV));
  normal = normalize(normal+(.22+.48*labDetail)*(1.-.30*tip)*(T*relief.x+B*relief.y)/512.);
`

// Use the authored incidence, recess, film and diffusion channels instead
// of the body's repeating grain, colour noise and pore contrast.
export const faceLight = `
  float planes = (.078*optics.r-.11*optics.g)*smoothstep(-.25,.21,NL);
  float diffusion = labScatter*saturate(optics.a+.68*relief.a/384.);
  float blur = localLight.y-max(0.,dot(nonPerturbedNormal,L));
  float incidence = NL + .78*planes + .62*diffusion*blur;
  float cosine = saturate((incidence+.16)/1.16);
  float lightMask = mix(1.,shadow,.68);
  float frontFill = (.30+.70*facing)*(1.-.55*lightMask*max(NL,0.));
  vec3 portrait = labFaceFill*frontFill*tint*cavity*vec3(1.,1.015,1.035);
  vec3 diffuseFace = bounce+portrait+key*tint*(cosine*lightMask+
    diffusion*(1.-lightMask)*vec3(.16,.078,.062));
  float grazing = 1.-smoothstep(.06,.84,abs(NL));
  diffuseFace *= mix(vec3(1.),labSkinTone(edge,grazing,0.),bodyMix);
  diffuseFace *= 1.-vec3(.042,.060,.056)*optics.g;
  diffuseFace *= 1.-vec3(.038,.052,.064)*smoothstep(.68,.82,uv.y);
  // Keep the nose readable in profile. The shadow moves away from the
  // source, while the two small glints follow the half-vector in UV0.
  vec2 lamp = vec2(dot(T,L),dot(B,L)), halfUV = vec2(dot(T,H),dot(B,H));
  vec2 footprint = min(vec2(.0035),.55*fwidth(uv));
  float noseTurn = faceSpot(uv,vec2(.5,.659)-lamp*vec2(.009,.006),vec2(.007,.0045)+footprint);
  diffuseFace *= 1.-vec3(.105,.15,.16)*noseTurn*smoothstep(.06,.74,NL);
  float noseGlint = faceSpot(uv,vec2(.5,.654)+halfUV*.008,vec2(.003,.0035)+footprint);
  float lipGlint = faceSpot(uv,vec2(.5,.739)+halfUV*vec2(.019,.004),vec2(.011,.0026)+footprint);
  float finish = saturate(optics.b-1.4*relief.b/512.);
  float sheen = .028*pow(NH,13.) + .064*finish*pow(NH,58.);
  float gloss = (.025*cheeks+.017*malar)*(.28+.72*pow(NH,16.));
  vec3 reflections = key*lightMask*smoothstep(.01,.58,NL)*(sheen+gloss+
    smoothstep(.10,.72,facing)*(.21*noseGlint+.14*lipGlint));
  col = diffuseFace + labDetail*reflections*(1.-seam)+veil*vec3(.109,.090,.080);
`
