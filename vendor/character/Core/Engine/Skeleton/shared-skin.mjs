// GLTFExporter r180 queues one skin per mesh. Share a queue entry only if the
// joints, their order, every inverse bind and the mesh bind matrix all match.
// Retain the real meshes (including bone animation targets) throughout export.
function sharedSkinWriter(writer) {
 const groups=new Map(),aliases=[],attached=new Set();
 return {
  writeNode(mesh,node) {
   if(!mesh.isSkinnedMesh)return;
   if(mesh.bindMode==='attached')attached.add(node);
   const {bones,boneInverses}=mesh.skeleton;
   if(!bones.length)return;
   const candidates=groups.get(bones[0])||[];
   const primary=candidates.find(({object})=>{
    const base=object.skeleton;
    return mesh.bindMatrix.equals(object.bindMatrix)&&base.bones.length===bones.length&&
     bones.every((b,i)=>b===base.bones[i]&&boneInverses[i].equals(base.boneInverses[i]))
   });
   if(!primary){
    candidates.push({object:mesh,node});groups.set(bones[0],candidates);return
   }
   const at=writer.skins.lastIndexOf(mesh);
   if(at<0)throw Error('未找到待导出的绑定数据');
   writer.skins.splice(at,1);
   aliases.push([node,primary.node]);
  },
  afterParse() {
   for(const [node,source] of aliases){
    if(!Number.isInteger(source.skin))throw Error('缺少共享的蒙皮数据');
    node.skin=source.skin;
   }
   moveLeafSkinsToScene(writer.json,attached);
   fixSkinRoots(writer.json);
  }
 }
}

// r180 assumes joints[0] is the skeleton root. Joint order actually follows
// the palette used by JOINTS_0. Find the common parent without reordering it.
function fixSkinRoots({nodes,skins}){
 if(!skins?.length)return;
 const parent=[];
 nodes.forEach((node,i)=>{for(const child of node.children||[])parent[child]=i;});
 for(const skin of skins){
  const path=[];
  for(let i=skin.joints[0];i!=null;i=parent[i])path.push(i);
  const positions=new Map(path.map((id,i)=>[id,i]));
  let root=0;
  for(let i of skin.joints){
   if(!Number.isInteger(i))throw Error('导出的蒙皮缺少关节节点。');
   while(i!=null&&!positions.has(i))i=parent[i];
   if(i==null)throw Error('蒙皮关节需要共同的根节点。');
   root=Math.max(root,positions.get(i));
  }
  skin.skeleton=path[root];
 }
}

// glTF evaluates a skinned mesh using the joints' world matrices. A wrapper
// node acting on the skin as well is ambiguous for downstream DCC tools.
// Leave joint hierarchies, animated transforms and nodes with children alone.
function moveLeafSkinsToScene(json,attached) {
 if(json.scenes?.length!==1||!attached.size)return;
 const {nodes,animations=[],scenes:[scene],skins=[]}=json;
 const preserve=new Set(skins.flatMap(s=>s.joints));
 for(const clip of animations)for(const ch of clip.channels){
  if(ch.target.path!=='weights')preserve.add(ch.target.node);
 }
 const move=new Set();
 for(const [id,node] of nodes.entries()){
  if(!attached.has(node)||!Number.isInteger(node.skin)||node.children?.length||
     node.camera!==undefined||node.extensions||preserve.has(id))continue;
  delete node.matrix;delete node.translation;delete node.rotation;delete node.scale;
  move.add(id);
 }
 for(const node of nodes){
  if(!node.children)continue;
  const remain=[];
  for(const child of node.children){
   if(move.has(child))scene.nodes.push(child);else remain.push(child);
  }
  if(remain.length)node.children=remain;else delete node.children;
 }
}

export { moveLeafSkinsToScene, sharedSkinWriter };
