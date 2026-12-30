import {UmpReader} from 'googlevideo/ump'
import {MediaHeader, FormatInitializationMetadata, UMPPartId as Part} from 'googlevideo/protos'
import {BlobSource, Input, MP4, WEBM} from 'mediabunny'
import {Problem, t} from './sources.js'
import {mergeTracks} from './frame.js'

class InvalidUmp extends Problem {}

function invalid() {
  throw new InvalidUmp(t('umpInvalid'))
}

function version(header) {
  return {tags:header.formatId?.xtags ?? header.xtags, modified:header.formatId?.lastModified ?? header.lmt}
}

export function umpReader({streaming = false, hasSegment} = {}) {
  const pending = new Map()
  const segments = []
  const formats = new Map()
  let videoId
  let incomplete = false
  let discarded = false

  const reader = new UmpReader({
    onPartialPart() {
      incomplete = true
      return false
    },
    onPart(type, payload) {
      incomplete = false
      if (type === Part.ONESIE_ENCRYPTED_MEDIA) throw new Problem(t('protectedVideo'))
      if (type === Part.MEDIA_HEADER || type === Part.FORMAT_INITIALIZATION_METADATA) {
        if (payload.getLength() > 65536) invalid()
        const bytes = new Uint8Array(payload.getLength())
        let pos = 0
        for (const chunk of payload.chunks) {
          bytes.set(chunk, pos)
          pos += chunk.length
        }
        const format = type === Part.FORMAT_INITIALIZATION_METADATA
        const h = (format ? FormatInitializationMetadata : MediaHeader).decode(bytes)
        videoId ??= h.videoId
        if (h.videoId && h.videoId !== videoId) invalid()
        const id = h.itag ?? h.formatId?.itag
        if (format) {
          const count = Number(h.endSegmentNum)
          const duration = Number(h.endTimeMs)
          if (Number.isSafeInteger(count) && count > 0 && Number.isSafeInteger(duration) && duration > 0) {
            formats.set(id, {count, duration, kind:h.mimeType?.split('/')[0], ...version(h)})
          }
          return
        }
        if (!Number.isInteger(id) || !Number.isInteger(h.headerId) || pending.has(h.headerId)) invalid()
        // при повторе не копируем мегабайты уже записанного фрагмента
        const saved = !h.isInitializationSegment && hasSegment?.(videoId, id, h.segmentNum)
        pending.set(h.headerId, {id, h, chunks:saved ? null : []})
        return
      }
      if (type !== Part.MEDIA && type !== Part.MEDIA_END) return
      if (!payload.getLength()) invalid()
      const id = payload.getUint8(0)
      const segment = pending.get(id)
      if (!segment) invalid()
      const {h, chunks} = segment
      if (!chunks) {
        if (type === Part.MEDIA_END) pending.delete(id)
        return
      }
      if (type === Part.MEDIA) {
        const [first, ...rest] = payload.chunks
        chunks.push(first.subarray(1), ...rest)
        return
      }
      pending.delete(id)
      const data = new Blob(chunks)
      const length = Number(h.segmentLengthBytes)
      if (!data.size || (length && data.size !== length) || Number(h.offsetFromStartOfSegment)) {
        if (streaming) return
        invalid()
      }
      const n = h.isInitializationSegment ? 0 : h.segmentNum
      if (!h.isInitializationSegment && (!Number.isSafeInteger(n) || n < 1)) invalid()
      segments.push({id:segment.id, n, data, ...version(h), start:Number(h.startMs || 0) / 1000, duration:Number(h.durationMs || 0) / 1000})
    }
  })
  return {
    async feed(data) {
      if (discarded) return
      try {
        await reader.feed(data)
      } catch (error) {
        if (error instanceof Problem && !(error instanceof InvalidUmp)) throw error
        if (!streaming) invalid()
        // при перемотке плеер может оборвать ответ и прислать сегмент заново
        discarded = true
        pending.clear()
      }
    },
    receiving(expectedId, next) {
      if (videoId !== expectedId) return false
      for (const {id,h,chunks} of pending.values()) {
        if (!chunks) continue
        const n = h.isInitializationSegment ? 0 : h.segmentNum
        if (next.some(part => part.id === id && part.n === n)) return true
      }
      return false
    },
    take() {
      if (!segments.length && !formats.size) return
      const batch = {videoId, segments:segments.splice(0), formats:new Map(formats)}
      formats.clear()
      return batch
    },
    finish() {
      reader.dispose()
      if (!streaming && (incomplete || pending.size)) invalid()
    }
  }
}

async function readParts(file, signal) {
  const reader = umpReader()
  for (let offset = 0; offset < file.size; offset += 1024 * 1024) {
    signal.throwIfAborted()
    await reader.feed(new Uint8Array(await file.slice(offset, offset + 1024 * 1024).arrayBuffer()))
  }
  reader.finish()
  return reader.take() ?? invalid()
}

async function checkInit(data) {
  const header = new Uint8Array(await data.slice(0, 1024 * 1024).arrayBuffer())
  const text = new TextDecoder('latin1').decode(header)
  if (/pssh|encv|enca|tenc|senc/.test(text) || (header[0] === 0x1a && text.includes('P5'))) {
    throw new Problem(t('protectedVideo'))
  }
}

// хранится только позиция каждого фрагмента во временном файле
export async function diskSegments() {
  const root = await navigator.storage.getDirectory()
  const dir = await root.getDirectoryHandle('kasseta', {create:true})
  const name = 'tmp-' + Date.now() + '-' + crypto.randomUUID() + '-tracks'
  const handle = await dir.getFileHandle(name, {create:true})
  let writer
  let position = 0
  return {
    async put(data) {
      writer ??= await handle.createWritable()
      await writer.write(data)
      const start = position
      position += data.size
      return {start, size:data.size}
    },
    async finish(lists) {
      await writer.close()
      const file = await handle.getFile()
      if (file.size !== position) invalid()
      return lists.map(list => new Blob(list.map(({start, size}) => file.slice(start, start + size))))
    },
    async cleanup() {
      if (writer) await writer.abort().catch(() => {})
      await dir.removeEntry(name).catch(() => {})
    }
  }
}

export function umpTracks(expectedId, store, report) {
  const tracks = new Map()
  const cursors = new Map()
  const lastMain = new Map()
  const formats = new Map()
  let bytes = 0

  async function add({id,n,data,start,duration}) {
    if (!tracks.has(id)) tracks.set(id, new Map())
    const track = tracks.get(id)
    if (!n) await checkInit(data)
    if (track.has(n)) {
      if (!expectedId) invalid()
      return
    }
    const part = store ? await store.put(data) : data
    track.set(n, {part,start,duration})
    bytes += data.size
  }

  async function assemble(extra) {
    const completed = new Map()
    const best = {audio:0,video:0}
    const until = {audio:0,video:0}
    const next = {}
    const duration = {}
    for (const [id, track] of tracks) {
      const info = formats.get(id)
      if (expectedId && (!info || !['video','audio'].includes(info.kind))) continue
      const count = info?.count ?? track.size - 1
      if (count < 1) continue
      // новые части не меняют уже проверенное начало дорожки
      let {n, end} = cursors.get(id) ?? {n:0, end:0}
      while (n <= count && track.has(n)) {
        const item = track.get(n)
        if (n && item.start > end + 0.15) break
        if (n) end = Math.max(end, item.start + item.duration)
        n++
      }
      cursors.set(id, {n,end})
      if (expectedId) {
        const kind = info.kind
        const fraction = (track.size - Number(track.has(0))) / count
        // после смены качества начало может быть только у короткой дорожки
        if (!(kind in next) || fraction > best[kind] || (fraction === best[kind] && end > until[kind])) {
          best[kind] = fraction
          until[kind] = end
          duration[kind] = info.duration / 1000
          next[kind] = n <= count ? {id,n,end,gap:(lastMain.get(id) ?? -1) >= n} : null
        }
      }
      if (n !== count + 1 || track.size !== n) continue
      const key = expectedId ? info.kind : id
      if (!completed.has(key)) completed.set(key, track)
    }
    if (completed.size === 2 && (expectedId || tracks.size === 2)) {
      const lists = [...completed.values()].map(track => Array.from({length:track.size}, (_,i) => track.get(i).part))
      return store ? store.finish(lists) : lists.map(parts => new Blob(parts))
    }
    if (!expectedId) invalid()
    const parts = Object.values(next).filter(Boolean)
    const gaps = parts.filter(part => part.gap)
    if (bytes) report?.({
      bytes, percent:Math.min(99, Math.floor(100 * Math.min(best.audio,best.video))),
      until:Math.min(until.audio,until.video), next:parts,
      duration:Math.min(duration.audio,duration.video),
      gapAt:gaps.length ? Math.min(...gaps.map(part => part.end)) : null
    }, extra)
  }

  async function accept(batch, signal, extra = false) {
    signal.throwIfAborted()
    if (expectedId && batch.videoId !== expectedId) return
    if (!extra) for (const [id, info] of batch.formats) formats.set(id, info)
    for (const segment of batch.segments) {
      signal.throwIfAborted()
      await add(segment)
      if (!extra) lastMain.set(segment.id, Math.max(lastMain.get(segment.id) ?? -1, segment.n))
    }
    return assemble(extra)
  }
  const append = async (file, signal) => accept(await readParts(file, signal), signal)
  // один itag может соответствовать разным языкам озвучки
  append.compatible = batch => {
    for (const [id, info] of batch.formats) {
      const main = formats.get(id)
      if (main && (main.kind !== info.kind || main.duration !== info.duration || main.count !== info.count ||
          (main.tags || '') !== (info.tags || '') || main.modified !== info.modified)) return false
    }
    for (const part of batch.segments) {
      const main = formats.get(part.id)
      if (!main) continue
      if (part.tags != null && main.tags != null && part.tags !== main.tags) return false
      if (part.modified && main.modified && part.modified !== main.modified) return false
      if (part.n > main.count) return false
    }
    return true
  }
  append.parts = accept
  append.hasSegment = (videoId, id, n) => videoId === expectedId && tracks.get(id)?.has(n)
  return append
}

export async function readTracks(file, signal) {
  return umpTracks()(file, signal)
}

export async function convertUmp(file, signal, update, write) {
  return muxUmp(await readTracks(file, signal), signal, update, write)
}

export async function muxUmp(tracks, signal, update, write, mode = 'h264') {
  signal.throwIfAborted()
  const inputs = tracks.map(blob => new Input({formats:[MP4, WEBM], source:new BlobSource(blob)}))
  try {
    const video = await inputs[0].getPrimaryVideoTrack() ? inputs[0] : inputs[1]
    const audio = video === inputs[0] ? inputs[1] : inputs[0]
    const picture = await video.getPrimaryVideoTrack()
    const sound = await audio.getPrimaryAudioTrack()
    if (!picture || !sound) invalid()
    const [v, a] = await Promise.all([picture.computeDuration(), sound.computeDuration()])
    if (!(v > 0 && a > 0) || Math.abs(v - a) > 1) invalid()
    await mergeTracks(video, audio, signal, update, write, mode)
  } finally {
    for (const input of inputs) input.dispose()
  }
}
