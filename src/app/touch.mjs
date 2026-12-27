import {pressureProfile, pressureWeight} from '../physics/contact.mjs'

const $ = id => document.getElementById(id)
const defaults = Object.freeze({approachMs:75,handDamping:40,localWeight:.34,localRadius:.016})
// Single-pad reference at 12 mm, measured on the flat contact fixture.
const reference = {radius:.007,depth:.012,amplitude:.00992}
const traces=['total','tension','local']

export function createTouchPanel(driver,fill) {
  const settings={...defaults}
  const fields=[
    ['approachMs','施力前摇',20,250,5,1,' ms'],
    ['handDamping','手部阻尼',0,120,5,1,' ms'],
    ['localWeight','勒痕占比',0,60,1,100,'%'],
    ['localRadius','勒痕半径',8,36,1,1000,' mm'],
  ]
  const chart=$('weightCurve')
  let previous='', section=false, cursor=8, start=0, end=80, amplitude, scale, profile, wide
  const x=mm=>38+248*(mm-start)/(end-start)
  const y=value=>section ? 12+104*value*amplitude/scale : 116-104*value
  const format=value=>section ? (value*amplitude).toFixed(2)+' mm' : (value*100).toFixed(1)+'%'
  // Evaluate the same kernel as the contact layer. Both components are
  // contributions at the probe, not two separately normalized profiles.
  function weights(mm) {
    const d2=(mm*.001)**2
    const total=pressureWeight(d2,profile)
    const tension=(1-profile.localWeight)*pressureWeight(d2,wide)
    return [total,tension,Math.max(0,total-tension)]
  }
  function sample(mm) {
    cursor=Math.max(start,Math.min(end,Math.round(mm*2)/2))
    $('profileProbe').setAttribute('transform','translate('+x(cursor)+' 0)')
    const values=weights(cursor)
    const distance=Math.abs(cursor).toFixed(1)+' mm'
    $('probeDistance').textContent=distance
    chart.setAttribute('aria-valuenow',cursor)
    chart.setAttribute('aria-valuetext',(cursor<0?'左侧 ':'')+distance+'，合计 '+format(values[0]))
    traces.forEach((id,i)=>{
      $(id+'Dot').setAttribute('cy',y(values[i]))
      $(id+'Value').textContent=format(values[i])
    })
  }
  function band(id,radius) {
    const left=x(section?-radius:0)
    $(id+'Band').setAttribute('x',left)
    $(id+'Band').setAttribute('width',x(radius)-left)
    $(id+'Radius').textContent=radius.toFixed(1)+' mm'
  }
  function draw() {
    if ($('touchPane').hidden) return
    const active=driver.strongest
    const source=active||reference
    const {radius,depth}=source
    const key=[!!active,section,radius.toFixed(4),depth.toFixed(4),source.amplitude.toFixed(4)].join('/')
    if (key===previous) return
    previous=key
    profile=pressureProfile(radius,depth,settings)
    wide={...profile,localWeight:0}
    amplitude=source.amplitude*1000
    scale=[2,4,8,12,16].find(n=>n>=amplitude)??Math.ceil(amplitude)
    const reach=Math.sqrt(profile.reachSq)*1000
    end=Math.max(80,20*Math.ceil(reach/20))
    start=section?-end:0
    chart.setAttribute('aria-valuemin',start)
    chart.setAttribute('aria-valuemax',end)
    band('core',1000/Math.sqrt(profile.coreInv))
    band('reach',reach)
    $('profileSource').textContent=(active?'最强接触':'参考指腹')+' · '+(1000*depth).toFixed(1)+' mm'
    const ticks=section?['0',scale/2,scale+' mm']:['100%','50%','0']
    for(const [i,label] of [...$('profileY').children].entries()) label.textContent=ticks[i]
    for(const [i,label] of [...$('profileX').children].entries()) {
      label.textContent=(start+i*(end-start)/4)+(i===4?' mm':'')
    }
    const paths=['','','']
    for(let mm=start;mm<=end;mm+=.5) {
      const at=(mm===start?'M':'L')+x(mm).toFixed(2)+' '
      const values=weights(mm)
      for(let i=0;i<paths.length;i++) paths[i]+=at+y(values[i]).toFixed(2)
    }
    traces.forEach((id,i)=>$(id+'Curve').setAttribute('d',paths[i]))
    $('weightFill').setAttribute('d',paths[0]+'V'+y(0)+'H38Z')
    sample(cursor)
  }
  function switchPlot(crossSection) {
    section=crossSection
    if (!section) cursor=Math.abs(cursor)
    $('weightMode').setAttribute('aria-pressed',String(!section))
    $('sectionMode').setAttribute('aria-pressed',String(section))
    draw()
  }
  $('weightMode').onclick=()=>switchPlot(false)
  $('sectionMode').onclick=()=>switchPlot(true)
  function inspect(e) {
    const pt=new DOMPoint(e.clientX,e.clientY).matrixTransform(chart.getScreenCTM().inverse())
    sample(start+(pt.x-38)*(end-start)/248)
  }
  chart.onpointerdown=e=>{
    if (e.button!==0 || !e.isPrimary) return
    chart.setPointerCapture(e.pointerId)
    inspect(e)
  }
  chart.onpointermove=e=>{if (chart.hasPointerCapture(e.pointerId)) inspect(e)}
  chart.onkeydown=e=>{
    const step=e.shiftKey?5:.5
    const value={Home:start,End:end,ArrowRight:cursor+step,ArrowLeft:cursor-step,
      ArrowUp:cursor+step,ArrowDown:cursor-step}[e.key]
    if (value===undefined) return
    e.preventDefault()
    sample(value)
  }
  function sync(){
    for (const [id,,,,,factor,unit] of fields) {
      const el=$(id)
      el.value=Math.round(settings[id]*factor)
      fill(el)
      $(id+'Val').textContent=el.value+unit
    }
    previous=''
    driver.setTouch(settings)
    draw()
  }
  for (const [id,label,min,max,step,factor] of fields) {
    const container=$(id==='approachMs'||id==='handDamping'?'timing':'falloffControls')
    container.insertAdjacentHTML('beforeend','<div class="param"><label for="'+id+'">'+label+
      '</label><input type="range" id="'+id+'" min="'+min+'" max="'+max+'" step="'+step+
      '"><output for="'+id+'" id="'+id+'Val"></output></div>')
    if (id==='handDamping') $(id).parentElement.title='增大可减缓手势跳动，设为 0 可关闭额外平滑'
    $(id).oninput=()=>{settings[id]=+$(id).value/factor;sync()}
  }
  sync()
  return {draw,reset(){
    Object.assign(settings,defaults)
    cursor=8
    switchPlot(false)
    sync()
  },get config(){return {...settings}}}
}
