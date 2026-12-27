import {
  Bone, BufferGeometry, Float32BufferAttribute, Group, Matrix4, Quaternion, ShaderMaterial,
  Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3,
} from 'three'
import {registerHandShadow} from '../render/hand-shadow.mjs'
import {wrapPalm,followPalm} from './palm-fit.mjs'

const fingers = ['thumb', 'index', 'middle', 'ring', 'little']
const up = new Vector3(0, 1, 0)
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const mix = (a, b, t) => a + (b - a) * t
const smooth = t => t * t * (3 - 2 * t)

function material(sign) {
  return new ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: {signX: {value: sign}, alpha: {value: .62}, heatOverlay: {value: false}},
    vertexShader: `
      #include <skinning_pars_vertex>
      uniform float signX;
      varying vec3 vNormal, vEye;
      varying float vFade;
      void main(){
        #include <beginnormal_vertex>
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        #include <begin_vertex>
        #include <skinning_vertex>
        #include <project_vertex>
        vNormal = normalMatrix * objectNormal;
        vEye = -mvPosition.xyz;
        vFade = signX * position.x;
      }`,
    fragmentShader: `
      uniform float alpha;
      uniform bool heatOverlay;
      varying vec3 vNormal, vEye;
      varying float vFade;
      void main(){
        vec3 n = normalize(vNormal);
        float fade = smoothstep(-.025, .021, vFade);
        if (fade < .01 || alpha <= .0001) discard;
        float light = .82 + .18 * dot(n, normalize(vec3(-.34, .65, .68)));
        float rim = pow(1. - clamp(dot(n, normalize(vEye)), 0., 1.), 1.8);
        vec3 jade = vec3(.78, 1., .95) * light;
        vec3 color = mix(jade, vec3(.025, .94, .87), rim);
        // Cool green is also a heat scale colour. In overlay mode keep
        // the centres clear and outline each finger with an indigo rim.
        if (heatOverlay) color = mix(vec3(light),vec3(.03,.045,.22),smoothstep(.04,.55,rim));
        gl_FragColor = vec4(color, alpha * (1. + (1. - alpha) * rim) * fade);
        #include <colorspace_fragment>
      }`,
  })
}

// Sample the fitted 0000 body once, in a metre-based wrist frame. Keep the
// hand triangles, their original blend weights and a fading cuff. Rebinding
// to independent joints keeps all further posing off the character.
function makeHand({body, bones}, side) {
  const sign = side === 'L' ? 1 : -1
  const wrist = bones.get('cf_j_hand_' + side)
  const frame = new Matrix4().compose(wrist.getWorldPosition(new Vector3()),
    wrist.getWorldQuaternion(new Quaternion()), new Vector3(1, 1, 1)).invert()
  const joints = [new Bone()], pivots = [new Vector3()]
  const names = new Map(), groups = Array.from({length: 16}, () => [])
  joints[0].name = 'wrist'
  for (const finger of fingers) {
    for (let i = 1; i <= 3; i++) {
      const suffix = finger + '0' + i + '_' + side
      const node = bones.get('cf_j_' + suffix)
      const pivot = node.getWorldPosition(new Vector3()).applyMatrix4(frame)
      const joint = new Bone(), parent = i === 1 ? 0 : joints.length - 1
      joint.name = finger + i
      joint.position.subVectors(pivot, pivots[parent])
      joints[parent].add(joint)
      names.set('cf_s_' + suffix, joints.length)
      joints.push(joint)
      pivots.push(pivot)
    }
  }
  const {skinIndex, skinWeight} = body.geometry.attributes
  const source = body.skeleton.bones.map(({name}) => {
    if (name === 'cf_s_hand_' + side || name === 'cf_s_forearm03_' + side) return 0
    return names.get(name) ?? -1
  })
  const lookup = new Int32Array(skinIndex.count).fill(-1)
  const positions = [], indices = [], weights = [], triangles = [], p = new Vector3()
  for (let i = 0; i < skinIndex.count; i++) {
    let best = 0
    for (let j = 1; j < 4; j++) {
      if (skinWeight.getComponent(i, j) > skinWeight.getComponent(i, best)) best = j
    }
    const group = source[skinIndex.getComponent(i, best)]
    if (group < 0) continue
    body.getVertexPosition(i, p).applyMatrix4(body.matrixWorld).applyMatrix4(frame)
    lookup[i] = positions.length / 3
    groups[group].push(lookup[i])
    positions.push(p.x, p.y, p.z)
    for (let j = 0; j < 4; j++) {
      indices.push(Math.max(0, source[skinIndex.getComponent(i, j)]))
      weights.push(skinWeight.getComponent(i, j))
    }
  }
  const src = body.geometry.index.array
  for (let i = 0; i < src.length; i += 3) {
    const a = lookup[src[i]], b = lookup[src[i + 1]], c = lookup[src[i + 2]]
    if (a >= 0 && b >= 0 && c >= 0) triangles.push(a, b, c)
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4))
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4))
  geometry.setIndex(triangles)
  geometry.computeVertexNormals()
  const mesh = new SkinnedMesh(geometry, material(sign))
  mesh.name = 'LabHand_' + side
  mesh.add(joints[0])
  mesh.bind(new Skeleton(joints))
  mesh.frustumCulled = false
  mesh.visible = false
  mesh.renderOrder = 20
  // Draw only the nearest translucent surface. Without this prepass a
  // folded fingertip shows through the back of the hand as a bright stripe.
  const depth = new SkinnedMesh(geometry, mesh.material.clone())
  depth.material.uniforms.alpha = mesh.material.uniforms.alpha
  depth.material.colorWrite = false
  depth.material.depthWrite = true
  depth.bind(mesh.skeleton, mesh.bindMatrix)
  depth.frustumCulled = false
  depth.renderOrder = 19
  mesh.add(depth)
  const rest = i => new Vector3().fromBufferAttribute(geometry.attributes.position, i)
  // Centre of the 0000 palmar pad. The lowest vertex of the rest hand
  // belongs to the thumb web and would hold the palm off the surface.
  const heel = new Vector3(sign * .033, -.0215, -.004)
  // Sample separate patches on each phalanx. Exclude the very end rows,
  // where adjacent segments share skin weights and would count twice.
  const sections = [], tips = []
  for (const [f, finger] of fingers.entries()) {
    for (const [j, part] of ['base', 'middle', 'distal'].entries()) {
      const index = 1 + f * 3 + j
      const axis = j === 2 ? pivots[index].clone().sub(pivots[index - 1])
        : pivots[index + 1].clone().sub(pivots[index])
      const along = i => rest(i).sub(pivots[index]).dot(axis) / axis.lengthSq()
      const extent = j === 2 ? Math.max(...groups[index].map(along)) : 1
      // Split the final bone's surface into three disjoint patches. Some
      // vertices at the DIP crease are already weighted to the last bone.
      if (j === 2) tips.push(groups[index].filter(i => along(i) > .54 * extent))
      const rows = groups[index].filter(i => j === 2 ? along(i) > .18 * extent && along(i) <= .54 * extent
        : along(i) > .38 && along(i) < 1.02)
      if (j === 1) {
        const crease = pivots[index + 1], next = groups[index + 1]
        const offset = id => rest(id).sub(crease).dot(axis) / axis.lengthSq()
        const edge = .18 * Math.max(...next.map(offset))
        for (const id of next) if (offset(id) <= edge) rows.push(id)
      }
      const radius = clamp(axis.length() * .29, .0055, .008)
      const points = (rows.length ? rows : groups[index]).map(i => ({i, point: new Vector3()}))
      sections.push({finger, part, radius, points})
    }
  }
  const caps = tips.map(rows => rows.map(() => new Vector3()))
  // Local flexion axes are perpendicular to the actual shaft in the palm
  // plane. This also accounts for the thumb's oblique metacarpal.
  const axes = pivots.map((pivot, j) => {
    if (!j) return null
    const forward = pivot.clone().sub(pivots[j - 1])
    // The thumb has its own oblique hinge. The other four hinge axes
    // follow the transverse crease, allowing slight anatomical variation.
    return new Vector3(forward.z * (j <= 3 ? 1 : .3), 0, -forward.x).normalize()
  })
  // Reuse the skinned vertex groups for the final clearance pass. Include
  // the thumb web, proximal knuckles and the non-fading part of the cuff.
  const patches = [groups[0].filter(i=>sign*positions[3*i]>-.012),
    ...fingers.map((_,i)=>groups.slice(1+3*i,4+3*i).flat())]
    .map(ids=>ids.map(id=>({id,point:new Vector3()})))
  // Each finger patch is ordered from the base to the tip. The proximal
  // segment can already touch while both outer segments are still clear.
  const pads=fingers.map((_,i)=>patches[i+1].slice(groups[1+3*i].length))
  const sites={palm:patches[0].filter(({id})=>Math.abs(positions[3*id]*sign-.033)<.022)}
  const skin=patches.flat()
  const lookupPatch=new Map(skin.map(v=>[v.id,v]))
  for (const [i,finger] of fingers.entries()) {
    sites[finger]={tip:tips[i].map(id=>lookupPatch.get(id))}
  }
  for (const {finger,part,points} of sections) sites[finger][part]=points.map(({i})=>lookupPatch.get(i))
  const hand={mesh, depth, sign, joints, tips, pivots, heel, sections, caps, axes, patches, pads, skin, sites}
  registerHandShadow(hand)
  return hand
}

// At a fixed spread and interphalangeal curl, each skinned distal cap
// rotates rigidly about the proximal joint. Solve for the lowest vertex
// against a local tangent plane. A soft average keeps the pad from jumping
// between adjacent vertices when the contact rolls around a fingertip.
function flex({base, cap, pivot, sign, radius, finger}, plane, angleOverride) {
  let low = -1.35, high = .85, reach = 0
  for (const p of cap) {
    const dx = sign * (p.x - pivot.x), dy = p.y - pivot.y
    if (dx * dx + dy * dy > reach) {
      reach = dx * dx + dy * dy
      low = Math.max(-1.35, Math.atan2(-dx, -dy))
    }
  }
  function lowest(angle) {
    const sin = sign * Math.sin(angle), cos = Math.cos(angle)
    let floor = Infinity
    for (const p of cap) floor = Math.min(floor, pivot.y + sin * (p.x - pivot.x) + cos * (p.y - pivot.y))
    return floor
  }
  for (let n = 0; angleOverride === undefined && n < 16; n++) {
    const angle = (low + high) / 2
    if (lowest(angle) < plane) low = angle
    else high = angle
  }
  const angle = angleOverride ?? (low + high) / 2
  base.rotation.z = sign * angle
  const floor = lowest(angle), sin = sign * Math.sin(angle), cos = Math.cos(angle)
  let x = 0, z = 0, weight = 0
  for (const p of cap) {
    const dx = p.x - pivot.x, dy = p.y - pivot.y
    const w = Math.max(0, floor + .0025 - (pivot.y + sin * dx + cos * dy))
    x += w * (pivot.x + cos * dx - sin * dy)
    z += w * p.z
    weight += w
  }
  return {finger, part: 'tip', position: new Vector3(x / weight, floor + radius, z / weight), radius}
}

// Sample the currently posed skin, including vertices blended across two
// joints. The returned sphere touches the low side of the sampled patch.
function segmentPads({mesh, sections}, mode) {
  return sections.filter(s => mode !== 'multi' || s.part !== 'base').map(({finger, part, radius, points}) => {
    let floor = Infinity
    for (const {i, point} of points) floor = Math.min(floor, mesh.getVertexPosition(i, point).y)
    const position = new Vector3()
    let total = 0
    for (const {point: p} of points) {
      // At deep flexion, a broader average cuts across the knuckle.
      const w = Math.max(0, floor + .00055 - p.y)
      position.addScaledVector(p, w)
      total += w
    }
    position.multiplyScalar(1 / total)
    position.y = floor + radius
    return {finger, part, position, radius}
  })
}

// A tip alone can touch while the pad by the last joint remains suspended.
// Sample that pad and the middle segment against the same posed surface.
// Roll the whole finger at the MCP within its reach, without straightening
// its two flexed phalanges to force all contacts onto a single plane.
function seatFingers(hand, contacts, segments, normal, fit, pressure) {
  const {mesh, state, sign} = hand
  const load = smooth(clamp((pressure - .18) / .4, 0, 1))
  let changed = false
  for (const [i, bend] of state.bends.entries()) {
    const tip = contacts[i]
    let demand = 0, limit = .27
    for (const pad of [tip, ...segments.filter(p => p.finger === tip.finger && p.part !== 'base')]) {
      const p = pad.position.clone()
      p.y -= pad.radius
      const lever = Math.max(.024, Math.abs(p.x - bend.pivot.x))
      const gap = fit(p.applyMatrix4(mesh.matrixWorld), normal)
      if (!Number.isFinite(gap)) continue
      const depth = pad.part === 'tip' ? .009 * pressure : mix(.01,.006,load) * pressure
      const weight = pad.part === 'middle' ? load : 1
      demand = Math.max(demand, weight * (gap + depth) / (lever + .012))
      limit = Math.min(limit, (gap + .0155 * pressure + .0075) / lever)
    }
    const extra = clamp(Math.min(demand, limit), 0, .27) * smooth(Math.min(1, pressure * 6))
    if (extra > 1e-5) {
      contacts[i] = flex(bend, 0, sign * bend.base.rotation.z - extra)
      changed = true
    }
  }
  if (changed) mesh.updateMatrixWorld(true)
  return changed
}

// Side push: the web stays open between the extended thumb and the index.
// The wrist frame is mirrored, and the phalanges trail each other slightly.
// Collision sites for this pose are sampled from the posed skin in support.
function openWeb({joints, sign, heel}, spread, pressure) {
  const joint=(id,y,z)=>joints[id].rotation.set(0,sign*y,sign*z,'ZYX')
  const load=pressure-.65
  joint(1,-.26-.12*(spread-.8),.68-.055*load)
  joint(2,-.08,.12-.06*load)
  joint(3,0,-.08-.055*load)
  for (let i=0;i<4;i++) {
    const base=4+i*3
    joint(base,[-.14,-.04,-.025,-.06][i]+(spread-.8)*[-.07,-.02,.03,.09][i],
      [-.075,-.225,-.39,-.42][i]-.08*load)
    joint(base+1,0,-.21-.03*i-.11*load)
    joint(base+2,0,-.13-.02*i-.07*load)
  }
  return {contacts:[],anchor:heel,rotations:joints.map(b=>b.quaternion.clone())}
}

// Local Y points out of the garment. The wrist stays at a fixed tangential
// offset from the pick as the fingers close, even if individual pads slide.
function fitGesture({mesh, sign, joints, tips, pivots, heel, caps, axes}, mode, grip, spread, pressure, breath, clothed, roll) {
  for (const joint of joints) joint.quaternion.identity()
  // In the open hand the thenar edge is lower than the palm centre.
  // Roll into the centre as the grip closes so the actual palm still
  // touches the surface after it yields under the broader palm probe.
  const palmDepth = heel.y + .0057 * smooth(Math.min(1, 1.8 * grip))
  const plane = mode === 'single' ? mix(-.064, -.057, pressure) : mode === 'multi' ? -.04 : palmDepth
  // Start from the resting cascade. Reserve the stronger curl for the
  // second half of the stroke so the tips can settle before the knuckles.
  const close = smooth(mode === 'palm' ? mix(.72 * pressure, .6 + .4 * pressure, grip)
    : mode === 'multi' ? .8 * pressure + .2 * grip : pressure) ** 2
  const contacts = [], bends = []
  for (const [i, finger] of fingers.entries()) {
    const root = 1 + i * 3
    const [base, middle, tip] = joints.slice(root, root + 3)
    if (mode === 'single' && finger !== 'index') {
      const angles = i === 0 ? [.08, -.36, -.21] : [-1.01, -1.50, -.88]
      base.rotation.set([0, 0, 0, -.12, -.4][i], 0, sign * angles[0], 'XYZ')
      middle.rotation.z = sign * angles[1]
      tip.rotation.z = sign * angles[2]
      continue
    }
    // Spread determines a fixed fan. Pressure curls the two phalanges in
    // the sagittal plane without squeezing the fingers together sideways.
    // Keep a dedicated first web space during a finger grasp. The thumb
    // opens from its base and the index follows the other long fingers.
    // Give the thumb a larger arc without closing the web at low spread.
    // Preserve the original default stance on both garment surfaces.
    const thumbFan = mode === 'multi' ? (clothed ? .06 : .03) : -.019
    const splay = mode === 'single' ? 0 : i===0 ? thumbFan+.07*(spread-.8)+.14*(spread**7-.8**7) :
      mix([0, -.085, -.015, .07, .13][i], [0, .025, .01, -.025, -.035][i], spread)
    // The thumb has a shorter MCP/IP arc. The index extends a little
    // farther when pointing but retains a soft bend in both joints.
    const restBend = mode === 'single' ? .28 : [.26, .46, .5, .54, .58][i]
    const restEnd = mode === 'single' ? .15 : [.17, .24, .27, .29, .31][i]
    const idle = breath * (.6 + .1 * i)
    // A sliding pad rolls as the surface falls away or rises. Deliberately
    // keep this separate from splay, including for the pointing finger.
    const flexion = roll * (i===0 ? -.45 : .65+.09*i) * (1-.6*close)
    const curl = mix(restBend + idle, [.49, .83, .88, .92, .95][i], close)+flexion
    const distal = mix(restEnd + .55 * idle, [.36, .44, .48, .52, .56][i], close)+.5*flexion
    base.rotation.set(0, -sign * splay, 0, 'ZYX')
    middle.quaternion.setFromAxisAngle(axes[root + 1], curl)
    tip.quaternion.setFromAxisAngle(axes[root + 2], distal)
  }
  mesh.updateMatrixWorld(true)
  for (const [i, finger] of fingers.entries()) {
    if (mode === 'single' && finger !== 'index') continue
    const root = 1 + i * 3
    const cap = caps[i]
    tips[i].forEach((id, k) => mesh.getVertexPosition(id, cap[k]))
    const pivot = pivots[root]
    const radius = clamp(pivots[root + 2].distanceTo(pivots[root + 1]) * .29, .005, .008)
    const bend = {base: joints[root], cap, pivot, sign, radius, finger}
    bends.push(bend)
    contacts.push(flex(bend, plane))
  }
  // The thumb is much shorter than the other fingers. Put the apex at
  // knuckle level so its second segment can also reach the curved surface.
  const anchor = new Vector3(.038 * sign, plane, .0005)
  if (mode === 'single') anchor.copy(contacts[0].position)
  if (mode === 'palm') {
    anchor.copy(heel)
    contacts.push({finger: 'palm', part: 'palm', position: new Vector3(anchor.x, plane + .025, anchor.z), radius: .025})
  }
  anchor.y = plane
  return {contacts, bends, anchor, rotations: joints.map(joint => joint.quaternion.clone())}
}

export function createHands(model) {
  model.root.updateMatrixWorld(true)
  const root = new Group()
  // Public sides name the character's contact patch. Facing the character,
  // our left hand reaches their right side. Keep the original hand mesh,
  // bone axes and finger names together, even after orbiting the camera.
  const hands = {L: makeHand(model, 'R'), R: makeHand(model, 'L')}
  for (const hand of Object.values(hands)) root.add(hand.mesh)
  let disposed = false, opacity = .62
  function fade(side, weight) {
    const hand = hands[side]
    hand.weight = clamp(weight, 0, 1)
    hand.mesh.material.uniforms.alpha.value = opacity * hand.weight
  }
  function setOpacity(value,heatOverlay=false) {
    if (!Number.isFinite(value)) return
    opacity = clamp(value, 0, 1)
    for (const side of ['L','R']) {
      hands[side].mesh.material.uniforms.heatOverlay.value=heatOverlay
      fade(side, hands[side].weight ?? 1)
    }
  }
  function pose(side, mode, position, normal, pressure = 0, fit,
    {grip = mode === 'multi' ? pressure : 0, spread = .8, tangent, restPhase = 0, air = 0, roll = 0} = {}) {
    if (disposed) throw new Error('Hands are disposed')
    const hand = hands[side], {mesh, sign, joints} = hand
    pressure = clamp(pressure, 0, 1)
    grip = mode === 'single' ? 0 : clamp(grip, 0, 1)
    spread = clamp(spread, 0, 1)
    // The independent hand has no metacarpal bones. Approximate their
    // short palmar arc by rolling the ulnar knuckles about the wrist.
    // Always rebuild from the bind pose, including on a tool change.
    if (mode === 'web' || hand.mode === 'web' || hand.wrapState?.mode) {
      if(hand.wrapState) {
        hand.wrapState.flexWrist(0)
        hand.wrapState.mode=null
      }
      for (const [j, base] of [7, 10, 13].entries()) {
        const p = joints[base].position.copy(hand.pivots[base])
        if (mode === 'web') {
          const angle = [.035, .13, .16][j] * (.7 + .45 * pressure)
          p.applyAxisAngle(new Vector3(0, 0, -sign), angle)
        }
      }
    }
    // restPhase is elapsed time in seconds. Loaded contacts are completely
    // independent of the clock, including a held grip at zero pressure.
    const breath = pressure || grip ? 0 : .014 * Math.sin(restPhase * Math.PI / 2)
    if (!hand.state || hand.mode !== mode || hand.grip !== grip || hand.spread !== spread ||
      hand.pressure !== pressure || hand.breath !== breath || hand.clothed !== model.clothed || hand.roll !== roll) {
      hand.state = mode === 'web' ? openWeb(hand,spread,pressure)
        : fitGesture(hand, mode, grip, spread, pressure, breath, model.clothed, roll)
      Object.assign(hand, {mode, grip, spread, pressure, breath, clothed:model.clothed, roll})
    }
    const state = hand.state
    joints.forEach((joint, i) => joint.quaternion.copy(state.rotations[i]))
    const y = normal.clone().normalize()
    if (y.lengthSq() < 1e-8) y.set(0, 0, 1)
    const x = tangent?.isVector3 ? tangent.clone().multiplyScalar(sign).projectOnPlane(y) : new Vector3()
    if (x.lengthSq() < 1e-8) x.set(.25, sign, 0).projectOnPlane(y)
    if (x.lengthSq() < 1e-8) x.set(0, 0, sign).projectOnPlane(y)
    x.normalize()
    const matrix = new Matrix4().makeBasis(x, y, x.clone().cross(y))
    const origin = position.clone().sub(state.anchor.clone().applyMatrix4(matrix))
    // Seat the shorter outer fingers on the curved flank. Translate the
    // whole arch towards the thumb, keeping the pick under the palm. Never
    // shift the single point or the explicit lift/gather wrist frames.
    const front = fit && !tangent && mode !== 'single'
    const fullness = front ? smooth(Math.min(1, model.shape.body3 / .82)) : 0
    if (front) {
      const inward = model.clothed ? .014 : .0165
      const small = mode === 'multi' ? model.clothed ? .014 : .004 : 0
      const size=model.shape.body3
      const thumbRoom=mode==='multi' ? model.clothed ? .004 : .008*size*(1-size) : 0
      origin.addScaledVector(x.clone().cross(y),mix(small,inward,fullness)-thumbRoom)
      if (mode === 'multi') origin.addScaledVector(x,sign*.002)
      if (mode === 'palm') origin.addScaledVector(x,-sign*.003*(1-fullness))
    }
    matrix.setPosition(origin)
    // fit returns signed metres along -normal from the unpressed contact
    // plane to the skinned mesh. A second sample accounts for the lateral
    // travel caused by the first flexion. Unreachable pads remain separated.
    let contacts = state.contacts
    if (mode !== 'single' && fit) {
      // Fit to the curvature relative to the unpressed pick. Otherwise
      // hovering lifts only the wrist while the fingertips chase the skin.
      const gap = pressure === 0 ? fit(position, y) : 0
      const clearance = Number.isFinite(gap) ? Math.max(0, gap) : 0
      contacts = contacts.map((contact, i) => {
        if (contact.part !== 'tip') return contact
        // The shorter little finger runs off the mesh first when a palm
        // wraps around an edge. Limit its reach before the ray is lost.
        const reach = mode === 'multi' ? .04 :
          contact.finger === 'little' ? .028 : contact.finger === 'thumb' ? .047 : .042
        let previous = 0
        for (let pass = 0; pass < 2; pass++) {
          const point = contact.position.clone()
          point.y = state.anchor.y
          point.applyMatrix4(matrix)
          let distance = fit(point, y)
          if (front && !Number.isFinite(distance)) {
            // A digit crosses the finite collision patch before its edge
            // crosses the visual silhouette. Continue from the last valid
            // ray instead of snapping straight to the maximum reach.
            let lo=0, hi=1
            distance=clearance
            const probe=new Vector3()
            for (let k=0;k<6;k++) {
              const t=(lo+hi)/2, d=fit(probe.lerpVectors(position,point,t),y)
              if (Number.isFinite(d)) { lo=t; distance=d }
              else hi=t
            }
            distance+=(1-lo)*.025
          }
          // Clamp outside the sampled patch to the same reach limit as a
          // steep silhouette. Damping the second correction avoids flipping
          // between two flexion angles on a highly curved surface.
          const target = Number.isFinite(distance) ? clamp(distance - clearance, -.012, reach) : reach
          const correction = mode === 'palm' ? .48 - grip * grip * .11 : .48
          const shift = pass ? mix(previous, target, correction) : target
          if (Math.abs(shift - previous) < .0002) break
          contact = flex(state.bends[i], state.anchor.y - shift)
          previous = shift
        }
        return contact
      })
    }
    const travel = mode === 'palm' ? .01 + .005 * grip : .016
    matrix.setPosition(origin.addScaledVector(y, air - travel * clamp(pressure, 0, 1)))
    root.updateWorldMatrix(true, false)
    root.matrixWorld.clone().invert().multiply(matrix).decompose(mesh.position, mesh.quaternion, mesh.scale)
    mesh.visible = true
    mesh.updateMatrixWorld(true)
    if (mode === 'web') return []
    if (mode !== 'single') {
      let segments = segmentPads(hand, mode)
      if (fit && pressure > 0 && seatFingers(hand, contacts, segments, y, fit, pressure)) {
        segments = segmentPads(hand, mode)
      }
      contacts = contacts.concat(segments)
    }
    // Project back along each finger, preserving its transverse position.
    // One centroid would pull the outer fingers sideways at fixed splay.
    // The thumb opposes the fingers on its own oblique hinge.
    return contacts.map(({finger, part, position, radius}) => {
      const pad = {finger, part, position: position.clone().applyMatrix4(matrix), radius}
      if (grip && part !== 'palm') {
        const root = 1 + 3 * fingers.indexOf(finger)
        const hinge = hand.axes[root + 1]
        const back = new Vector3(hinge.z, 0, -hinge.x).applyAxisAngle(up, joints[root].rotation.y)
        // A fully curled short finger can pass the heel coordinate. Keep
        // the rolling direction and a finite lever, even at that pose.
        const reach = Math.max(.016, sign * (position.x - hand.heel.x))
        pad.palm = position.clone().addScaledVector(back, reach).applyMatrix4(matrix)
      }
      return pad
    })
  }
  function hide() {
    hands.L.mesh.visible = hands.R.mesh.visible = false
  }
  // Pressure is sampled against the unloaded skin. Render against the
  // actual result, which may be shallower than requested after tension,
  // attack smoothing or triangle inversion limits. Open each MCP only
  // until its own surface clears, preserving the underlying PIP/DIP curl.
  function settle(side,{local,gap},dt,loaded=false,hits) {
    const hand=hands[side]
    const {mesh,joints,pivots,patches,sign,mode,pressure}=hand
    if (mode==='multi') {
      // A slight radial roll lets the index share the middle finger's
      // contact arc instead of hooking back toward the opposing thumb.
      mesh.rotateX(-.034*smooth(Math.min(1,pressure*3)))
      mesh.updateMatrixWorld(true)
    }
    const frame=local.clone().multiply(mesh.matrixWorld)
    const toParent=local.clone().multiply(root.matrixWorld).invert()
    const forward=new Vector3(0,0,1).transformDirection(toParent)
    const p=new Vector3(), q=new Vector3(), tolerance=.00065
    // A front-depth error is not a distance along the contact normal.
    // On a near-vertical flank, 2 mm of overlap can otherwise send the
    // wrist several centimetres forward and lift every other finger.
    const away=new Vector3().setFromMatrixColumn(frame,1).normalize()
    const lateral=smooth(clamp((.8-away.z)/.45,0,1))
    away.lerp(new Vector3(0,0,1),1-.83*lateral).normalize()
    const offset=new Vector3()
    function move(d) {
      offset.addScaledVector(away,d)
      frame.elements[12]+=away.x*d
      frame.elements[13]+=away.y*d
      frame.elements[14]+=away.z*d
    }
    function lowest(patch) {
      let min=Infinity
      for (const {id,point} of patch) {
        mesh.getVertexPosition(id,point)
        min=Math.min(min,gap(p.copy(point).applyMatrix4(frame)))
      }
      return min
    }
    function clear(points,depth) {
      if (depth<=0 || !lateral) return depth
      let lo=0,hi=Math.min(.024,depth)
      const touching=d=>points.some(({point})=>gap(q.copy(point).applyMatrix4(frame).addScaledVector(away,d))<-tolerance)
      if (touching(hi)) {
        hi=.024
        if (touching(hi)) return 0
      }
      for(let i=0;i<8;i++) {
        const mid=(lo+hi)/2
        if(touching(mid)) lo=mid
        else hi=mid
      }
      return hi
    }
    move(clear(patches[0],Math.max(0,-tolerance-lowest(patches[0]))))
    if (mode!=='single') {
      for (let i=1;i<=5;i++) {
        const base=1+(i-1)*3, joint=joints[base], pivot=pivots[base]
        const points=patches[i]
        if (lowest(points)>=-tolerance) continue
        for (const {point} of points) point.sub(pivot)
        // The MCP is a rigid hinge except at blended vertices near the
        // web. Use an analytic transform during search, then re-skin once.
        function penetrates(angle) {
          const s=sign*Math.sin(angle), c=Math.cos(angle)
          for (const {point:v} of points) {
            q.set(c*v.x-s*v.y,s*v.x+c*v.y,v.z).add(pivot).applyMatrix4(frame)
            if (gap(q)<-tolerance) return true
          }
          return false
        }
        let lo=0,hi=Math.max(0,Math.min(.69,.36-sign*joint.rotation.z))
        for (let j=0;j<7;j++) {
          const mid=(lo+hi)/2
          if (penetrates(mid)) lo=mid
          else hi=mid
        }
        joint.rotation.z+=sign*hi
      }
      if (mode==='multi') {
        // Keep the index in the same cascade as the other three fingers.
        // Extra opposition at the thumb/index pair reads as a pinch.
        const index=joints[4], middle=joints[7]
        const hook=sign*(middle.rotation.z-index.rotation.z)
        index.rotation.z+=sign*clamp(hook-.01,0,.15)*.86
      }
      // Resist single-frame changes when the lowest point moves from one
      // phalanx to the next. The final wrist correction still enforces the
      // gap immediately. No history is shared across gestures or hands.
      const blend=dt===undefined ? 1 : -Math.expm1(-36*dt)
      const previous=hand.history
      if (previous?.mode===mode && previous.origin.distanceToSquared(mesh.position)<.0016) {
        for (let i=0;i<5;i++) {
          const joint=joints[1+3*i], old=previous.angles[i]
          joint.rotation.z=mix(old,joint.rotation.z,blend)
        }
      }
      hand.history={mode,origin:mesh.position.clone(),angles:fingers.map((_,i)=>joints[1+3*i].rotation.z)}
      mesh.updateMatrixWorld(true)
    } else hand.history=null
    // A bent knuckle or the heel of the hand may still be the nearest
    // point. Resolve the remaining depth along the same contact direction.
    let nearest=Math.min(...patches.map(lowest))
    if (lateral && nearest<-tolerance) {
      move(clear(hand.skin,-tolerance-nearest))
      nearest=Math.min(...patches.map(lowest))
    }
    const residual=Math.max(loaded && Number.isFinite(nearest) ? -.009 : 0,-tolerance-nearest)
    const distance=offset.length()
    mesh.position.addScaledVector(offset.transformDirection(toParent),distance)
    mesh.position.addScaledVector(forward,residual)
    mesh.updateMatrixWorld(true)
    if (!loaded || !pressure || !hits || (mode!=='palm' && mode!=='multi')) return
    // The contact patch may end halfway along a finger. The torso depth
    // still covers the adjacent skin, so each digit can rest there without
    // creating new pressure probes outside the deformable region.
    frame.multiplyMatrices(local,mesh.matrixWorld)
    for (const [i,pad] of hand.pads.entries()) {
      const start=lowest(pad)
      if (start<.0006) continue
      const k=2+3*i, middle=joints[k], tip=joints[k+1]
      const a=middle.quaternion.clone(), b=tip.quaternion.clone()
      function bend(angle) {
        middle.quaternion.copy(a)
        tip.quaternion.copy(b)
        middle.rotateOnAxis(hand.axes[k],angle)
        tip.rotateOnAxis(hand.axes[k+1],.44*angle)
        middle.updateMatrixWorld(true)
      }
      const weight=smooth(Math.min(1,pressure*(i===0?8:6)))
      let lo=0,hi=(i===0 ? .35 : .54)*weight
      bend(hi)
      const end=lowest(pad)
      if (end<0) {
        for(let n=0;n<7;n++) {
          const angle=(lo+hi)/2
          bend(angle)
          if (lowest(pad)<0) hi=angle
          else lo=angle
        }
        bend(lo)
        continue
      }
      if (end>=start) bend(0)
      if (end<.0006) continue
      // At the flank the outer joints alone can run out of reach. Close
      // the knuckle only while the whole digit stays above the shell.
      const base=joints[k-1], initial=base.rotation.z, patch=patches[i+1]
      const before=lowest(patch)
      if (before<=0) continue
      lo=0
      hi=Math.min((i===0 ? .20 : .24)*weight,1.35+sign*initial)
      if (hi<=0) continue
      function knuckle(angle) {
        base.rotation.z=initial-sign*angle
        base.updateMatrixWorld(true)
        return lowest(patch)
      }
      const after=knuckle(hi)
      if (after>=before) knuckle(0)
      else if (after<0) {
        for (let n=0;n<7;n++) {
          const angle=(lo+hi)/2
          if (knuckle(angle)<0) hi=angle
          else lo=angle
        }
        knuckle(lo)
      }
    }
  }
  function dispose() {
    if (disposed) return
    disposed = true
    root.removeFromParent()
    for (const {mesh, depth} of Object.values(hands)) {
      mesh.skeleton.dispose()
      mesh.geometry.dispose()
      mesh.material.dispose()
      depth.material.dispose()
    }
    root.clear()
  }
  function palmCenter(side) {
    const {mesh, heel, mode, state} = hands[side]
    return (mode === 'palm' && state ? state.anchor : heel).clone().applyMatrix4(mesh.matrixWorld)
  }
  function flexion(side) {
    const {joints} = hands[side]
    const i = 1 + 3 * fingers.indexOf('index')
    const degrees = j => Math.round(2 * Math.acos(Math.min(1,Math.abs(joints[j].quaternion.w))) * 180 / Math.PI)
    return {distal: degrees(i + 2), middle: degrees(i + 1)}
  }
  const basic={root,pose,settle,palmCenter,flexion,hide,dispose,fade,setOpacity,mesh:side=>hands[side].mesh}
  basic.wrap=(side,...args)=>wrapPalm(hands[side],root,...args)
  basic.followWrap=(side,...args)=>followPalm(hands[side],root,...args)
  return basic
}
