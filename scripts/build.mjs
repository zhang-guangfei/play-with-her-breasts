import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { build, transform } from 'esbuild'
import { unzipSync } from 'three/addons/libs/fflate.module.js'

const text = file => readFile(file, 'utf8')
const base64 = bytes => Buffer.from(bytes).toString('base64')
const bundle = async (name, define = {}) => {
  const { outputFiles } = await build({
    entryPoints: ['src/app/' + name], bundle: true, write: false,
    platform: 'browser', format: 'esm', target: 'es2022',
    minify: true, charset: 'utf8', legalComments: 'inline', define,
  })
  return outputFiles[0].text
}

// Build offline from the selected data only. Keep audio separate from
// the editable expression, motion, timing and voice level information.
const [character, skin, audio, manifest, template, style, mobileStyle, mark, licenses] = await Promise.all([
  readFile('src/assets/character.zip'), readFile('src/assets/skin.png'),
  readFile('src/assets/voices.zip'), text('src/assets/reactions.json'),
  text('src/app/index.html'), text('src/app/lab.css'), text('src/app/mobile.css'),
  text('src/app/logo.svg'), text('vendor/THIRD_PARTY.txt'),
])
const voices = unzipSync(audio)
const reactions = JSON.parse(manifest)
for (const sample of reactions.sounds) {
  const track = voices[sample.name + '.mp3']
  if (!track?.length) throw Error('Missing audio for ' + sample.name)
  sample.data = base64(track)
}
const [app, loader, css] = await Promise.all([
  bundle('main.mjs', {
    LAB_SKIN_LAYER: JSON.stringify(base64(skin)),
    LAB_REACTIONS: JSON.stringify(reactions),
  }),
  bundle('standalone.mjs'),
  transform(style+'\n'+mobileStyle, { loader: 'css', minify: true, charset: 'utf8' }),
])

// The bootstrap reads a little-endian byte count, UTF-8 code and the
// unmodified character archive. No network fetch is needed at startup.
const length = Buffer.alloc(4)
length.writeUInt32LE(Buffer.byteLength(app))
const payload = gzipSync(Buffer.concat([length, Buffer.from(app), character]), { level: 9 })
const logo = mark.trim().replace(/>\s+</g, '><')
const html = template
  .replace('<!--logo-->', () => logo)
  .replace('href="data:,"', () => `type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(logo)}"`)
  .replace('/*style*/', () => css.code)
  .replace('<script type="module">/*script*/</script>', () =>
    `<script type="application/octet-stream" id="lab-data">${base64(payload)}</script>\n` +
    `<script type="module">${loader}</script>`)
  .replace('</body>', () => `<!--\n${licenses.trimEnd().replaceAll('--', '- -')}\n-->\n</body>`)
if (!html.includes('id="lab-data"') || html.includes('/*script*/')) throw Error('Missing bootstrap')
await mkdir('dist', { recursive: true })
await writeFile('dist/index.html', html)
console.log('dist/index.html', Buffer.byteLength(html), 'bytes')
