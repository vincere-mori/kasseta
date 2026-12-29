import {build} from 'esbuild'
import {mkdir, readFile, writeFile, cp, readdir} from 'node:fs/promises'
import {zipSync} from 'fflate'

const manifest = JSON.parse(await readFile('extension/manifest.json'))
const encoder = 'node_modules/@mediabunny/mp3-encoder'
const files = ['connect.js', 'frame.html', 'vk-player.js']
const bundle = await build({
  entryPoints: ['extension/frame.js'], bundle: true, write: false,
  format: 'iife', target: ['chrome115', 'firefox128'], minify: true
})

for (const browser of ['chromium', 'firefox']) {
  const dest = 'dist/' + browser
  await mkdir(dest, {recursive: true})
  if (browser === 'firefox') {
    manifest.browser_specific_settings = {gecko: {
      id: 'kasseta@vincere-mori.github.io', strict_min_version: '140.0',
      data_collection_permissions: {required: ['none']}
    }}
  }
  await writeFile(dest + '/manifest.json', JSON.stringify(manifest, null, 2))
  await writeFile(dest + '/frame.js', bundle.outputFiles[0].contents)
  for (const file of files) await cp('extension/' + file, dest + '/' + file)
  await cp(encoder + '/dist/bundles/mediabunny-mp3-encoder.worker.js', dest + '/mp3.js')
  await cp('node_modules/mediabunny/LICENSE', dest + '/MPL.txt')
  await cp(encoder + '/licenses/lame/COPYING', dest + '/LGPL.txt')
  await cp(encoder + '/licenses/lame/LICENSE', dest + '/LAME.txt')
  const data = {}
  for (const file of await readdir(dest)) data[file] = await readFile(dest + '/' + file)
  await writeFile('docs/kasseta-' + browser + '.zip', zipSync(data))
}
