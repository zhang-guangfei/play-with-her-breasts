import { Matrix4, Quaternion, Vector3, MathUtils } from 'three';

// Cache indices only. Probe positions must be reskinned after each motion
// sample, and a new fitted attribute invalidates the cached distribution.
const cached=new WeakMap();
function probes(mesh,garment=false){
 const {position,skinWeight,skinIndex}=mesh.geometry.attributes;
 if(!skinWeight||!skinIndex)return [];
 const key=garment?1:0;
 let saved=cached.get(position);
 if(!saved){saved=[];cached.set(position,saved);}
 if(saved[key])return saved[key];
 const cells=new Map(),cell=x=>Math.floor(x*(garment?47:105));
 for(let i=0;i<position.count;i++){
  const x=position.getX(i),y=position.getY(i),z=position.getZ(i);
  if(garment?(y<1.29||y>1.46||Math.abs(x)>.18):y>.04)continue;
  let joint=0;
  for(let j=1;j<4;j++)if(skinWeight.getComponent(i,j)>skinWeight.getComponent(i,joint))joint=j;
  const index=skinIndex.getComponent(i,joint);
  const id=[garment?0:index,cell(x),cell(y),cell(z)].join('/');
  const old=cells.get(id);
  if(!old||(garment?position.getY(old.i)<y:position.getY(old.i)>y))cells.set(id,{index,i});
 }
 return saved[key]=[...cells.values()]
}

// Shoulder cross-sections from the current skinned garment in spine space.
// Keep the neck opening clear. Ignore cuffs, hems, hair outlines and props.
function shoulderLayers(units){
 const layers=[];
 for(const key of ['top','innerTop']){
  for(const mesh of units.get(key)?.meshes??[]){
   if(!mesh.visible||!mesh.isSkinnedMesh)continue;
   const points=probes(mesh,true);
   if(points.length)layers.push({mesh,points});
  }
  if(layers.length)break
 }
 return layers
}

function hairContact(units,native=false){
 const base=units.get('base')?.names;
 const spine=base?.get('cf_j_spine03'),l=base?.get('cf_j_arm00_L'),r=base?.get('cf_j_arm00_R');
 if(!spine||!l||!r)return;
 const groups=[];
 for(const slot of ['front','back','side','otherHair']){
  const unit=units.get(slot),mesh=unit?.meshes[0];
  if(!mesh?.visible||!mesh.isSkinnedMesh||unit.linked.length)continue;
  const chains=new Map();
  for(const {index,i} of probes(mesh)){
   const bone=mesh.skeleton.bones[index];
   const name=/^(cf_J_hair[BFOS]_(?:\d+|ins))_\d+$/i.exec(bone?.name)?.[1];
   const root=name&&unit.names.get(name+'_00');
   if(!root)continue;
   if(!chains.has(root))chains.set(root,[]);
   chains.get(root).push(i);
  }
  for(const [root,samples] of chains)
   groups.push({root,mesh,samples,sign:slot==='back'?1:-1});
 }
 if(!groups.length)return;
 const inv=new Matrix4(),rootInv=new Matrix4(),q=new Quaternion(),layers=shoulderLayers(units);
 const v=new Vector3(),left=v.clone(),right=v.clone(),pivot=v.clone(),axis=v.clone();
 const local=(p,node)=>p.setFromMatrixPosition(node.matrixWorld).applyMatrix4(inv);
 const points=new Float64Array(3*Math.max(...groups.map(g=>g.samples.length)));
 const radius=new Float64Array(2),depth=new Float64Array(2);
 return ()=>{
  inv.copy(spine.matrixWorld).invert();
  local(left,l);local(right,r);
  const span=left.x-right.x;
  if(span<1e-6)return 0;
  radius.fill(.032);depth.fill(.043);
  for(const {mesh,points} of layers)for(const {i} of points){
   mesh.getVertexPosition(i,v).applyMatrix4(mesh.matrixWorld).applyMatrix4(inv);
   const t=MathUtils.clamp((v.x-right.x)/span,0,1);
   const j=t<.5?0:1;
   if(Math.abs(t-.5)<.28)continue;
   const y=v.y-MathUtils.lerp(right.y,left.y,t),z=v.z-MathUtils.lerp(right.z,left.z,t);
   if(y<-0.042||y>.064)continue;
   radius[j]=Math.max(radius[j],Math.min(.045,y+.002));
   depth[j]=Math.max(depth[j],Math.min(.059,Math.abs(z)+.002));
  }
  let corrected=0;
  for(const {root,mesh,samples,sign} of groups){
   local(pivot,root);
   let n=0,penetration=0;
   for(const i of samples){
    mesh.getVertexPosition(i,v).applyMatrix4(mesh.matrixWorld).applyMatrix4(inv);
    if(v.y>Math.max(left.y,right.y)+.07)continue;
    const f=MathUtils.clamp((v.x-right.x)/span,0,1);
    // In a native loop, use the same fitted shoulder for detection and
    // correction. Switching from a bare shoulder to a clothed one mid-
    // stride used to kick a whole lock backwards by several centimetres.
    const j=f<.5?0:1;
    const dx=(v.x-MathUtils.lerp(right.x,left.x,f))/(native?.039:.032);
    const dy=(v.y-MathUtils.lerp(right.y,left.y,f))/(native?radius[j]:.030);
    const dz=(v.z-MathUtils.lerp(right.z,left.z,f))/(native?depth[j]:.041);
    penetration=Math.max(penetration,1-dx*dx-dy*dy-dz*dz);
    points[n++]=v.x;points[n++]=v.y-pivot.y;points[n++]=v.z-pivot.z;
   }
   if(!n||!penetration)continue;
   const penalty=angle=>{
    const c=Math.cos(angle),s=sign*Math.sin(angle);
    let sum=0;
    for(let k=0;k<n;k+=3){
     const x=points[k],dy=points[k+1],dz=points[k+2];
     const t=MathUtils.clamp((x-right.x)/span,0,1);
     const j=t<.5?0:1;
     const xx=(x-MathUtils.lerp(right.x,left.x,t))/.039;
     if(Math.abs(xx)>=1)continue;
     const y=pivot.y+c*dy-s*dz-MathUtils.lerp(right.y,left.y,t);
     const z=pivot.z+s*dy+c*dz-MathUtils.lerp(right.z,left.z,t);
     const yy=y/radius[j],zz=z/depth[j];
     const d=1-xx*xx-yy*yy-zz*zz;
     if(d>0)sum+=d*d;
    }
    return sum
   };
   let angle=0,best=penalty(0);
   if(best<.0001)continue;
   // A lock can cross a second shoulder surface as it turns. Search for
   // the lowest total penetration, then refine locally rather than assuming
   // each sampled distance is monotonic. Prefer the original side of a lock.
   for(let j=1;j<=16;j++){
    const a=j*.035,d=penalty(a);
    if(d<best){angle=a;best=d;}
    if(!best)break
   }
   if(!angle)continue;
   for(let step=.0175;step>.001;step*=.5){
    const d=penalty(angle-step);
    if(d<=best){angle-=step;best=d;}
    else if(angle+step<=.56){
     const next=penalty(angle+step);
     if(next<best){angle+=step;best=next;}
    }
   }
   axis.set(1,0,0).transformDirection(spine.matrixWorld);
   axis.transformDirection(rootInv.copy(root.parent.matrixWorld).invert());
   const correction=native?Math.min(Math.PI/12,angle):Math.min(.56,1.15*angle);
   root.quaternion.premultiply(q.setFromAxisAngle(axis,sign*correction*MathUtils.smoothstep(penetration,0,.16)));
   root.updateMatrixWorld(true);corrected++;
  }
  return corrected
 }
}

export { hairContact };
