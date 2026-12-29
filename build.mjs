import {artwork} from './docs/art.mjs'
import {build} from 'esbuild'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {zipSync, strToU8} from 'fflate'
import {Resvg} from '@resvg/resvg-js'

const manifest = JSON.parse(await readFile('extension/manifest.json'))
const encoder = 'node_modules/@mediabunny/mp3-encoder'
const bundle = await build({
  entryPoints: ['extension/process.js'], bundle: true, write: false,
  format: 'esm', target: ['chrome120', 'firefox140'], minify: true
})
const data = {
  'process.js': bundle.outputFiles[0].contents,
  'mp3.js': await readFile(encoder + '/dist/bundles/mediabunny-mp3-encoder.worker.js'),
  'MPL.txt': await readFile('node_modules/mediabunny/LICENSE'),
  'LGPL.txt': await readFile(encoder + '/licenses/lame/COPYING'),
  'LAME.txt': await readFile(encoder + '/licenses/lame/LICENSE')
}
const source = {}
const sourceFiles = ['popup.html','popup.js','popup.css','vk-player.js','_locales/ru/messages.json','_locales/en/messages.json']
const assets = ['tape.svg','style.css','deck.js','links.js','fonts/latin.woff2','fonts/cyrillic.woff2','fonts/OFL.txt']
for (const file of assets) data[file] = source['docs/' + file] = await readFile('docs/' + file)
for (const file of sourceFiles) data[file] = source['extension/' + file] = await readFile('extension/' + file)
data['popup.html'] = strToU8(data['popup.html'].toString().replace('<span class="cassette" aria-hidden="true"></span>',artwork))
for (const [size, file] of Object.entries(manifest.icons)) {
  data[file] = new Resvg(data['tape.svg'], {fitTo:{mode:'width',value:Number(size)}}).render().asPng()
}

for (const browser of ['chromium', 'firefox']) {
  const dest = 'dist/' + browser
  for (const dir of ['fonts', '_locales/ru', '_locales/en']) await mkdir(dest + '/' + dir, {recursive:true})
  if (browser === 'firefox') {
    manifest.action.default_area = 'navbar'
    manifest.browser_specific_settings = {gecko:{
      id:'kasseta@vincere-mori.github.io', strict_min_version:'142.0',
      data_collection_permissions:{required:['none']}
    }}
  }
  data['manifest.json'] = strToU8(JSON.stringify(manifest,null,2))
  for (const [file, bytes] of Object.entries(data)) await writeFile(dest + '/' + file,bytes)
  await writeFile('docs/kasseta-' + browser + '.zip',zipSync(data,{mtime:new Date(2025,0,1)}))
}

for (const file of ['package.json','package-lock.json','build.mjs','docs/art.mjs','extension/manifest.json','extension/process.js','extension/frame.js','extension/sources.js']) {
  source[file] = await readFile(file)
}
source['README.txt'] = strToU8(`Build with Node.js 24 and npm in this directory:
npm ci
npm run build

Compare docs/kasseta-firefox.zip with the submitted file. The MP3 encoder worker and its WebAssembly are from the published @mediabunny/mp3-encoder package. Its README describes how to rebuild LAME. The SVG is rasterized with resvg.

Open the toolbar popup and paste a public video URL. The popup uses activeTab to suggest a supported video, and starts an inactive local extension tab to finish the download even after the popup closes. VK uses a temporary embedded player for the download formats allowed by the player.`)
await writeFile('dist/kasseta-source.zip',zipSync(source))
