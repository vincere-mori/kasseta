import {convertUmp, muxUmp} from './ump.js'
import {download} from './frame.js'
import {t, valid} from './sources.js'

export {diskSegments} from './ump.js'
export {readyVideo} from './frame.js'
export {readTab} from './youtube-tab.js'
export {t, setLanguage} from './sources.js'

async function save(url, filename, signal) {
  signal.throwIfAborted()
  const downloads = globalThis.browser?.downloads
  const id = downloads ? await downloads.download({url, filename}) :
    await chrome.runtime.sendMessage({type:'save', url, filename})
  if (!Number.isInteger(id)) throw new Error(t('saveFailed'))
  while (!signal.aborted) {
    const state = downloads ? (await downloads.search({id}))[0]?.state :
      await chrome.runtime.sendMessage({type:'saveState', id})
    if (state === 'complete') return
    if (state !== 'in_progress') throw new Error(t('saveFailed'))
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (downloads) await downloads.cancel(id)
  else await chrome.runtime.sendMessage({type:'cancelSave', id})
  signal.throwIfAborted()
}

export async function processFile(args, signal, update, tab, ready) {
  const local = args.site === 'ump' && args.mode === 'mp4' && /^tmp-\d{13}-[a-f0-9-]{36}-input$/.test(args.id)
  if (!tab && !local && !valid(args)) throw new Error(t('check'))
  const root = await navigator.storage.getDirectory()
  const folder = await root.getDirectoryHandle('kasseta', {create:true})
  for await (const key of folder.keys()) {
    if (/^tmp-\d{13}-/.test(key) && Date.now() - Number(key.split('-')[1]) > 86400000) {
      await folder.removeEntry(key).catch(() => {})
    }
  }
  const name = 'tmp-' + Date.now() + '-' + crypto.randomUUID()
  let writer, blobUrl
  try {
    const file = await folder.getFileHandle(name, {create:true})
    writer = await file.createWritable()
    const write = ({position,data}) => writer.write({type:'write', position, data})
    let title
    if (tab) {
      await muxUmp(tab.tracks, signal, update, write, ['fast','turbo'].includes(args.quality) ? 'fast' : 'h264')
      title = tab.title
      if (tab.release) {
        tab.tracks = null
        await tab.release()
      }
    } else if (local) {
      const input = await folder.getFileHandle(args.id)
      await convertUmp(await input.getFile(), signal, update, write)
      title = args.title
    } else {
      title = await download(args, signal, update, write, ready)
    }
    signal.throwIfAborted()
    await writer.close()
    const result = await file.getFile()
    if (!result.size) throw new Error(t('empty'))
    const safe = title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/\s+/g,' ').trim().slice(0,120)
      .replace(/^\.+|[. ]+$/g,'').replace(/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i, match => '_' + match)
    blobUrl = URL.createObjectURL(result)
    signal.throwIfAborted()
    update(t('saving'),100)
    await save(blobUrl, (safe || t('appName')) + '.' + args.mode, signal)
  } finally {
    if (blobUrl) URL.revokeObjectURL(blobUrl)
    await writer?.abort().catch(() => {})
    await folder.removeEntry(name).catch(() => {})
    if (local) await folder.removeEntry(args.id).catch(() => {})
  }
}
