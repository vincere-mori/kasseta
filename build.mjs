import {artwork} from './docs/art.mjs'
import {build} from 'esbuild'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {zipSync, strToU8} from 'fflate'
import {Resvg} from '@resvg/resvg-js'

const manifest = JSON.parse(await readFile('extension/manifest.json'))
const encoder = 'node_modules/@mediabunny/mp3-encoder'
const aac = 'node_modules/@mediabunny/aac-encoder'
const bundle = await build({
  entryPoints: ['extension/process.js'], bundle: true, write: false,
  format: 'esm', target: ['chrome120', 'firefox140'], minify: true
})
const data = {
  'process.js': bundle.outputFiles[0].contents,
  'aac.js': await readFile(aac + '/dist/bundles/mediabunny-aac-encoder.worker.js'),
  'licenses/ffmpeg.txt': await readFile(aac + '/licenses/ffmpeg/LICENSE.md'),
  'licenses/ffmpeg-lgpl.txt': await readFile(aac + '/licenses/ffmpeg/COPYING.LGPLv2.1'),
  'mp3.js': await readFile(encoder + '/dist/bundles/mediabunny-mp3-encoder.worker.js'),
  'googlevideo-license.txt': await readFile('node_modules/googlevideo/LICENSE'),
  'MPL.txt': await readFile('node_modules/mediabunny/LICENSE'),
  'LGPL.txt': await readFile(encoder + '/licenses/lame/COPYING'),
  'LAME.txt': await readFile(encoder + '/licenses/lame/LICENSE')
}
const turbo = await readFile('extension/turbo.svg')
const source = {'extension/turbo.svg':turbo}
const sourceFiles = ['licenses/protobuf.txt','licenses/protobuf-es.txt','runner.js','popup.html','popup.js','popup.css','smoke.png','vk-player.js','_locales/ru/messages.json','_locales/en/messages.json']
const assets = ['tape.svg','style.css','deck.js','links.js','fonts/latin.woff2','fonts/cyrillic.woff2','fonts/OFL.txt']
for (const file of assets) data[file] = source['docs/' + file] = await readFile('docs/' + file)
for (const file of sourceFiles) data[file] = source['extension/' + file] = await readFile('extension/' + file)
data['popup.html'] = strToU8(data['popup.html'].toString().replace('<span class="cassette" aria-hidden="true"></span>',() => artwork + turbo.toString()))
for (const [size, file] of Object.entries(manifest.icons)) {
  data[file] = new Resvg(data['tape.svg'], {fitTo:{mode:'width',value:Number(size)}}).render().asPng()
}

for (const browser of ['chromium', 'firefox']) {
  const dest = 'dist/' + browser
  for (const dir of ['fonts','licenses', '_locales/ru', '_locales/en']) await mkdir(dest + '/' + dir, {recursive:true})
  if (browser === 'firefox') {
    manifest.background = {scripts:['runner.js']}
    manifest.permissions.push('alarms')
    manifest.optional_permissions = ['webRequest', 'webRequestBlocking', 'webRequestFilterResponse', 'scripting']
    manifest.action.default_area = 'navbar'
    manifest.browser_specific_settings = {gecko:{
      id:'kasseta@vincere-mori.github.io', strict_min_version:'142.0',
      data_collection_permissions:{required:['none']}
    }}
  }
  const target = structuredClone(manifest)
  if (browser === 'chromium') {
    target.permissions.push('offscreen')
    target.background = {service_worker:'chromium.js'}
    for (const file of ['chromium.js', 'runner.html']) data[file] = source['extension/' + file] = await readFile('extension/' + file)
  } else {
    data['youtube-codecs.js'] = source['extension/youtube-codecs.js'] = await readFile('extension/youtube-codecs.js')
    delete data['chromium.js']
    delete data['runner.html']
  }
  data['manifest.json'] = strToU8(JSON.stringify(target,null,2))
  for (const [file, bytes] of Object.entries(data)) await writeFile(dest + '/' + file,bytes)
  await writeFile('docs/kasseta-' + browser + '.zip',zipSync(data,{mtime:new Date(2025,0,1)}))
}

for (const file of ['package.json','package-lock.json','build.mjs','assets/smoke.mjs','docs/art.mjs','extension/manifest.json','extension/process.js','extension/ump.js','extension/youtube-tab.js','extension/frame.js','extension/sources.js']) {
  source[file] = await readFile(file)
}
source['README.txt'] = strToU8(`Build with Node.js 24 and npm in this directory:
npm ci
npm run build

Compare docs/kasseta-firefox.zip with the submitted file. The MP3 encoder worker and its WebAssembly are from the published @mediabunny/mp3-encoder package. The AAC encoder worker and WebAssembly come from @mediabunny/aac-encoder. The package READMEs describe how to rebuild LAME and FFmpeg. The SVG is rasterized with resvg.

Open the toolbar popup and paste a public video URL. The popup uses activeTab to suggest a supported video, and processes downloads in the background after the popup closes. Firefox only: clicking Download MP4 with From tab selected requests optional network permissions for this download, then reloads the selected YouTube video. Only successful UMP video data for the same tab is read and forwarded unchanged. No request headers are read. Fast mode checks for a ready MP4 first. Otherwise, it opens a muted copy of the selected video and uses optional scripting to move within already received media in that tab only. Turbo can open a second muted copy of the same video for clips of five minutes or longer. It uses the same permission scope and closes the extra tab when done. The optional permissions are removed after reading, cancellation or error. VK uses a temporary embedded player for the download formats allowed by the player.`)
await writeFile('dist/kasseta-source.zip',zipSync(source))
