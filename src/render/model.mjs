import { Matrix4, SRGBColorSpace, Texture, Vector3 } from 'three'
import { Assembly, readRuntime, Compositor, demand, params } from '../../vendor/character/index.mjs'

// The three spring fields have separate live controls in Core/cardOptions.
// body-4 (areolaSize) has only a two-point approximation in this MToon rig.
export const SHAPE_FIELDS = Object.freeze(params
  .filter(p => p.area === 'body' && (p.id >= 3 && p.id <= 13 || p.id === -4))
  .map(({ key, name, code, path, group }) => Object.freeze({
    key, label: key === 'body3' ? '胸部大小' : name, code, path, group,
    min: 0, max: 1, step: .001, proxy: key === 'body-4',
  })))
const keys = new Set(SHAPE_FIELDS.map(p => p.key))
const shapeOf = values => Object.fromEntries(SHAPE_FIELDS.map(({ key }) => [key, values[key]]))

// Extend just the local 0000 top's coverage rule. The stock cut follows
// the rim, exposing the inside of the collar when the neck turns. Retain
// one more ring of the original skinned neck below it in bind space.
function collarCoverage(units) {
  const base=units.get('base'), top=units.get('top')
  const spec=base.source.sourceJSON.asset.extras.charaAutoCoverage
  const rule=spec.rules.find(r=>r.asset===top.id)
  const {index,attributes:{position}}=base.meshes[0].geometry
  const bits=Uint8Array.from(atob(rule.mask),c=>c.charCodeAt(0))
  let removed=rule.removed
  for (let t=0;t<spec.triangles;t++) {
    const bit=1<<(t&7)
    if (!(bits[t>>3]&bit)) continue
    for (let j=0;j<3;j++) {
      const i=index.getX(3*t+j)
      if (position.getY(i)<=1.397 || Math.abs(position.getX(i))>=.038) continue
      bits[t>>3]&=~bit
      removed--
      break
    }
  }
  const mask=btoa(String.fromCharCode(...bits))
  return {base:base.id,triangles:spec.triangles,rules:[{...rule,mask,removed}]}
}

// Independent GLBs round their bind transforms differently. Align only
// the matching rigid seam vertices (7–21 µm apart on 0000) in the viewer's
// face geometry. The expression targets and the physics mesh stay intact.
function alignNeck(body,face) {
  function ring(mesh,name) {
    const {skinIndex,skinWeight}=mesh.geometry.attributes
    const joint=mesh.skeleton.bones.findIndex(b=>b.name===name)
    const samples=[]
    for (let i=0;i<skinIndex.count;i++) {
      if (skinIndex.getX(i)!==joint || skinWeight.getX(i)!==1) continue
      const point=mesh.getVertexPosition(i,new Vector3()).applyMatrix4(mesh.matrixWorld)
      samples.push({point,i})
    }
    return {samples,joint}
  }
  const neck=ring(body,'cf_s_headlink')
  const {samples,joint}=ring(face,'cf_s_Faceneck')
  if (!samples.length || !neck.samples.length) return
  const local=new Matrix4().copy(face.matrixWorld).multiply(face.bindMatrixInverse)
    .multiply(face.skeleton.bones[joint].matrixWorld).multiply(face.skeleton.boneInverses[joint])
    .multiply(face.bindMatrix).invert()
  const pos=face.geometry.attributes.position
  for (const {point,i} of samples) {
    const target=neck.samples.find(v=>point.distanceToSquared(v.point)<.00005**2)
    if (!target) continue
    const d=target.point.clone().applyMatrix4(local).sub(point.applyMatrix4(local))
    pos.setXYZ(i,pos.getX(i)+d.x,pos.getY(i)+d.y,pos.getZ(i)+d.z)
  }
  pos.needsUpdate=true
}

// Assembly.apply constructs the motion layer after solving the current shape.
// Its first sample already adds gravity and the 02 tilt, even with motion
// physics off. Reserve just these four joints for the detachable lab solver.
class LabAssembly extends Assembly {
  apply(...args) {
    this.coverage ??= collarCoverage(this.units)
    return super.apply(...args)
  }

  performanceLayer() {
    const bones = this.units.get('base').names
    const shaped = []
    for (const side of ['L', 'R']) for (const segment of ['01', '02']) {
      const name = 'cf_j_bust' + segment + '_' + side
      const bone = bones.get(name)
      demand(bone, '缺少胸部关节 ' + name)
      shaped.push({ bone, segment, position: bone.position.clone(), rotation: bone.quaternion.clone() })
    }
    function restoreChest() {
      for (const { bone, position, rotation } of shaped) {
        bone.position.copy(position)
        bone.quaternion.copy(rotation)
      }
      // Updating the 01 branches also refreshes the 02 joints and skin bones.
      for (const { bone, segment } of shaped) if (segment === '01') bone.updateWorldMatrix(true, true)
    }
    const layer = super.performanceLayer()
    restoreChest()
    const { sample, retarget } = layer
    layer.sample = (...args) => {
      const state = sample(...args)
      restoreChest()
      return state
    }
    // Camera following can resample internally without calling layer.sample.
    if (retarget) layer.retarget = (...args) => {
      const sampled = retarget(...args)
      if (sampled) restoreChest()
      return sampled
    }
    return layer
  }
}

// Only the viewer knows about SSS packages. The physics module receives
// ordinary Three.js joints, already posed and shared by the body and shirt.
export async function loadModel(bytes, renderer) {
  const { doc, pending } = await readRuntime(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
  const slots = new Set(['base', 'head', 'front', 'back', 'top'])
  doc.parts = doc.parts.filter(p => slots.has(p.slot))
  doc.bindings = doc.bindings.filter(rule => slots.has(rule.slot))
  delete doc.sv?.slots?.bottom
  delete doc.sv?.bodyCovers?.bottom
  const originalShape = Object.freeze(shapeOf(doc.values))
  demand(SHAPE_FIELDS.every(({ key }) => Number.isFinite(originalShape[key]) &&
    doc.bindings.some(rule => rule.key === key && rule.slot === 'base')), '0000 运行包缺少胸部体型联动。')
  const shirt = doc.parts.find(p => p.slot === 'top')
  demand(shirt, '0000 运行包缺少上衣。')
  shirt.visible = true
  doc.light.style = 'mtoon'
  // Adult lab proportions use the same card curves as the maker. These
  // overrides are local to this in-memory assembly, never written to 0000.
  Object.assign(doc.values, {
    'body.pose': 1, body0: .95, body1: .18, body3: .6,
    body14: .72, body15: .56, body16: .60, body17: .56, body33: .68, body34: .54,
    face8: .64, face11: .58, face13: .57, face16:.51, face30: .61, face34: .095, face35: .19,
    face36: .68, face38:.65, face40:.59, face41:.54, face42:.54, face43:.56,
  })

  const assembly = new LabAssembly({
    check() {}, // readRuntime already verified every file against the manifest.
    async file(id, kind) {
      const entry = pending.get(id)
      demand(entry?.kind === kind, '运行包引用类型不匹配。')
      return entry.file
    }
  })
  if (renderer) assembly.compositor = new Compositor(renderer)
  assembly.cachePalettes = true
  const root = assembly.group
  let localSkin
  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    root.removeFromParent()
    localSkin?.dispose()
    localSkin?.image.close()
    assembly.dispose()
  }
  try {
    await assembly.sync(doc)
    demand(!assembly.warnings.length, assembly.warnings.join('、'))
    const base = assembly.units.get('base'), bones = base?.names
    const body = base?.meshes.find(mesh => mesh.name === 'o_body')
    const top = assembly.units.get('top')?.meshes.find(mesh => mesh.visible && mesh.isSkinnedMesh)
    demand(body?.isSkinnedMesh && body.visible && top, '需要带蒙皮身体与上衣的 0000 运行包。')
    root.updateMatrixWorld(true)
    alignNeck(body,assembly.units.get('head').meshes.find(m=>m.name==='cf_O_face'))
    if (typeof LAB_SKIN_LAYER!=='undefined') {
      demand(body.geometry.attributes.uv1 && body.geometry.attributes._unity_color,'0000 缺少身体局部 UV 或顶点遮罩。')
      const bytes=Uint8Array.from(atob(LAB_SKIN_LAYER),c=>c.charCodeAt(0))
      const image=await createImageBitmap(new Blob([bytes],{type:'image/png'}),
        {premultiplyAlpha:'none',colorSpaceConversion:'none'})
      localSkin=new Texture(image)
      localSkin.flipY=false // GLB UV1 already uses the top-left PNG origin
      localSkin.colorSpace=SRGBColorSpace
      localSkin.anisotropy=Math.min(8,renderer?.capabilities.getMaxAnisotropy()??1)
      localSkin.needsUpdate=true
    }
    for (const side of ['L', 'R']) for (const index of ['01', '02', '03']) {
      const suffix = 'bust' + index + '_' + side, skin = bones.get('cf_s_' + suffix)
      demand(bones.get('cf_j_' + suffix) && body.skeleton.bones.includes(skin) && top.skeleton.bones.includes(skin),
        '上衣和身体未共享骨骼 ' + suffix)
    }
    root.traverse(node => {
      if (node.isMesh) for (const material of [node.material].flat()) {
        if (material.isShaderMaterial) material.clipping = true
      }
    })
    // Reapply from the original rest pose. Rebase any external solver and IK
    // after this call. Mesh identities and material/texture bindings are stable.
    function setShape(partial) {
      demand(!disposed && partial && typeof partial === 'object' && !Array.isArray(partial), '体型参数无效。')
      const changes = Object.entries(partial)
      for (const [key, value] of changes) {
        demand(keys.has(key) && Number.isFinite(value), '未知或无效的体型参数 · ' + key)
      }
      for (const [key, value] of changes) doc.values[key] = Math.max(0, Math.min(1, value))
      assembly.apply(doc, undefined, true)
    }
    function setClothed(on) {
      demand(!disposed && typeof on === 'boolean', '衣物开关值无效。')
      if (shirt.visible === on) return
      shirt.visible = on
      // Assembly.apply runs applyCoverage. It switches the body index back
      // to the full mesh and updates garment fit without replacing the rig.
      assembly.apply(doc, undefined, true)
    }
    return {
      assembly, root, bones, body, top, dispose, localSkin,
      originalShape, setShape, setClothed,
      setSize(value) { setShape({ body3: value }) },
      get shape() { return shapeOf(doc.values) },
      get clothed() { return top.visible },
    }
  } catch (error) {
    dispose()
    throw error
  } finally {
    pending.clear()
  }
}
