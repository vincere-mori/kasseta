import {download} from './frame.js'
import {valid} from './sources.js'

const downloads = (globalThis.browser ?? chrome).downloads

export async function processFile(args, signal, update) {
  if (!valid(args)) throw new Error('Проверьте ссылку и формат')
  const root = await navigator.storage.getDirectory()
  const folder = await root.getDirectoryHandle('kasseta', {create:true})
  for await (const key of folder.keys()) {
    if (/^tmp-\d{13}-/.test(key) && Date.now() - Number(key.split('-')[1]) > 86400000) {
      await folder.removeEntry(key).catch(() => {})
    }
  }
  const name = 'tmp-' + Date.now() + '-' + crypto.randomUUID()
  const file = await folder.getFileHandle(name, {create:true})
  const writer = await file.createWritable()
  let blobUrl
  try {
    const title = await download(args, signal, update, ({position,data}) =>
      writer.write({type:'write', position, data}))
    signal.throwIfAborted()
    await writer.close()
    const result = await file.getFile()
    if (!result.size) throw new Error('Видео оказалось пустым')
    const safe = title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim().replace(/^\.+|[. ]+$/g,'').slice(0,120)
    blobUrl = URL.createObjectURL(result)
    signal.throwIfAborted()
    update('Сохраняем файл…',100)
    const id = await downloads.download({url:blobUrl, filename:(safe || 'Кассета') + '.' + args.mode})
    const cancel = () => downloads.cancel(id)
    signal.addEventListener('abort', cancel, {once:true})
    if (signal.aborted) cancel()
    try {
      for (;;) {
        const [entry] = await downloads.search({id})
        if (entry?.state === 'complete') break
        if (entry?.state !== 'in_progress') throw new Error('Сохранение прервано')
        await new Promise(resolve => setTimeout(resolve, 600))
      }
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  } finally {
    if (blobUrl) URL.revokeObjectURL(blobUrl)
    await writer.abort().catch(() => {})
    await folder.removeEntry(name).catch(() => {})
  }
}
