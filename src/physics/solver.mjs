// Four independent points, in L01, L02, R01, R02 order. The host owns the
// skeleton, the parent/child transform composition and the fixed-step clock.
export const DEFAULTS = Object.freeze({
  softness: 0.50775, softness2: 0.50941, weight: 0.5, size: 0.6,
  inertia: 1, gravity: 1, damping: 1, limit: 1, enabledL: true, enabledR: true,
})

// [negative, positive] magnitudes along each bone's local XYZ axes.
const front = [[1, 1, 1], [0.2, 0.2, 0.2]]
const bounds = [
  [[1, 1, 0.2], [0.2, 1, 1]], front,
  [[0.2, 1, 0.2], [1, 1, 1]], front,
]
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const zero = () => [0, 0, 0]
const times = (v, k) => v.map(x => x * k)
const side = i => i < 2 ? 'L' : 'R'

function cap(v, max) {
  const length = Math.hypot(...v)
  return length > max ? times(v, max / length) : v
}

function rotate([x, y, z], [a, b, c, d]) {
  const u = 2 * (b * z - c * y), v = 2 * (c * x - a * z), w = 2 * (a * y - b * x)
  return [x + d * u + b * w - c * v, y + d * v + c * u - a * w, z + d * w + a * v - b * u]
}

// Relative rotation to * inverse(from). q and -q represent the same pose.
function deltaRotation([x, y, z, w], [a, b, c, d]) {
  const q = [
    a * w - d * x - b * z + c * y,
    b * w - d * y - c * x + a * z,
    c * w - d * z - a * y + b * x,
    d * w + a * x + b * y + c * z,
  ]
  return q[3] < 0 ? times(q, -1) : q
}

function constrain(v, rotation, [negative, positive], radius) {
  const [x, y, z, w] = rotation
  const local = rotate(v, [-x, -y, -z, w])
  const limited = local.map((n, k) => clamp(n, -negative[k] * radius, positive[k] * radius))
  return rotate(cap(limited, radius), rotation)
}

function readVector(v, length) {
  const components = v?.length === length ? Array.from(v) : null
  if (!components?.every(Number.isFinite)) {
    throw new TypeError(`Expected ${length} finite vector components`)
  }
  return components
}

function readPose({ position, rotation, scale }) {
  const q = readVector(rotation, 4)
  const norm = Math.hypot(...q)
  if (!(norm > 1e-12 && Number.isFinite(norm) && scale > 0 && Number.isFinite(scale))) {
    throw new RangeError('Expected a valid quaternion and a positive scale')
  }
  return { position: readVector(position, 3), rotation: times(q, 1 / norm), scale }
}

function point() {
  return { pose: null, reference: null, offset: zero(), velocity: zero(), recovery: 0 }
}

function advance(state, pose, reference, i, dt, options) {
  const { rotation, scale } = pose
  // Changing reference mode starts a fresh motion sample, preserving response.
  const previous = state.pose && !!state.reference === !!reference ? state.pose : pose
  const from = reference ? state.reference ?? reference : previous
  const to = reference ?? pose
  state.pose = pose
  state.reference = reference
  const shift = to.position.map((x, k) => x - from.position[k])
  const q = deltaRotation(from.rotation, to.rotation)
  const halfAngle = Math.acos(Math.min(1, q[3]))
  if (Math.hypot(...shift) > 0.2 * to.scale || halfAngle > Math.PI / 8) {
    state.offset = zero()
    state.velocity = zero()
    state.recovery = 0.1
    return
  }

  // Recover over 0.1 s after teleport, capping reference speeds at 10 and 720°/s.
  state.recovery = Math.max(0, state.recovery - dt)
  const influence = 0.5 * options.inertia * (1 - state.recovery / 0.1)
  const lag = times(cap(shift, 10 * to.scale * dt), influence)
  let offset = state.offset, velocity = state.velocity
  if (halfAngle > 1e-8) {
    const follow = halfAngle - influence * Math.min(halfAngle, 2 * Math.PI * dt)
    const turn = times(q, Math.sin(follow) / Math.sin(halfAngle))
    turn[3] = Math.cos(follow)
    offset = rotate(offset, turn)
    velocity = rotate(velocity, turn)
    if (reference) {
      // A turn about cf_j_hips moves each anchor along a different arc. Only
      // subtract the part of that arc the particle did not follow. Do not
      // count the same displacement again via the animated chest positions.
      const radius = previous.position.map((x, k) => x - from.position[k])
      const full = rotate(radius, q), followed = rotate(radius, turn)
      for (let k = 0; k < 3; k++) lag[k] += full[k] - followed[k]
    }
  }

  // SVS card calibration and 90 Hz power laws from the research report.
  const s = i % 2 ? options.softness2 : options.softness
  const drag = 0.08 * (1 - clamp(2 * s - 1, 0, 1)) * options.damping
  const springPower = 0.1 - 0.08 * s
  const retention = (1 - drag) ** (90 * dt)
  const remaining = (1 - springPower) ** (90 * dt)
  const gravity = -5 * options.weight * options.gravity * scale

  // Predict in world axes relative to the current anchor. Convert gravity to
  // velocity once, then integrate velocity to displacement. Feed the spring
  // and limit corrections back into velocity so impacts cannot store energy.
  const start = offset.map((x, k) => x - lag[k])
  const speed = times(velocity, retention)
  speed[1] += gravity * dt
  const v = cap(speed, 10 * scale)
  const prediction = start.map((x, k) => (x + v[k] * dt) * remaining)
  state.offset = constrain(prediction, rotation, bounds[i], 0.1 * options.limit * scale)
  state.velocity = cap(state.offset.map((x, k) => (x - start[k]) / dt), 10 * scale)
}

/**
 * step(dt, poses, reference?) consumes one fixed interval in seconds and four unmodified
 * world poses {position: xyz, rotation: xyzw, scale: positive unit scale}.
 * Pass the world pose of cf_j_hips to use its rigid motion as the common
 * inertia reference. If omitted, each anchor supplies its own motion.
 * Outputs are snapshots of blended world offsets and unblended velocities.
 * impulse(side, xyz) adds a laboratory velocity input in world units/second.
 */
export function createSolver(options = {}) {
  let settings = DEFAULTS
  const states = bounds.map(point)

  function configure(partial) {
    const next = { ...settings }
    for (const key of Object.keys(DEFAULTS)) {
      const value = partial[key]
      if (value === undefined) continue
      if (typeof DEFAULTS[key] === 'boolean') {
        if (typeof value !== 'boolean') throw new TypeError(`Expected a boolean for ${key}`)
        next[key] = value
      } else {
        if (!Number.isFinite(value)) throw new TypeError(`Expected a finite number for ${key}`)
        const max = ['inertia', 'gravity', 'damping', 'limit'].includes(key) ? 2 : 1
        next[key] = clamp(value, 0, max)
      }
    }
    settings = Object.freeze(next)
    for (let i = 0; i < states.length; i++) {
      if (!settings.limit || !settings['enabled' + side(i)]) states[i] = point()
    }
  }

  function reset(recovery = 0) {
    if (!Number.isFinite(recovery) || recovery < 0 || recovery > .1) throw new RangeError('Invalid recovery time')
    for (let i = 0; i < states.length; i++) states[i] = {...point(), recovery}
  }

  function impulse(target, vector) {
    if (!['L', 'R', 'both'].includes(target)) throw new RangeError('Expected L, R or both')
    const dv = readVector(vector, 3)
    states.forEach((state, i) => {
      if (target !== 'both' && target !== side(i)) return
      if (!settings.limit || !settings['enabled' + side(i)]) return
      state.velocity = state.velocity.map((v, k) => v + dv[k])
    })
  }

  function step(dt, inputs, reference) {
    if (!(dt > 0 && Number.isFinite(dt))) throw new RangeError('Expected positive dt in seconds')
    if (inputs?.length !== 4) throw new RangeError('Expected four poses in L01 L02 R01 R02 order')
    const poses = Array.from(inputs, readPose)
    const frame = reference == null ? null : readPose(reference)
    const blend = 0.001 + 0.999 * settings.size
    return states.map((state, i) => {
      if (settings.limit && settings['enabled' + side(i)]) advance(state, poses[i], frame, i, dt, settings)
      return { offset: times(state.offset, blend), velocity: [...state.velocity] }
    })
  }

  configure(options)
  return { configure, reset, step, impulse, get options() { return settings } }
}
