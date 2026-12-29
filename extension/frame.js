import {Input, BufferSource, CustomPathedSource, UrlSource, HLS_FORMATS, Output, Mp4OutputFormat, Mp3OutputFormat, StreamTarget, Conversion} from 'mediabunny'
import {registerMp3Encoder} from '@mediabunny/mp3-encoder'
import {Problem, mediaFetch, resolveVideo} from './sources.js'

globalThis[Symbol.for('@mediabunny/mp3-encoder:workerUrl')] = chrome.runtime.getURL('mp3.js')
registerMp3Encoder()

function vodSource(url, list, load) {
  if (list.includes('#EXT-X-KEY:')) throw new Problem('Запись защищена')
  if (!list.includes('#EXT-X-ENDLIST')) throw new Problem('Эфир ещё идёт')
  const parts = list.split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => new URL(line, url).href)
  const ranged = list.includes('#EXT-X-BYTERANGE')
  const positions = new Map(parts.map((path, i) => [path, i]))
  const pending = new Map()
  async function readPart(path) {
    const result = await load(path)
    if (!result.ok) throw new Error('Не удалось загрузить фрагмент')
    const length = Number(result.headers.get('Content-Length'))
    if (!length || length > 12 * 1024 * 1024) {
      await result.body.cancel()
      return null
    }
    return result.arrayBuffer()
  }

  return new CustomPathedSource(url, async ({path,isRoot}) => {
    if (isRoot) return new BufferSource(new TextEncoder().encode(list))
    const index = positions.get(path)
    if (index !== undefined && !ranged) {
      // следующие фрагменты загружаются, пока браузер разбирает текущий
      for (const part of parts.slice(index,index + 4)) {
        if (!pending.has(part)) pending.set(part,readPart(part).catch(() => null))
      }
      const data = await pending.get(path)
      pending.delete(path)
      while (pending.size > 4) pending.delete(pending.keys().next().value)
      if (data) return new BufferSource(data)
    }
    return new UrlSource(path,{fetchFn:load,getRetryDelay:n => n < 2 ? 1 : null})
  })
}

export async function download(args, signal, update, write) {
  let input, conversion
  const abort = () => {
    conversion?.cancel().catch(() => {})
    input?.dispose()
  }
  signal.addEventListener('abort',abort,{once:true})
  try {
    signal.throwIfAborted()
    const {url, title, direct, list} = await resolveVideo(args, signal)
    update('Загружаем ' + args.mode.toUpperCase() + '…')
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
        if (progress !== last) update('Загружено ' + progress + (size ? '%' : ' МБ'), size ? progress : null)
        last = progress
      }
      if (!position || (size && position !== size)) throw new Problem('Загрузка прервалась. Попробуйте ещё раз')
      return title || 'Кассета'
    }
    input = new Input({
      formats: HLS_FORMATS,
      source: list ? vodSource(url, list, load) : new UrlSource(url, {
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
      if (progress !== last) update('Загружено ' + progress + '%',progress)
      last = progress
    }
    await conversion.execute()
    return title || 'Кассета'
  } finally {
    input?.dispose()
    signal.removeEventListener('abort',abort)
  }
}
