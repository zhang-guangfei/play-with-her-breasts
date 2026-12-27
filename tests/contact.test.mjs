import test from 'node:test'
import assert from 'node:assert/strict'
import {
  Bone, BufferGeometry, Float32BufferAttribute, PlaneGeometry, Skeleton, SkinnedMesh,
  Uint16BufferAttribute, Vector3,
} from 'three'
import { character } from './character.mjs'
import { createContactLayer, pressureProfile, pressureWeight } from '../src/physics/contact.mjs'

const dt = 1 / 60
const world = (mesh, i) => mesh.getVertexPosition(i, new Vector3()).applyMatrix4(mesh.matrixWorld)
const xyz = (attribute, i) => new Vector3().fromBufferAttribute(attribute, i)
const probe = (position, finger = 'index', side = 'L', radius = .007) => ({ position, side, finger, radius })
const close = (a, b, tolerance = 1e-7) => assert.ok(Math.abs(a - b) < tolerance, `${a} ≠ ${b}`)

function fixture() {
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute([-.01, -.007, 0, .01, -.007, 0, 0, .011, 0], 3))
  g.setAttribute('skinIndex', new Uint16BufferAttribute(new Array(12).fill(0), 4))
  g.setAttribute('skinWeight', new Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4))
  g.computeVertexNormals()
  const body = new SkinnedMesh(g), bone = new Bone()
  bone.name = 'cf_s_bust01_L'
  body.add(bone)
  body.bind(new Skeleton([bone]))
  return { body, bone }
}

test('triangle interiors detect individual pads with no vertex inside the sphere', () => {
  const { body } = fixture()
  const layer = createContactLayer({ body })
  const probes = [
    probe(new Vector3(0, 0, .004)),
    probe(new Vector3(0, 0, .008), 'ring'),
    probe(new Vector3(0, 0, -.004), 'little'),
    probe(new Vector3(0, 0, .004), 'index', 'R'),
    probe(new Vector3(0, .021, -.003), 'thumb'),
  ]
  for (let i = 0; i < 3; i++) assert.ok(world(body, i).distanceTo(probes[0].position) > probes[0].radius)
  const hits = layer.update(dt, probes)
  close(hits[0].depth, .003)
  close(hits[1].depth, 0)
  close(hits[2].depth, .011)
  close(hits[3].depth, 0)
  close(hits[4].depth, 0)
  assert.deepEqual(hits.map(h => h.finger), probes.map(p => p.finger))
  assert.ok(world(body, 2).z < 0)
  layer.dispose()
})

test('fingers seating on a slope transfer weight gradually while retaining raw overlap', () => {
  const { body } = fixture()
  const layer = createContactLayer({ body })
  const origin=world(body,2)
  const tip=probe(origin.clone().add(new Vector3(0,0,-.009)))
  const depths=[0,.01,.5,1].map(engagement=>{
    layer.reset()
    const [hit]=layer.update(.3,[{...tip,engagement}])
    close(hit.depth,.016)
    return layer.measure()
  })
  close(depths[0],0)
  assert.ok(depths[1]>0 && depths[1]<.0002)
  assert.ok(depths[2]>.007 && depths[2]<depths[3])
  close(depths[3],.012516,1e-6)
  assert.throws(()=>layer.update(dt,[{...tip,engagement:NaN}]),TypeError)
  layer.dispose()
})

test('a pressure-controlled stroke scales touching pads together without inventing contact', () => {
  const {body}=fixture()
  const layer=createContactLayer({body})
  const pad=(depth,targetDepth=.008)=>({...probe(new Vector3(0,0,.007-depth)),targetDepth})
  for(const overlap of [.002,.014]) {
    layer.reset()
    const hits=layer.update(.2,[pad(overlap),pad(overlap/2),pad(-.001),{...pad(.016),engagement:0}])
    close(hits[0].depth,overlap)
    close(hits[0].appliedDepth,.008)
    close(hits[1].appliedDepth,.004)
    close(hits[2].appliedDepth,0)
    close(hits[3].appliedDepth,0)
    close(layer.strongest.depth,.008)
  }
  layer.reset()
  layer.update(.2,[pad(.01,0),pad(-.001)])
  assert.equal(layer.strongest,null)
  close(layer.measure(),0)
  assert.throws(()=>layer.update(dt,[pad(.002,NaN)]),TypeError)
  assert.throws(()=>layer.update(dt,[pad(.002,-.001)]),TypeError)
  layer.dispose()
})

test('skin rotations and non-uniform joint scaling preserve world-space depth', () => {
  const { body, bone } = fixture()
  const layer = createContactLayer({ body })
  const initial = world(body, 2)
  layer.update(dt, [probe(initial.clone())])
  const travel = initial.z - world(body, 2).z
  assert.ok(travel > .0045 && travel < .005, 'first step should ease toward the settled depth')
  layer.reset()
  bone.rotation.set(.25, .96, .27)
  bone.scale.set(1.3, .7, 1.5)
  bone.position.set(.1, 1.2, -.04)
  body.updateMatrixWorld(true)
  const rotated = world(body, 2)
  const n = new Vector3(0, 0, 1).applyQuaternion(bone.quaternion)
  const [hit] = layer.update(dt, [probe(rotated)])
  close(hit.depth, .007)
  close(rotated.sub(world(body, 2)).distanceTo(n.multiplyScalar(travel)), 0)
  layer.dispose()
})

test('all finger segments gather toward the projected palm, smoothly and without stacking', () => {
  const { body, bone } = fixture(), geometry = body.geometry
  bone.rotation.set(.35, -.63, .17)
  body.updateMatrixWorld(true)
  const layer = createContactLayer({ body })
  const origin = world(body, 2)
  const n = new Vector3(0, 0, 1).applyQuaternion(bone.quaternion)
  const tangent = new Vector3(1, 0, 0).applyQuaternion(bone.quaternion)
  const palm = origin.clone().addScaledVector(n, .035).addScaledVector(tangent, .04)
  const input = probe(origin.clone().addScaledVector(n, -.009))
  function sample(part, grip, count = 1, target = palm) {
    layer.reset()
    const probes = Array.from({ length: count }, () => ({ ...input, part, grip, palm: target }))
    const hits = layer.update(.3, probes)
    for (const hit of hits) {
      assert.equal(hit.part, part ?? 'tip')
      close(hit.depth, .016)
    }
    const delta = world(body, 2).sub(origin)
    close(delta.dot(n), part === 'palm' ? -.012922 : -.012516, 1e-6)
    return delta.dot(tangent)
  }
  const full = sample('tip', 1)
  assert.ok(full > .007 && full < .008)
  close(sample('distal', .75), full * .75)
  close(sample('middle', .5), full / 2)
  close(sample('base', 1), full)
  close(sample('tip', 0), 0)
  close(sample('palm', 1), 0)
  close(sample(undefined, 1, 16), full)
  close(sample('tip', 1, 1, origin.clone().addScaledVector(n, .1)), 0)
  close(sample('middle', 1, 1, origin.clone().addScaledVector(tangent, -.04)), -full)
  const [miss] = layer.update(dt, [{ ...probe(new Vector3(2, 0, 0)), part: 'base' }])
  assert.equal(miss.part, 'base')
  assert.equal(miss.depth, 0)
  layer.dispose()
  assert.equal(body.geometry, geometry)
  close(world(body, 2).distanceTo(origin), 0)
})

test('deep entries keep reporting measured depth while the commanded deformation stays bounded', () => {
  const { body } = fixture()
  const layer = createContactLayer({ body })
  const p = world(body, 2)
  const probeInside = probe(p.clone().add(new Vector3(0, 0, -.021)))
  for (const part of ['tip', 'distal', 'middle', 'base', 'palm']) {
    layer.reset()
    const [hit] = layer.update(.3, [{ ...probeInside, part, grip: 1, palm: p.clone().add(new Vector3(.08, 0, 0)) }])
    close(hit.depth, .028)
    const delta = world(body, 2).sub(p)
    close(delta.z, part === 'palm' ? -.01596 : -.01368)
    assert.ok(delta.length() <= .016)
  }
  layer.update(.5, [])
  close(layer.measure(), 0)
  assert.throws(() => layer.update(dt, [{ ...probeInside, grip: NaN }]))
  assert.throws(() => layer.update(dt, [{ ...probeInside, palm: new Vector3(0, NaN, 0) }]))
  layer.dispose()
})

function plane() {
  const geometry = new PlaneGeometry(.18, .04, 90, 4)
  const count = geometry.attributes.position.count
  const weights = new Float32Array(count * 4)
  for (let i = 0; i < count; i++) weights[4 * i] = 1
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(count * 4), 4))
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4))
  const body = new SkinnedMesh(geometry), bone = new Bone()
  bone.name = 'cf_s_bust02_L'
  body.add(bone)
  body.bind(new Skeleton([bone]))
  return { body, geometry, layer: createContactLayer({ body }), center: 91 * 2 + 45 }
}

test('adjustable pressure graph matches actual displacement and keeps a broad response', () => {
  const {body,layer,center}=plane()
  const tip=probe(new Vector3(0,0,-.005))
  function shape(localWeight,localRadius) {
    layer.reset()
    const config={localWeight,localRadius}
    layer.configure(config)
    layer.update(.3,[tip])
    const {amplitude,depth,radius}=layer.strongest
    const profile=pressureProfile(radius,depth,config)
    const values=[]
    for (let i=0;i<=40;i++) {
      const measured=-world(body,center+i).z/amplitude
      // The solver skips sub-0.1 µm displacements at the outer edge.
      close(measured,pressureWeight((i*.002)**2,profile),1e-7/amplitude+1e-6)
      values.push(measured)
    }
    return values
  }
  const soft=shape(0,.016), normal=shape(.34,.016), narrow=shape(.34,.009), firm=shape(.60,.016)
  assert.ok(soft[5]>normal[5] && normal[5]>firm[5] && normal[5]>narrow[5])
  close(normal[14],narrow[14])
  assert.ok(firm[14]>.15)
  assert.throws(()=>layer.configure({localRadius:0}),RangeError)
  assert.throws(()=>layer.configure({localWeight:NaN}),RangeError)
  layer.update(.5)
  assert.equal(layer.strongest,null)
  layer.dispose()
})

test('membrane tension spreads smoothly beyond the pad and expands under load', t => {
  const { body, layer, center } = plane()
  function profile(mm) {
    layer.reset()
    const input = probe(new Vector3(0, 0, (.007 - mm / 1000)))
    const [hit] = layer.update(.3, [input])
    close(hit.depth, mm / 1000)
    const values = Array.from({ length: 46 }, (_, i) => -1000 * world(body, center + i).z)
    close(layer.measure(), values[0] / 1000)
    for (let i = 1; i < values.length; i++) {
      assert.ok(values[i] <= values[i-1] && values[i] >= 0, 'radial response must decrease without a raised lip')
      assert.ok(values[i-1] - values[i] < .7, 'excess slope over a 2 mm edge')
      close(values[i], -1000 * world(body, center - i).z, 1e-5)
    }
    close(values[40], 0)
    return values
  }
  const light = profile(5), firm = profile(16)
  assert.ok(firm[0] > 12 && firm[0] < 13)
  assert.ok(firm[10] > 7 && firm[10] < 9)
  assert.ok(firm[20] > 3 && firm[20] < 4)
  assert.ok(firm[30] > .2 && firm[30] < .4)
  assert.ok(light[0] > 4 && light[0] < 5 && light[30] === 0)
  assert.ok(firm[20] / firm[0] > light[20] / light[0])
  t.diagnostic('16 mm probe, depths every 10 mm: ' + firm.filter((_,i)=>i%5===0).map(x=>x.toFixed(2)).join(', '))
  layer.update(.03)
  assert.ok(world(body,center+20).z < 0, 'the whole tension field should recover gradually')
  layer.update(.5)
  close(layer.measure(), 0)
  layer.dispose()
})

test('a grasp recruits tip, distal then middle without palm pressure until a palm pad is supplied', () => {
  const { body, geometry, layer, center } = plane()
  const slot = { tip: 0, distal: 10, middle: 24, base: 40, palm: 60 }
  const vertex = part => center + slot[part] / 2
  const rest = part => xyz(geometry.attributes.position, vertex(part))
  const delta = part => world(body, vertex(part)).sub(rest(part))
  const palm = rest('palm').add(new Vector3(0, 0, .012))
  function pad(part, depth, grip) {
    const radius = part === 'palm' ? .025 : .007
    const position = rest(part).add(new Vector3(0, 0, radius - depth))
    return { ...probe(position, part === 'palm' ? 'palm' : 'index', 'L', radius), part, grip, palm }
  }
  const light = [pad('tip', .006, .35), pad('distal', .004, .35), pad('middle', -.001, .35), pad('base', -.004, .35)]
  const parts = hits => hits.filter(h => h.depth > 0).map(h => h.part)
  assert.deepEqual(parts(layer.update(.3, light)), ['tip', 'distal'])
  // An adjacent vertex may now move without a direct contact on its pad.
  assert.ok(delta('tip').z < -.0048 && delta('tip').z > -.0053)
  assert.ok(delta('distal').z < -.0038 && delta('distal').z > -.0043)
  assert.ok(delta('middle').z < -.002 && delta('middle').z > -.0025)
  close(delta('palm').length(), 0)
  const strong = [pad('tip', .016, 1), pad('distal', .014, 1), pad('middle', .011, 1), pad('base', -.001, 1)]
  layer.update(.3, strong.slice(0, 2))
  const before = delta('middle')
  assert.deepEqual(parts(layer.update(.3, strong)), ['tip', 'distal', 'middle'])
  assert.ok(delta('middle').z < -.008 && delta('middle').z > -.009)
  assert.ok(delta('middle').z < before.z - .0004)
  assert.ok(delta('middle').x > .004 && delta('distal').x > .006)
  assert.ok(layer.measure() < .018)
  const indirect = delta('palm')
  assert.ok(indirect.z < -.001 && indirect.z > -.003)
  const wrap = [...strong, pad('palm', .013, 1)]
  assert.deepEqual(parts(layer.update(.3, wrap)), ['tip', 'distal', 'middle', 'palm'])
  assert.ok(delta('palm').z < indirect.z - .008 && delta('palm').z > -.011)
  close(delta('palm').x, 0, .00001)
  layer.dispose()
  assert.equal(body.geometry, geometry)
})

test('thin faces limit the displacement before two edges exchange orientation', () => {
  const { body } = fixture()
  const p = body.geometry.attributes.position
  p.setXYZ(0, -.007, 0, 0)
  p.setXYZ(1, .007, 0, 0)
  p.setXYZ(2, 0, .0004, 0)
  const height = p.getY(2)
  const layer = createContactLayer({ body })
  const pad = probe(world(body, 2).add(new Vector3(0, 0, -.009)))
  layer.update(.3, [{ ...pad, grip: 1, palm: new Vector3(0, -.04, 0) }])
  const ratio = (world(body, 2).y - world(body, 0).y) / height
  close(ratio, .06, 1e-5)
  assert.ok(layer.measure() > .001)
  layer.dispose()
})

test('recovery is time-based and a detached mesh retains its untouched buffers', () => {
  const { body } = fixture(), original = body.geometry
  const layer = createContactLayer({ body })
  assert.throws(() => createContactLayer({ body }))
  const input = probe(world(body, 2))
  function release(count) {
    layer.reset()
    layer.update(dt, [input])
    const pressed = world(body, 2).z
    layer.restore()
    close(world(body, 2).z, 0)
    layer.update(0, [input])
    close(world(body, 2).z, pressed)
    for (let j = 0; j < count; j++) layer.update(.03 / count, [])
    const z = world(body, 2).z
    assert.ok(z > pressed && z < 0)
    return z
  }
  close(release(1), release(6))
  layer.update(.1, [])
  assert.ok(world(body, 2).z > 0, 'small rebound above rest')
  layer.update(.5, [])
  close(world(body, 2).z, 0)
  assert.throws(() => layer.update(-1, []))
  assert.throws(() => layer.update(dt, [probe(new Vector3(NaN, 0, 0))]))
  layer.update(dt, [input])
  layer.dispose()
  layer.dispose()
  assert.equal(body.geometry, original)
  close(world(body, 2).z, 0)
  assert.throws(() => layer.update(dt, []))
})

function leftWeight(mesh, i) {
  const { skinWeight, skinIndex } = mesh.geometry.attributes
  let sum = 0
  for (let k = 0; k < 4; k++) {
    const name = mesh.skeleton.bones[skinIndex.getComponent(i, k)].name
    if (/^cf_s_b(ust|nip).*_L$/.test(name)) sum += skinWeight.getComponent(i, k)
  }
  return sum
}

function front(mesh) {
  const points = []
  for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
    if (leftWeight(mesh, i) > .5) points.push({ id: i, p: world(mesh, i) })
  }
  points.sort((a, b) => b.p.z - a.p.z)
  return points
}

test('character mesh: isolated fingers, local normals, shirt alignment and removal', async t => {
  const model = await character()
  const { body, top, root, bones } = model
  const originals = [body.geometry, top.geometry]
  const surface = front(top), first = surface[0]
  const second = surface.find(({ p }) => p.distanceTo(first.p) > .029)
  const index = probe(first.p.clone().add(new Vector3(0, 0, -.003)))
  const ring = probe(second.p.clone().add(new Vector3(0, 0, .002)), 'ring')
  const layer = createContactLayer(model)
  const weights = layer.coverage()
  assert.equal(weights.length, top.geometry.attributes.position.count)
  assert.ok(weights[first.id]>0 && weights.includes(0))
  assert.ok(weights.every(w=>w>=0 && w<=1))
  assert.equal(layer.measure(),0)
  const hits = layer.update(dt, [index, ring])
  assert.ok(hits[0].depth > .009 && hits[0].depth < .011)
  assert.ok(hits[1].depth > .004 && hits[1].depth < .007)
  assert.ok(world(top, first.id).distanceTo(first.p) > .006)
  const ringDisplacement = world(top, second.id).distanceTo(second.p)
  assert.ok(ringDisplacement > .003)
  layer.reset()
  layer.update(dt, [index])
  const measured = new Float32Array(top.geometry.attributes.position.count)
  const maximum = layer.measure(measured)
  close(measured[first.id],world(top,first.id).distanceTo(first.p),1e-7)
  close(maximum,Math.max(...measured),1e-7)
  assert.ok(maximum>.005 && maximum<hits[0].depth)
  const adjacent = world(top, second.id).distanceTo(second.p)
  assert.ok(adjacent > .001 && adjacent < ringDisplacement * .6, 'indirect movement without the second pad')
  for (const [k, mesh] of [body, top].entries()) {
    const { position, normal } = mesh.geometry.attributes
    const src = originals[k].attributes
    let moved = 0, changed = 0, peak = 0
    for (let i = 0; i < position.count; i++) {
      const d = xyz(position, i).distanceTo(xyz(src.position, i))
      const dn = xyz(normal, i).distanceTo(xyz(src.normal, i))
      if (!d && !dn) continue
      assert.ok(leftWeight(mesh, i) > 0, 'affected an unrelated vertex')
      if (d > 1e-6) moved++
      if (dn > 1e-3) changed++
      close(xyz(normal, i).length(), 1, 1e-6)
      peak = Math.max(peak, d)
    }
    assert.ok(moved > 400 && moved < 650 && peak > .005 && peak < .007 && changed > 400)
    t.diagnostic(`${mesh.name} moved ${moved}, normal changes ${changed}, peak ${(1000 * peak).toFixed(2)} mm`)
  }
  layer.restore()
  assert.deepEqual(layer.coverage(),weights)
  close(layer.measure(measured),0)
  assert.equal(Math.max(...measured),0)
  for (const [i, mesh] of [body, top].entries()) {
    for (const key of ['position', 'normal']) assert.deepEqual(mesh.geometry.attributes[key].array, originals[i].attributes[key].array)
  }
  layer.update(dt, [index])
  layer.dispose()
  assert.equal(body.geometry, originals[0])
  assert.equal(top.geometry, originals[1])

  // Change the rig before rebinding. With the garment hidden, only body
  // triangles participate, and the garment geometry stays with its owner.
  bones.get('cf_j_bust01_L').position.z += .015
  root.updateMatrixWorld(true)
  model.clothed = false
  const skin = front(body)[0]
  const next = createContactLayer(model)
  assert.equal(next.coverage().length,body.geometry.attributes.position.count)
  assert.ok(next.coverage()[skin.id]>0)
  const [hit] = next.update(dt, [probe(skin.p, 'palm', 'L', .025)])
  close(hit.depth, .025)
  assert.ok(world(body, skin.id).distanceTo(skin.p) > .01)
  assert.equal(top.geometry, originals[1])
  next.dispose()
  assert.equal(body.geometry, originals[0])
  close(world(body, skin.id).distanceTo(skin.p), 0)
})

test('character mesh: overlapping pads gather locally without inverting triangles', async t => {
  const model = await character()
  const { body, top } = model
  const original = [body.geometry, top.geometry]
  const points = front(top), center = points[0].p
  const palm = center.clone().add(new Vector3(.03, -.035, .012))
  const probes = [[0, 0], [-.015, .009], [.015, .005], [-.02, -.015], [.02, -.017]].map(([x, y], i) => {
    const goal = center.clone().add(new Vector3(x, y, 0))
    const { p } = points.reduce((a, b) => a.p.distanceToSquared(goal) < b.p.distanceToSquared(goal) ? a : b)
    const part = ['tip', 'distal', 'middle', 'tip', 'base'][i]
    return { ...probe(p.clone().add(new Vector3(0, 0, -.009)), i < 3 ? 'index' : 'ring'), part, palm, grip: 1 }
  })
  const layer = createContactLayer(model)
  layer.update(.3, probes.map(p => ({ ...p, grip: 0 })))
  const before = world(top, points[0].id)
  layer.reset()
  const hits = layer.update(.3, probes)
  assert.ok(hits.every(h => h.depth > .012))
  const pull = world(top, points[0].id).sub(before)
  assert.ok(pull.dot(palm.clone().sub(center).normalize()) > .005)
  assert.ok(pull.length() <= .00801 && layer.measure() < .020)
  for (const [k, mesh] of [body, top].entries()) {
    const src = original[k].attributes, { position, normal } = mesh.geometry.attributes
    for (let i = 0; i < position.count; i++) {
      if (leftWeight(mesh, i) > 0) continue
      assert.ok(xyz(position, i).equals(xyz(src.position, i)))
      assert.ok(xyz(normal, i).equals(xyz(src.normal, i)))
    }
    const { index } = mesh.geometry
    const a = new Vector3(), b = a.clone(), c = a.clone(), n = a.clone()
    function area(attr, i) {
      a.fromBufferAttribute(attr, index.getX(i))
      b.fromBufferAttribute(attr, index.getX(i + 1)).sub(a)
      c.fromBufferAttribute(attr, index.getX(i + 2)).sub(a)
      return b.cross(c)
    }
    let min = 1
    for (let i = 0; i < index.count; i += 3) {
      n.copy(area(src.position, i))
      if (n.lengthSq() < 1e-20) continue
      min = Math.min(min, n.dot(area(position, i)) / n.lengthSq())
    }
    assert.ok(min > .059, `inverted or collapsed triangle, projected area ratio ${min}`)
    t.diagnostic(`${mesh.name} minimum signed area ratio ${min.toFixed(3)}`)
  }
  t.diagnostic(`grip shift at centre ${(pull.length() * 1000).toFixed(2)} mm`)
  layer.dispose()
  assert.equal(body.geometry, original[0])
  assert.equal(top.geometry, original[1])
})

test('character mesh: five fingers retain distinct distal and middle loads on the curved shirt', async () => {
  const model = await character()
  const { top } = model
  const points = front(top), center = points[0].p
  const layer = createContactLayer(model)
  const palm = center.clone().add(new Vector3(-.005, -.05, .014))
  function anchor(x, y) {
    const goal = center.clone().add(new Vector3(x, y, 0))
    return points.reduce((a, b) => a.p.distanceToSquared(goal) < b.p.distanceToSquared(goal) ? a : b).p
  }
  // Fixed input locations separate the contact response from changes in IK.
  const fingers = ['thumb', 'index', 'middle', 'ring', 'little']
  function pads(grip) {
    const depths = [.016 * grip, .014 * grip, .02 * (grip - .5), -.01]
    return fingers.flatMap((finger, i) => ['tip', 'distal', 'middle', 'base'].map((part, j) => {
      const p = anchor((i - 2) * .012, .015 - j * .012)
      return { ...probe(p.clone().add(new Vector3(0, 0, .007 - depths[j])), finger), part, palm, grip }
    }))
  }
  function sample(inputs, expectedCount) {
    layer.reset()
    const hits = layer.update(.3, inputs)
    assert.equal(hits.filter(h => h.depth > .00005).length, expectedCount)
    assert.ok(layer.measure() < .020)
    return points.map(({ id }) => world(top, id))
  }
  const change = (a, b) => Math.max(...a.map((p, i) => p.distanceTo(b[i])))
  const light = pads(.4), heavy = pads(1)
  const tip = sample(light.filter(p => p.part === 'tip'), 5)
  const distal = sample(light, 10)
  const withoutMiddle = sample(heavy.filter(p => p.part !== 'middle'), 10)
  const grasp = sample(heavy, 15)
  const wrap = sample([...heavy, probe(anchor(-.005, -.03).clone().add(new Vector3(0, 0, .015)), 'palm', 'L', .025)], 16)
  // Each added pad must move the already tensioned surface measurably.
  assert.ok(change(tip, distal) > .001)
  assert.ok(change(withoutMiddle, grasp) > .002)
  assert.ok(change(grasp, wrap) > .005)
  layer.dispose()
})
