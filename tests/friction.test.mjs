import test from 'node:test'
import assert from 'node:assert/strict'
import { createFriction, FRICTION_PROFILES } from '../src/physics/index.mjs'

const dt = 1 / 90
const light = { pressure: .2, depth: .002 }
const firm = { pressure: 1, depth: .010 }
const length = frame => Math.hypot(frame.stickX, frame.stickY)
const close = (a, b, eps = 1e-10) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`)

function move(patch, x, y, settings = firm, seconds = dt) {
  const result = patch.step(seconds, { x, y, ...settings })
  close(result.stickX + result.slipX, x)
  close(result.stickY + result.slipY, y)
  return result
}

test('static friction follows motion in two dimensions and keeps independent anchors', () => {
  const l = createFriction(), r = createFriction()
  move(l, 0, 0)
  move(r, .08, -.03)
  const left = move(l, .018, -.024)
  close(length(left), .03)
  close(left.stickX, .018)
  close(left.stickY, -.024)
  assert.equal(left.sliding, false)
  assert.equal(left.distance, 0)
  const right = move(r, .08, -.025)
  close(length(right), .005)
  close(right.stickX, 0)
  close(right.stickY, .005)
  close(length(move(l, 0, 0)), 0)
})

test('small breakaway, continuous reversal, and no creep while stopped', () => {
  const patch = createFriction()
  move(patch, 0, 0, light)
  assert.equal(move(patch, .002, 0, light).sliding, false)
  const onset = move(patch, .002001, 0, light)
  assert.ok(onset.sliding && onset.distance <= .00000151)
  let f
  for (let i = 1; i <= 100; i++) f = move(patch, .002 + i * .00025, 0, light)
  close(f.stickX, .002 * .78)
  close(f.slipX, f.distance)
  const reverse = move(patch, .0269, 0, light)
  close(reverse.stickX, f.stickX - .0001)
  close(reverse.distance, f.distance)
  assert.equal(reverse.sliding, false)
  const back = move(patch, 0, 0, light)
  assert.ok(back.sliding && back.stickX < 0 && back.distance > f.distance)
  for (let i = 0; i < 30; i++) {
    const stopped = move(patch, 0, 0, light)
    close(stopped.stickX, back.stickX)
    close(stopped.distance, back.distance)
    assert.equal(stopped.sliding, false)
  }
})

test('pressing harder never snaps the tissue to earlier sliding positions', () => {
  const patch = createFriction()
  move(patch, 0, 0, light)
  const previous = move(patch, .03, .012, light)
  assert.ok(previous.sliding && previous.distance > .028)
  const held = move(patch, .03, .012)
  close(held.stickX, previous.stickX)
  close(held.stickY, previous.stickY)
  close(held.distance, previous.distance)
  assert.equal(held.sliding, false)
  const carried = move(patch, .0302, .0123)
  close(carried.stickX, previous.stickX + .0002)
  close(carried.stickY, previous.stickY + .0003)
  close(carried.distance, previous.distance)
})

test('contact loss excludes air travel, touchdown reanchors, release clears history', () => {
  const patch = createFriction()
  move(patch, 0, 0, light)
  const before = move(patch, .022, 0, light)
  for (const f of [
    move(patch, .025, 0, { pressure: 1, depth: 0 }),
    move(patch, -.05, .03, { pressure: 0, depth: .01 }),
    move(patch, -.015, .035),
  ]) {
    close(f.distance, before.distance)
    close(length(f), 0)
    assert.equal(f.sliding, false)
  }
  close(length(move(patch, -.012, .039)), .005)
  patch.reset()
  const fresh = move(patch, .09, -.12)
  close(length(fresh), 0)
  close(fresh.distance, 0)
})

test('Coulomb limit is radial, respects both load inputs and supports zero friction', () => {
  const patch = createFriction()
  for (const coefficient of [0, .5, 1, 2, 4]) {
    patch.reset()
    const input = { pressure: .8, depth: .005, coefficient }
    move(patch, 0, 0, input)
    const f = move(patch, .06, .08, input)
    const cap = .05 * .8 * .5 * Math.min(2, coefficient)
    assert.ok(length(f) <= cap + 1e-12 && length(f) >= .78 * cap - 1e-12)
    close(f.stickX * 4, f.stickY * 3)
    close(length(f) + f.distance, .1)
    assert.ok(f.sliding)
  }
})

function circle(hz, pressure) {
  const patch = createFriction(), radius = .022
  const settings = { pressure, depth: pressure * .010 }
  let previous = 0, initial, frame
  for (let i = 0; i <= hz * 3; i++) {
    const a = i / hz * Math.PI * 2
    frame = move(patch, radius * (Math.cos(a) - 1), radius * Math.sin(a), settings, 1 / hz)
    assert.ok(frame.distance >= previous)
    assert.ok(length(frame) <= .05 * pressure ** 2 + 1e-12)
    if (i === hz * 2) initial = frame.distance
    previous = frame.distance
  }
  return frame.distance - initial
}

test('each gesture trades slip for deformation with an independently calibrated threshold', () => {
  const travel = []
  for (const [name,profile] of Object.entries(FRICTION_PROFILES)) {
    const patch=createFriction(profile)
    const stroke=(pressure, coefficient)=>{
      patch.reset()
      const settings={pressure, depth:profile.fullDepth*pressure, coefficient}
      move(patch,0,0,settings)
      let sample
      for(let i=1;i<=80;i++)sample=move(patch,.04*i/80,0,settings)
      return sample
    }
    const light=stroke(.2), medium=stroke(.55), heavy=stroke(1)
    assert.ok(light.distance>.035 && light.distance>medium.distance && medium.distance>0,name)
    close(length(heavy),.04)
    close(heavy.distance,0)
    close(stroke(1,0).distance,.04)
    travel.push(length(medium))
  }
  assert.ok(travel[0]<travel[1] && travel[1]<travel[2])
  assert.throws(()=>createFriction({fullDepth:0}),RangeError)
  assert.throws(()=>createFriction({kineticRatio:1.1}),RangeError)
})

test('22 mm circles distinguish light, medium, and firm loads across update rates', t => {
  const reference = [.2, .65, 1].map(p => circle(90, p))
  assert.ok(reference[0] > .136 && reference[0] < .139)
  assert.ok(reference[1] > .085 && reference[1] < .095)
  close(reference[2], 0)
  for (const hz of [30, 60, 120, 240]) {
    for (const [i, p] of [.2, .65, 1].entries()) close(circle(hz, p), reference[i], .001)
  }
  t.diagnostic(`90 Hz, sliding mm per turn: ${reference.map(x => (x * 1000).toFixed(2)).join(', ')}`)
})

test('paused previews and invalid samples do not advance the spring', () => {
  const patch = createFriction()
  move(patch, 0, 0, firm, 0)
  const before = move(patch, .005, .001)
  const preview = move(patch, .03, .03, firm, 0)
  close(length(preview), length(before))
  assert.throws(() => patch.step(-1, firm))
  assert.throws(() => patch.step(dt, { ...firm, x: NaN }))
  assert.throws(() => patch.step(dt, { ...firm, coefficient: Infinity }))
  assert.deepEqual(move(patch, .005, .001), before)
})
