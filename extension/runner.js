const channel = new BroadcastChannel('kasseta')
let job
let controller
let reading = false
const recovery = {}
let badge = ''

function showProgress(progress) {
  if (!api.runtime.getBrowserInfo) return
  const text = progress == null ? '…' : progress + '%'
  if (text === badge) return
  badge = text
  api.action.setBadgeText({text})
}

const fromTab = args => ['tab', 'fast', 'h264', 'turbo'].includes(args.quality)

const mediaRights = {permissions:['webRequest','webRequestBlocking','webRequestFilterResponse']}

async function revoke() {
  reading = false
  try {
    await api.permissions.remove({permissions:[...mediaRights.permissions,'scripting']})
    await api.alarms.clear('release')
  } catch {
    api.alarms.create('release', {when:Date.now() + 40000})
  }
}

channel.onmessage = ({data}) => {
  if (!job) return
  if (data.cancel === job.id && controller && !controller.signal.aborted) {
    job.cancelling = true
    job.canResume = false
    recovery.resume = null
    controller.abort()
    channel.postMessage({state:job})
  }
  if (!job.cancelling && data.resume === job.id) recovery.resume?.()
  if (data.query) {
    channel.postMessage({state:job})
    if (job.end && !controller) job = null
  }
}

async function run(state, args, language) {
  const signal = controller.signal
  let store, ready, finalState
  function update(text, progress, end = false, error = false) {
    if (end) {
      finalState = {text, progress, end, error, canResume:false, cancelling:false}
      return
    }
    if (signal.aborted) return
    Object.assign(state, {text, progress, end, error, canResume:!!recovery.resume})
    showProgress(progress)
    channel.postMessage({state})
  }
  try {
    const {processFile, setLanguage, t, readTab, diskSegments, readyVideo} = await import('./process.js')
    await setLanguage(language)
    try {
      let tab
      if (fromTab(args) && api.runtime.getBrowserInfo) {
        try {
          signal.throwIfAborted()
          if (args.site !== 'youtube' || args.mode !== 'mp4' || !Number.isInteger(args.tabId) ||
              !/^[\w-]{11}$/.test(args.id) || !await api.permissions.contains(mediaRights)) throw new Error(t('tabAccess'))
          if (args.quality !== 'tab') {
            if (!await api.permissions.contains({permissions:['scripting']})) throw new Error(t('tabAccess'))
            update(t('tabCheck'))
            ready = await readyVideo(args.id, signal)
          }
          if (!ready) {
            signal.throwIfAborted()
            store = await diskSegments()
            tab = await readTab(args, signal, update, store, recovery)
            tab.release = async () => {
              await store.cleanup()
              store = null
            }
          }
        } finally {
          await revoke()
        }
      }
      signal.throwIfAborted()
      if (ready) args = {...args, quality:'1080'}
      await processFile(args, signal, update, tab, ready)
      update(t('complete'), 100, true)
    } catch (error) {
      if (signal.aborted) update(t('cancelled'), null, true)
      else {
        const text = error.name === 'QuotaExceededError' ? t('space') :
          error.name === 'Error' ? error.message : t('failed')
        update(text, null, true, true)
      }
    }
  } catch {
    if (fromTab(args)) await revoke().catch(() => {})
    update(state.failure, null, true, true)
  } finally {
    await store?.cleanup().catch(() => {})
    if (ready?.response && !ready.response.bodyUsed) await ready.response.body?.cancel().catch(() => {})
    controller = null
    Object.assign(state, finalState)
    if (!state.error) job = null
    channel.postMessage({state})
  }
}

const api = globalThis.browser ?? chrome
api.runtime.onMessage.addListener((message, sender, respond) => {
  const source = api.runtime.getBrowserInfo ? 'popup.html' : 'chromium.js'
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL(source)) return
  if (message?.type === 'release' && api.runtime.getBrowserInfo && !reading) return revoke()
  if (message?.type !== 'run' || !message.state?.id || !message.args) return
  if (controller) {
    if (fromTab(message.args) && !reading) revoke()
    respond(job)
    return
  }
  job = message.state
  reading = fromTab(message.args) && !!api.runtime.getBrowserInfo
  controller = new AbortController()
  showProgress(job.progress)
  channel.postMessage({state:job})
  const task = run(job, message.args, message.language)
  if (api.runtime.getBrowserInfo) {
    // Firefox выгружает страницу после 30 секунд без событий
    api.alarms.create('progress', {periodInMinutes: 0.25})
    return task.finally(clearProgress).then(() => message.state)
  }
  respond(job)
})

function clearProgress() {
  api.alarms.clear('progress')
  badge = ''
  api.action.setBadgeText({text:''})
}

if (api.runtime.getBrowserInfo) {
  api.alarms.onAlarm.addListener(({name}) => {
    if (name === 'release') {
      if (!reading) return revoke()
      return
    }
    if (name !== 'progress') return
    if (!controller) {
      if (api.permissions) revoke()
      return clearProgress()
    }
    showProgress(job.progress)
  })
}

if (api.runtime.getBrowserInfo && api.permissions) {
  api.runtime.onStartup.addListener(revoke)
  api.permissions.onAdded.addListener(({permissions}) => {
    if (permissions?.some(p => mediaRights.permissions.includes(p) || p === 'scripting')) {
      // если окно закрылось до отправки задачи
      api.alarms.create('release', {when:Date.now() + 40000})
    }
  })
}
