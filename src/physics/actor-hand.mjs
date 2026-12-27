// The actor uses the original skinned arm. All IK calculations below are
// in the shoulder parent's frame, keeping them independent of the camera.
const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi))
const digits = ['index', 'middle', 'ring', 'little', 'thumb']

// Cache topology, never a bind-pose depth. Binning projected triangles into
// small cells makes it cheap to recheck the fingers throughout a stroke.
function surface({mesh, indices, arm}) {
  const vertex = []
  for (const i of indices) vertex[i] = arm.position.clone()
  const faces = [], cells = new Map()
  const index = mesh.geometry.index
  for (let i = 0; i < (index?.count ?? mesh.geometry.attributes.position.count); i += 3) {
    const a = vertex[index ? index.getX(i) : i]
    const b = vertex[index ? index.getX(i + 1) : i + 1]
    const c = vertex[index ? index.getX(i + 2) : i + 2]
    if (a && b && c) faces.push({a, b, c})
  }
  const cell = x => Math.floor(x * 100)
  function update(inverse) {
    const m = inverse.clone().multiply(mesh.matrixWorld)
    let front = -Infinity
    for (const i of indices) {
      const p = mesh.getVertexPosition(i, vertex[i]).applyMatrix4(m)
      front = Math.max(front, p.z)
    }
    for (const bin of cells.values()) bin.length = 0
    for (const f of faces) {
      const {a,b,c} = f
      const x = b.x - a.x, y = b.y - a.y, u = c.x - a.x, v = c.y - a.y
      const area = x * v - y * u
      if (area < 1e-12) continue
      f.x = x / area
      f.y = y / area
      f.u = u / area
      f.v = v / area
      const low = cell(Math.min(a.y, b.y, c.y)), high = cell(Math.max(a.y, b.y, c.y))
      const begin = cell(Math.min(a.x, b.x, c.x)), end = cell(Math.max(a.x, b.x, c.x))
      for (let j = low; j <= high; j++) for (let i = begin; i <= end; i++) {
        const key = i + j * 1024
        if (!cells.has(key)) cells.set(key, [])
        cells.get(key).push(f)
      }
    }
    return front
  }
  function height(p, normal) {
    let z = -Infinity
    const bin = cells.get(cell(p.x) + 1024 * cell(p.y))
    if (bin) for (const f of bin) {
      const x = p.x - f.a.x, y = p.y - f.a.y
      const u = x * f.v - y * f.u, v = y * f.x - x * f.y
      if (u >= 0 && v >= 0 && u + v <= 1) {
        const dz = f.b.z - f.a.z, dw = f.c.z - f.a.z
        const h = f.a.z + dz * u + dw * v
        if (h > z) {
          z = h
          normal?.set(f.y * dw - f.v * dz, f.u * dz - f.x * dw, 1)
        }
      }
    }
    return z
  }
  return {update, height}
}

// Assign vertices to the strongest skin influence once. The pad position
// subsequently comes from the posed surface, including shared joint weights.
function patches(body, side) {
  const {skinIndex, skinWeight} = body.geometry.attributes
  const groups = new Map()
  for (let i = 0; i < skinIndex.count; i++) {
    let k = 0
    for (let j = 1; j < 4; j++) if (skinWeight.getComponent(i, j) > skinWeight.getComponent(i, k)) k = j
    const name = body.skeleton.bones[skinIndex.getComponent(i, k)].name
    if (!name.endsWith('_' + side)) continue
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name).push(i)
  }
  const group = name => groups.get('cf_s_' + name + '_' + side) ?? []
  return [group('hand'), ...digits.map(name => ['01', '02', '03'].map(n => group(name + n)))]
}

export function createActorHand(binding, body, side) {
  const {arm, hand, fingers, end, sign} = binding
  const field = surface(binding)
  const [palm, ...segments] = patches(body, side)
  const vec = (x = 0, y = 0, z = 0) => hand.position.clone().set(x, y, z)
  const point = vec(), local = body.matrixWorld.clone()
  const axis = vec(0, 0, -sign)
  const turn = hand.quaternion.clone()
  // The first iterations only need a coarse candidate. Recheck every
  // vertex before the final correction and again on the emitted probes.
  const sparse = segments.map(groups => groups.map(ids => ids.filter((_, i) => i % 4 === 0)))
  // Signed distance along the approach axis, measured on the hand skin.
  function gap(group, pad) {
    let best = Infinity
    for (const i of group) {
      body.getVertexPosition(i, point).applyMatrix4(local)
      const d = point.z - field.height(point)
      if (d < best) {
        best = d
        pad?.copy(point)
      }
    }
    return best
  }

  return (phase, strength, pressure, save, aimWrist) => {
    const inverse = arm.parent.matrixWorld.clone().invert()
    const front = field.update(inverse)
    local.multiplyMatrices(inverse, body.matrixWorld)
    const load = Math.min(1, pressure)
    const reach = Math.min(strength, 1.45)
    const across = reach * Math.cos(phase), lift = reach * Math.sin(phase)
    const target = vec().setFromMatrixPosition(end.matrixWorld).applyMatrix4(inverse)
    target.x = sign * (Math.max(.094, sign * target.x + .030) + .010 * across)
    target.y += -.047 + .016 * lift
    target.z = front + .021
    const y = vec(sign * (.19 + .10 * across), -.10 + .12 * lift, 1).normalize()
    const x = vec(-.71 + .05 * lift, sign * .71, 0).projectOnPlane(y).normalize()
    const pose = () => {
      aimWrist(binding, target, x, y, 0, 0)
      arm.updateMatrixWorld(true)
    }
    // Pose the wrist once, then close the actual palm-to-surface gap. The
    // correction is a second two-bone solve, never a bone translation.
    pose()
    const contact = Math.min(1, pressure / .2)
    const depth = .001 * contact + .006 * load + .003 * (pressure - load)
    const offset = gap(palm)
    if (Number.isFinite(offset)) target.z -= clamp(offset + depth, -.04, .05)
    pose()

    const out = []
    const normal = vec()
    const center = vec().setFromMatrixPosition(hand.matrixWorld)
    const sample = (group, finger, part, radius) => {
      const position = vec()
      const distance = gap(group, position)
      if (!Number.isFinite(distance) || distance > radius * 2) return
      // Seat a sphere along the triangle normal. Offsetting along the
      // camera axis would invent extra overlap at the outer slopes.
      field.height(position, normal)
      normal.transformDirection(arm.parent.matrixWorld)
      position.applyMatrix4(arm.parent.matrixWorld)
      if (part === 'palm') center.copy(position)
      position.addScaledVector(normal, radius)
      out.push({side, finger, part, position, radius, palm:center, grip:load, engagement:Math.min(1, pressure * 2)})
    }
    sample(palm, 'palm', 'palm', .014)
    for (const [d, chain] of fingers.entries()) {
      const [base, middle, last] = chain
      for (const joint of chain) save(joint.quaternion)
      const thumb = d === 4
      const f = load * [.92, 1, 1.06, 1.1, .84][d]
      const localAxis = axis.clone().applyQuaternion(base.quaternion.clone().invert())
      middle.quaternion.premultiply(turn.setFromAxisAngle(localAxis, thumb ? .14 + f * .16 : .32 + f * .25))
      localAxis.applyQuaternion(middle.quaternion.clone().invert())
      last.quaternion.premultiply(turn.setFromAxisAngle(localAxis, thumb ? .11 + f * .13 : .18 + f * .18))

      // Keep PIP/DIP flexion while seating each finger independently. A
      // collision at a nearer phalanx also limits the travel of the tip.
      const fan = [0, 0, .035, .12, -.06 - .08 * Math.max(0, across)][d]
      const original = base.quaternion.clone().premultiply(turn.setFromAxisAngle(vec(0,1,0), -sign * fan))
      let angle = thumb ? -.13 : .04
      const setAngle = () => {
        base.quaternion.copy(original).premultiply(turn.setFromAxisAngle(axis, angle))
        base.updateMatrixWorld(true)
      }
      const groups = segments[d]
      for (let step = 0; step < 5; step++) {
        setAngle()
        const [proximal, mid, distal] = step === 4 ? groups : sparse[d]
        const error = Math.min(gap(distal), gap(mid) + .002 * contact, gap(proximal) + .005 * contact)
        if (!Number.isFinite(error)) break
        const change = clamp((error + depth) / .070, -.2, .2)
        angle = clamp(angle + change, thumb ? -.59 : -.43, thumb ? .65 : .93)
      }
      setAngle()
      for (let j = 0; j < 3; j++) sample(groups[j], digits[d], ['base','middle','tip'][j], .006)
    }
    return pressure > 0 ? out : []
  }
}
