import { readFile } from 'node:fs/promises'
import { unzipSync } from 'three/addons/libs/fflate.module.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

// Read the same package as the demo, but leave textures and audio out of
// the test process. Parse fresh scenes so one test cannot alter another.
export async function character() {
  const bytes = await readFile(new URL('../src/assets/character.zip', import.meta.url))
  const zip = unzipSync(bytes, {
    filter: entry => entry.name === 'assembly.json' || /^models\/.+\.glb$/.test(entry.name),
  })
  const { parts } = JSON.parse(new TextDecoder().decode(zip['assembly.json']))
  const loader = new GLTFLoader()
  async function scene(slot) {
    const part = parts.find(p => p.slot === slot)
    const glb = zip['models/' + part?.asset]
    if (!glb) throw new Error('Missing model for slot ' + slot)
    const data = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength)
    return (await loader.parseAsync(data, '')).scene
  }
  const root = await scene('base'), bones = new Map()
  root.traverse(node => bones.set(node.name, node))
  const body = bones.get('o_body')
  const top = (await scene('top')).children.find(node => node.isSkinnedMesh)
  if (!body || !top) throw new Error('Missing body or garment mesh')
  top.skeleton.bones = top.skeleton.bones.map(bone => bones.get(bone.name))
  root.add(top)
  root.updateMatrixWorld(true)
  return { root, bones, body, top, clothed: true }
}
