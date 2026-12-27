// Art-directed offsets from the current body shape, in degrees. L/R are
// anatomical sides. These are local controls, independent of any renderer.
const fields=[
 ['headYaw','头部转向',-52,52],['headPitch','低头抬头',-26,32],['headRoll','头部侧倾',-24,24],
 ['torsoYaw','上身转向',-28,28],['torsoPitch','上身前倾',-12,24],['torsoRoll','上身侧倾',-15,15],
 ['armLeft','左臂抬起',-10,125],['armRight','右臂抬起',-10,125],
 ['elbowLeft','左肘弯曲',0,118],['elbowRight','右肘弯曲',0,118],
 ['wristLeft','左腕偏转',-28,28],['wristRight','右腕偏转',-28,28],
 ['fingersLeft','左手握合',0,80],['fingersRight','右手握合',0,80]
];
const poseControls=Object.freeze(fields.map(([key,name,min,max])=>Object.freeze({key,name,min,max,step:1})));
Object.freeze([
 ['neutral','自然站立',{}],
 ['portrait','侧身回望',{headYaw:-28,headRoll:8,torsoYaw:19,torsoRoll:-4,elbowLeft:14,elbowRight:8,fingersLeft:22,fingersRight:12}],
 ['greet','抬手问好',{headRoll:5,torsoYaw:-6,armRight:58,elbowRight:101,wristRight:-7,elbowLeft:9,fingersLeft:18}],
 ['stretch','舒展双臂',{armLeft:102,armRight:102,elbowLeft:9,elbowRight:9,headPitch:-10,torsoPitch:-4}],
 ['bow','鞠躬',{torsoPitch:21,headPitch:10,armLeft:-6,armRight:-6,elbowLeft:8,elbowRight:8}]
].map(([id,name,pose])=>Object.freeze({id,name,pose:Object.freeze(pose)})));
const motions=Object.freeze([
 ['idle','呼吸与眨眼',4.8],['wave','挥手',3.2],['nod','点头',2.4],['look','左右环顾',5],['blink','眨眼',2]
].map(([id,name,duration])=>Object.freeze({id,name,duration})));
const plain=o=>o!=null&&typeof o==='object'&&Object.getPrototypeOf(o)===Object.prototype;
const lookOptions=Object.freeze({
 eyes:[['camera','镜头'],['front','正面']],
 head:[['camera','镜头'],['pose','随动作']]
});
function checkLook(look){
 if(!plain(look)||!Object.entries(look).every(([k,v])=>
  Object.hasOwn(lookOptions,k)&&lookOptions[k].some(([mode])=>mode===v)))
  throw Error('视线或头部方向无效。');
 return look
}
const bounded=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
function checkPose(pose){
 if(!plain(pose))throw Error('姿势应为关节角度对象。');
 for(const [k,v] of Object.entries(pose)){
  const c=poseControls.find(o=>o.key===k);
  if(!c||!bounded(v,c.min,c.max))throw Error('未知姿势控制项或角度越界 · '+k)
 }
 return pose
}
function checkMotion(motion){
 if(!plain(motion))throw Error('动作设置应为对象。');
 for(const [key,v] of Object.entries(motion)){
  const ok=key==='id'?v===''||motions.some(m=>m.id===v):
   key==='speed'?bounded(v,.25,2):key==='strength'?bounded(v,0,1):
   (key==='physics'||key==='noBlink'||key==='clearance')&&typeof v==='boolean';
  if(!ok)throw Error('未知动作或动作设置无效 · '+key)
 }
 return motion
}

export { checkLook, checkMotion, checkPose, lookOptions, motions, poseControls };
