// Common review rules for build-time substitution and page imports.
// Only complete c000 surveys are accepted. No path, audio or expression
// records are taken from the JSON, even if extra fields were injected.
export const voiceTiers = Object.freeze(['轻', '中', '重', '满力'])
export const pressureThresholds = Object.freeze([.4, .78, 1])
export function pressureTier(pressure) {
  const tier=pressureThresholds.findIndex(limit=>pressure<limit)
  return tier<0 ? 3 : tier
}

// Keep the complete survey format so a page export can be used for another
// build. Only copy marks, including those for takes absent from this page.
export function voiceSurvey(embedded,review) {
  const marks=new Map(review?.items.map(row=>[row.id,row]))
  const tiers=new Map(embedded.map((s,i)=>[s.name.slice(-3),s.tier??i]))
  const items=Array.from({length:204},(_,i)=>{
    const id=i===203?'999':String(i).padStart(3,'0')
    const row=marks.get(id)
    const decision=id==='076' ? 'exclude' : row?.decision??(tiers.has(id)?'keep':'exclude')
    const tier=decision==='keep'?(row?.tier??tiers.get(id)):null
    return {id,name:'sv_000_hv_000_'+id,decision,tier}
  })
  return {version:1,voice:'c000',table:'breath_000',items}
}

export function reviewVoices(available, review) {
  if (review?.version!==1 || review.voice!=='c000' || review.table!=='breath_000' ||
      !Array.isArray(review.items)) throw Error('请选择「语音筛选」导出的结果 JSON')
  if (review.items.length!==204) throw Error('语音编号重复或缺失，请导入完整的 204 条标记')
  const marks=new Map()
  for (const row of review.items) {
    const id=row?.id
    if (typeof id!=='string' || !/^\d{3}$/.test(id) || (+id>202 && id!=='999') ||
        row.name!=='sv_000_hv_000_'+id || !['keep','exclude','pending'].includes(row.decision)) {
      throw Error('请核对原始编号、名称和筛选标记')
    }
    if (marks.has(id)) throw Error('语音编号重复或缺失')
    if (row.decision==='keep' && (id==='999' || ![0,1,2,3].includes(row.tier))) {
      throw Error('无法使用近静音或未分档的语音 #'+id)
    }
    marks.set(id,id==='076' ? {...row,decision:'exclude',tier:null} : row)
  }
  const sounds=[]
  for (const sample of available) {
    const id=sample.id??sample.name.slice(-3)
    const row=marks.get(id)
    if (!row || row.name!==sample.name) throw Error('本机语音与筛选表编号不一致')
    marks.delete(id)
    if (row.decision==='exclude' || (row.decision==='pending' && sample.tier==null)) continue
    const tier=row.decision==='keep'?row.tier:sample.tier
    if (sample.quiet) throw Error('无法使用近静音的语音 #'+id)
    sounds.push({...sample,tier})
  }
  const unavailable=[...marks.values()].filter(m=>m.decision==='keep').map(m=>m.id)
  sounds.sort((a,b)=>a.tier-b.tier || a.name.localeCompare(b.name))
  return {sounds,unavailable}
}

// Edit only the embedded takes. Disabled takes stay in this list for
// audition and reactivation, but are removed from the live playlist.
export function createVoiceEditor(embedded,{$,report,apply,preview}) {
  const list=$('voiceList'), filter=$('voiceFilter'), last=$('lastVoice')
  const rows=new Map(), ordered=[...embedded].sort((a,b)=>a.name.localeCompare(b.name))
  const choices=[...voiceTiers,'不使用']
  const prefix='chest-lab.voices.v1.'
  const ids=ordered.map(s=>s.name.slice(-3)+s.tier)
  const key=prefix+ids.join('-')
  // Preserve reviews of all remaining takes when opening an older installation.
  const previousKey=prefix+[...ids,'0760'].sort().join('-')
  let survey,request=0,recent
  const addChoices=select=>choices.forEach((text,i)=>select.add(new Option(text,i===4?'off':String(i))))
  addChoices(filter)
  function markRecent(name) {
    const row=rows.get(name)
    if (!row) return
    recent?.classList.remove('current')
    recent=row.element
    recent.classList.add('current')
    last.textContent='定位 #'+name.slice(-3)
    last.disabled=false
  }
  function filterRows() {
    let count=0
    for (const {element,select} of rows.values()) {
      element.hidden=filter.value!=='all' && filter.value!==select.value
      if (!element.hidden) count++
    }
    $('emptyVoices').hidden=!!count
  }
  filter.onchange=()=>{filterRows();list.scrollTop=0}
  last.onclick=()=>{
    filter.value='all'
    filterRows()
    recent.scrollIntoView({block:'nearest'})
    recent.querySelector('select').focus({preventScroll:true})
  }
  function update(review,persist=true) {
    const result=review===undefined?{sounds:embedded}:reviewVoices(embedded,review)
    survey=voiceSurvey(embedded,review)
    const tiers=new Map(result.sounds.map((s,i)=>[s.name,String(s.tier??i)]))
    for (const [name,{select}] of rows) select.value=tiers.get(name)??'off'
    filterRows()
    apply(result,!!review)
    if (persist) {
      try {
        localStorage.setItem(key,review ? JSON.stringify(survey) : '')
      } catch {
        $('voiceSaveHint').textContent='当前浏览器无法保存。改动仅在本页生效，请导出分档留存。'
      }
    }
  }
  for (const sample of ordered) {
    const id=sample.name.slice(-3)
    const element=document.createElement('div')
    const play=document.createElement('button'), duration=document.createElement('span')
    const select=document.createElement('select')
    element.className='voiceRow'
    element.dataset.id=id
    play.textContent='试听 '+id
    play.onclick=async()=>{
      try {await preview(sample)}
      catch {report('无法播放语音 #'+id)}
    }
    duration.textContent=sample.seconds.toFixed(1)+' s'
    select.setAttribute('aria-label','#'+id+' 语音档位')
    addChoices(select)
    select.onchange=()=>{
      request++
      const mark=survey.items.find(row=>row.id===id)
      mark.decision=select.value==='off'?'exclude':'keep'
      mark.tier=select.value==='off'?null:+select.value
      update(survey)
    }
    element.append(play,duration,select)
    list.append(element)
    rows.set(sample.name,{element,select})
  }
  $('voiceEditor').hidden=!embedded.length
  $('importVoices').disabled=$('exportVoices').disabled=!embedded.length
  $('importVoices').onclick=()=>$('voiceFile').click()
  $('voiceFile').onchange=async e=>{
    const file=e.target.files[0]
    if (!file) return
    e.target.value=''
    const id=++request
    try {
      const json=await file.text()
      if (id!==request) return
      update(JSON.parse(json.replace(/^\uFEFF/,'')))
      report('已应用语音分档')
    } catch (error) {
      if (id!==request) return
      const message=error instanceof SyntaxError?'请选择有效的筛选结果 JSON':error.message
      $('voiceStatus').textContent='未更改分档。'+message
    }
  }
  $('exportVoices').onclick=()=>{
    const link=document.createElement('a')
    link.download='语音筛选结果.json'
    link.href=URL.createObjectURL(new Blob([JSON.stringify(survey,null,2)],{type:'application/json'}))
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),1000)
  }
  $('resetVoices').onclick=()=>{
    request++
    filter.value='all'
    update()
    report('已恢复内置语音分档')
  }
  function load() {
    let stored
    try {stored=localStorage.getItem(key) ?? localStorage.getItem(previousKey)}
    catch {$('voiceSaveHint').textContent='当前浏览器无法保存。改动仅在本页生效，请导出分档留存。'}
    if (stored) {
      try {return update(JSON.parse(stored),false)}
      catch {report('无法读取已保存的分档，已使用内置设置')}
    }
    update(undefined,false)
  }
  return {load,markRecent}
}

// A bag per intensity avoids repetition even when the user switches levels
// during a gesture. Never replay the last take across refills.
export function makePlaylist(sounds, random=Math.random) {
  const groups=voiceTiers.map((_,tier)=>sounds.flatMap((s,i)=>(s.tier??i)===tier?[i]:[]))
  const bags=groups.map(()=>[])
  const previous=[]
  return pressure=>{
    const tier=Math.min(pressureTier(pressure),groups[3].length?3:2)
    const bag=bags[tier]
    if (!bag.length) {
      bag.push(...groups[tier])
      for (let i=bag.length-1;i>0;i--) {
        const j=Math.floor(random()*(i+1))
        ;[bag[i],bag[j]]=[bag[j],bag[i]]
      }
      if (bag.length>1 && bag.at(-1)===previous[tier]) {
        const last=bag.length-1
        ;[bag[0],bag[last]]=[bag[last],bag[0]]
      }
    }
    return previous[tier]=bag.pop()
  }
}
