const $ = id => document.getElementById(id)
const colors = ['#0071e3','#d56620']
const sides = ['L','R']
export function save(name, contents) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([contents], {type:'application/octet-stream'}))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1500)
}

function surface(id) {
  const canvas = $(id), w = canvas.clientWidth, h = canvas.clientHeight
  const ratio = Math.min(devicePixelRatio, 2), ctx = canvas.getContext('2d')
  if (canvas.width !== Math.round(w*ratio) || canvas.height !== Math.round(h*ratio)) {
    canvas.width = Math.round(w*ratio)
    canvas.height = Math.round(h*ratio)
    ctx.setTransform(ratio,0,0,ratio,0,0)
  }
  ctx.clearRect(0,0,w,h)
  return {ctx,w,h}
}

const delta = p => p.position.map((v,i) => v-p.base[i])
export function createScope(project) {
  const history = []
  $('csv').onclick = () => {
    const rows = ['t_s,joint,dx_mm,dy_mm,dz_mm,raw_vx_mm_s,raw_vy_mm_s,raw_vz_mm_s']
    for (const {time,points} of history) for (const p of points) {
      rows.push([time.toFixed(6), p.name, ...[...delta(p),...p.velocity].map(v => (1000*v).toFixed(5))].join(','))
    }
    save('chest-motion.csv', rows.join('\r\n'))
  }

  function graph(time, points) {
    const axis = $('axis').value, speed = axis === 'v'
    const read = p => p ? 1000*(speed ? Math.hypot(...p.velocity) : delta(p)[+axis]) : 0
    const {ctx,w,h} = surface('curve')
    const peak = Math.max(0,...history.flatMap(s => [1,3].map(i => Math.abs(read(s.points[i])))))
    const range = [5,10,20,40,80,160,320,640,1280,2560,5120,10240].find(n => n >= peak) ?? 20480
    $('scale').textContent = (speed?'0 – ':'±') + range
    $('unit').textContent = speed ? 'mm/s' : 'mm'
    ctx.lineWidth = 1
    for (let i=1;i<8;i++) {
      ctx.strokeStyle = '#e3e8ef'
      ctx.beginPath()
      ctx.moveTo(w*i/8,0); ctx.lineTo(w*i/8,h)
      ctx.stroke()
    }
    for (let i=1;i<4;i++) {
      ctx.strokeStyle = !speed && i===2 ? '#bdc7d6' : '#e3e8ef'
      ctx.beginPath()
      ctx.moveTo(0,h*i/4); ctx.lineTo(w,h*i/4)
      ctx.stroke()
    }
    sides.forEach((side,k) => {
      const i = 1+2*k
      $('read'+side).textContent = points[i] ? read(points[i]).toFixed(2) : '—'
      ctx.strokeStyle = colors[k]; ctx.lineWidth = 1.65
      ctx.setLineDash(k ? [4,3] : [])
      ctx.beginPath()
      for (const s of history) {
        const value=read(s.points[i])/range
        ctx.lineTo(w*(1-(time-s.time)/4), h*(speed ? .94-.88*value : .5-.45*value))
      }
      ctx.stroke()
      ctx.setLineDash([])
    })
  }

  function draw(time, points, track) {
    graph(time, points)
    const {ctx} = surface('overlay')
    if (!track) return
    ctx.lineWidth = 2
    ctx.font = 'bold 12px Consolas, monospace'
    points.forEach((p,i) => {
      const side = i >> 1, sign = side ? -1 : 1
      ctx.strokeStyle = ctx.fillStyle = colors[side]
      ctx.beginPath()
      for (const s of history) if (s.time > time-.52) ctx.lineTo(...project(s.points[i].position))
      ctx.stroke()
      const [x,y] = project(p.position)
      const [bx,by] = project(p.base)
      ctx.strokeStyle = '#182635'
      ctx.strokeRect(bx-4,by-4,8,8)
      ctx.strokeStyle = '#fff'
      ctx.strokeRect(bx-3,by-3,6,6)
      ctx.beginPath(); ctx.arc(x,y,4.5,0,Math.PI*2)
      ctx.fill(); ctx.strokeStyle='#1c2533'; ctx.stroke()
      const u = x+sign*36, v = y+(i%2 ? 28 : -28)
      ctx.strokeStyle=colors[side]; ctx.beginPath(); ctx.moveTo(x,y); ctx.lineTo(u,v); ctx.stroke()
      ctx.fillStyle = '#fffffff2'; ctx.fillRect(u-18,v-10,36,20)
      ctx.fillStyle = colors[side]; ctx.fillText(sides[side]+'0'+(1+i%2),u-11,v+4)
    })
  }
  return {
    draw,
    record(time, points) {
      if (points.length) history.push({time, points})
      while (history.length && history[0].time < time-4) history.shift()
    },
    clear() {history.length=0},
  }
}
