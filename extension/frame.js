import {Input, UrlSource, HLS_FORMATS, Output, Mp4OutputFormat, Mp3OutputFormat, StreamTarget, Conversion} from 'mediabunny'
import {registerMp3Encoder} from '@mediabunny/mp3-encoder'
import {Problem, valid, mediaFetch, resolveVideo} from './sources.js'

globalThis[Symbol.for('@mediabunny/mp3-encoder:workerUrl')] = chrome.runtime.getURL('mp3.js')
registerMp3Encoder()

const origin = 'https://vincere-mori.github.io'
let active = false

async function download(args, port) {
  const controller = new AbortController()
  const {signal} = controller
  let input, conversion, ack
  port.onmessage = ({data}) => {
    if (data === 'written') ack?.()
    if (data === 'cancel') {
      controller.abort()
      ack?.()
      conversion?.cancel().catch(() => {})
      input?.dispose()
    }
  }
  try {
    function write({data, position}) {
      signal.throwIfAborted()
      return new Promise(resolve => {
        ack = resolve
        const bytes = data.slice()
        port.postMessage({bytes, position}, [bytes.buffer])
      })
    }
    const {url, title, direct} = await resolveVideo(args, signal)
    port.postMessage({title: title || 'Кассета'})
    const load = mediaFetch(args.site, signal)
    if (direct && args.mode === 'mp4') {
      const response = await load(url)
      if (!response.ok || !/^(video\/mp4|application\/octet-stream)/i.test(response.headers.get('Content-Type'))) {
        throw new Problem('Площадка не отдала файл MP4')
      }
      const size = Number(response.headers.get('Content-Length'))
      const reader = response.body.getReader()
      let position = 0, last = -1
      for (;;) {
        const {value, done} = await reader.read()
        if (done) break
        await write({data: value, position})
        position += value.length
        const progress = size ? Math.floor(position * 100 / size) : Math.floor(position / 1e6)
        if (progress !== last) port.postMessage(size ? {progress} : {mb: progress})
        last = progress
      }
      if (!position || (size && position !== size)) throw new Problem('Загрузка прервалась. Попробуйте ещё раз')
      port.postMessage({done:true})
      return
    }
    input = new Input({
      formats: HLS_FORMATS,
      source: new UrlSource(url, {
        getRetryDelay: attempts => attempts < 2 ? 1 : null,
        fetchFn: async (resource, init) => {
          const response = await load(resource, init)
          if (response.ok && /mpegurl/i.test(response.headers.get('Content-Type') || '')) {
            const list = await response.clone().text()
            if (list.includes('#EXT-X-KEY:')) throw new Problem('Запись защищена')
            if (list.includes('#EXTINF:') && !list.includes('#EXT-X-ENDLIST')) throw new Problem('Эфир ещё идёт')
          }
          return response
        }
      })
    })
    const audio = args.mode === 'mp3'
    const target = new StreamTarget(new WritableStream({write}), {chunked: true, chunkSize: 1024 * 1024})
    const output = new Output({format: audio ? new Mp3OutputFormat() : new Mp4OutputFormat({fastStart: false}), target})
    conversion = await Conversion.init({
      input, output, tracks: 'primary',
      video: {discard: audio},
      audio: audio ? {codec: 'mp3', bitrate: Number(args.quality) * 1000} : {},
      showWarnings: false
    })
    if (!conversion.isValid || !conversion.utilizedTracks.some(t => t.isAudioTrack()) ||
        (!audio && !conversion.utilizedTracks.some(t => t.isVideoTrack()))) {
      throw new Problem(audio ? 'Браузер не смог прочитать звуковую дорожку' : 'Не удалось получить видео со звуком')
    }
    let last = -1
    conversion.onProgress = fraction => {
      const progress = Math.floor(fraction * 100)
      if (progress !== last) port.postMessage({progress})
      last = progress
    }
    await conversion.execute()
    port.postMessage({done: true})
  } catch (error) {
    if (!signal.aborted) {
      port.postMessage({error: error instanceof Problem ? error.message : 'Не удалось прочитать видео. Проверьте ссылку или выберите другое качество'})
    }
  } finally {
    input?.dispose()
    port.close()
    active = false
  }
}

window.addEventListener('message', event => {
  if (event.origin !== origin || event.source !== parent || !event.ports[0]) return
  const args = event.data
  if (!args || !valid(args)) return
  if (active) return event.ports[0].postMessage({error: 'Дождитесь окончания предыдущей загрузки'})
  active = true
  download(args, event.ports[0])
})
parent.postMessage('kasseta-ready', origin)
