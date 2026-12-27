import test from 'node:test'
import assert from 'node:assert/strict'
import { clips, cue, seconds, comparisonPath } from '../src/interaction/score.mjs'
import { createSolver } from '../src/physics/solver.mjs'
import { rollCue } from '../src/interaction/sequence.mjs'

const fps = 30, hz = 90, sides = ['L', 'R']
const byId = new Map(clips.map(c => [c.id, c]))
const at = (id, t, side = 'L') => cue(byId.get(id), t * seconds, side)
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, a + ' ≠ ' + b)
const frames = (clip, side) => Array.from({ length: seconds * hz + 1 }, (_, i) => cue(clip, i / hz, side))
const spatial = ['x', 'y', 'z', 'u', 'v']

test('no. 31 alternates the loaded side and stays seated across loop boundaries', () => {
  const clip=clips[30]
  assert.equal(clip.title,'交错环揉')
  assert.equal(clip.tool,'hold')
  for (const side of sides) {
    for (let i=0;i<=seconds*hz*3;i++) {
      const time=i/hz, q=rollCue(time,side)
      if(time<=seconds-.45) assert.deepEqual(q,cue(clip,time,side))
      if(time<.5) continue
      assert.ok(q.hover===0 && q.p>.55 && q.grip>.29)
      const prev=rollCue(time-1/hz,side)
      assert.ok(Math.hypot(q.x-prev.x,q.y-prev.y,q.z-prev.z)<.002)
      assert.ok(Math.abs(q.bank-prev.bank)<.008)
      const next=rollCue(time+seconds/2,side)
      for(const k of ['x','y','z','p','grip','bank']) close(q[k],next[k])
    }
  }
  for (const [time,leading,following] of [[.5,'L','R'],[1.3,'R','L']]) {
    const a=rollCue(time,leading), b=rollCue(time,following)
    assert.ok(a.y>b.y+.025 && a.p>b.p+.25 && a.grip>b.grip+.25)
  }
})

test('36 numbered clips span 108 seconds with three physics steps per video frame', () => {
  assert.equal(clips.length, 36)
  assert.deepEqual(clips.slice(0,26).map(c=>c.id), [
    'sink','tap','steps','stroke','orbit','taps','press','lift','gather','sway',
    'alternate','roll','eight','shake','scoop','arc','diagonal','pulse','wrap',
    'clench','wave','pull','bring','unwind','under','cup',
  ])
  assert.deepEqual(clips.slice(26).map(c=>c.id), [
    'gatherPulse','gatherRoll','retrace','pinchRoll','palmRoll',
    'patAlternate','patBoth','spiral','twist','rock',
  ])
  assert.equal(byId.size, clips.length)
  assert.equal(new Set(clips.map(c => c.title)).size, clips.length)
  assert.equal(seconds, 3)
  assert.equal(clips.length * seconds * fps, 3240)
  for (const [index, clip] of clips.entries()) {
    assert.equal(clip.number, index + 1)
    assert.ok(clip.id && clip.title && clip.note)
    assert.ok(['single', 'multi', 'hold'].includes(clip.tool))
    assert.ok(['L', 'R', 'both'].includes(clip.side))
    const side = clip.side === 'R' ? 'R' : 'L', samples = frames(clip, side)
    for (let i = 0; i < seconds * fps; i++) {
      assert.deepEqual(cue(clip, i / fps, side), samples[3 * i], clip.id)
    }
    assert.deepEqual(cue(clip, -1, side), samples[0])
    assert.deepEqual(cue(clip, seconds + 1, side), samples.at(-1))
  }
})

test('only requested hands engage, with bounded motion and a complete release', () => {
  for (const clip of clips) for (const side of sides) {
    const name = clip.id + '/' + side, path = frames(clip, side)
    if (clip.side !== 'both' && side !== clip.side) {
      assert.ok(path.every(q => q === null), name)
      continue
    }
    assert.ok(path.some(q => q.p > .5 && q.hover < .001), name)
    for (const q of [path[0], path.at(-1)]) {
      for (const k of ['x', 'y', 'z', 'p', 'grip']) close(q[k], 0)
      assert.ok(q.hover > .05, name)
    }
    for (const [i, q] of path.entries()) {
      assert.ok(q.p >= 0 && q.p <= 1 && q.grip >= 0 && q.grip <= 1, name)
      assert.ok(q.hover >= 0 && q.hover <= .055, name)
      assert.ok(spatial.every(k => Math.abs(q[k]) < .05), name)
      if (q.u || q.v) assert.ok(!q.x && !q.y, name+' duplicate tangential input')
      if (!i) continue
      const prev = path[i - 1]
      const distance = Math.hypot(...spatial.map(k => q[k] - prev[k]), q.hover - prev.hover)
      assert.ok(distance < .004, name + ' discontinuity at step ' + i)
      assert.ok(Math.abs(q.p - prev.p) < .17 && Math.abs(q.grip - prev.grip) < .15, name)
    }
  }
})

test('no two clips reuse the same complete movement and grip trajectory', () => {
  const paths = clips.map(clip => {
    const side = clip.side === 'R' ? 'R' : 'L'
    return frames(clip, side).flatMap(q => [...spatial.map(k => q[k]), .02 * q.p, .02 * q.grip])
  })
  for (let i = 1; i < paths.length; i++) for (let j = 0; j < i; j++) {
    assert.ok(paths[i].some((v, k) => Math.abs(v - paths[j][k]) > .001), clips[i].id + ' vs ' + clips[j].id)
  }
})

test('three separate taps, three rising pressure plateaus and four alternating taps', () => {
  function peaks(id, side) {
    const path = frames(byId.get(id), side)
    return path.flatMap(({ p }, i) => p > .8 && path[i - 1].p <= .8 ? [{ i, side }] : [])
  }
  assert.equal(peaks('tap', 'R').length, 3)
  for (const t of [.33, .59]) assert.ok(at('tap', t, 'R').p < .12)
  const levels = [.25, .45, .68].map(t => at('steps', t).p)
  assert.ok(levels[1] > levels[0] + .25 && levels[2] > levels[1] + .25)
  const order = sides.flatMap(side => peaks('taps', side)).sort((a, b) => a.i - b.i)
  assert.deepEqual(order.map(p => p.side), ['L', 'R', 'L', 'R'])
})

test('paired cues distinguish mirroring, synchronized motion and alternating hands', () => {
  for (const t of [.24, .37, .53, .69]) {
    close(at('roll', t).x, -at('roll', t, 'R').x)
    close(at('roll', t).y, at('roll', t, 'R').y)
    close(at('sway', t).x, at('sway', t, 'R').x)
    close(at('diagonal', t).y, -at('diagonal', t, 'R').y)
  }
  assert.ok(at('gather', .55).x < 0 && at('gather', .55, 'R').x > 0)
  for (const [id, key] of [['alternate', 'y'], ['wave', 'grip']]) {
    assert.ok(at(id, .25)[key] > at(id, .25, 'R')[key])
    assert.ok(at(id, .49)[key] < at(id, .49, 'R')[key])
  }
})

test('left arc sweeps once from the outside lower edge to the inside upper edge', () => {
  const start = at('arc', .24), end = at('arc', .72)
  assert.ok(start.x > 0 && start.y < 0 && end.x < 0 && end.y > 0)
  const active = frames(byId.get('arc'), 'L').filter(q => q.p > .8)
  for (let i = 1; i < active.length; i++) {
    assert.ok(active[i].x / active[i].p <= active[i-1].x / active[i-1].p + 1e-10)
    assert.ok(active[i].y / active[i].p >= active[i-1].y / active[i-1].p - 1e-10)
  }
})

test('pull and lift acquire a grip first, while scoop lifts before gathering', () => {
  const pull = at('pull', .32, 'R'), lift = at('bring', .35)
  close(pull.x, 0)
  close(lift.y, 0)
  close(at('scoop', .4).x, 0)
  assert.ok(pull.grip > .9 && at('pull', .62, 'R').x < -.02)
  assert.ok(lift.grip > .9 && at('bring', .62).y > .02)
  assert.ok(at('scoop', .4).y > .02 && at('scoop', .68).x < -.01)
})

test('grasp and hold compare the same two pressure stages with different hand tools', () => {
  assert.equal(byId.get('wrap').tool,'multi')
  assert.equal(byId.get('clench').tool,'hold')
  for (const t of [.28, .42, .66]) {
    close(at('wrap', t).p,at('clench', t).p)
    close(at('wrap', t).grip,at('clench', t).grip)
  }
  assert.ok(at('wrap', .28).p>.3 && at('wrap', .28).grip===0)
  assert.ok(at('wrap', .66).p>.99 && at('wrap', .66).grip>.99)
})

test('lower lift settles before release and cupped hands support inward', () => {
  assert.ok(at('under', .55).y>.035 && at('under',.83).y===0)
  for (const side of sides) {
    const s=side==='L'?1:-1, cup=at('cup',.62,side)
    assert.ok(s*cup.x<-.012 && cup.y>.03 && cup.grip>.5)
  }
})

test('gathering stays inward, peaks within 16–22 mm and distinguishes steady, pulse and orbit', () => {
  for (const id of ['gather','gatherPulse','gatherRoll']) {
    const clip=byId.get(id), left=frames(clip,'L'), right=frames(clip,'R')
    assert.equal(clip.tool,'hold')
    const peak=Math.max(...right.map(q=>q.x))
    assert.ok(peak>=.016 && peak<=.022,id)
    for (const [i,q] of left.entries()) {
      close(q.x,-right[i].x)
      close(q.y,right[i].y)
      assert.ok(q.x<=0 && q.grip===0,id)
    }
  }
  close(at('gather',.46).x,at('gather',.66).x)
  const pulses=[.3,.445,.62].map(t=>-at('gatherPulse',t).x)
  assert.ok(pulses[0]>.014 && pulses[1]<.004 && pulses[2]>pulses[0]+.003)
  const arc=frames(byId.get('gatherRoll'),'L')
  assert.ok(arc.some(q=>q.y>.006) && arc.some(q=>q.y<-.006))
})

test('one tool-independent pointer path matches the single finger out-and-back cue', () => {
  const trace=frames(byId.get('retrace'),'L')
  for (const [i,{x,y,p}] of trace.entries()) {
    assert.deepEqual(comparisonPath(i/hz),{x,y,p})
    close(x,trace.at(-1-i).x)
    close(y,trace.at(-1-i).y)
  }
  assert.ok(trace[135].x<-.025 && trace[135].y>.014)
  close(trace[135].x,trace[130].x)
  close(trace[210].x,0)
})

test('pinch and palm rolls differ in contact tool, lateral reach and direction', () => {
  const pinch=byId.get('pinchRoll'), palm=byId.get('palmRoll')
  assert.equal(pinch.tool,'multi')
  assert.equal(palm.tool,'hold')
  for (const clip of [pinch,palm]) {
    const left=frames(clip,'L'), right=frames(clip,'R')
    assert.ok(left.some(q=>q.grip>.75 && q.p>.75))
    assert.ok(left.some(q=>q.y<-.01) && left.some(q=>q.y>.01))
    if (clip===pinch) {
      for (const [i,q] of left.entries()) close(q.x,-right[i].x)
    } else {
      assert.ok(left.some((q,i)=>Math.abs(q.x-right[i].x)>.008))
      assert.ok(left.some(q=>q.bank>.1) && left.some(q=>q.bank<-.1))
    }
    const width=Math.max(...left.map(q=>Math.abs(q.x)))
    assert.ok(clip===pinch?width<.015:width>.018 && width<.024)
  }
})

test('patting alternates or synchronizes two normal approaches, with unloaded gaps', () => {
  for (const id of ['patAlternate','patBoth']) {
    const hits=sides.map(side=>{
      const path=frames(byId.get(id),side)
      const peaks=path.flatMap((q,i)=>q.p>.55 && path[i-1].p<=.55?[i]:[])
      assert.equal(peaks.length,2)
      assert.ok(path.slice(peaks[0],peaks[1]).some(q=>q.hover>.02))
      for (const q of path) {
        if(q.hover>0) close(q.p,0)
        assert.ok(!q.grip && !q.x && !q.y && q.z<=0)
      }
      return peaks
    })
    const [l,r]=hits
    if(id==='patBoth') assert.deepEqual(l,r)
    else assert.ok(l[0]<r[0] && r[0]<l[1] && l[1]<r[1])
  }
})

test('spiral widens, twist closes before lifting and rocking changes the loaded hand', () => {
  const radius=t=>{const q=at('spiral',t,'R');return Math.hypot(q.x,q.y)/q.p}
  assert.ok(radius(.74)>4*radius(.25))
  assert.ok(at('twist',.29).grip>.95 && at('twist',.29).y===0)
  assert.ok(at('twist',.5).x<-.015 && at('twist',.71).y>.03)
  for(const t of [.36,.49,.62]) {
    const l=at('rock',t), r=at('rock',t,'R')
    close(l.x/l.p,-r.x/r.p)
    assert.ok(Math.abs(l.p-r.p)>.3)
  }
})

test('quick release excites a rebound in the solver and leaves time for decay', () => {
  // Remove gravity and keep all anchors still to isolate the score's input.
  const anchors = Array.from({ length: 4 }, () => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: 1 }))
  const solver = createSolver({ gravity: 0 }), z = []
  for (let i = 1; i <= seconds * hz; i++) {
    for (const side of sides) {
      const q = cue(byId.get('unwind'), i / hz, side)
      solver.impulse(side, [q.x * 5.1, q.y * 5.1, q.z * 5.1])
    }
    const result = solver.step(1 / hz, anchors)
    z.push(result[0].offset[2])
    close(result[2].offset[2], result[0].offset[2])
  }
  const release = Math.ceil(.72 * hz * seconds)
  assert.ok(at('unwind', .67).grip > .95 && at('unwind', .72).grip === 0)
  assert.ok(Math.min(...z.slice(0, release)) < -.003)
  assert.ok(Math.max(...z.slice(release)) > .001)
  assert.ok(z.slice(-9).every(value => Math.abs(value) < .0001))
})
