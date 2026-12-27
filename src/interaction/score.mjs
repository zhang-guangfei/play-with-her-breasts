// Shared by the viewer and the reference reel. Metres, seconds, Y up.
// x,y,z include the pressure envelope. The driver owns friction and slip.
export const seconds = 3
export const clips = [
  ['sink','单指渐压','single','L','缓慢下探，再完全释放'],
  ['tap','连续点按','single','R','三次短接触，间隔回弹'],
  ['steps','分段加压','single','L','依次增加三档力度'],
  ['stroke','纵向滑压','single','R','保持按压，沿表面上下滑动'],
  ['orbit','单指画圈','single','L','指腹沿小圆连续移动'],
  ['taps','左右交替点按','single','both','两侧交替受力'],
  ['press','双掌下压','hold','both','掌面接触后沿法线推进'],
  ['lift','双掌上托','hold','both','从下缘向上托起'],
  ['gather','向心聚拢','hold','both','虎口、拇指根与掌指一起向内推'],
  ['sway','水平推移','hold','both','双手同步左右推移'],
  ['alternate','交替上托','hold','both','左右交替抬升'],
  ['roll','对向环揉','hold','both','轻压滑动，重压带动表面'],
  ['eight','八字揉动','hold','both','水平一周，垂直两周'],
  ['shake','轻振释放','hold','both','小幅快振，突然停止'],
  ['scoop','托起聚合','hold','both','先抬升，再向中间靠拢'],
  ['arc','弧线揉动','hold','L','从外下向内上划弧'],
  ['diagonal','对角推拉','hold','both','一侧上升，另一侧下降'],
  ['pulse','短促脉冲','hold','both','快速抬升后观察衰减'],
  ['wrap','五指抓取','multi','both','掌心悬空，末节先贴，中节再加力'],
  ['clench','全掌握持','hold','both','掌心贴住，五指同时包覆'],
  ['wave','交替抓取','multi','both','双手交替收指，掌心保持悬空'],
  ['pull','抓取侧拉','multi','R','手指贴住后向外侧拉动'],
  ['bring','握持上提','hold','both','掌心和五指贴住后共同上提'],
  ['unwind','抓紧回弹','multi','both','逐渐加力，快速松开'],
  ['under','下缘托起','hold','both','双掌从下方接触，托高后缓慢放下'],
  ['cup','双手捧起','hold','both','从外下方包住，向内捧高后松手'],
  ['gatherPulse','聚拢脉冲','hold','both','由外向内推两次，第二次稍深'],
  ['gatherRoll','环动聚拢','hold','both','保持向内的轻推，沿小椭圆缓缓环动'],
  ['retrace','单指折返','single','L','沿斜弧滑向上方，稍停后原路返回'],
  ['pinchRoll','抓取揉动','multi','both','五指收拢，掌心悬空，沿窄环揉动'],
  ['palmRoll','交错环揉','hold','both','双掌交替向内上方滚动，回程放松'],
  ['patAlternate','交替拍打','hold','both','左右轮流轻拍，每侧两次，拍后离开'],
  ['patBoth','双掌拍打','hold','both','双手同步轻拍，再稍加力拍一次'],
  ['spiral','单指螺旋','single','R','指腹从中心向外绕，逐渐放大半径'],
  ['twist','抓取旋提','multi','L','五指先收紧，再绕向内侧上提'],
  ['rock','双掌错推','hold','both','两掌交错前推，交替承接压力'],
].map(([id,title,tool,side,note],i)=>({id,title,tool,side,note,number:i+1}))

const sat = x => Math.max(0,Math.min(1,x))
const ease = t => sat(t)**2*(3-2*sat(t))
const tau = 2*Math.PI

// Two tilted ovals per clip. The second palm follows by slightly less than
// half a revolution, so the two wrists never reverse at the same instant.
export function palmRoll(time,side,loop=false) {
  const s=side==='L'?1:-1
  const t=loop?Math.max(0,time):Math.max(0,Math.min(seconds,time))
  const edge=loop?t:Math.min(t,seconds-t)
  const reach=ease(edge/.30)
  const seat=ease((edge-.22)/.23)
  const phase=tau*(2*(t-.28)/seconds+(s<0 ? .44 : 0))
  const angle=phase+.13*Math.sin(phase+.45)-.055*Math.sin(2*phase)
  const x=Math.cos(angle),y=Math.sin(angle)
  // Lead the inward sweep with the palm. Fingers close slightly later,
  // then ease open on the outer return without dropping contact.
  const weight=.5+.5*Math.cos(angle-1.12)
  const p=seat*(.58+.38*weight)
  return {
    x:s*(.019*x-.0045*y-.002)*seat,
    y:(.023*y-.0025*Math.cos(2*angle)+.001)*seat,
    z:-(.010+.004*weight)*p,u:0,v:0,p,
    grip:seat*(.58+.27*Math.cos(angle-1.52)),
    bank:s*.115*Math.sin(angle-.38)*seat,
    hover:.055*(1-reach),
  }
}

// A single pointer trace for comparing single, multi and hold at equal load.
// Starts and ends at the picked point. Apply the X/Y displacement only once.
export function comparisonPath(time) {
  const t=sat(time/seconds)
  const p=.86*ease((t-.065)/.16)*(1-ease((t-.77)/.16))
  const travel=ease((t-.23)/.24)*(1-ease((t-.53)/.24))
  return {x:-.034*travel*p,y:(.018*travel+.007*Math.sin(Math.PI*travel))*p,p}
}

export function cue(clip,time,side) {
  if (clip.side!=='both' && side!==clip.side) return null
  const t=sat(time/seconds), s=side==='L'?1:-1
  const ramp=(a,b)=>ease((t-a)/(b-a))
  const hold=(a,b,c,d)=>ramp(a,b)*(1-ramp(c,d))
  const gate=hold(.065,.24,.74,.93), reach=hold(.01,.12,.85,.99)
  const phase=tau*sat((t-.12)/.74), a=Math.sin(phase), b=Math.cos(phase)
  const pulse=(center,width)=>Math.exp(-(((t-center)/width)**2))
  let p=.84*gate, grip=0, x=0, y=0, u=0, v=0, hover=(1-reach)*.055
  let z=clip.tool==='single'?-.009:clip.tool==='multi'?-.013:-.008
  switch (clip.id) {
    case 'sink': p=hold(.1,.56,.67,.88); break
    case 'tap': p=pulse(.2,.075)+pulse(.46,.075)+pulse(.72,.075); break
    case 'steps': p=(.32*ramp(.09,.19)+.32*ramp(.32,.4)+.36*ramp(.52,.62))*(1-ramp(.76,.89)); break
    case 'stroke': v=-.022*b; break
    case 'orbit': u=.017*a; v=.015*b; break
    case 'taps': p=side==='L'?pulse(.2,.085)+pulse(.6,.085):pulse(.4,.085)+pulse(.8,.085); break
    case 'press': z=-.022; p=hold(.08,.44,.63,.9); break
    case 'lift': y=.036*ramp(.18,.51); z=.002; break
    case 'under':
      p=.92*hold(.09,.24,.80,.94)
      y=.043*hold(.22,.48,.62,.83)
      z=.004
      break
    case 'cup':
      p=.9*gate
      grip=.58*hold(.16,.4,.68,.89)
      x=-s*.016*ramp(.19,.46)
      y=.036*ramp(.32,.58)
      z=.006
      break
    case 'gather':
      p=.94*gate
      x=-s*.0215*hold(.18,.45,.66,.86)
      z=-.006
      break
    case 'sway': x=.029*a; break
    case 'alternate': y=.019*(1+s*Math.sin(phase*1.5)); break
    case 'roll': x=s*.021*a; y=.022*b; break
    case 'eight': x=.024*a; y=.018*Math.sin(phase*2); break
    case 'shake': y=.013*Math.sin(phase*5); p=.8*hold(.06,.19,.72,.75); break
    case 'scoop': y=.029*ramp(.14,.4); x=-s*.023*ramp(.4,.66); break
    case 'arc': {
      const turn=ramp(.21,.72)*Math.PI
      x=s*.024*Math.cos(turn); y=.024*(Math.sin(turn/2)*2-1)
      break
    }
    case 'diagonal': y=s*.024*a; x=-.018*a; break
    case 'pulse': p=pulse(.32,.067); y=.046; z=.004; break
    case 'wrap':
    case 'clench':
      // Matched input for comparing elevated and supported palm poses.
      grip=hold(.31,.59,.71,.91)
      p=.38*gate+.62*grip
      if (clip.tool==='hold') z=-.016
      break
    case 'wave': grip=gate*(.5+s*.5*Math.sin(phase*1.5)); p=.33*gate+.65*grip; break
    case 'pull': grip=hold(.11,.33,.68,.9); x=s*.032*ramp(.33,.6); p=.95*grip; break
    case 'bring': grip=hold(.09,.39,.72,.93); y=.035*ramp(.36,.6); p=.9*grip; z=-.016; break
    case 'unwind': grip=hold(.11,.62,.67,.715); p=grip; break
    case 'gatherPulse': {
      const press=.86*hold(.16,.28,.31,.44)+hold(.45,.59,.64,.8)
      p=gate*(.43+.54*press)
      x=-s*(.006+.015*press)
      z=-.006
      break
    }
    case 'gatherRoll': {
      const turn=tau*1.5*ramp(.18,.84)
      p=gate*(.88-.055*Math.cos(turn))
      x=-s*(.019-.0038*Math.cos(turn))*hold(.12,.25,.76,.9)
      y=.008*Math.sin(turn)
      z=-.005
      break
    }
    case 'retrace': {
      const trace=comparisonPath(time)
      return {...trace,z:z*trace.p,u,v,grip,hover}
    }
    case 'pinchRoll': {
      const turn=tau*1.6*ramp(.23,.8)
      grip=hold(.12,.28,.73,.89)*(.84+.15*Math.cos(turn))
      p=.34*gate+.63*grip
      x=-s*.014*Math.sin(turn)
      y=.023*Math.cos(turn)*hold(.2,.33,.69,.83)
      break
    }
    case 'palmRoll': return palmRoll(time,side)
    case 'patAlternate':
    case 'patBoth': {
      // Approach a staging distance, make two short strokes along the
      // normal, then withdraw. Load is zero through every airborne interval.
      const together=clip.id==='patBoth'
      const [first,second]=together?[.26,.655]:s>0?[.19,.58]:[.39,.78]
      const approach=c=>hold(c-.123,c-.056,c+.063,c+.134)
      const impact=c=>hold(c-.056,c-.006,c+.013,c+.063)
      const stage=hold(.008,.105,.868,.99)
      hover=(.055-.03*stage)*(1-approach(first)-approach(second))
      p=(together ? .68 : .8)*impact(first)+(together ? .98 : .88)*impact(second)
      z=together?-.019:-.016
      break
    }
    case 'spiral': {
      const progress=ramp(.16,.81), turn=tau*1.8*progress
      const radius=.004+.029*progress
      p=(.93-.23*progress)*gate
      x=radius*Math.cos(turn)
      y=radius*Math.sin(turn)
      break
    }
    case 'twist': {
      const turn=Math.PI*ramp(.29,.71)
      grip=hold(.1,.3,.73,.9)
      p=.9*grip
      x=-s*.021*Math.sin(turn)
      y=.018*(1-Math.cos(turn))
      break
    }
    case 'rock': {
      const shift=s*Math.sin(tau*1.5*ramp(.15,.83))
      p=gate*(.65+.31*shift)
      x=.023*shift
      y=.007*(1-shift)
      z=-.015
      break
    }
  }
  p=sat(p)*hold(0,.04,.94,1)
  return {x:x*p,y:y*p,z:z*p,u,v,p,grip,hover}
}
