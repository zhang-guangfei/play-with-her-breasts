import { Vector3, Float32BufferAttribute } from 'three';

/* Optional, model-independent brush for a single, upright (+Y), forward (+Z)
 * face mesh in its own local coordinates. Bounds are the undeformed mesh only.
 * This never guesses which surface is a face or edits neighbouring objects. */

const defs = [
  ['face0', '脸部宽度'], ['face8', '下巴上下'], ['face14', '下颌宽度'],
  ['face16', '脸颊宽度'], ['face31', '眼距'], ['face36', '鼻尖高度']
];

const bell = u => Math.exp(-u*u);
const unit = v => Math.min(1,Math.max(0,v));
function shapeInput(values) {
  return defs.map(([key]) => {
    const v = values?.[key] ?? .5;
    if (!Number.isFinite(v)) throw Error('捏脸参数必须是有限数值。');
    return 2*unit(v)-1;
  });
}

// Read via accessors so interleaved attributes and quantized positions also
// work. Avoid computing new bounds or dirtying buffers when merely listing.
function bounds(p) {
  if (!p || p.count < 3 || p.itemSize !== 3 || p.isGLBufferAttribute) return null;
  const lo=new Vector3(Infinity,Infinity,Infinity), hi=lo.clone().negate();
  const q=new Vector3();
  for (let i=0;i<p.count;i++) {
    q.fromBufferAttribute(p,i);
    lo.min(q); hi.max(q);
  }
  const half=hi.clone().sub(lo).multiplyScalar(.5);
  if (![...half].every(n=>Number.isFinite(n) && n>1e-10)) return null;
  return {half,center:lo.add(half)};
}

function floats(attribute) {
  const {count,itemSize}=attribute;
  const copy=new Float32BufferAttribute(new Float32Array(count*itemSize),itemSize);
  for (let i=0;i<count;i++) {
    for (let j=0;j<itemSize;j++) copy.setComponent(i,j,attribute.getComponent(i,j));
  }
  return copy;
}

function workingCopy(source) {
  const g=source.clone();
  for (const name of ['position','normal','tangent']) {
    if (source.attributes[name]) g.setAttribute(name,floats(source.attributes[name]));
  }
  // Keep each morph's displacement from the baseline. glTF already stores
  // relative targets; absolute targets need the difference computed once.
  if (!source.morphTargetsRelative) {
    for (const [key,targets] of Object.entries(source.morphAttributes)) {
      const base=source.attributes[key];
      if (!base) continue;
      g.morphAttributes[key]=targets.map(target=>{
        const attr=floats(target);
        attr.name=target.name;
        for (let i=0;i<attr.count;i++) for (let j=0;j<attr.itemSize;j++) {
          attr.setComponent(i,j,attr.getComponent(i,j)-base.getComponent(i,j));
        }
        return attr;
      });
    }
    g.morphTargetsRelative=true;
  }
  return g;
}

function deform(out,source,{half:s,center:o},[width,chin,jaw,cheek,eye,nose]) {
  const {position:p,normal:n,tangent:t}=source.attributes;
  const {position,normal,tangent}=out.attributes;
  const v=new Vector3();
  for (let k=0;k<p.count;k++) {
    const px=p.getX(k),py=p.getY(k),pz=p.getZ(k);
    const x=(px-o.x)/s.x,y=(py-o.y)/s.y,z=(pz-o.z)/s.z;
    // Smooth gate leaves the back of the skull fixed. Opposing Gaussian
    // pairs avoid a discontinuity between the left and right eye sockets.
    const q=unit((z+.54)/1.06), front=q*q*(3-2*q), df=6*q*(1-q)/1.06;
    const w=.112*width*(1-.32*y*y);
    const j=.148*jaw*bell((y+.56)/.28);
    const c=.121*cheek*bell((x*x-.37)/.43)*bell((y+.21)/.25);
    const ep=.057*eye*bell((y+.03)/.23);
    const er=ep*bell((x-.38)/.28), el=ep*bell((x+.38)/.28);
    const dx=x*(w+j+c)+er-el;
    const dy=.096*chin*bell(x/.49)*bell((y+.82)/.34);
    const dz=.100*nose*bell(x/.17)*bell((y+.285)/.19);
    position.setXYZ(k,px+s.x*dx*front,py+s.y*dy*front,pz+s.z*dz*front);
    if (!n && !t) continue;
    // Analytic local Jacobian. Inverse-transpose normals retain the imported
    // smoothing and split seams, including on non-indexed OBJ meshes.
    const ux=w+j+c-4*x*x*(x*x-.37)*c/(.43*.43)-
      2*((x-.38)*er-(x+.38)*el)/(.28*.28);
    const uy=x*(-0.112*width*.64*y-2*j*(y+.56)/(.28*.28)-2*c*(y+.21)/(.25*.25))-
      2*(er-el)*(y+.03)/(.23*.23);
    const a=1+front*ux, b=front*uy*s.x/s.y, d=dx*df*s.x/s.z;
    const e=-2*front*dy*x/(.49*.49)*s.y/s.x, f=1-2*front*dy*(y+.82)/(.34*.34), h=dy*df*s.y/s.z;
    const i=-2*front*dz*x/(.17*.17)*s.z/s.x, j2=-2*front*dz*(y+.285)/(.19*.19)*s.z/s.y, l=1+dz*df;
    if (n) {
      const X=n.getX(k),Y=n.getY(k),Z=n.getZ(k);
      v.set((f*l-h*j2)*X+(h*i-e*l)*Y+(e*j2-f*i)*Z,
            (d*j2-b*l)*X+(a*l-d*i)*Y+(b*i-a*j2)*Z,
            (b*h-d*f)*X+(d*e-a*h)*Y+(a*f-b*e)*Z).normalize();
      normal.setXYZ(k,v.x,v.y,v.z);
    }
    if (t) {
      const X=t.getX(k),Y=t.getY(k),Z=t.getZ(k);
      v.set(a*X+b*Y+d*Z,e*X+f*Y+h*Z,i*X+j2*Y+l*Z).normalize();
      tangent.setXYZ(k,v.x,v.y,v.z); // W is the original orientation sign.
    }
  }
  position.needsUpdate=true;
  if (normal) normal.needsUpdate=true;
  else out.computeVertexNormals();
  if (tangent) tangent.needsUpdate=true;
  out.computeBoundingBox();
  out.computeBoundingSphere();
}

function control(mesh,name,frame) {
  const source=mesh.geometry;
  let active=null,previous=null;
  function refresh() {
    if (mesh.isSkinnedMesh) mesh.boundingBox=mesh.boundingSphere=null;
  }
  function reset() {
    if (!active) return;
    source.removeEventListener('dispose',reset);
    if (mesh.geometry===active) {
      mesh.geometry=source;
      refresh();
    }
    active.dispose();
    active=previous=null;
  }
  function apply(values) {
    const params=shapeInput(values);
    if (!params.some(v=>v!==0)) return reset();
    if (mesh.geometry!==(active||source)) throw Error('模型已更改，请重新选择网格。');
    if (previous && params.every((v,i)=>v===previous[i])) return;
    if (!active) {
      active=workingCopy(source);
      source.addEventListener('dispose',reset);
    }
    try {
      deform(active,source,frame,params);
      mesh.geometry=active;
      previous=params;
      refresh();
    } catch (err) {
      reset();
      throw err;
    }
  }
  return {name,apply,reset};
}

function sculptTarget(mesh) {
  if (!mesh?.isMesh || mesh.isInstancedMesh || mesh.isBatchedMesh) return null;
  const frame=bounds(mesh.geometry?.attributes?.position);
  if (!frame) return null;
  return control(mesh,mesh.name||mesh.geometry.name||'网格',frame);
}

export { defs, sculptTarget };
