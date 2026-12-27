import { createActorHand } from './actor-hand.mjs'

// Original test signals, in metres and seconds. Each sample is absolute so
// scrubbing, pausing and varying the render rate do not accumulate motion.
export const MOTION_PERIOD = 2.4

function ease(t) {
  t = Math.max(0, Math.min(1, t))
  return t * t * (3 - 2 * t)
}

function jump(t) {
  // Crouch, take off, ballistic flight with a 5 cm apex, landing and recovery.
  // Match the slopes at the two ends of the flight to avoid a velocity snap.
  const g = 9.81, flight = Math.sqrt(.4 / g), speed = g * flight / 2
  const push = .07, dip = speed * push / 2, launch = .32
  if (t < launch - push) return -dip * ease(t / (launch - push))
  if (t < launch) return dip * (((t - launch + push) / push) ** 2 - 1)
  const air = t - launch
  if (air < flight) return air * (speed - g * air / 2)
  const land = air - flight
  if (land < push) return dip * ((1 - land / push) ** 2 - 1)
  return -dip * (1 - ease((land - push) / .32))
}

// Cache just the vertex indices. The garment is re-skinned in the current
// pose on every IK sample, including after a body-size change.
function surfaceIndices(mesh, side) {
  if (!mesh?.isSkinnedMesh) return []
  const {skinIndex, skinWeight} = mesh.geometry.attributes
  const joint = mesh.skeleton.bones.map(bone =>
    /^cf_s_b(ust|nip)/.test(bone.name) && bone.name.endsWith('_' + side))
  const indices = []
  for (let i = 0; i < skinIndex.count; i++) {
    for (let k = 0; k < 4; k++) {
      if (skinWeight.getComponent(i, k) > .05 && joint[skinIndex.getComponent(i, k)]) {
        indices.push(i)
        break
      }
    }
  }
  return indices
}

function armBinding(bones, mesh, side, body) {
  const joint = name => bones.get('cf_j_' + name + '_' + side)
  const arm = joint('arm00'), elbow = joint('forearm01'), hand = joint('hand')
  const first = joint('bust01'), second = joint('bust02'), end = joint('bust03')
  if (!arm?.parent || elbow?.parent !== arm || hand?.parent !== elbow || !first || !second || !end) return null
  const fingers = ['index','middle','ring','little','thumb'].map(name =>
    ['01','02','03'].map(n => joint(name+n)).filter(Boolean))
  const binding = {arm, elbow, hand, fingers, first, second, end, mesh, indices: surfaceIndices(mesh, side), sign: side === 'L' ? 1 : -1}
  if (body?.isSkinnedMesh && binding.indices.length && fingers.every(f => f.length === 3)) {
    binding.fit = createActorHand(binding, body, side)
  }
  return binding
}

// Solve in the shoulder parent's frame. In the 0000 rig the two links and
// fingers point along signed X, the palm faces -Y, and the thumb is on +Z.
// No skin, bind matrix, bone length or scale is edited.
function solveArm({arm, elbow, hand, end, mesh, indices, sign}, pressure, offset, support) {
  const vector = (x = 0, y = 0, z = 0) => arm.position.clone().set(x, y, z)
  const inverse = arm.parent.matrixWorld.clone().invert()
  const target = vector().setFromMatrixPosition(end.matrixWorld).applyMatrix4(inverse)
  const a = elbow.position.length() * Math.abs(arm.scale.x)
  const b = hand.position.length() * Math.abs(elbow.scale.x * arm.scale.x)
  if (Math.min(a, b) < 1e-6) return

  if (indices.length) {
    const surface = inverse.clone().multiply(mesh.matrixWorld), p = vector()
    let front = -Infinity
    for (const i of indices) {
      mesh.getVertexPosition(i, p).applyMatrix4(surface)
      front = Math.max(front, p.z)
    }
    target.z = front
  }
  const across = .5 + support*.13
  const x = vector(-across, sign * Math.sqrt(1-across*across), 0)
  // Leave room for the palm, including the slight inward roll of the wrist.
  target.x = sign * Math.max(sign * target.x, b * .36)
  target.addScaledVector(x, -sign * b * .22)
  target.z += b * (.123 - .007 * Math.min(pressure, 1))
  if (offset) {
    // Apply the inverse linear transform without normalising the displacement.
    target.add(vector().fromArray(offset).applyMatrix4(inverse).sub(vector().setFromMatrixPosition(inverse)))
    target.y -= .024*support
    target.z -= .004*support
  }

  aimWrist({arm, elbow, hand, sign}, target, x, vector(0, 0, 1), support)
}

function aimWrist({arm, elbow, hand, sign}, target, x, y, support = 0, roll = -.24) {
  const vector = (x = 0, y = 0, z = 0) => arm.position.clone().set(x, y, z)
  const inverse = arm.parent.matrixWorld.clone()
  const a = elbow.position.length() * Math.abs(arm.scale.x)
  const b = hand.position.length() * Math.abs(elbow.scale.x * arm.scale.x)
  // Analytic two-bone IK. Project the outward, low elbow pole onto the
  // bend plane and keep the solution away from both collinear limits.
  const axis = target.clone().sub(arm.position)
  const distance = Math.max(Math.abs(a - b) + 1e-7, Math.min(a + b - 1e-7, axis.length()))
  if (axis.lengthSq() < 1e-12) axis.set(0, 0, 1)
  axis.normalize()
  const pole = vector(sign * .60, -1.35, -.06)
  pole.addScaledVector(axis, -pole.dot(axis))
  if (pole.lengthSq() < 1e-12) pole.set(0, 0, 1).cross(axis)
  const along = (a * a - b * b + distance * distance) / (2 * distance)
  const radius = Math.sqrt(Math.max(0, a * a - along * along))
  const upper = axis.clone().multiplyScalar(along).addScaledVector(pole.normalize(), radius)
  const lower = axis.multiplyScalar(distance).sub(upper)
  const normal = lower.clone().cross(upper).normalize().multiplyScalar(sign)
  const basis = (u, v) => arm.quaternion.clone().setFromRotationMatrix(
    inverse.makeBasis(u, v, u.clone().cross(v)))
  const upperQ = basis(upper.normalize().multiplyScalar(sign), normal)
  const lowerQ = basis(lower.normalize().multiplyScalar(sign), normal)
  const palmQ = basis(x, y)
  palmQ.premultiply(palmQ.clone().setFromAxisAngle(vector(1,0,0),.24*support))
  arm.quaternion.copy(upperQ)
  elbow.quaternion.copy(upperQ).invert().multiply(lowerQ)
  hand.quaternion.copy(lowerQ).invert().multiply(palmQ)
  hand.rotateX(roll)
  // Distribute axial twist along the forearm instead of turning the entire
  // palm at the wrist. Counter-rotate the hand so the target is unchanged.
  const q = hand.quaternion
  const twist = Math.atan2(2 * q.x * q.w, q.w * q.w - q.x * q.x) * .6
  elbow.rotateX(twist)
  q.premultiply(arm.quaternion.clone().setFromAxisAngle(vector(1, 0, 0), -twist))
}

// The character's own IK hands follow an authored curved pose. Flex PIP
// before DIP and keep abduction fixed. Extending the knuckle slightly
// offsets the projected shortening without changing any link length.
function curl({fingers, sign, hand}, pressure, save) {
  const axis = hand.position.clone().set(0,0,1)
  for (const [finger, joints] of fingers.entries()) {
    if (!joints.length) continue
    const local = axis.clone()
    for (const [i, joint] of joints.entries()) {
      const q = joint.quaternion
      save(q)
      const f = Math.min(1,pressure) * [.92,1,1.06,1.1,.84][finger]
      const flex = finger===4 ? [.05,.18+.15*f,.12+.18*f][i] :
        [-.08-.10*f,.27+.41*f,.16+.31*f][i]
      if (i===0) q.premultiply(q.clone().setFromAxisAngle(axis.clone().set(0,1,0),sign*[.07,0,-.05,-.105,.04][finger]))
      q.premultiply(q.clone().setFromAxisAngle(local,-sign*flex))
      local.applyQuaternion(q.clone().invert())
    }
  }
}

// Optional layer between the host's ordinary pose and the spring solver.
// Undo layers in reverse order before resampling or applying a new body size.
export function createMotionRig({root, bones, body, top}) {
  const left = armBinding(bones, top ?? body, 'L', body)
  const right = armBinding(bones, top ?? body, 'R', body)
  let probes = []
  const saved = new Map()
  let disposed = false

  function save(value) {
    // A pose layer owns its rotations only. In particular, never undo a
    // translation that another pass wrote on the same chest joint.
    saved.set(value, value.clone())
  }

  function restore() {
    probes = []
    if (!saved.size) return
    for (const [value, original] of saved) value.copy(original)
    saved.clear()
    root.updateMatrixWorld(true)
  }

  function sample(mode, time, amplitude = 1, controls = {}) {
    if (disposed) throw new Error('Motion rig is disposed')
    if (!Number.isFinite(time) || !Number.isFinite(amplitude)) throw new TypeError('Expected finite time and amplitude')
    restore()
    const t = ((time % MOTION_PERIOD) + MOTION_PERIOD) % MOTION_PERIOD
    const strength = Math.max(0, Math.min(2, amplitude))
    const manual = mode === 'manual'
    const activeL = left && (mode === 'left' || mode === 'both' || manual)
    const activeR = right && (mode === 'both' || manual)
    if (mode === 'stop') {
      save(root.position)
      // Accelerate to the stop at 0.5 s, hold, then ease back to rest.
      const run = Math.max(0, Math.min(1, (t - .12) / .38))
      root.position.x += strength * .07 * (run * run - ease((t - 1.2) / .85))
    } else if (mode === 'jump') {
      save(root.position)
      root.position.y += strength * jump(t)
    } else if (mode === 'turn') {
      save(root.quaternion)
      const turn = ease(t / .45) - 2 * ease((t - .7) / .7) + ease((t - 1.65) / .55)
      root.rotateY(strength * Math.PI / 9 * turn)
    } else if (activeL || activeR) {
      // The actor steers its own two shoulder-side chains. The free side
      // retains its spring. The skin contact layer still runs on both.
      const phase = t * 2 * Math.PI / MOTION_PERIOD
      const force = Number.isFinite(controls.pressure) ? Math.max(0, Math.min(1, controls.pressure)) : .65
      const pressure = manual ? 1 : force / .65 * (.2 + .4 * (1 - Math.cos(phase)) * Math.min(1, strength))
      const arms = [activeL && left, activeR && right].filter(Boolean)
      for (const {arm, elbow, hand, first, second, sign} of arms) {
        for (const bone of [arm, elbow, hand]) save(bone.quaternion)
        if (manual) continue
        save(first.quaternion)
        save(second.quaternion)
        const travel = .05 * strength * Math.min(1, force / .65)
        first.rotateX(-.12 * pressure + travel * Math.sin(phase))
          .rotateY(sign * (-.07 * pressure + travel * Math.cos(phase)))
        second.rotateX(.06 * pressure).rotateY(-sign * .04 * pressure)
      }
      root.updateMatrixWorld(true)
      for (const arm of arms) {
        if (!manual && arm.fit) {
          probes.push(...arm.fit(phase, strength, pressure, save, aimWrist))
          continue
        }
        const offset = manual && controls[arm.sign === 1 ? 'L' : 'R']
        const support = manual && Number.isFinite(controls.support) ? ease(controls.support) : 0
        solveArm(arm, pressure, offset?.length === 3 && offset.every(Number.isFinite) ? offset : null, support)
        curl(arm, pressure, save)
      }
    }
    if (saved.size) root.updateMatrixWorld(true)
    return {enabledL: manual || !activeL, enabledR: manual || !activeR}
  }

  // Actor-driven arms have no spring translation on their side. The fitted
  // points stay in world space through the subsequent spring pass.
  return {restore, sample, contacts: () => probes, dispose() { restore(); disposed = true }}
}
