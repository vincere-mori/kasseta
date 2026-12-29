const t = (key, value) => chrome.i18n.getMessage(key, value)
const api = globalThis.browser ?? chrome
const byId = id => document.getElementById(id)
const form = document.querySelector('form')
const url = byId('url')
const quality = byId('quality')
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

function report(text, error = false) {
  message.textContent = text
  message.classList.toggle('error', error)
}

function reset() {
  url.removeAttribute('aria-invalid')
  byId('paste').hidden = !!url.value
  byId('clear').hidden = !url.value
  report(parseLink(url.value) ? t('ready') : hint)
}

function choose() {
  const mode = form.elements.mode.value
  const audio = mode === 'mp3'
  document.body.classList.toggle('audio', audio)
  quality.replaceChildren(...formats[mode].map(([key, text]) => new Option(text, key)))
  if (picked[mode]) quality.value = picked[mode]
  byId('download').querySelector('span').textContent = t('download', mode.toUpperCase())
  drawTape(audio, quality.value)
  reset()
}

form.querySelectorAll('input[name=mode]').forEach(input => input.onchange = choose)
quality.onchange = () => {
  picked[form.elements.mode.value] = quality.value
  drawTape(form.elements.mode.value === 'mp3', quality.value)
  reset()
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
byId('cancel').onclick = () => channel.postMessage({cancel: current})

function busy(active) {
  deck.disabled = active
  document.body.classList.toggle('busy', active)
  for (const input of form.querySelectorAll('input, select, button:not(#cancel)')) input.disabled = active
  byId('download').hidden = active
  byId('cancel').hidden = !active
  byId(active ? 'cancel' : 'download').focus({preventScroll:true})
}


const channel = new BroadcastChannel('kasseta')
const bar = byId('bar')
let current

function display(state) {
  if (state.id !== current) {
    current = state.id
    form.elements.mode.value = state.mode
    picked[state.mode] = state.quality
    url.value = state.link
    choose()
    busy(true)
  }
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

async function startJob(state) {
  document.body.classList.add('job')
  const controller = new AbortController()
  function update(text, progress, end = false, error = false) {
    Object.assign(state,{text, progress, end, error})
    display(state)
    document.title = text + ' | ' + t('appName')
    channel.postMessage({state})
  }
  byId('cancel').onclick = () => controller.abort()
  channel.onmessage = ({data}) => {
    if (data.cancel === state.id) controller.abort()
    if (data.query && !state.end) channel.postMessage({state})
  }
  window.addEventListener('pagehide', () => {
    if (!state.end) channel.postMessage({state:{...state,text:t('stopped'),end:true}})
  })
  update(t('opening'))
  try {
    const {processFile} = await import('./process.js')
    await processFile({...parseLink(state.link),mode:state.mode,quality:state.quality}, controller.signal, update)
    update(t('complete'), 100, true)
    window.close()
  } catch (error) {
    if (controller.signal.aborted) {
      update(t('cancelled'), null, true)
      window.close()
    } else {
      const text = error.name === 'QuotaExceededError' ? t('space') :
        error.name === 'Error' ? error.message : t('failed')
      update(text, null, true, true)
    }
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
  if (document.body.classList.contains('job')) return startJob(state)
  display({...state,text:t('opening')})
  try {
    const hash = new URLSearchParams(state)
    await api.tabs.create({url:chrome.runtime.getURL('popup.html') + '#' + hash, active:false})
  } catch {
    display({...state,text:t('startFailed'),end:true,error:true})
  }
}

choose()
if (location.hash) {
  const state = Object.fromEntries(new URLSearchParams(location.hash.slice(1)))
  history.replaceState(null,'',location.pathname)
  startJob(state)
} else {
  channel.onmessage = ({data}) => {
    if (data.state && (!current || current === data.state.id)) display(data.state)
  }
  channel.postMessage({query:true})
  api.tabs.query({active:true,currentWindow:true}).then(([tab]) => {
    const video = parseLink(tab?.url || '')
    if (video && !current && !url.value) {
      url.value = canonical(video)
      reset()
    }
  })
}
