import studioDefault from '../../../DefaultData/Studio/default.json.mjs';

// Keep the CSS and the canvas versions of each studio on the same stops.
// CSS circle gradients extend to the farthest corner, even in portrait mode.
function studio(name,x,y,mid,a,b,c,swatch){
 const group=swatch.startsWith('#')?'basic':'brand';
 return {name,group,swatch,colors:[a,b,c],cx:x/100,cy:y/100,mid:mid/100,
  css:`radial-gradient(circle at ${x}% ${y}%, ${a} 0%, ${b} ${mid}%, ${c} 100%)`}
}
const studios={
 oat:studio('小米 · 燕麦暖灰',50,45,65,'#f7f5f2','#e4e0da','#d5d0c8','#e4e0da'),
 haze:studio('百度 · 雾霾奶蓝',50,45,65,'#f6f9fc','#dce7f0','#c5d5e3','#cfe0ee'),
 almond:studio('小红书 · 樱粉杏仁',50,45,65,'#fdf7f6','#f3e0dc','#e4c9c4','#efd4cf'),
 sage:studio('豆瓣 · 鼠尾草绿',50,45,65,'#f5f8f5','#dde6de','#c5d3c7','#cfdcd1'),
 caramel:studio('阿里巴巴 · 奶油焦糖',50,45,65,'#fcf6ee','#ebd8c2','#d6bca0','#e3cbb0'),
 night:studio('Discord · 柔夜靛灰',50,45,65,'#303744','#1f2530','#141820','#2a313c'),
 teal:studio('GitHub · 午夜青黛',50,45,65,'#30474d','#1f2f33','#111b1d','#273b40'),
 apple:studio('Apple · 钛白极简',50,42,58,'#ffffff','#f5f5f7','#e2e2e7','linear-gradient(135deg, #ffffff 0%, #d2d2d7 100%)'),
 gemini:studio('Google Gemini · 星辉极光',30,30,48,'#eef5ff','#e6e3fa','#f3e4eb','linear-gradient(135deg, #4796e3 0%, #9177c7 52%, #ca6673 100%)'),
 google:studio('Google · 晴朗晨光',50,42,60,'#ffffff','#f1f5fc','#e2eaf6','linear-gradient(135deg, #4285f4 0%, #34a853 50%, #fbbc04 100%)'),
 openai:studio('OpenAI · 素石暗影',50,45,62,'#f8faf9','#e8eeec','#d5dedb','linear-gradient(135deg, #f7f7f8 0%, #10a37f 100%)'),
 microsoft:studio('Microsoft · Fluent 云蓝',50,40,58,'#f7fbff','#e1effb','#cbe1f5','linear-gradient(135deg, #0078d4 0%, #50e6ff 100%)'),
 meta:studio('Meta · 柔光蔚蓝',50,42,60,'#f4f8ff','#dde8fc','#c8d9f8','linear-gradient(135deg, #0866ff 0%, #8cb8ff 100%)'),
 tencent:studio('腾讯 · 晴空天蓝',50,42,60,'#f5f9ff','#dceaff','#c3dbf9','linear-gradient(135deg, #0052d9 0%, #58b4ff 100%)'),
 bytedance:studio('字节跳动 · 雾青樱粉',38,38,52,'#f1fbfb','#e8f0f4','#f5e6ec','linear-gradient(135deg, #25f4ee 0%, #fe2c55 100%)'),
};
const defaultStudio=studioDefault.theme;
if(!Object.hasOwn(studios,defaultStudio))throw Error('未登记的摄影棚主题 · '+defaultStudio);
// Rank the actual gradient, including off-centre highlights, in a standard
// 16:9 viewport. Keep the order stable when resizing the editor.
function meanLuminance({colors,cx,cy,mid}){
 const stops=colors.map(hex=>hex.slice(1).match(/../g).map(c=>parseInt(c,16)/255));
 const radius=Math.hypot(16*Math.max(cx,1-cx),9*Math.max(cy,1-cy));
 let sum=0;
 for(let y=.5;y<18;y++)for(let x=.5;x<32;x++){
  const d=Math.hypot(x/2-16*cx,y/2-9*cy)/radius;
  const i=d<mid?0:1,t=i?(d-mid)/(1-mid):d/mid;
  for(const [k,weight] of [.2126,.7152,.0722].entries()){
   const v=stops[i][k]*(1-t)+stops[i+1][k]*t;
   sum+=weight*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  }
 }
 return sum/(32*18)
}
Object.entries(studios)
 .map(([id,s])=>[id,s.name,meanLuminance(s)])
 .sort((a,b)=>b[2]-a[2]).map(([id,name])=>[id,name]);
// Migrate old documents in memory only. No retired plate or swatch is shipped.
const retired=new Map(Object.entries({
 sakura:'almond',celadon:'sage',apricot:'caramel',bluegray:'haze',mist:'haze',
 paper:'apple',slate:'night',mint:'sage',rose:'almond',lemon:'caramel'
}));
const normalizeBackground=id=>retired.get(id)??id;

export { defaultStudio, normalizeBackground, studios };
