import test from 'node:test'
import assert from 'node:assert/strict'
import { Bone } from 'three'
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'three/addons/libs/fflate.module.js'
import { makePlaylist, reviewVoices, voiceSurvey } from '../src/reactions/voice-library.mjs'
import { createReactions } from '../src/reactions/reactions.mjs'

test('retired take 076 is absent from the archive and cannot return through a saved review', async () => {
  const {sounds}=JSON.parse(await readFile(new URL('../src/assets/reactions.json',import.meta.url),'utf8'))
  const files=unzipSync(await readFile(new URL('../src/assets/voices.zip',import.meta.url)))
  assert.deepEqual(Object.keys(files).sort(),sounds.map(s=>s.name+'.mp3').sort())
  assert.ok(!sounds.some(s=>s.name.endsWith('_076')))
  const saved=voiceSurvey(sounds)
  const first=saved.items.find(row=>row.decision==='keep')
  first.tier=2
  Object.assign(saved.items[76],{decision:'keep',tier:0})
  const updated=reviewVoices(sounds,saved)
  assert.deepEqual(updated.unavailable,[])
  assert.equal(updated.sounds.find(s=>s.name===first.name).tier,2)
  assert.equal(voiceSurvey(sounds,saved).items[76].decision,'exclude')
})

test('voice levels switch at 40%, 78% and full pressure', () => {
  const sounds = [0, 1, 2, 3].map(tier => ({ tier }))
  const next = makePlaylist(sounds)
  assert.deepEqual([0, .399999, .4, .779999, .78, .99, .999999, 1, 1.01].map(next),
    [0, 0, 1, 1, 2, 2, 2, 3, 3])
  assert.equal(makePlaylist(sounds.slice(0, 3))(1), 2)
  assert.equal(makePlaylist([{ tier: 3 }])(.99), undefined)
  assert.equal(makePlaylist([])(1), undefined)
})

test('switching pressure preserves each shuffled group across refills', () => {
  const sounds = [2, 2, 3, 3, 3].map(tier => ({ tier }))
  const next = makePlaylist(sounds, () => .5)
  const heavy = [], full = []
  for (let i = 0; i < 30; i++) {
    heavy.push(next(.99))
    full.push(next(1))
  }
  for (const [tier, count, ids] of [[2, 2, heavy], [3, 3, full]]) {
    assert.ok(ids.every(i => sounds[i].tier === tier))
    for (let i = 0; i < ids.length; i += count)
      assert.equal(new Set(ids.slice(i, i + count)).size, count)
    assert.ok(ids.slice(1).every((id, i) => id !== ids[i]))
  }
})

// Silent synthetic takes exercise the real reaction state machine in Node.
function fixture() {
  const neck = new Bone(), head = new Bone()
  neck.add(head)
  const bones = new Map([['cf_j_neck', neck], ['cf_j_head', head]])
  const sounds = [0, 1, 2, 3].map(tier => ({
    tier, name: 'sample-' + tier, seconds: 1, envelope: [0], faces: [[0]],
  }))
  const reactions = createReactions({ bones }, { sounds }, { stopVoice() {} })
  function trigger(action, pressure, take = 'auto') {
    reactions.reset()
    reactions.advance(1 / 90, { action, pressure, contact: .32 }, { reaction: true, take }, false, 1)
    return reactions.active
  }
  return { reactions, sounds, trigger }
}

test('chest interaction follows pressure, other surfaces keep the light group', () => {
  const { trigger } = fixture()
  assert.equal(trigger('', .25), 'sample-0')
  assert.equal(trigger('circle', .65), 'sample-1')
  assert.equal(trigger('gather', .9999), 'sample-2')
  assert.equal(trigger('palmRoll', 1), 'sample-3')
  assert.equal(trigger('touch', 1), 'sample-0')
  assert.equal(trigger('touch', .1, '3'), 'sample-3')
})

test('an empty light group stays silent even at full pressure on other surfaces', () => {
  const { reactions, sounds, trigger } = fixture()
  reactions.replace([sounds[3]])
  assert.equal(trigger('touch', 1), '')
  assert.equal(trigger('', .25), '')
  assert.equal(trigger('circle', 1), 'sample-3')
  assert.equal(trigger('touch', 1, '0'), 'sample-3')
})
