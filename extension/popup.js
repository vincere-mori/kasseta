const t = (key, value) => chrome.i18n.getMessage(key, value)
const api = globalThis.browser ?? chrome
const byId = id => document.getElementById(id)
const form = document.querySelector('form')
const url = byId('url')
const quality = byId('quality')
const turbo = byId('turbo')
const message = byId('status')
const hint = t('hint')
document.documentElement.lang = t('language')
document.title = t('appName')
for (const element of document.querySelectorAll('[data-text]')) {
  element.textContent = t(element.dataset.text)
}
for (const element of document.querySelectorAll('[data-label]')) {
  element.setAttribute('aria-label', t(element.dataset.label))
}
url.placeholder = t('placeholder')
if (t('language') === 'en') {
  document.querySelector('.brand').href += 'en/'
  document.querySelector('.help').href = document.querySelector('.brand').href + '#usage'
}

const formats = {
  mp4: ['1080', '720', '480', '360'].map(q => [q, t('resolution', q)]),
  mp3: ['192', '128', '256'].map(q => [q, t('bitrate', q)])
}
const picked = {}
let youtubeTab

function tabOption(video) {
  const active = form.elements.mode.value === 'mp4' && video?.site === 'youtube' &&
    (youtubeTab?.id === video.id || current && ['tab','fast','turbo','h264'].includes(picked.mp4))
  const option = quality.querySelector('option[value="tab"]')
  if (active && !option) {
    quality.add(new Option(t('tabQuality'), 'tab'), 0)
    quality.add(new Option('H.264', 'h264'), 0)
    quality.add(new Option(t('turboMode'), 'turbo'), 0)
    quality.add(new Option(t('fastMode'), 'fast'), 0)
    quality.value = picked.mp4 || 'fast'
  } else if (!active && option) {
    option.remove()
    quality.querySelector('option[value="h264"]').remove()
    quality.querySelector('option[value="fast"]').remove()
    quality.querySelector('option[value="turbo"]').remove()
  }
  if (!quality.value) quality.selectedIndex = 0
  drawTape(form.elements.mode.value === 'mp3', quality.value)
  const activeTurbo = quality.value === 'turbo'
  turbo.hidden = !active || !['fast','turbo'].includes(quality.value)
  turbo.setAttribute('aria-pressed',String(activeTurbo))
  document.body.classList.toggle('turbo',activeTurbo)
  if (quality.value === 'fast') deck.querySelector('.mp4 .setting').textContent = 'FAST'
  if (quality.value === 'h264') deck.querySelector('.mp4 .setting').textContent = 'H.264'
  if (quality.value === 'tab') deck.querySelector('.mp4 .setting').textContent = 'AUTO'
}

function report(text, error = false) {
  message.textContent = text
  message.classList.toggle('error', error)
}

function reset() {
  url.removeAttribute('aria-invalid')
  byId('paste').hidden = !!url.value
  byId('clear').hidden = !url.value
  const video = parseLink(url.value)
  tabOption(video)
  const help = {turbo:'turboHint', fast:'fastHint', tab:'tabHint', h264:'h264Hint'}[quality.value]
  report(help ? t(help) : video ? t('ready') : hint)
}

function choose() {
  const mode = form.elements.mode.value
  const audio = mode === 'mp3'
  document.body.classList.toggle('audio', audio)
  quality.replaceChildren(...formats[mode].map(([key, text]) => new Option(text, key)))
  if (picked[mode]) quality.value = picked[mode]
  byId('download').querySelector('span').textContent = t('download', mode.toUpperCase())
  reset()
}

form.querySelectorAll('input[name=mode]').forEach(input => input.onchange = choose)
quality.onchange = () => {
  picked[form.elements.mode.value] = quality.value
  reset()
}
turbo.onclick = () => {
  quality.value = quality.value === 'turbo' ? 'fast' : 'turbo'
  quality.onchange()
}
deck.onclick = () => {
  form.elements.mode.value = form.elements.mode.value === 'mp4' ? 'mp3' : 'mp4'
  choose()
}
url.oninput = reset
url.onpaste = event => {
  const text = event.clipboardData.getData('text')
  if (!parseLink(text)) return
  event.preventDefault()
  url.value = text.trim()
  reset()
}
byId('clear').onclick = () => {
  url.value = ''
  reset()
  url.focus()
}
byId('paste').onclick = async () => {
  try {
    const value = (await navigator.clipboard.readText()).trim()
    if (!value) throw new Error()
    url.value = value
    reset()
  } catch {
    report(t('manual'))
  }
  url.focus()
}
const cancel = byId('cancel')
const resume = byId('resume')
let pendingStart

function setCancelling(active) {
  cancel.disabled = active
  cancel.querySelector('span').textContent = t(active ? 'cancelling' : 'cancel')
  if (active) resume.disabled = true
}

function cancelJob() {
  if (!current || cancel.disabled) return
  setCancelling(true)
  channel.postMessage({cancel:current})
}
cancel.onclick = cancelJob
resume.onclick = () => {
  resume.disabled = true
  channel.postMessage({resume:current})
}

function busy(active) {
  deck.disabled = active
  turbo.disabled = active
  document.body.classList.toggle('busy', active)
  for (const input of form.querySelectorAll('input, select, button:not(#cancel)')) input.disabled = active
  byId('download').hidden = active
  cancel.hidden = !active
  byId(active ? 'cancel' : 'download').focus({preventScroll:true})
}


const channel = new BroadcastChannel('kasseta')
const bar = byId('bar')
let current

function display(state) {
  if (state.id !== current) {
    current = state.id
    setCancelling(false)
    if (!state.local) {
      form.elements.mode.value = state.mode
      picked[state.mode] = state.quality
      url.value = state.link
      choose()
    }
    busy(true)
  }
  if (state.end) setCancelling(false)
  else if (state.cancelling) setCancelling(true)
  if (cancel.disabled) return
  const offered = state.canResume && !state.end
  const showResume = offered && resume.hidden
  const wasFocused = document.activeElement === resume
  resume.hidden = !offered
  resume.disabled = !offered
  if (showResume) resume.focus({preventScroll:true})
  if (wasFocused && !offered) byId('cancel').focus({preventScroll:true})
  report(state.text, state.error)
  bar.hidden = !!state.end
  if (state.progress == null) bar.removeAttribute('value')
  else bar.value = state.progress
  if (state.end) {
    current = null
    busy(false)
  }
}

function canonical({site,id}) {
  if (site === 'youtube') return 'https://youtu.be/' + id
  if (site === 'vk') return 'https://vkvideo.ru/video' + id
  return 'https://rutube.ru/video/' + id + '/'
}

byId('openUmp').onclick = () => byId('umpFile').click()
byId('umpFile').onchange = async event => {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file || current) return
  const id = crypto.randomUUID()
  const name = 'tmp-' + Date.now() + '-' + id + '-input'
  const state = {id, local:true, text:t('umpReading'), failure:t('startFailed')}
  display(state)
  let folder
  const copy = new AbortController()
  cancel.onclick = () => {
    setCancelling(true)
    copy.abort()
  }
  try {
    const root = await navigator.storage.getDirectory()
    folder = await root.getDirectoryHandle('kasseta', {create:true})
    const input = await folder.getFileHandle(name, {create:true})
    await file.stream().pipeTo(await input.createWritable(), {signal:copy.signal})
    cancel.onclick = cancelJob
    await start(state, {site:'ump', id:name, mode:'mp4', title:file.name.replace(/\.ump$/i, '')})
  } catch (error) {
    if (folder) await folder.removeEntry(name).catch(() => {})
    const text = copy.signal.aborted ? t('cancelled') : error.name === 'QuotaExceededError' ? t('space') : state.failure
    display({...state, text, end:true, error:!copy.signal.aborted})
  } finally {
    cancel.onclick = cancelJob
  }
}

form.onsubmit = async event => {
  event.preventDefault()
  if (current) return
  const video = parseLink(url.value)
  if (!video) {
    url.setAttribute('aria-invalid','true')
    report(t('invalid'), true)
    url.focus()
    return
  }
  const state = {id:crypto.randomUUID(),mode:form.elements.mode.value,quality:quality.value,link:canonical(video)}
  state.text = t('opening')
  state.failure = t('startFailed')
  display(state)
  try {
    const args = {...video, mode:state.mode, quality:state.quality}
    if (['tab','fast','turbo','h264'].includes(state.quality)) {
      const permissions = ['webRequest','webRequestBlocking','webRequestFilterResponse']
      if (state.quality !== 'tab') permissions.push('scripting')
      const granted = video.id === youtubeTab?.id && await api.permissions.request({permissions})
      if (cancel.disabled) {
        if (granted) await api.runtime.sendMessage({type:'release'}).catch(() => {})
        display({...state, text:t('cancelled'), end:true})
        return
      }
      if (!granted) {
        display({...state, text:t('tabAccess'), end:true, error:true})
        return
      }
      args.tabId = youtubeTab.tabId
    }
    await start(state, args)
  } catch {
    if (current === state.id) {
      display({...state, text:cancel.disabled ? t('cancelled') : state.failure, end:true, error:!cancel.disabled})
    }
  }
}

async function start(state, args) {
  pendingStart = state.id
  const other = await api.runtime.sendMessage({
    type:api.runtime.getBrowserInfo ? 'run' : 'start', state, language:t('language'), args
  })
  if (!other && current === state.id) throw new Error()
  if (other && other.id !== state.id) {
    if (state.local) {
      const root = await navigator.storage.getDirectory()
      const folder = await root.getDirectoryHandle('kasseta')
      await folder.removeEntry(args.id).catch(() => {})
    }
    display(other)
  }
}

choose()
let restored = false
channel.onmessage = ({data}) => {
  if (data.state && (!current || current === data.state.id)) {
    restored = true
    if (pendingStart === data.state.id) {
      pendingStart = null
      // первый клик мог прийти до запуска фоновой страницы
      if (cancel.disabled && !data.state.end && !data.state.cancelling) channel.postMessage({cancel:current})
    }
    display(data.state)
  }
}
channel.postMessage({query:true})
api.tabs.query({active:true,currentWindow:true}).then(([tab]) => {
  const video = parseLink(tab?.url || '')
  if (api.runtime.getBrowserInfo && video?.site === 'youtube' &&
      /^https:\/\/www\.youtube\.com\/(watch\?|shorts\/)/.test(tab.url)) {
    youtubeTab = {tabId:tab.id, id:video.id}
  }
  if (video && !restored && !current && !url.value) {
    url.value = canonical(video)
    reset()
  }
})
