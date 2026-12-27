// Optional contact pass for SSStudio skinned meshes. All positions, radii
// and reported depths are in world metres. No scene or Three.js singleton.
const bit = side => side === 'L' ? 1 : 2
const smooth = t => t * t * (3 - 2 * t)
const owners = new WeakSet()
const parts = ['tip', 'distal', 'middle', 'base', 'palm', 'web', 'thenar']

// The reusable layer retains the original adaptive core when no override
// is supplied. Local radius is in metres, just like the pad radius.
export function pressureProfile(radius, depth, {localWeight=.22, localRadius}={}) {
  const base = Math.max(.020, radius * 1.7, depth * 1.85)
  const reach = Math.max(base, .034 + base * .55 + depth * 1.35)
  const core = localRadius == null ? base : Math.min(reach, Math.max(localRadius, radius))
  return {coreInv:1/(core*core), reachSq:reach*reach, localWeight}
}

// The graph and the solver both use squared arc distance. Both kernels
// have zero first and second derivatives at their outer boundary.
export function pressureWeight(arcSq, {coreInv,reachSq,localWeight}) {
  const wide = Math.max(0, 1 - arcSq / reachSq)
  const near = Math.max(0, 1 - arcSq * coreInv)
  return localWeight * near * near * near + (1-localWeight) * wide * wide * wide
}

// A pad can pull only in the tangent plane at its contact. Near the palm,
// ease the pull to zero so crossing the centre never flips its direction.
function response(hit, { grip = 0, palm, engagement = 1 }, settings) {
  const pad = hit.part !== 'palm'
  const limit = pad ? 0.018 : 0.021
  // A curved finger can overlap the surface before the wrist starts
  // bearing weight. The geometric overlap remains visible in the meter.
  const depth = Math.min(hit.appliedDepth ?? hit.depth, limit * Math.min(1, engagement))
  // The collision meter reports the full overlap. As the membrane tightens,
  // less of the next millimetre goes into a local indentation and a wider
  // area follows the load. The skeleton already handles rigid translation.
  const amplitude = depth * (0.96 - 0.2 * depth / limit)
  const direction = hit.normal.clone().negate()
  if (pad && palm && grip > 0) {
    const tangent = palm.clone().sub(hit.point).projectOnPlane(hit.normal)
    const pull = Math.min(0.008, 0.55 * depth) * Math.min(1, grip)
    const distance = Math.sqrt(tangent.lengthSq() + 0.016 ** 2)
    direction.addScaledVector(tangent, pull / (amplitude * distance))
  }
  return { side: hit.side, point: hit.point, normal: hit.normal, amplitude,
    ...pressureProfile(hit.radius,depth,settings), direction, depth, radius:hit.radius }
}

// Closest point on a triangle, including edges. Interior hits matter here:
// some edges in the shirt are longer than a fingertip diameter.
function nearest(center, a, b, c, point, ab, ac, ap) {
  ab.subVectors(b, a)
  ac.subVectors(c, a)
  ap.subVectors(center, a)
  const u = ab.dot(ap), v = ac.dot(ap)
  if (u <= 0 && v <= 0) return point.copy(a)
  const x = u - ab.lengthSq(), y = v - ab.dot(ac)
  if (x >= 0 && y <= x) return point.copy(b)
  const tc = u * y - x * v
  if (tc <= 0 && u >= 0 && x <= 0) return point.copy(a).addScaledVector(ab, u / (u - x))
  const s = u - ab.dot(ac), t = v - ac.lengthSq()
  if (t >= 0 && s <= t) return point.copy(c)
  const tb = s * v - u * t
  if (tb <= 0 && v >= 0 && t <= 0) return point.copy(a).addScaledVector(ac, v / (v - t))
  const ta = x * t - s * y
  if (ta <= 0 && y >= x && s >= t) return point.lerpVectors(b, c, (y - x) / (y - x + s - t))
  const inv = 1 / (ta + tb + tc)
  return point.copy(a).addScaledVector(ab, tb * inv).addScaledVector(ac, tc * inv)
}

function patch(mesh) {
  const source = mesh.geometry, { bones, boneInverses } = mesh.skeleton
  const { skinIndex, skinWeight, position: base, normal: original } = source.attributes
  const vec = () => mesh.position.clone().setScalar(0)
  const matrix = () => mesh.matrixWorld.clone()
  const palette = new Map(), points = [], byIndex = []
  const masks = bones.map(bone => {
    const match = /^cf_s_b(?:ust0[123]|nip.*)_([LR])$/.exec(bone.name)
    return match ? bit(match[1]) : 0
  })
  for (let id = 0; id < base.count; id++) {
    let left = 0, right = 0
    for (let j = 0; j < 4; j++) {
      const side = masks[skinIndex.getComponent(id, j)]
      if (side === 1) left += skinWeight.getComponent(id, j)
      if (side === 2) right += skinWeight.getComponent(id, j)
    }
    if (left + right <= 0) continue
    const skin = []
    for (let j = 0; j < 4; j++) {
      const i = skinIndex.getComponent(id, j), w = skinWeight.getComponent(id, j)
      if (!w) continue
      if (!palette.has(i)) palette.set(i, matrix())
      skin.push({ w, m: palette.get(i).elements })
    }
    const p = {
      id, skin, mask: (left ? 1 : 0) | (right ? 2 : 0),
      L: smooth(Math.min(1, left * 2)), R: smooth(Math.min(1, right * 2)),
      world: vec(), displacement: vec(), load: vec(), release: 0,
      restNormal: vec(), bentNormal: vec(),
    }
    points.push(p)
    byIndex[id] = p
  }
  if (!points.length) throw new Error('No weighted chest vertices on ' + mesh.name)
  const faces = [], surface = [], a = vec(), b = vec(), c = vec(), fixed = vec()
  const vertex = i => source.index ? source.index.getX(i) : i
  function addNormal(attribute, key, { i, j, k }) {
    a.fromBufferAttribute(attribute, i)
    b.fromBufferAttribute(attribute, j).sub(a)
    c.fromBufferAttribute(attribute, k).sub(a)
    b.cross(c)
    byIndex[i]?.[key].add(b)
    byIndex[j]?.[key].add(b)
    byIndex[k]?.[key].add(b)
  }
  for (let f = 0; f < (source.index?.count ?? base.count); f += 3) {
    const i = vertex(f), j = vertex(f + 1), k = vertex(f + 2)
    const A = byIndex[i], B = byIndex[j], C = byIndex[k]
    if (!A && !B && !C) continue
    const face = { i, j, k, da: A?.displacement ?? fixed, db: B?.displacement ?? fixed, dc: C?.displacement ?? fixed }
    faces.push(face)
    addNormal(base, 'restNormal', face)
    // Divide the reference area vector by its squared length so a dot
    // product with the bent area gives a signed area ratio.
    if (b.lengthSq() > 1e-20) {
      face.area = b.clone().divideScalar(b.lengthSq())
      face.ab = vec().fromBufferAttribute(base, j).sub(a)
      face.ac = c.clone()
    }
    const mask = A && B && C && (A.mask & B.mask & C.mask)
    if (mask) surface.push({ a: A.world, b: B.world, c: C.world, mask })
  }
  for (const p of points) p.restNormal.normalize()

  // Use private geometry even if multiple characters share the asset.
  const geometry = source.clone()
  mesh.geometry = geometry
  const { position, normal } = geometry.attributes
  const toWorld = matrix(), inverse = matrix(), target = vec(), hit = vec()
  const dirty = []
  let active = false

  function sample(mask) {
    for (const p of points) {
      if ((p.mask & mask) || p.load.lengthSq()) mesh.getVertexPosition(p.id, p.world).applyMatrix4(mesh.matrixWorld)
    }
  }

  function collide({ side, finger, part = finger === 'palm' ? 'palm' : 'tip', position: center, radius }) {
    const mask = bit(side), point = vec(), direction = vec()
    // Search past the outside shell to handle a captured fingertip centre
    // inside the surface. This is a local signed distance, not a solid hull.
    let range = Math.max(radius, 0.026), best = range * range
    for (const face of surface) {
      if (!(mask & face.mask)) continue
      const { a: u, b: v, c: w } = face
      if (center.x + range < Math.min(u.x, v.x, w.x) || center.x - range > Math.max(u.x, v.x, w.x) ||
          center.y + range < Math.min(u.y, v.y, w.y) || center.y - range > Math.max(u.y, v.y, w.y) ||
          center.z + range < Math.min(u.z, v.z, w.z) || center.z - range > Math.max(u.z, v.z, w.z)) continue
      nearest(center, u, v, w, hit, a, b, c)
      const d2 = hit.distanceToSquared(center)
      if (!(d2 < best) || a.cross(b).lengthSq() < 1e-22) continue
      direction.copy(a).normalize()
      point.copy(hit)
      best = d2
      range = Math.sqrt(d2)
    }
    if (!direction.lengthSq()) return { side, finger, part, depth: 0 }
    const axial = a.subVectors(center, point).dot(direction)
    // At an open patch edge, a sphere can be behind the tangent plane but
    // entirely outside the chest. Only extend depth along its normal chord.
    const chordSq = radius * radius - Math.max(0, best - axial * axial)
    const depth = axial < 0 && chordSq > 0 ? Math.sqrt(chordSq) - axial : Math.max(0, radius - range)
    return { side, finger, part, depth, point, normal: direction, radius }
  }

  // Invert the linear part of the weighted skin transform per vertex. Taking
  // the inverse mesh transform alone makes dents drift as joints turn.
  function intoBindSpace(p, v) {
    const e = inverse.identity().elements
    for (let k = 0; k < 11; k++) e[k] = 0
    for (const { w, m } of p.skin) {
      for (let k = 0; k < 11; k++) e[k] += w * m[k]
    }
    if (Math.abs(inverse.determinant()) < 1e-9) return v.setScalar(0)
    return v.applyMatrix4(inverse.invert())
  }

  // Under a common displacement scale x, the projected area ratio of a
  // triangle is 1 + L*x + Q*x². Stop before its first crossing of 6%.
  // Use one limit for skin and garment to keep their contact coincident.
  function safeScale() {
    let scale = 1
    for (const { da, db, dc, ab, ac, area } of faces) {
      if (!area || !(da.lengthSq() || db.lengthSq() || dc.lengthSq())) continue
      a.subVectors(db, da)
      b.subVectors(dc, da)
      const linear = c.crossVectors(a, ac).dot(area) + c.crossVectors(ab, b).dot(area)
      const quadratic = c.crossVectors(a, b).dot(area)
      if (linear + quadratic > -0.94 && !(quadratic > 0 && linear < 0 && -linear < 2 * quadratic)) continue
      const disc = linear * linear - 4 * 0.94 * quadratic
      if (disc < 0) continue
      const denom = Math.sqrt(disc) - linear
      if (denom > 0) scale = Math.min(scale, 2 * 0.94 / denom)
    }
    return scale
  }

  function prepare(dt, contacts) {
    if (contacts.length) {
      toWorld.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse)
      for (const [i, m] of palette) {
        m.multiplyMatrices(toWorld, bones[i].matrixWorld).multiply(boneInverses[i]).multiply(mesh.bindMatrix)
      }
    }
    const attack = -Math.expm1(-85 * dt)
    active = false
    for (const p of points) {
      let sum = 0
      target.setScalar(0)
      for (const contact of contacts) {
        const { side, point, normal, direction, reachSq, amplitude } = contact
        if (!p[side]) continue
        const chordSq = p.world.distanceToSquared(point)
        if (chordSq >= reachSq) continue
        // Approximate squared arc length by its circular-section expansion
        // d² + h²/3. This follows curvature in world space on either mesh.
        const height = a.subVectors(p.world, point).dot(normal)
        const arcSq = chordSq + height * height / 3
        if (arcSq >= reachSq) continue
        const pressure = amplitude * pressureWeight(arcSq, contact) * p[side]
        if (pressure <= 1e-7) continue
        // A weighted mean keeps overlapping pads bounded, with a continuous
        // slope where two contacts exchange dominance.
        const weight = pressure * pressure * pressure
        sum += weight
        target.addScaledVector(direction, weight * pressure)
      }
      const { displacement, load } = p
      if (sum) {
        intoBindSpace(p, target.multiplyScalar(1 / sum))
        displacement.lerp(target, attack)
        load.copy(displacement)
        p.release = 0
      } else if (load.lengthSq()) {
        // Free response with zero initial speed, evaluated at absolute
        // release time. The small overshoot vanishes in under half a second.
        const t = p.release += dt
        const response = Math.exp(-22 * t) * (Math.cos(24 * t) + 22 / 24 * Math.sin(24 * t))
        if (t >= 0.48) load.setScalar(0)
        displacement.copy(load).multiplyScalar(response)
      } else continue
      if (!load.lengthSq()) continue
      active = true
      dirty.push(p)
    }
    return active ? safeScale() : 1
  }

  function write(scale) {
    if (!dirty.length) return
    for (const { id, displacement: d } of dirty) {
      position.setXYZ(id, base.getX(id) + d.x * scale, base.getY(id) + d.y * scale, base.getZ(id) + d.z * scale)
    }
    // Preserve authored shading. Add just the geometric normal change to the
    // original normal, leaving the rest of the mesh byte-for-byte intact.
    for (const p of points) p.bentNormal.setScalar(0)
    for (const face of faces) addNormal(position, 'bentNormal', face)
    for (const p of dirty) {
      const n = p.bentNormal.normalize().sub(p.restNormal).add(a.fromBufferAttribute(original, p.id)).normalize()
      normal.setXYZ(p.id, n.x, n.y, n.z)
    }
    position.needsUpdate = normal.needsUpdate = true
  }

  function restore() {
    if (!dirty.length) return
    for (const { id } of dirty) {
      position.copyAt(id, base, id)
      normal.copyAt(id, original, id)
    }
    dirty.length = 0
    position.needsUpdate = normal.needsUpdate = true
  }
  function reset() {
    restore()
    for (const p of points) {
      p.displacement.setScalar(0)
      p.load.setScalar(0)
      p.release = 0
    }
    active = false
  }
  function dispose() {
    if (mesh.geometry === geometry) mesh.geometry = source
    geometry.dispose()
    owners.delete(mesh)
  }
  // Measure the actual skinned result against the same pose before contact.
  // This excludes body motion, size changes and the four spring offsets.
  function measure(values) {
    values?.fill(0)
    let peak = 0
    for (const p of dirty) {
      mesh.getVertexPosition(p.id, target).applyMatrix4(mesh.matrixWorld)
      const d = target.distanceTo(p.world)
      if (values) values[p.id] = d
      peak = Math.max(peak, d)
    }
    return peak
  }
  // Static influence in the same vertex order as measure(). Keep zero
  // displacement distinct from vertices outside the contact patch.
  function coverage() {
    const weights = new Float32Array(base.count)
    for (const p of points) weights[p.id] = Math.max(p.L, p.R)
    return weights
  }
  return { sample, collide, prepare, write, restore, reset, dispose, measure, coverage, get active() { return active } }
}

/**
 * Attach after fitting the character. Restore before the host pose pass,
 * then update after skin matrices are current. Recreate on garment changes.
 * The contact probe is { side, finger, position: Vector3, radius: metres }.
 * Finger probes distinguish tip, distal, middle and base contacts. grip
 * (0..1) and palm (world Vector3) only steer the tangential motion. Palm
 * pressure requires a separate palm probe, omitted for finger-only grasps.
 * Optional targetDepth (metres) sets the peak commanded stroke per hand.
 * Signed overlap remains in depth. Only touching pads share the command.
 */
export function createContactLayer(model) {
  let settings = {}, strongest = null
  function configure(partial = {}) {
    const next = {...settings, ...partial}
    for (const [key,lo,hi] of [['localWeight',0,.65],['localRadius',.008,.04]]) {
      const value = next[key]
      if (value !== undefined && (!Number.isFinite(value) || value < lo || value > hi)) {
        throw new RangeError('Invalid contact setting ' + key)
      }
    }
    settings = next
  }
  const meshes = model.clothed && model.top ? [model.body, model.top] : [model.body]
  const patches = []
  function dispose() {
    for (const entry of patches) entry.dispose()
    patches.length = 0
  }
  try {
    for (const mesh of meshes) {
      if (!mesh?.isSkinnedMesh || owners.has(mesh)) throw new Error('Expected a free skinned mesh')
      patches.push(patch(mesh))
      owners.add(mesh)
    }
  } catch (error) {
    dispose()
    throw error
  }
  function restore() { for (const entry of patches) entry.restore() }
  function reset() { strongest = null; for (const entry of patches) entry.reset() }
  function update(dt, probes = []) {
    if (!patches.length) throw new Error('Contact layer disposed')
    if (!Number.isFinite(dt) || dt < 0) throw new RangeError('Expected elapsed seconds')
    let mask = 0, peaks
    for (const { position, radius, side, part, grip, palm, engagement, targetDepth } of probes) {
      if (!position?.isVector3 || !Number.isFinite(position.lengthSq()) || !Number.isFinite(radius) ||
          radius <= 0 || (side !== 'L' && side !== 'R') || (part !== undefined && !parts.includes(part)) ||
          (grip !== undefined && !Number.isFinite(grip)) ||
          (targetDepth !== undefined && (!Number.isFinite(targetDepth) || targetDepth<0)) ||
          (engagement !== undefined && (!Number.isFinite(engagement) || engagement<0 || engagement>1)) ||
          (palm != null && (!palm.isVector3 || !Number.isFinite(palm.lengthSq())))) {
        throw new TypeError('Invalid contact probe')
      }
      mask |= bit(side)
      if (targetDepth !== undefined) peaks ??= {L:0,R:0}
    }
    restore()
    strongest = null
    if (!mask && !patches.some(p => p.active)) return []
    for (const entry of patches) entry.sample(mask)
    const hits = probes.map(patches.at(-1).collide)
    // Keep pressure independent of the angle between the fingers and the
    // surface. Preserve the measured relative load along each finger and
    // never promote an unseated probe to contact or couple the two hands.
    if (peaks) {
      for (let i=0;i<hits.length;i++) {
        const h=hits[i]
        if (probes[i].targetDepth !== undefined && probes[i].engagement!==0) peaks[h.side]=Math.max(peaks[h.side],h.depth)
      }
      for (let i=0;i<hits.length;i++) {
        const h=hits[i], goal=probes[i].targetDepth
        if (goal !== undefined) h.appliedDepth=probes[i].engagement===0 ? 0 : goal*h.depth/Math.max(.00005,peaks[h.side])
      }
    }
    const contacts = []
    for (let i = 0; i < hits.length; i++) {
      if ((hits[i].appliedDepth ?? hits[i].depth) > 1e-7 && (probes[i].engagement ?? 1)>0) {
        const c = response(hits[i], probes[i], settings)
        contacts.push(c)
        if (!strongest || c.amplitude > strongest.amplitude) strongest = {depth:c.depth, radius:c.radius, amplitude:c.amplitude}
      }
    }
    let scale = 1
    for (const entry of patches) scale = Math.min(scale, entry.prepare(dt, contacts))
    for (const entry of patches) entry.write(scale)
    return hits
  }
  return { restore, update, reset, dispose, configure, get strongest(){return strongest},
    coverage() { return patches.at(-1)?.coverage() },
    measure(values) { return patches.at(-1)?.measure(values) ?? 0 } }
}
