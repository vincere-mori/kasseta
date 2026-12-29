import {download} from './frame.js'
import {t, valid} from './sources.js'

const downloads = (globalThis.browser ?? chrome).downloads

export async function processFile(args, signal, update) {
  if (!valid(args)) throw new Error(t('check'))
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
    if (!result.size) throw new Error(t('empty'))
    const safe = title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim().replace(/^\.+|[. ]+$/g,'').slice(0,120)
    blobUrl = URL.createObjectURL(result)
    signal.throwIfAborted()
    update(t('saving'),100)
    const id = await downloads.download({url:blobUrl, filename:(safe || t('appName')) + '.' + args.mode})
    const cancel = () => downloads.cancel(id).catch(() => {})
    let onChange
    const finished = new Promise((resolve, reject) => {
      function check(state) {
        if (state === 'complete') resolve()
        else if (state !== 'in_progress') reject(new Error(t('saveFailed')))
      }
      onChange = delta => {
        if (delta.id === id && delta.state) check(delta.state.current)
      }
      downloads.onChanged.addListener(onChange)
      downloads.search({id}).then(([entry]) => check(entry?.state), reject)
    })
    signal.addEventListener('abort', cancel, {once:true})
    if (signal.aborted) cancel()
    try {
      await finished
    } finally {
      downloads.onChanged.removeListener(onChange)
      signal.removeEventListener('abort', cancel)
    }
  } finally {
    if (blobUrl) URL.revokeObjectURL(blobUrl)
    await writer.abort().catch(() => {})
    await folder.removeEntry(name).catch(() => {})
  }
}
