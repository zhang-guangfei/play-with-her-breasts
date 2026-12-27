import test from 'node:test'
import assert from 'node:assert/strict'
import { Bone, Group, Vector3 } from 'three'
import { character } from './character.mjs'
import { createMotionRig, MOTION_PERIOD } from '../src/physics/motion.mjs'

const on = {enabledL: true, enabledR: true}
const world = bone => bone.getWorldPosition(new Vector3())
const pose = node => [...node.position.toArray(), ...node.quaternion.toArray(), ...node.scale.toArray()]
const snapshot = ({root, bones}) => [root, ...bones.values()].flatMap(pose)

function close(a, b, tolerance = 1e-9) {
  assert.ok(Math.abs(a - b) < tolerance, `${a} ≠ ${b}`)
}

function fixture() {
  const root = new Group(), bones = new Map()
  for (const side of ['L', 'R']) {
    const sign = side === 'L' ? 1 : -1
    function add(name, parent, x, y, z) {
      const bone = new Bone()
      bone.position.set(x, y, z)
      parent.add(bone)
      bones.set('cf_j_' + name + '_' + side, bone)
      return bone
    }
    const arm = add('arm00', root, sign * .13, 1.35, -.04)
    arm.rotateZ(-sign * 1.15)
    const elbow = add('forearm01', arm, sign * .22, 0, 0)
    const hand=add('hand', elbow, sign * .2, 0, 0)
    for(const digit of ['index','middle','ring','little','thumb']) {
      let parent=hand
      for(let i=1;i<=3;i++)parent=add(digit+'0'+i,parent,sign*.025,0,0)
    }
    const first = add('bust01', root, sign * .08, 1.26, .04)
    const second = add('bust02', first, 0, 0, .04)
    add('bust03', second, 0, 0, .03)
  }
  return {root, bones, rig: createMotionRig({root, bones})}
}

test('stop, jump and turn apply only the intended root signal and repeat without drift', () => {
  const model = fixture(), {root, rig} = model
  root.position.set(1, 2, 3)
  const rest = snapshot(model)
  for (const [mode, time, component, peak] of [
    ['stop', .5, () => root.position.x - 1, .07],
    ['jump', .32 + Math.sqrt(.1 / 9.81), () => root.position.y - 2, .05],
    ['turn', .55, () => root.rotation.y, Math.PI / 9],
    ['turn', 1.5, () => root.rotation.y, -Math.PI / 9],
  ]) {
    for (const cycle of [0, 1, 47, -1]) {
      assert.deepEqual(rig.sample(mode, time + cycle * MOTION_PERIOD), on)
      close(component(), peak)
      assert.deepEqual(snapshot(model).slice(10), rest.slice(10))
    }
    rig.sample(mode, time, .5)
    close(component(), peak / 2)
    rig.restore()
    assert.deepEqual(snapshot(model), rest)
  }
  rig.sample('jump', .58)
  assert.ok(root.position.y < 2)
  rig.sample('idle', 0)
  assert.deepEqual(snapshot(model), rest)
})

test('IK changes only the requested side, and unmount restores the latest host pose', () => {
  const model = fixture(), {rig, bones} = model
  const sidePose = side => [...bones].filter(([name]) => name.endsWith('_' + side)).flatMap(([, node]) => pose(node))
  const initialL = sidePose('L'), initialR = sidePose('R')
  const rest = snapshot(model)
  assert.deepEqual(rig.sample('left', .3), {enabledL: false, enabledR: true})
  const left = snapshot(model)
  assert.notDeepEqual(sidePose('L'), initialL)
  assert.deepEqual(sidePose('R'), initialR)
  for (let i = 0; i < 200; i++) rig.sample('left', .3)
  assert.deepEqual(snapshot(model), left)
  assert.deepEqual(rig.sample('both', 1.2), {enabledL: false, enabledR: false})
  for (const side of ['L', 'R']) {
    const at = name => world(bones.get('cf_j_' + name + '_' + side))
    close(at('arm00').distanceTo(at('forearm01')), .22)
    close(at('forearm01').distanceTo(at('hand')), .2)
    assert.ok(at('hand').distanceTo(at('bust03')) < .06)
    assert.ok(at('forearm01').y < at('hand').y)
  }
  rig.restore()
  assert.deepEqual(snapshot(model), rest)
  bones.get('cf_j_arm00_R').rotateZ(.11)
  const newPose = snapshot(model)
  rig.sample('both', 0)
  rig.dispose()
  rig.dispose()
  assert.deepEqual(snapshot(model), newPose)
  assert.throws(() => rig.sample('both', 0), /disposed/)
})

test('the actor curls both interphalangeal joints independently while retaining the finger fan', () => {
  const model=fixture(), {rig,bones}=model, before=snapshot(model)
  const angles=()=>['L','R'].flatMap(side=>['index','middle','ring','little','thumb'].map(name=>
    [1,2,3].map(i=>2*Math.acos(Math.abs(bones.get('cf_j_'+name+'0'+i+'_'+side).quaternion.w)))))
  rig.sample('both',0,.1)
  const light=angles()
  rig.sample('both',1.2,1)
  angles().forEach(([base,pip,dip],i)=>{
    assert.ok(pip>light[i][1]+.08 && dip>light[i][2]+.08)
    assert.ok(pip>base && dip>base)
  })
  rig.restore()
  assert.deepEqual(snapshot(model),before)
})

test('removing an IK layer does not own or undo a concurrent spring translation', () => {
  const {rig, bones} = fixture()
  const first = bones.get('cf_j_bust01_L')
  const original = first.quaternion.clone()
  rig.sample('both', .8)
  first.position.y -= .002
  const adjusted = first.position.clone()
  rig.restore()
  assert.ok(first.quaternion.equals(original))
  assert.ok(first.position.equals(adjusted))
})

test('manual IK uses world-space metres and leaves both chest chains free', () => {
  const {root, bones, rig} = fixture()
  root.scale.setScalar(1.4)
  root.rotation.set(.1, -.45, .2)
  root.position.set(-.73, .41, 1.1)
  const chest = () => [...bones].filter(([name]) => name.includes('bust')).flatMap(([, bone]) => pose(bone))
  const before = chest()
  const wrists = () => ['L', 'R'].map(side => world(bones.get('cf_j_hand_' + side)))
  assert.deepEqual(rig.sample('manual', 0), on)
  const base = wrists()
  const L = [.014, -.032, .011], R = [-.01, .013, .05]
  assert.deepEqual(rig.sample('manual', .3, .5, {L, R}), on)
  wrists().forEach((w, i) => close(w.sub(base[i]).distanceTo(new Vector3(...[L, R][i])), 0))
  assert.deepEqual(chest(), before)
  rig.sample('manual', 0, 1, {L: [4, 2, 0], R: [NaN, 0, 0]})
  close(wrists()[1].distanceTo(base[1]), 0)
  assert.ok(wrists()[0].distanceTo(world(bones.get('cf_j_arm00_L'))) < 1.4 * .42)
})

test('character mesh: deformed palms reach the shared skinned shirt in memory', async () => {
  const { root, bones, body, top } = await character()
  bones.get('cf_j_arm00_L').rotateZ(-65 * Math.PI / 180)
  bones.get('cf_j_arm00_R').rotateZ(65 * Math.PI / 180)
  const rig = createMotionRig({root, bones, body, top})
  assert.deepEqual(rig.sample('manual', 0), on)
  function points(mesh, filter) {
    const {skinIndex, skinWeight} = mesh.geometry.attributes
    const keep = mesh.skeleton.bones.map(bone => filter.test(bone.name))
    const samples = []
    for (let i = 0; i < skinIndex.count; i++) {
      for (let j = 0; j < 4; j++) {
        if (skinWeight.getComponent(i, j) > .3 && keep[skinIndex.getComponent(i, j)]) {
          samples.push(mesh.getVertexPosition(i, new Vector3()).applyMatrix4(mesh.matrixWorld))
          break
        }
      }
    }
    return samples
  }
  const shirt = points(top, /^cf_s_b(ust|nip)/)
  for (const side of ['L', 'R']) {
    const palm = points(body, new RegExp('^cf_s_hand_' + side + '$'))
    let gap = Infinity
    for (const p of palm) for (const v of shirt) gap = Math.min(gap, p.distanceTo(v))
    assert.ok(gap < .006, side + ' palm to garment gap: ' + gap)
  }
  rig.dispose()
})
