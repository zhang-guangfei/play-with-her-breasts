// Inline bootstrap. Only the build machine needs a package manager.
import { gunzipSync } from 'three/addons/libs/fflate.module.js'

async function unpack() {
  const slot = document.getElementById('lab-data')
  const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(slot.textContent)
    : Uint8Array.from(atob(slot.textContent), c => c.charCodeAt(0))
  slot.remove()
  const data = typeof DecompressionStream === 'undefined' ? gunzipSync(bytes) :
    new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
  const end = 4 + new DataView(data.buffer, data.byteOffset).getUint32(0,true)
  if (end <= 4 || end >= data.length) throw new Error('内嵌数据不完整')
  const app = document.createElement('script')
  app.type = 'module'
  app.id = 'lab-app'
  app.runtime = data.subarray(end)
  app.textContent = new TextDecoder().decode(data.subarray(4,end))
  document.head.append(app)
}
unpack().catch(error => {
  document.querySelector('.spinner').hidden = true
  document.getElementById('message').textContent = '页面解压失败'
  document.getElementById('help').textContent = error.message
})
