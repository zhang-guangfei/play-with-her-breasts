const layerShader={
   vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
   fragmentShader:[
    'uniform sampler2D base; uniform sampler2D mask; uniform vec3 tints[3]; uniform float scale;uniform bool cloth;',
    // Registered SVS cloth uses sRGB masks and ordered zones (Create 0431/3).
    // Generic linear RGB masks keep the original normalized blending rule.
    'vec3 zone(ivec2 p){vec3 a=texelFetch(mask,p,0).rgb;',
    'return cloth?mix(a/12.92,pow((a+.055)/1.055,vec3(2.4)),greaterThan(a,vec3(.04045))):a;}',
    // Fetch level zero explicitly. Sampling filters and mipmaps must not change mask weights.
    'void main(){ivec2 p=ivec2(gl_FragCoord.xy);vec4 c=texelFetch(base,p,0);',
    'vec3 a;',
    'if(scale<1.){',
    // Match base texel centres to the original mask. Interpolate zone
    // weights after the SVS sRGB transfer. Clamp both edges to valid texels.
    'vec2 q=gl_FragCoord.xy*scale-.5;vec2 f=fract(q);',
    'ivec2 size=textureSize(mask,0)-1;ivec2 m=ivec2(floor(q));',
    'ivec2 lo=max(m,ivec2(0)),hi=min(m+1,size);',
    'a=mix(mix(zone(lo),zone(ivec2(hi.x,lo.y)),f.x),mix(zone(ivec2(lo.x,hi.y)),zone(hi),f.x),f.y);',
    '}else{ivec2 m=p*int(scale);a=zone(m);',
    'if(scale==2.)a=(a+zone(m+ivec2(1,0))+zone(m+ivec2(0,1))+zone(m+ivec2(1,1)))*0.25;}',
    'float total=a.r+a.g+a.b;',
    'vec3 factor=vec3(max(0.0,1.0-total))+(a.r*tints[0]+a.g*tints[1]+a.b*tints[2])/max(total,1.0);',
    'if(cloth)factor=mix(mix(mix(vec3(1.),tints[0],a.r),tints[1],a.g),tints[2],a.b);',
    'gl_FragColor=vec4(c.rgb*factor,c.a);}'
   ].join('\n')
};

export { layerShader };
