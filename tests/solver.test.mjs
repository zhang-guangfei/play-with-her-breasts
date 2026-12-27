import test from 'node:test'
import assert from 'node:assert/strict'
import { createSolver, DEFAULTS } from '../src/physics/solver.mjs'

const dt = 1 / 90
const rest = { offset: [0, 0, 0], velocity: [0, 0, 0] }
const turnZ = angle => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)]
function poses(x = 0, rotation = turnZ(0), scale = 1) {
  return Array.from({ length: 4 }, () => ({ position: [x, 0, 0], rotation, scale }))
}
function close(actual, expected, tolerance = 1e-11) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≠ ${expected}`)
}
function run(solver, count, inputs = poses()) {
  let frame
  for (let i = 0; i < count; i++) frame = solver.step(dt, inputs)
  return frame
}

test('card calibration controls separate stages and uses the 90 Hz power law', () => {
  for (const hz of [60, 90, 120]) {
    const solver = createSolver({ softness: 0, softness2: 0.75, weight: 0, size: 0.25 })
    solver.impulse('both', [0, 0.5, 0])
    const result = solver.step(1 / hz, poses())
    const blend = 0.001 + 0.999 * 0.25
    const v01 = 0.5 * (0.92 * 0.9) ** (90 / hz)
    const v02 = 0.5 * (0.96 * 0.96) ** (90 / hz)
    for (const [i, speed] of [v01, v02, v01, v02].entries()) {
      close(result[i].velocity[1], speed)
      close(result[i].offset[1], speed * blend / hz)
    }
  }
})

test('resting sag converges inside the bounds and tracks weight and model scale', () => {
  const solver = createSolver()
  const result = run(solver, 360)
  for (const [i, p] of result.entries()) {
    const spring = 0.1 - 0.08 * (i % 2 ? DEFAULTS.softness2 : DEFAULTS.softness)
    const sag = -2.5 * dt * dt * (1 - spring) / spring * (0.001 + 0.999 * DEFAULTS.size)
    close(p.offset[1], sag)
    close(Math.hypot(...p.velocity), 0)
    assert.ok(sag < 0 && sag > -0.01)
  }
  const twice = run(createSolver({ weight: 1 }), 360)
  const scaled = run(createSolver(), 360, poses(0, turnZ(0), 2))
  close(twice[0].offset[1], 2 * result[0].offset[1])
  close(scaled[0].offset[1], twice[0].offset[1])
  solver.configure({ gravity: 0 })
  close(run(solver, 360)[0].offset[1], 0)
})

test('side switches clear residual velocity without disturbing the other side', () => {
  const solver = createSolver({ gravity: 0 })
  solver.impulse('L', [0, 0.2, 0])
  const frame = solver.step(dt, poses())
  assert.ok(frame[0].offset[1] > 0 && frame[1].offset[1] > 0)
  assert.deepEqual(frame.slice(2), [rest, rest])
  solver.configure({ enabledL: false })
  solver.impulse('both', [0, 0.2, 0])
  const masked = solver.step(dt, poses(0.005))
  assert.deepEqual(masked.slice(0, 2), [rest, rest])
  assert.ok(masked[2].offset[1] > 0 && masked[3].offset[1] > 0)
  solver.configure({ enabledL: true })
  assert.deepEqual(solver.step(dt, poses(0.005)).slice(0, 2), [rest, rest])
  solver.reset()
  assert.deepEqual(solver.step(dt, poses(1)), [rest, rest, rest, rest])
})

test('anchor lag reverses after a stop, decays and disappears at zero inertia', () => {
  const solver = createSolver({ gravity: 0, size: 1 })
  solver.step(dt, poses())
  const onset = solver.step(dt, poses(0.02))[0]
  close(onset.offset[0], -0.01 * (0.9 + 0.08 * DEFAULTS.softness))
  assert.ok(onset.velocity[0] > 0)
  assert.ok(run(solver, 8, poses(0.02))[0].offset[0] > 0)
  close(run(solver, 360, poses(0.02))[0].offset[0], 0)
  solver.configure({ inertia: 0 })
  close(solver.step(dt, poses(0.05))[0].offset[0], 0)
})

test('local asymmetric limits precede the radial limit, and velocity stays bounded', () => {
  function push(vector, rotation = turnZ(0)) {
    const solver = createSolver({ gravity: 0, size: 1, damping: 0 })
    solver.impulse('both', vector)
    return solver.step(dt, poses(0, rotation))
  }
  const pos = push([100, 0, 0]), neg = push([-100, 0, 0])
  for (const [i, max] of [0.02, 0.02, 0.1, 0.02].entries()) close(pos[i].offset[0], max)
  for (const [i, min] of [-0.1, -0.1, -0.02, -0.1].entries()) close(neg[i].offset[0], min)
  const rotated = push([0, 100, 0], turnZ(Math.PI / 2))
  close(rotated[0].offset[1], 0.02)
  close(rotated[2].offset[1], 0.1)
  const diagonal = push([0, 100, 100])
  close(Math.hypot(...diagonal[0].offset), 0.1)
  for (const p of diagonal) assert.ok(Math.hypot(...p.velocity) <= 10 + 1e-11)
})

test('rotation transports the response, ignoring quaternion sign changes', () => {
  const solver = createSolver({ gravity: 0, size: 1 })
  solver.impulse('L', [0.1, 0, 0])
  solver.step(dt, poses())
  const angle = Math.PI / 36
  const q = turnZ(angle)
  const frame = solver.step(dt, poses(0, q))[0]
  close(Math.atan2(frame.offset[1], frame.offset[0]), angle / 2)
  const flipped = solver.step(dt, poses(0, q.map(n => -n)))[0]
  close(Math.atan2(flipped.offset[1], flipped.offset[0]), angle / 2)
})

test('hip motion is counted once and excludes animation relative to the hips', () => {
  const solver = createSolver({ gravity: 0, size: 1 })
  const hips = poses()[0]
  solver.step(dt, poses(0.12), hips)
  assert.deepEqual(solver.step(dt, poses(0.13), hips)[0], rest)
  hips.position[0] += 0.01
  const result = solver.step(dt, poses(0.14), hips)
  close(result[0].offset[0], -0.005 * (0.9 + 0.08 * DEFAULTS.softness))
  hips.position[0] += 0.21
  assert.deepEqual(solver.step(dt, poses(0.35), hips), [rest, rest, rest, rest])
  assert.deepEqual(solver.step(dt, poses(0.37)), [rest, rest, rest, rest])
})

test('rotation around the hips accounts for each chest point’s lever arm', () => {
  const angle = Math.PI / 36
  const rig = angle => {
    const inputs = poses(0, turnZ(angle))
    inputs.forEach((pose, i) => {
      const radius = i < 2 ? 0.1 : -0.1
      pose.position = [radius * Math.cos(angle), radius * Math.sin(angle), 0]
    })
    return [inputs, poses(0, turnZ(angle))[0]]
  }
  for (const inertia of [0, 1, 2]) {
    const solver = createSolver({ inertia, size: 1, gravity: 0 })
    solver.step(dt, ...rig(0))
    const result = solver.step(dt, ...rig(angle))
    const followed = angle * (1 - 0.5 * inertia)
    const k = 0.1 * (0.9 + 0.08 * DEFAULTS.softness)
    close(result[0].offset[0], k * (Math.cos(followed) - Math.cos(angle)))
    close(result[0].offset[1], k * (Math.sin(followed) - Math.sin(angle)))
    close(result[2].offset[1], -result[0].offset[1])
  }
})

test('teleport resets only affected points and recovers smoothly', () => {
  const solver = createSolver({ gravity: 0, size: 1 })
  solver.impulse('both', [0, 1, 0])
  solver.step(dt, poses())
  const inputs = poses()
  inputs[0].position[0] = 0.21
  inputs[1].rotation = turnZ(Math.PI / 3)
  const after = solver.step(dt, inputs)
  assert.deepEqual(after.slice(0, 2), [rest, rest])
  assert.ok(after[2].offset[1] > 0 && after[3].offset[1] > 0)
  inputs[0].position[0] += 0.01
  const recovered = solver.step(dt, inputs)
  close(recovered[0].offset[0], -0.005 * (0.9 + 0.08 * DEFAULTS.softness) / 9)
})

test('instances, snapshots and borrowed inputs stay isolated', () => {
  const a = createSolver({ gravity: 0 }), b = createSolver({ gravity: 0 })
  const inputs = poses()
  const first = a.step(dt, inputs)
  first[0].offset[0] = first[0].velocity[0] = 7
  inputs[0].position[0] = 0.01
  assert.ok(a.step(dt, inputs)[0].offset[0] < 0)
  assert.deepEqual(b.step(dt, inputs)[0], rest)
  a.configure({ limit: 0 })
  a.impulse('both', [1, 1, 1])
  assert.deepEqual(a.step(dt, inputs)[0], rest)
  assert.equal(b.options.limit, 1)
  assert.ok(Object.isFrozen(b.options))
})

test('invalid samples cannot partially advance the four points', () => {
  const solver = createSolver({ gravity: 0, weight: -1, damping: 3, size: 2 })
  assert.equal(solver.options.weight, 0)
  assert.equal(solver.options.size, 1)
  assert.equal(solver.options.damping, 2)
  const inputs = poses()
  inputs[3].rotation = [0, 0, 0, 0]
  assert.throws(() => solver.step(dt, inputs))
  assert.throws(() => solver.step(0, poses()))
  assert.throws(() => solver.step(dt, poses().slice(1)))
  assert.throws(() => solver.impulse('both', [0, NaN, 0]))
  assert.throws(() => solver.configure({ gravity: 1, size: NaN }))
  assert.deepEqual(solver.step(dt, poses(0.01)), [rest, rest, rest, rest])
})
