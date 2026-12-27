import {Vector3} from 'three'

// Use the same 0000 skin patches and radii as the contact solver, but read
// the final settled joints (including any clearance correction) at draw time.
// No sampled screen-space copy of the hand or last-frame poses.
const shapes=new WeakMap()
const perHand=19 // five 3-link fingers plus four metacarpals
export function registerHandShadow({mesh,joints,sections,tips,pivots}) {
  const caps=tips.map((ids,i)=>{
    const pos=mesh.geometry.attributes.position
    const tip=new Vector3(),v=new Vector3()
    for (const id of ids) tip.add(v.fromBufferAttribute(pos,id))
    const distal=3+3*i
    return ids.length ? tip.multiplyScalar(1/ids.length).sub(pivots[distal])
      : pivots[distal].clone().sub(pivots[distal-1]).multiplyScalar(.58)
  })
  shapes.set(mesh,{joints,sections,caps})
}

export function handShadowField() {
  // vec4 pairs contain (endpoint, radius), (axis, reciprocal squared length).
  const field=new Float32Array(2*perHand*8), bounds=new Float32Array(16)
  const points=Array.from({length:16},()=>new Vector3())
  const lo=new Vector3(),hi=new Vector3(),tip=new Vector3(),heel=new Vector3(),axis=new Vector3()
  const uniforms={labCapsules:{value:field},labBounds:{value:bounds},labCount:{value:0}}
  let cursor
  function segment(a,b,r) {
    lo.min(a).min(b)
    hi.max(a).max(b)
    axis.subVectors(b,a)
    a.toArray(field,cursor)
    field[cursor+3]=r
    axis.toArray(field,cursor+4)
    field[cursor+7]=1/Math.max(1e-8,axis.lengthSq())
    cursor+=8
  }
  function update(active,view,strength) {
    let count=0
    cursor=0
    for (const mesh of active) {
      const shape=shapes.get(mesh)
      const alpha=mesh.material.uniforms.alpha.value*strength
      if (!shape || count>=2 || alpha<.0001) continue
      const {joints,sections,caps}=shape
      lo.setScalar(Infinity)
      hi.setScalar(-Infinity)
      for (let i=0;i<16;i++) points[i].setFromMatrixPosition(joints[i].matrixWorld).applyMatrix4(view)
      for (let i=0;i<5;i++) {
        const k=1+i*3, a=points[k], b=points[k+1], c=points[k+2]
        tip.copy(caps[i]).applyMatrix4(joints[k+2].matrixWorld).applyMatrix4(view)
        const r=sections[k].radius
        segment(a,b,sections[k-1].radius*1.14)
        segment(b,c,r*1.07)
        segment(c,tip,r)
        if (i) {
          // Stop at the wrist fade, not the end of the source forearm.
          heel.lerpVectors(points[0],a,.24).addScaledVector(axis.subVectors(a,points[7]),.38)
          segment(heel,a,i===4?.0105:.0125)
        }
      }
      const offset=count++*8
      lo.addScalar(-.058).toArray(bounds,offset)
      hi.addScalar(.058).toArray(bounds,offset+4)
      bounds[offset+3]=alpha
    }
    uniforms.labCount.value=count
  }
  return {update,uniforms}
}

export const handShader=`
  uniform int labCount;
  uniform vec4 labBounds[4], labCapsules[${4*perHand}];
  // Ambient visibility uses the nearest point on each capsule. For direct
  // light project the segment into the plane perpendicular to L. Its signed
  // distance to the ray gives a continuous penumbra, even at the end caps.
  vec2 handShadow(vec3 P,vec3 N,vec3 L,float soft) {
    vec2 result=vec2(0.);
    for (int h=0;h<2;h++) {
      if (h>=labCount) break;
      vec4 low=labBounds[h*2], high=labBounds[h*2+1];
      if (any(lessThan(P,low.xyz)) || any(greaterThan(P,high.xyz))) continue;
      vec2 shield=vec2(0.);
      for (int j=0;j<${perHand};j++) {
        int k=(h*${perHand}+j)*2;
        vec4 a=labCapsules[k], b=labCapsules[k+1];
        vec3 A=a.xyz-P, D=b.xyz;
        float r=a.w;
        float t=clamp(-dot(A,D)*b.w,0.,1.);
        vec3 nearPoint=A+t*D;
        float len2=dot(nearPoint,nearPoint);
        if (len2>.0034) continue;
        float d=sqrt(max(len2,.0000001)), gap=max(0.,d-r);
        float facing=smoothstep(-r,.65*r,dot(nearPoint,N));
        float fade=1.-smoothstep(.001,.042,gap);
        float ambient=facing*fade*min(1.,r*r/(d*d));
        vec3 tangent=D-L*dot(D,L);
        float m=dot(tangent,tangent);
        // Nearly axial rays see the nearer end instead of an unstable
        // projection onto a segment of effectively zero length.
        float u=m<1.e-9 ? t : clamp(-dot(A,tangent)/m,0.,1.);
        vec3 q=A+D*u;
        float along=dot(q,L);
        float edge=length(q-along*L)-r;
        float penumbra=.0012+.003*soft+max(0.,along-r)*(.11+.52*soft);
        float direct=(1.-smoothstep(-penumbra,penumbra,edge))
          *smoothstep(-.4*r,.6*r,along)*smoothstep(-r,.4*r,dot(q,N))
          *(1.-smoothstep(.002,.04,max(0.,length(q)-r)));
        // Take the union, not additive darkness where segments overlap.
        shield=max(shield,vec2(ambient,direct));
      }
      result=max(result,low.w*shield);
    }
    return result*vec2(.63,.82*smoothstep(.01,.35,dot(N,L)));
  }
`
