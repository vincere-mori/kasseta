import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {runInNewContext} from 'node:vm'
import {mediaFetch, valid, resolveVideo} from '../extension/sources.js'

const messages = JSON.parse(await readFile('extension/_locales/ru/messages.json', 'utf8'))
globalThis.chrome = {runtime:{getURL: path => path}, i18n: {getMessage: (key, value) => messages[key].message.replace('$1', value)}}

test('оба языка содержат одинаковые сообщения', async () => {
  const en = JSON.parse(await readFile('extension/_locales/en/messages.json', 'utf8'))
  assert.deepEqual(Object.keys(messages).sort(), Object.keys(en).sort())
  for (const [key, {message}] of Object.entries(en)) {
    assert.ok(message && !/[а-яё]/i.test(message), key)
    assert.deepEqual(message.match(/\$\d/g), messages[key].message.match(/\$\d/g))
  }
})

const parse = runInNewContext(await readFile('docs/links.js','utf8') + '\nparseLink', {URL})
const video = 'abcdef0123456789'.repeat(2)
const options = {mode:'mp4', quality:'720'}
const signal = new AbortController().signal

test('ссылки из браузера и сообщений', () => {
  for (const [site, id, links] of [
    ['rutube', video, ['m.rutube.ru/shorts/' + video, 'https://rutube.ru/live/video/' + video,
      'Посмотри https://rutube.ru/video/' + video + '/?t=10', '//rutube.ru/play/embed/' + video]],
    ['youtube', 'Abcd-efg_01', ['https://youtu.be/Abcd-efg_01?si=5', 'youtube.com/shorts/Abcd-efg_01',
      'https://www.youtube.com/watch?v=Abcd-efg_01&t=3', 'youtube-nocookie.com/embed/Abcd-efg_01']],
    ['vk', '-42_124', ['vk.com/clip-42_124', 'vkvideo.ru/video-42_124', 'vk.ru/videos?z=video-42_124%2Fabc',
      'vk.com/video_ext.php?oid=-42&id=124']]
  ]) {
    for (const url of links) {
      const parsed = parse(url)
      assert.deepEqual({...parsed}, {site, id})
      assert.ok(valid({...options, ...parsed}))
    }
  }
})

test('посторонние адреса, закрытые записи и неверные параметры', async () => {
  for (const text of ['rutube.ru.evil.org/video/' + video, 'evil.org/?a=https://rutube.ru/video/' + video,
    'rutube.ru/video/private/' + video, 'https://youtu.be/abc', 'vk.ru/video1_x', 'youtube.com/playlist?list=abc']) {
    assert.equal(parse(text), undefined)
  }
  for (const site of ['toString','rutube','vk','youtube']) {
    assert.equal(valid({site, id:'https://example.com/', ...options}), false)
  }
  assert.equal(valid({site:'rutube', id:video, mode:'mp4',quality:'128'}), false)
  for (const url of ['https://evilrutube.ru/', 'http://rutube.ru/', 'https://rutube.ru@evil.org/', 'https://rtbcdn.ru:5555/']) {
    await assert.rejects(() => mediaFetch('rutube', signal)(url))
  }
})

test('RUTUBE выбирает ближайшее качество ниже заданного', async t => {
  const list = [360,480,1080].map(height => '#EXT-X-STREAM-INF:RESOLUTION=800x' + height + '\n/' + height + '.m3u8').join('\n')
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('options')) return Response.json({video_balancer: {m3u8:'https://bl.rutube.ru/index.m3u8'}})
    return new Response(url.endsWith('index.m3u8') ? list : '#EXTINF:4\n1.ts\n#EXT-X-ENDLIST')
  })
  const info = await resolveVideo({site:'rutube', id:video, ...options}, signal)
  assert.equal(info.url, 'https://bl.rutube.ru/480.m3u8')
})

test('открытые файлы YouTube и VK, отказ при запросе входа', async t => {
  const url = 'https://media.googlevideo.com/file.mp4'
  const player = {playabilityStatus:{status:'OK'},streamingData:{formats:[{height:360,url,mimeType:'video/mp4'}]}}
  const vk = {params:[{url720:'https://media.vkuser.net/file.mp4'}]}
  t.mock.method(globalThis, 'fetch', async link => new Response(link.includes('youtube') ?
    'var ytInitialPlayerResponse = ' + JSON.stringify(player) + ';' : 'var playerParams = ' + JSON.stringify(vk)))
  const args = {...options,site:'youtube',id:'Abcd-efg_01'}
  assert.equal((await resolveVideo(args,signal)).url, url)
  assert.equal((await resolveVideo({...options,site:'vk',id:'-42_124'},signal)).url, vk.params[0].url720)
  player.playabilityStatus.status = 'LOGIN_REQUIRED'
  await assert.rejects(resolveVideo(args,signal), /просит войти/)
})

test('YouTube повторяет запрос со входом только при LOGIN_REQUIRED', async t => {
  const args = {...options, site:'youtube', id:'Abcd-efg_01'}
  const requests = []
  const link = 'https://media.googlevideo.com/file.mp4'
  const player = {playabilityStatus:{status:'OK'}, streamingData:{formats:[{url:link, mimeType:'video/mp4', height:360}]}}
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push([url, init.credentials])
    if (url === link) return new Response()
    const data = init.credentials === 'include' ? player : {playabilityStatus:{status:'LOGIN_REQUIRED'}}
    return new Response('var ytInitialPlayerResponse = ' + JSON.stringify(data))
  })
  const info = await resolveVideo(args, signal)
  assert.equal(info.url, link)
  await mediaFetch('youtube', signal)(info.url)
  const page = 'https://www.youtube.com/watch?v=' + args.id
  assert.deepEqual(requests, [[page,'omit'], [page,'include'], [link,'omit']])
})

test('YouTube различает проверку, недоступное видео, эфир и отсутствие файла', async t => {
  const args = {...options, site:'youtube', id:'Abcd-efg_01'}
  let data
  const mock = t.mock.method(globalThis, 'fetch', async () =>
    new Response('var ytInitialPlayerResponse = ' + JSON.stringify(data)))
  for (const [status, extra, error] of [
    ['LOGIN_REQUIRED', {}, /не робот/],
    ['UNPLAYABLE', {}, /воспроизведение/],
    ['OK', {videoDetails:{isLive:true}}, /Эфир/],
    ['OK', {}, /прямую ссылку/],
    ['OK', {videoDetails:{videoId:'another'}}, /плеера/]
  ]) {
    data = {playabilityStatus:{status,reason:'Sign in to confirm you’re not a bot'}, ...extra}
    const count = mock.mock.callCount()
    await assert.rejects(resolveVideo(args,signal),error)
    assert.equal(mock.mock.callCount()-count, status === 'LOGIN_REQUIRED' ? 2 : 1)
  }
})

test('YouTube предлагает резервные потоки в пределах выбранного качества', async t => {
  const track = (height, mimeType) => ({height, mimeType, url:'https://media.googlevideo.com/' + height})
  const video = height => track(height, 'video/mp4; codecs="avc1.64001F"')
  const sound = track(0, 'audio/mp4; codecs="mp4a.40.2"')
  const player = {playabilityStatus:{status:'OK'}, streamingData:{
    formats:[video(360),video(1080),{...video(480),drmFamilies:['protected']}],
    adaptiveFormats:[video(720),video(1080),sound],
    hlsManifestUrl:'https://media.googlevideo.com/master.m3u8'
  }}
  t.mock.method(globalThis, 'fetch', async () => new Response('var ytInitialPlayerResponse = ' + JSON.stringify(player)))
  const info = await resolveVideo({...options, site:'youtube', id:'Abcd-efg_01'}, signal)
  assert.equal(info.url, video(720).url)
  assert.equal(info.audioUrl, sound.url)
  assert.deepEqual(info.alternatives, [
    {url:video(360).url, direct:true},
    {url:player.streamingData.hlsManifestUrl, hls:true}
  ])
})

test('YouTube выбирает готовый MP4 при равном качестве и сохраняет варианты ниже 360p', async t => {
  const args = {...options, site:'youtube', id:'Abcd-efg_01', quality:'360'}
  const base = 'https://media.googlevideo.com/'
  const file = {height:360, url:base+'file', mimeType:'video/mp4'}
  const video = {height:240, url:base+'240', mimeType:'video/mp4; codecs="avc1"'}
  const audio = {url:base+'sound', mimeType:'audio/mp4', bitrate:128000, audioTrack:{audioIsDefault:true}}
  const streams = {formats:[file], adaptiveFormats:[
    {...video, height:360, url:base+'360'}, video, audio,
    {...audio, url:base+'dub', bitrate:192000, audioTrack:{audioIsDefault:false}}
  ]}
  const player = {playabilityStatus:{status:'OK'}, streamingData:streams}
  t.mock.method(globalThis, 'fetch', async () => new Response('var ytInitialPlayerResponse = ' + JSON.stringify(player)))
  const best = await resolveVideo(args, signal)
  assert.equal(best.url, file.url)
  assert.deepEqual(best.alternatives, [
    {url:base+'360', audioUrl:audio.url}, {url:video.url, audioUrl:audio.url}
  ])
  streams.formats = []
  streams.adaptiveFormats = [video, audio]
  const low = await resolveVideo(args, signal)
  assert.equal(low.url, video.url)
  assert.equal(low.audioUrl, audio.url)
  streams.adaptiveFormats = [video]
  await assert.rejects(resolveVideo(args, signal), /прямую ссылку/)
})

test('YouTube возвращается к готовому файлу, если отдельные дорожки недоступны', async t => {
  const {download} = await import('../extension/frame.js')
  const base = 'https://media.googlevideo.com/'
  const args = {...options, site:'youtube', id:'Abcd-efg_01'}
  const player = {playabilityStatus:{status:'OK'}, streamingData:{
    formats:[{url:base+'file', height:360, mimeType:'video/mp4'}],
    adaptiveFormats:[
      {url:base+'video', height:720, mimeType:'video/mp4; codecs="avc1"'},
      {url:base+'audio', mimeType:'audio/mp4'}
    ]
  }}
  const requests = []
  t.mock.method(globalThis, 'fetch', async request => {
    const url = request instanceof Request ? request.url : String(request)
    if (url.includes('youtube.com')) return new Response('var ytInitialPlayerResponse = ' + JSON.stringify(player))
    requests.push(url)
    if (url === base+'file') return new Response(new Uint8Array([1,2,3]), {headers:{'Content-Type':'video/mp4'}})
    return new Response(null, {status:403})
  })
  const bytes = []
  const run = () => download(args, signal, () => {}, chunk => bytes.push(...chunk.data))
  await run()
  assert.ok(requests.includes(base+'video'))
  assert.equal(requests.at(-1), base+'file')
  assert.deepEqual(bytes, [1,2,3])
  player.streamingData.formats = []
  await assert.rejects(run(), /HTTP 403/)
})

test('отказ MP4 не мешает получить следующий файл, отмена останавливает попытки', async t => {
  const {download} = await import('../extension/frame.js')
  const args = {...options, site:'youtube', id:'Abcd-efg_01'}
  const formats = [720, 360].map(height => ({height, mimeType:'video/mp4', url:'https://media.googlevideo.com/' + height}))
  const player = {playabilityStatus:{status:'OK'}, streamingData:{formats}}
  const controller = new AbortController()
  let mode = 'ok'
  const urls = []
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('youtube.com')) return new Response('var ytInitialPlayerResponse = ' + JSON.stringify(player))
    urls.push(url)
    if (mode === 'cancel') controller.abort()
    if (mode === 'refused' || url.endsWith('720')) return new Response('denied', {status:403})
    return new Response(new Uint8Array([1,2,3]), {headers:{'Content-Type':'video/mp4'}})
  })
  const bytes = []
  const run = () => download(args, controller.signal, () => {}, chunk => bytes.push(...chunk.data))
  await run()
  assert.deepEqual(bytes, [1,2,3])
  assert.deepEqual(urls, formats.map(f => f.url))
  mode = 'refused'
  await assert.rejects(run(), /HTTP 403/)
  mode = 'cancel'
  urls.length = 0
  await assert.rejects(run(), {name:'AbortError'})
  assert.equal(urls.length, 1)
})

test('MP4 пишется крупными блоками без потери остатка', async t => {
  const {download} = await import('../extension/frame.js')
  const args = {...options, site:'youtube', id:'Abcd-efg_01'}
  const url = 'https://media.googlevideo.com/clip'
  const player = {playabilityStatus:{status:'OK'}, streamingData:{formats:[{url, height:720, mimeType:'video/mp4'}]}}
  const data = Uint8Array.from({length:2 * 1024 * 1024 + 123}, (_, n) => n % 251)
  t.mock.method(globalThis, 'fetch', async link => {
    if (link !== url) return new Response('var ytInitialPlayerResponse = ' + JSON.stringify(player))
    return new Response(new ReadableStream({start(controller) {
      for (let i=0; i<data.length; i+=73003) controller.enqueue(data.subarray(i, i+73003))
      controller.close()
    }}), {headers:{'Content-Type':'video/mp4', 'Content-Length':String(data.length)}})
  })
  const result = new Uint8Array(data.length)
  let writes = 0
  await download(args, signal, () => {}, chunk => {
    writes++
    result.set(chunk.data, chunk.position)
  })
  assert.equal(writes, 3)
  assert.deepEqual(result, data)
})
