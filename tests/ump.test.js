import {test} from 'node:test'
import assert from 'node:assert/strict'
import {UmpWriter, CompositeBuffer} from 'googlevideo/ump'
import {MediaHeader, UMPPartId as Part} from 'googlevideo/protos'

globalThis.chrome = {runtime:{getURL:path => path}, i18n:{getMessage:key => key}}
const {readTracks} = await import('../extension/ump.js')
const signal = new AbortController().signal

function sample(change = {}) {
  const parts = new CompositeBuffer()
  const writer = new UmpWriter(parts)
  const start = (headerId, itag, n, length) => {
    const videoId = change.mix && itag === 140 ? 'other' : 'test'
    writer.write(Part.MEDIA_HEADER, MediaHeader.encode({
      headerId, videoId, itag, segmentNum:n, segmentLengthBytes:String(length), isInitializationSegment:n === 0
    }).finish())
  }
  const data = (id, value) => writer.write(Part.MEDIA, Uint8Array.of(id, value))
  const end = id => writer.write(Part.MEDIA_END, Uint8Array.of(id))
  if (change.protected) writer.write(Part.ONESIE_ENCRYPTED_MEDIA, Uint8Array.of(1))
  start(1, 134, 0, 1)
  start(2, 140, 0, 1)
  data(2, 4)
  data(1, 1)
  end(1)
  end(2)
  start(3, 134, change.gap ? 2 : 1, change.wrongLength ? 8 : 2)
  start(4, 140, 1, 1)
  data(3, 2)
  data(4, 5)
  end(4)
  data(3, 3)
  end(3)
  return new Blob(parts.chunks)
}

test('локальный UMP собирает чередующиеся части двух дорожек', async () => {
  const [v,a] = await readTracks(sample(),signal)
  assert.deepEqual([...new Uint8Array(await v.arrayBuffer())],[1,2,3])
  assert.deepEqual([...new Uint8Array(await a.arrayBuffer())],[4,5])
})

test('UMP отклоняет обрыв, пропущенные части и дорожки разных видео', async () => {
  for(const file of [sample().slice(0,-1), sample({mix:true}), sample({gap:true}), sample({wrongLength:true})]) {
    await assert.rejects(readTracks(file,signal), /umpInvalid/)
  }
})

test('UMP не обрабатывает зашифрованные блоки и учитывает отмену', async () => {
  await assert.rejects(readTracks(sample({protected:true}),signal), /protectedVideo/)
  await assert.rejects(readTracks(sample(),AbortSignal.abort()), {name:'AbortError'})
})
