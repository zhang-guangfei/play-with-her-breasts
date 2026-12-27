import { createSolver, DEFAULTS } from './solver.mjs'
export { createSolver, DEFAULTS }
export { createContactLayer, pressureProfile, pressureWeight } from './contact.mjs'
export { createFriction, FRICTION_PROFILES } from './friction.mjs'

export const JOINTS = Object.freeze(['cf_j_bust01_L', 'cf_j_bust02_L', 'cf_j_bust01_R', 'cf_j_bust02_R'])
const owners = new WeakSet()
const blank = () => ({offset: [0, 0, 0], velocity: [0, 0, 0]})

// SSStudio's palette cache is keyed by poseRevision. No replacement of
// Assembly.sample, Scene callbacks or the host's scheduling is required.
export function assemblyRig(assembly) {
  const base = assembly?.units?.get('base')
  if (!base?.node || !base.names || !Number.isFinite(assembly.poseRevision)) {
    throw new Error('Expected an assembled SSStudio character')
  }
  return {
    root: base.node,
    bones: base.names,
    changed() { assembly.poseRevision++ },
  }
}

export function cardOptions(values = {}) {
  return {
    softness: values['body-1'] ?? DEFAULTS.softness,
    softness2: values['body-2'] ?? DEFAULTS.softness2,
    weight: values['body-3'] ?? DEFAULTS.weight,
    size: values.body3 ?? DEFAULTS.size,
  }
}

function under(node, ancestor) {
  for (let p = node; p; p = p.parent) if (p === ancestor) return true
  return false
}

function read(node, scale) {
  const position = node.position.clone(), rotation = node.quaternion.clone()
  node.matrixWorld.decompose(position, rotation, node.scale.clone())
  return {position: position.toArray(), rotation: rotation.normalize(), scale}
}

function interpolate(a, b, t) {
  return {
    position: b.position.map((v, k) => a.position[k] + t * (v - a.position[k])),
    rotation: a.rotation.clone().slerp(b.rotation, t).toArray(),
    scale: a.scale + (b.scale - a.scale) * t,
  }
}

// Three-compatible adapter. Only the four local translations belong to this
// pass. All model loading, motion, input and rendering stay in the host.
export function createChestPhysics({hz = 90, ...options} = {}) {
  if (!Number.isFinite(hz) || hz < 30 || hz > 240) throw new RangeError('Expected 30–240 Hz')
  const solver = createSolver(options), h = 1 / hz
  let root, reference, slots = [], previous, remainder = 0, output = JOINTS.map(blank)
  let disposed = false, changed, lastTime

  function restoreSlot(slot) {
    const owned = slot.written && slot.node.position.equals(slot.written)
    if (owned) slot.node.position.copy(slot.base)
    slot.written = null
    return owned
  }

  function restore() {
    let restored = false
    for (const slot of slots) if (restoreSlot(slot)) restored = true
    if (restored) changed?.()
  }

  function reset() {
    restore()
    solver.reset()
    output = JOINTS.map(blank)
    previous = null
    lastTime = undefined
    remainder = 0
    root?.updateWorldMatrix(true, true)
  }

  function detach() {
    reset()
    for (const {node} of slots) owners.delete(node)
    slots = []
    root = reference = null
    changed = undefined
  }

  function attach(rig) {
    if (disposed) throw new Error('Chest physics has been disposed')
    if (root) throw new Error('Detach the current skeleton first')
    const nodes = JOINTS.map(key => rig?.bones?.get(key))
    for (const [i, node] of nodes.entries()) {
      if (!node?.isObject3D || !node.parent || !under(node, rig.root) ||
          (i % 2 && !under(node.parent, nodes[i - 1])) || nodes.indexOf(node) !== i) {
        throw new Error('Missing or invalid joint ' + JOINTS[i])
      }
      if (owners.has(node)) throw new Error('Chest physics is already attached to ' + JOINTS[i])
    }
    root = rig.root
    changed = rig.changed
    const hips = rig.bones.get('cf_j_hips')
    reference = hips && nodes.every(node => under(node, hips)) ? hips : null
    slots = nodes.map(node => ({node, base: node.position.clone(), written: null}))
    nodes.forEach(node => owners.add(node))
    reset()
    return api
  }

  function configure(partial) {
    solver.configure(partial)
    const s = solver.options
    let restored = false
    slots.forEach((slot, i) => {
      if (s.limit && (i < 2 ? s.enabledL : s.enabledR)) return
      if (restoreSlot(slot)) restored = true
      output[i] = blank()
    })
    if (restored) {
      root.updateWorldMatrix(true, true)
      changed?.()
    }
  }

  // Run after the host animation pass. dt is elapsed simulation time in seconds.
  function update(dt) {
    if (!root) return {steps: 0, points: []}
    if (!Number.isFinite(dt) || dt < 0 || dt > 0.25) {
      reset()
      dt = 0
    }
    restore()
    root.updateWorldMatrix(true, false)
    const scale = Math.abs(root.getWorldScale(root.scale.clone()).y)
    if (!(scale > 0)) throw new Error('Expected a non-zero model scale')
    const poses = slots.map(({node, base}) => {
      base.copy(node.position)
      node.updateWorldMatrix(true, false)
      return read(node, scale)
    })
    if (reference) poses.push(read(reference, scale))
    previous ??= poses
    // A teleport must not be broken into seemingly ordinary movements by
    // the render-rate interpolation below.
    const checks = reference ? [4] : [0, 1, 2, 3]
    if (checks.some(i => {
      const a = previous[i], b = poses[i]
      return Math.hypot(...b.position.map((x, k) => x - a.position[k])) > .2 * scale ||
        a.rotation.angleTo(b.rotation) > Math.PI/4
    })) {
      solver.reset(.1)
      output = JOINTS.map(blank)
      remainder = 0
      previous = poses
      dt = 0
    }
    let steps = 0
    remainder += dt
    while (remainder >= h - 1e-10) {
      remainder = Math.max(0, remainder - h)
      const t = dt ? Math.max(0, 1 - remainder / dt) : 1
      const samples = poses.map((p, i) => interpolate(previous[i], p, t))
      output = solver.step(h, samples.slice(0, 4), samples[4])
      steps++
    }
    previous = poses

    const points = slots.map((slot, i) => {
      const {node} = slot, {offset, velocity} = output[i]
      // Read 02 after writing 01, including any intermediate transforms.
      const world = node.getWorldPosition(node.position.clone())
      if (offset.some(v => v !== 0)) {
        world.add(node.position.clone().fromArray(offset))
        node.position.copy(node.parent.worldToLocal(world.clone()))
        slot.written = node.position.clone()
      }
      node.updateWorldMatrix(false, true)
      return {
        name: JOINTS[i], base: [...poses[i].position], position: world.toArray(),
        offset: [...offset], velocity: [...velocity],
      }
    })
    if (slots.some(s => s.written)) changed?.()
    return {steps, points}
  }

  function updateAt(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError('Expected non-negative seconds')
    const result = update(lastTime == null ? 0 : seconds - lastTime)
    lastTime = seconds
    return result
  }

  const api = {
    attach, detach, restore, reset, configure, update, updateAt,
    impulse(side, vector) { if (root) solver.impulse(side, vector) },
    dispose() { detach(); disposed = true },
    get attached() { return !!root },
    get options() { return solver.options },
    get reference() { return reference ? 'cf_j_hips' : 'anchors' },
    hz,
  }
  return api
}
