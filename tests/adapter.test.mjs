import test from 'node:test'
import assert from 'node:assert/strict'
import { Bone, Group, Vector3 } from 'three'
import { createChestPhysics, JOINTS, assemblyRig, cardOptions } from '../src/physics/index.mjs'

const dt = 1 / 90
const zero = [0, 0, 0]
const world = node => node.getWorldPosition(new Vector3()).toArray()
function close(a, b, tolerance = 1e-10) {
  assert.equal(a.length, b.length)
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < tolerance, v + ' ≠ ' + b[i]))
}

// Representative 0000 hierarchy with unweighted pivots between the joints
// and an untouched arm. No model, renderer or DOM is required.
function makeRig() {
  const root = new Group(), bones = new Map()
  function joint(parent, name, ...xyz) {
    const bone = new Bone()
    bone.name = name
    bone.position.set(...xyz)
    parent.add(bone)
    bones.set(name, bone)
    return bone
  }
  const hips = joint(root, 'cf_j_hips', 0, 1, 0)
  const spine = joint(hips, 'cf_j_spine03', 0, 0.24, -0.02)
  joint(spine, 'cf_j_arm00_L', 0.13, 0.1, 0)
  for (const side of ['L', 'R']) {
    const sign = side === 'L' ? 1 : -1
    let parent = spine
    for (const index of ['01', '02', '03']) {
      const suffix = 'bust' + index + '_' + side
      const pivot = joint(parent, 'cf_t_' + suffix, sign * 0.015, 0.001, 0.024)
      pivot.rotation.y = sign * 0.22
      parent = joint(pivot, 'cf_j_' + suffix, sign * 0.005, 0, 0.01)
    }
  }
  root.updateMatrixWorld(true)
  return { root, bones, hips, spine }
}

function snapshot({ bones }) {
  return Object.fromEntries([...bones].map(([name, n]) =>
    [name, [...n.position, ...n.quaternion, ...n.scale]]))
}

test('only four local translations change, and reattaching never accumulates a pose', () => {
  const rig = makeRig(), model = createChestPhysics()
  const original = snapshot(rig)
  assert.deepEqual(JOINTS, ['cf_j_bust01_L', 'cf_j_bust02_L', 'cf_j_bust01_R', 'cf_j_bust02_R'])
  for (let cycle = 0; cycle < 10; cycle++) {
    assert.equal(model.attach(rig), model)
    assert.equal(model.reference, 'cf_j_hips')
    model.impulse('both', [0.08, 0.1, -0.04])
    for (let i = 0; i < 35; i++) model.update(dt)
    for (const [name, after] of Object.entries(snapshot(rig))) {
      if (JOINTS.includes(name)) {
        assert.notDeepEqual(after.slice(0, 3), original[name].slice(0, 3))
        assert.deepEqual(after.slice(3), original[name].slice(3))
      } else assert.deepEqual(after, original[name])
    }
    model.detach()
    assert.equal(model.attached, false)
    assert.deepEqual(snapshot(rig), original)
    assert.deepEqual(model.update(dt), { steps: 0, points: [] })
  }
  model.attach(rig).update(dt)
  model.dispose()
  model.dispose()
  assert.deepEqual(snapshot(rig), original)
  assert.throws(() => model.attach(rig), /disposed/)
  createChestPhysics().attach(rig).dispose()
})

test('host edits survive the next update, explicit restore and immediate detach', () => {
  const rig = makeRig(), model = createChestPhysics().attach(rig)
  const node = rig.bones.get(JOINTS[0])
  model.update(dt)
  node.position.set(0.03, -0.04, 0.021)
  node.rotation.x = 0.24
  const expected = node.position.clone(), base = world(node)
  close(model.update(dt).points[0].base, base)
  model.restore()
  assert.ok(node.position.equals(expected))
  model.update(dt)
  node.position.set(0, 0.02, 0)
  model.detach()
  assert.deepEqual(node.position.toArray(), [0, 0.02, 0])
  assert.equal(node.rotation.x, 0.24)
})

test('invalid, duplicated or foreign joints cannot reserve a partial rig', () => {
  const rig = makeRig(), foreign = makeRig(), model = createChestPhysics()
  for (const candidate of [undefined, foreign.bones.get(JOINTS[3]), rig.bones.get(JOINTS[1]), rig.spine]) {
    const bones = new Map(rig.bones)
    bones.set(JOINTS[3], candidate)
    assert.throws(() => model.attach({ root: rig.root, bones }), /cf_j_bust02_R/)
    assert.equal(model.attached, false)
  }
  model.attach(rig)
  assert.throws(() => model.attach(foreign), /Detach/)
  assert.throws(() => createChestPhysics().attach(rig), /already attached/)
  const other = createChestPhysics({ gravity: 0 }).attach(foreign)
  model.impulse('both', [0, 0.15, 0])
  assert.ok(model.update(dt).points[0].offset[1] > 0)
  assert.deepEqual(other.update(dt).points[0].offset, zero)
  other.dispose()
  model.dispose()
})

test('disabling a side restores it immediately and clears only its history', () => {
  const rig = makeRig(), model = createChestPhysics({ gravity: 0 }).attach(rig)
  const before = snapshot(rig)
  model.impulse('both', [0, 0.4, 0])
  model.update(dt)
  const moving = snapshot(rig)
  model.configure({ enabledL: false })
  const current = snapshot(rig)
  for (const [i, name] of JOINTS.entries()) {
    assert.notDeepEqual(before[name], moving[name])
    assert.deepEqual(current[name], i < 2 ? before[name] : moving[name])
  }
  model.configure({ enabledL: true })
  const { points } = model.update(dt)
  assert.deepEqual(points.slice(0, 2).map(p => p.velocity), [zero, zero])
  assert.ok(points.slice(2).every(p => p.offset[1] > 0))
  model.configure({ limit: 0 })
  assert.deepEqual(snapshot(rig), before)
  model.dispose()
})

test('world gravity passes through scaled, rotated ancestors and intermediate pivots once', () => {
  const rig = makeRig(), scene = new Group()
  scene.position.set(-1, 2, 0.1)
  scene.rotation.set(0.14, -0.42, 0.72)
  scene.scale.setScalar(1.5)
  scene.add(rig.root)
  rig.root.scale.setScalar(2)
  rig.root.rotation.x = 0.45
  const model = createChestPhysics().attach(rig)
  const control = createChestPhysics().attach(makeRig())
  const initial = JOINTS.map(name => world(rig.bones.get(name)))
  const { points } = model.update(dt)
  const unit = control.update(dt)
  for (const [i, p] of points.entries()) {
    close(p.base, initial[i])
    close(p.offset, [0, unit.points[i].offset[1] * 3, 0])
    const expected = [...initial[i]]
    expected[1] += p.offset[1] + (i % 2 ? points[i - 1].offset[1] : 0)
    close(p.position, expected)
    close(world(rig.bones.get(p.name)), expected)
  }
  model.detach()
  JOINTS.forEach((name, i) => close(world(rig.bones.get(name)), initial[i]))
  control.dispose()
})

test('missing hips fall back to anchors and returned diagnostics are snapshots', () => {
  const rig = makeRig()
  rig.bones.delete('cf_j_hips')
  const model = createChestPhysics({ gravity: 0 }).attach(rig)
  assert.equal(model.reference, 'anchors')
  const { points } = model.update(dt)
  for (const field of ['base', 'position', 'offset', 'velocity']) points[0][field][1] += 0.02
  close(model.update(3 * dt).points[0].offset, zero)
  rig.spine.position.x += 0.01
  assert.ok(model.update(dt).points[0].offset[0] < 0)
  model.dispose()
})

test('invalid time gaps discard impulses, accumulated fractions and poses', () => {
  for (const hz of [NaN, 0, 29, 241]) assert.throws(() => createChestPhysics({ hz }), RangeError)
  const rig = makeRig(), model = createChestPhysics().attach(rig)
  const original = snapshot(rig)
  for (const gap of [-dt, NaN, Infinity, 0.251]) {
    model.impulse('both', [0, 0.09, 0])
    assert.equal(model.update(dt * 1.75).steps, 1)
    const { steps, points } = model.update(gap)
    assert.equal(steps, 0)
    assert.ok(points.every(p => Math.hypot(...p.velocity, ...p.offset) === 0))
    assert.deepEqual(snapshot(rig), original)
    assert.equal(model.update(dt / 2).steps, 0)
    model.reset()
  }
  model.dispose()
})

test('piecewise linear host motion produces the same 90 Hz samples at multiple render rates', () => {
  function simulate(fps) {
    const rig = makeRig(), model = createChestPhysics().attach(rig)
    let count = 0, frame
    model.update(0)
    for (let i = 1; i <= fps; i++) {
      const t = i / fps
      rig.hips.position.x = 0.2 * Math.min(t, 1 - t)
      frame = model.update(1 / fps)
      count += frame.steps
    }
    assert.equal(count, 90)
    assert.ok(frame.points.some(p => Math.abs(p.offset[0]) > 1e-6))
    model.dispose()
    return frame.points.flatMap(p => [...p.offset, ...p.velocity, ...p.position])
  }
  const baseline = simulate(90)
  for (const fps of [30, 60, 120, 144]) close(simulate(fps), baseline)
})

test('character card mapping, pose revisions, repeated absolute times and seeking', () => {
  const rig = makeRig(), assembly = {poseRevision: 4, units: new Map([
    ['base', {node: rig.root, names: rig.bones}],
  ])}
  const input = {'body-1': .4, 'body-2': .6, 'body-3': 0, body3: .85}
  const options = cardOptions(input)
  assert.deepEqual(options, {softness: .4, softness2: .6, weight: 0, size: .85})
  assert.throws(() => assemblyRig({}))
  const layer = createChestPhysics(options).attach(assemblyRig(assembly))
  assert.equal(layer.updateAt(2).steps, 0)
  layer.impulse('L', [0, .5, 0])
  const two = layer.updateAt(2 + 2*dt)
  assert.equal(two.steps, 2)
  assert.ok(assembly.poseRevision > 4)
  const paused = layer.updateAt(2 + 2*dt)
  assert.equal(paused.steps, 0)
  assert.deepEqual(paused.points, two.points)
  for (const seconds of [1, 4]) {
    const sample = layer.updateAt(seconds)
    assert.equal(sample.steps, 0)
    assert.ok(sample.points.every(p => p.offset.every(v => !v)))
  }
  assert.throws(() => layer.updateAt(NaN))
  layer.dispose()
})

test('teleports are detected before interpolation can hide them at 30 fps', () => {
  for (const move of [hip => hip.position.x += .21, hip => hip.rotateY(.8)]) {
    const rig = makeRig(), layer = createChestPhysics().attach(rig)
    layer.update(1/30)
    move(rig.hips)
    const next = layer.update(1/30)
    assert.equal(next.steps, 0)
    assert.ok(next.points.every(p => !Math.hypot(...p.offset, ...p.velocity)))
    layer.dispose()
  }
})
