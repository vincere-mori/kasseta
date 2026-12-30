import {VideoSampleSink, AudioSampleSink, VideoSampleSource, AudioSampleSource, QUALITY_HIGH, Input, MP4, EncodedPacketSink, EncodedAudioPacketSource, EncodedVideoPacketSource, BufferSource, CustomPathedSource, UrlSource, HLS_FORMATS, Output, Mp4OutputFormat, Mp3OutputFormat, StreamTarget, Conversion} from 'mediabunny'
import {registerAacEncoder} from '@mediabunny/aac-encoder'
import {registerMp3Encoder} from '@mediabunny/mp3-encoder'
import {t, Problem, mediaFetch, playlist, resolveVideo} from './sources.js'

globalThis[Symbol.for('@mediabunny/mp3-encoder:workerUrl')] = chrome.runtime.getURL('mp3.js')
registerMp3Encoder()
globalThis[Symbol.for('@mediabunny/aac-encoder:workerUrl')] = chrome.runtime.getURL('aac.js')
registerAacEncoder()

function vodSource(url, list, load) {
  if (list.includes('#EXT-X-KEY:')) throw new Problem(t('protectedVideo'))
  if (!list.includes('#EXT-X-ENDLIST')) throw new Problem(t('live'))
  const parts = list.split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => new URL(line, url).href)
  const ranged = list.includes('#EXT-X-BYTERANGE')
  const positions = new Map(parts.map((path, i) => [path, i]))
  const pending = new Map()
  async function readPart(path) {
    const result = await load(path)
    if (!result.ok) {
      await result.body?.cancel()
      throw new Error(t('segment'))
    }
    const length = Number(result.headers.get('Content-Length'))
    if (length > 8 * 1024 * 1024) {
      await result.body.cancel()
      return null
    }
    if (length) return result.arrayBuffer()
    const reader = result.body.getReader()
    const chunks = []
    let size = 0
    for (;;) {
      const {done, value} = await reader.read()
      if (done) break
      size += value.length
      if (size > 8 * 1024 * 1024) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
    return new Blob(chunks).arrayBuffer()
  }

  return new CustomPathedSource(url, async ({path,isRoot}) => {
    if (isRoot) return new BufferSource(new TextEncoder().encode(list))
    const index = positions.get(path)
    if (index !== undefined && !ranged) {
      // следующие фрагменты загружаются, пока браузер разбирает текущий
      for (const part of parts.slice(index,index + 6)) {
        if (!pending.has(part)) pending.set(part,readPart(part).catch(() => null))
      }
      const data = await pending.get(path)
      pending.delete(path)
      while (pending.size > 6) pending.delete(pending.keys().next().value)
      if (data) return new BufferSource(data)
    }
    return new UrlSource(path,{fetchFn:load,getRetryDelay:n => n < 2 ? 1 : null})
  })
}

export async function mergeTracks(video, audio, signal, update, write, mode) {
  const [picture, sound] = await Promise.all([video.getPrimaryVideoTrack(), audio.getPrimaryAudioTrack()])
  if (!picture || !sound) throw new Problem(t('videoFailed'))
  const duration = await video.getDurationFromMetadata()
  const target = new StreamTarget(new WritableStream({write}), {chunked:true, chunkSize:1024 * 1024})
  const output = new Output({format:new Mp4OutputFormat({fastStart:false}), target})
  const [vcodec, acodec] = await Promise.all([picture.getCodec(), sound.getCodec()])
  const videoChange = mode === 'h264' && vcodec !== 'avc'
  const audioChange = mode === 'h264' && acodec !== 'aac'
  const frames = videoChange ? new VideoSampleSource({codec:'avc', quality:QUALITY_HIGH}) :
    new EncodedVideoPacketSource(vcodec)
  const samples = audioChange ? new AudioSampleSource({codec:'aac', bitrate:192000}) :
    new EncodedAudioPacketSource(acodec)
  output.addVideoTrack(frames)
  output.addAudioTrack(samples)

  let last = -1
  const label = videoChange || audioChange ? 'converting' : mode === 'fast' ? 'packing' : 'progress'
  async function copy(track, source, sink) {
    const decoderConfig = sink ? null : await track.getDecoderConfig()
    const items = sink ? sink.samples() : new EncodedPacketSink(track).packets()
    let count = 0
    for await (const item of items) {
      try {
        signal.throwIfAborted()
        await source.add(item, count === 0 && decoderConfig ? {decoderConfig} : undefined)
        count++
        if (track === (audioChange && !videoChange ? sound : picture) && duration) {
          const percent = Math.min(99, Math.floor(100 * item.timestamp / duration))
          if (percent > last) update(t(label, String(percent)), percent)
          last = Math.max(last, percent)
        }
      } finally {
        if (sink) item.close()
      }
    }
    if (!count) throw new Problem(t('empty'))
    source.close()
  }
  await output.start()
  try {
    await Promise.all([
      copy(picture, frames, videoChange ? new VideoSampleSink(picture) : null),
      copy(sound, samples, audioChange ? new AudioSampleSink(sound) : null)
    ])
    await output.finalize()
  } catch (error) {
    await output.cancel().catch(() => {})
    throw error
  }
}

export async function readyVideo(id, signal) {
  try {
    const {title, alternatives = [], ...first} = await resolveVideo(
      {site:'youtube', id, mode:'mp4', quality:'1080'}, signal)
    const source = [first, ...alternatives].find(f => f.direct)
    if (!source) return
    const response = await mediaFetch('youtube', signal)(source.url)
    if (response.status === 200 && /^video\/mp4\b/i.test(response.headers.get('Content-Type') || '')) {
      return {title, ...source, response}
    }
    await response.body?.cancel()
  } catch {
    signal.throwIfAborted()
  }
}

export async function download(args, signal, update, write, ready) {
  if (ready) return downloadSource(args, signal, update, write, ready)
  signal.throwIfAborted()
  const {title, alternatives = [], ...first} = await resolveVideo(args, signal)
  let failure
  let started = false
  const save = chunk => {
    started = true
    return write(chunk)
  }
  for (const source of [first, ...alternatives]) {
    signal.throwIfAborted()
    try {
      const info = source.hls ? await playlist(source.url, args, signal) : source
      return await downloadSource(args, signal, update, save, {...info, title})
    } catch (error) {
      signal.throwIfAborted()
      if (started || !alternatives.length || error.message === t('protectedVideo')) throw error
      failure ??= error
    }
  }
  throw failure
}

async function downloadSource(args, signal, update, write, info) {
  let input, sound, conversion
  const abort = () => {
    conversion?.cancel().catch(() => {})
    input?.dispose()
    sound?.dispose()
  }
  signal.addEventListener('abort',abort,{once:true})
  try {
    signal.throwIfAborted()
    const {url, title, direct, list, audioUrl} = info
    update(t('downloading', args.mode.toUpperCase()))
    const load = mediaFetch(args.site, signal)
    if (audioUrl) {
      const open = link => new Input({formats:[MP4], source:new UrlSource(link, {
        async fetchFn(resource, init) {
          const response = await load(resource, init)
          if (response.ok) return response
          await response.body?.cancel().catch(() => {})
          throw new Problem(t('youtubeHttp', String(response.status)))
        },
        getRetryDelay:() => null
      })})
      input = open(url)
      sound = open(audioUrl)
      await mergeTracks(input, sound, signal, update, write)
      return title || t('appName')
    }
    if (direct && args.mode === 'mp4') {
      const response = info.response || await load(url)
      if (!response.ok || !/^(video\/mp4|application\/octet-stream)/i.test(response.headers.get('Content-Type'))) {
        await response.body?.cancel().catch(() => {})
        if (args.site === 'youtube') {
          if (response.ok) throw new Problem(t('youtubeNotVideo'))
          throw new Problem(t('youtubeHttp', String(response.status)))
        }
        throw new Problem(t('mp4Unavailable'))
      }
      const size = Number(response.headers.get('Content-Length'))
      const reader = response.body.getReader()
      const buffer = new Uint8Array(1024 * 1024)
      let position = 0, used = 0, last = -1
      for (;;) {
        const {value, done} = await reader.read()
        if (done) break
        let offset = 0
        while (offset < value.length) {
          const length = Math.min(buffer.length - used, value.length - offset)
          buffer.set(value.subarray(offset, offset + length), used)
          offset += length
          used += length
          position += length
          if (used === buffer.length) {
            await write({data:buffer, position:position - used})
            used = 0
          }
        }
        const progress = size ? Math.floor(position * 100 / size) : Math.floor(position / 1e6)
        if (progress !== last) update(t(size ? 'progress' : 'size', String(progress)), size ? progress : null)
        last = progress
      }
      if (!position || (size && position !== size)) throw new Problem(t('interrupted'))
      if (used) await write({data:buffer.subarray(0, used), position:position - used})
      return title || t('appName')
    }
    input = new Input({
      formats: HLS_FORMATS,
      source: list ? vodSource(url, list, load) : new UrlSource(url, {
        getRetryDelay: attempts => attempts < 2 ? 1 : null,
        fetchFn: async (resource, init) => {
          const response = await load(resource, init)
          if (response.ok && /mpegurl/i.test(response.headers.get('Content-Type') || '')) {
            const list = await response.clone().text()
            if (list.includes('#EXT-X-KEY:')) throw new Problem(t('protectedVideo'))
            if (list.includes('#EXTINF:') && !list.includes('#EXT-X-ENDLIST')) throw new Problem(t('live'))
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
      throw new Problem(audio ? t('audioFailed') : t('videoFailed'))
    }
    let last = -1
    conversion.onProgress = fraction => {
      const progress = Math.floor(fraction * 100)
      if (progress !== last) update(t('progress', String(progress)),progress)
      last = progress
    }
    await conversion.execute()
    return title || t('appName')
  } finally {
    input?.dispose()
    sound?.dispose()
    signal.removeEventListener('abort',abort)
  }
}
