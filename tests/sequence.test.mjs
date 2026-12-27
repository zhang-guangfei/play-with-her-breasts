import test from 'node:test'
import assert from 'node:assert/strict'
import { clips, cue, seconds } from '../src/interaction/score.mjs'
import { createSequence, rollCue } from '../src/interaction/sequence.mjs'

const hz = 90, duration = seconds * hz

function player(id) {
  const select = { value: id, add() {} }
  const button = () => ({ setAttribute(name, value) { this[name] = value } })
  const elements = { b: {}, span: {}, i: { style: {} } }
  const caption = { dataset: {}, querySelector: key => elements[key] }
  const playAll = button(), events = []
  const original = globalThis.Option
  globalThis.Option = class { dataset = {} }
  try {
    const sequence = createSequence({
      select, button: button(), playAll, caption,
      begin(clip) { events.push(clip.id) },
      end() { events.push('end'); sequence.stop() },
    })
    function advance(steps) {
      for (let i = 0; i < steps; i++) sequence.advance(hz)
    }
    return { sequence, advance, events, caption, playAll }
  } finally {
    if (original === undefined) delete globalThis.Option
    else globalThis.Option = original
  }
}

for (const id of ['lift', 'gather']) {
  test(id + ' repeats on the exact fixed-step boundary until stopped', () => {
    const { sequence, advance, events } = player(id)
    const clip = clips.find(c => c.id === id)
    sequence.start(false, true)
    for (let cycle = 1; cycle <= 3; cycle++) {
      assert.equal(sequence.loop, id)
      assert.equal(sequence.continuous, false)
      assert.deepEqual(sequence.sample('L'), cue(clip, 0, 'L'))
      advance(duration / 2)
      assert.deepEqual(sequence.sample('R'), cue(clip, seconds / 2, 'R'))
      advance(duration / 2 - 1)
      assert.equal(events.length, cycle)
      advance(1)
      assert.deepEqual(events, Array(cycle + 1).fill(id))
    }
    sequence.stop()
    advance(duration)
    assert.equal(sequence.loop, null)
    assert.equal(sequence.running, false)
    assert.equal(events.length, 4)
  })
}

test('repeating palm rolls retain their original contact anchors until stopped',()=>{
  const { sequence, advance, events } = player('palmRoll')
  sequence.start(false,true)
  for(let i=1;i<=duration*3;i++) {
    advance(1)
    assert.equal(sequence.loop,'palmRoll')
    assert.deepEqual(sequence.sample('R'),rollCue(i/hz,'R'))
  }
  assert.deepEqual(events,['palmRoll'])
  sequence.stop()
  assert.equal(sequence.sample('R'),null)
})

test('skipping from a shortcut clears repeat and plays the next clip once', () => {
  const { sequence, advance, events } = player('lift')
  sequence.start(false, true)
  advance(41)
  sequence.skip(1, hz, () => true)
  assert.equal(sequence.loop, null)
  advance(duration * 2)
  assert.deepEqual(events, ['lift', 'gather', 'end'])
})

test('a normal single selection still ends after one clip', () => {
  const { sequence, advance, events } = player('palmRoll')
  sequence.start()
  advance(duration - 1)
  assert.equal(sequence.running, true)
  advance(1)
  assert.equal(sequence.running, false)
  advance(duration)
  assert.deepEqual(events, ['palmRoll', 'end'])
})

test('changing the visible surface rebinds targets at the current frame', () => {
  for (const all of [false, true]) {
    const { sequence, advance } = player('lift')
    sequence.start(all, !all)
    advance(duration + 95)
    const pose = sequence.sample('L')
    sequence.rebind()
    assert.deepEqual(sequence.sample('L'), pose)
    assert.equal(sequence.continuous, all)
    assert.equal(sequence.loop, all ? null : 'lift')
    advance(duration - 95)
    assert.equal(sequence.action, all ? clips[2].id : 'lift')
  }
})

test('play all starts at 01 and ends exactly once after 36 without wrapping', () => {
  const { sequence, advance, events, playAll, caption } = player('palmRoll')
  sequence.start(true)
  assert.equal(sequence.continuous, true)
  assert.equal(sequence.loop, null)
  advance(36 * duration - 1)
  assert.deepEqual(events, clips.map(clip => clip.id))
  assert.equal(sequence.action, clips[35].id)
  assert.equal(playAll['aria-pressed'], 'true')
  advance(1)
  assert.equal(sequence.running, false)
  assert.equal(sequence.continuous, false)
  assert.equal(playAll['aria-pressed'], 'false')
  assert.equal(caption.hidden, true)
  advance(duration * 2)
  assert.deepEqual(events, [...clips.map(clip => clip.id), 'end'])
})
