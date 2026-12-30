let opening
async function start(message) {
  if (!await chrome.offscreen.hasDocument()) {
    opening ??= chrome.offscreen.createDocument({
      url:'runner.html', reasons:['BLOBS', 'IFRAME_SCRIPTING', 'WORKERS'],
      justification:'Assemble audio and video in a local file while the popup is closed'
    }).finally(() => { opening = null })
  }
  await opening
  return chrome.runtime.sendMessage({...message, type:'run'})
}

async function handle(message) {
  if (message.type === 'start') return start(message)
  if (message.type === 'save') {
    if (!message.url.startsWith('blob:' + chrome.runtime.getURL(''))) throw new Error('Invalid file')
    return chrome.downloads.download({url:message.url, filename:message.filename})
  }
  if (message.type === 'cancelSave') return chrome.downloads.cancel(message.id)
  const [entry] = await chrome.downloads.search({id:message.id})
  return entry?.state
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!['start','save','cancelSave','saveState'].includes(message?.type) || sender.id !== chrome.runtime.id) return
  const page = message.type === 'start' ? 'popup.html' : 'runner.html'
  if (sender.url !== chrome.runtime.getURL(page)) return
  handle(message).then(respond, () => respond(null))
  return true
})
