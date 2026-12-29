const byId = id => document.getElementById(id)
const form = document.querySelector('form')
const url = byId('url')
const quality = byId('quality')
const message = byId('status')
const save = byId('again')
const hint = message.textContent
const formats = {
  mp4: [['1080', 'До 1080p'], ['720', 'До 720p'], ['480', 'До 480p'], ['360', 'До 360p']],
  mp3: [['192', '192 кбит/с'], ['128', '128 кбит/с'], ['256', '256 кбит/с']]
}
const picked = {}
let controller

function report(text, error = false) {
  message.textContent = text
  message.classList.toggle('error', error)
}

function reset() {
  if (save.href) URL.revokeObjectURL(save.href)
  save.removeAttribute('href')
  save.hidden = true
  url.removeAttribute('aria-invalid')
  byId('paste').hidden = !!url.value
  byId('clear').hidden = !url.value
  report(hint)
}

function choose() {
  const mode = form.elements.mode.value
  const audio = mode === 'mp3'
  byId('kind').textContent = audio ? 'аудио' : 'видео'
  document.body.classList.toggle('audio', audio)
  quality.replaceChildren(...formats[mode].map(([key, text]) => new Option(text, key)))
  if (picked[mode]) quality.value = picked[mode]
  drawTape(audio)
  reset()
}

function getId(input) {
  let link
  try {
    const raw = input.trim()
    link = new URL(raw.includes('://') ? raw : 'https://' + raw)
  } catch { return }
  if (!['http:', 'https:'].includes(link.protocol) || link.username || link.password ||
      !['rutube.ru','m.rutube.ru','www.rutube.ru'].includes(link.host)) return
  return link.pathname.match(/^\/(?:video|shorts|(?:play\/)?embed)\/([0-9a-f]{32})\/?$/i)?.[1].toLowerCase()
}

form.querySelectorAll('input[name=mode]').forEach(input => input.onchange = choose)
quality.onchange = () => {
  picked[form.elements.mode.value] = quality.value
  reset()
}
url.oninput = reset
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
    report('Вставьте ссылку вручную в поле выше.')
  }
  url.focus()
}
byId('cancel').onclick = () => controller?.abort()

function busy(active) {
  document.body.classList.toggle('busy', active)
  for (const input of form.querySelectorAll('input, select, button:not(#cancel)')) input.disabled = active
  byId('download').hidden = active
  byId('cancel').hidden = !active
  byId(active ? 'cancel' : 'download').focus({preventScroll:true})
}

form.onsubmit = async event => {
  event.preventDefault()
  if (controller) return
  reset()
  const id = getId(url.value)
  if (!id) {
    report('Вставьте ссылку на открытый ролик или Shorts с rutube.ru', true)
    url.setAttribute('aria-invalid', 'true')
    url.focus()
    return
  }
  const mode = form.elements.mode.value
  controller = new AbortController()
  busy(true)
  report('Подготавливаем файл…')
  let waiting = setTimeout(() => report('Первый запуск сервера может занять около минуты…'), 8000)
  const timeout = setTimeout(() => controller.abort('timeout'), 260000)
  try {
    const response = await fetch('https://kasseta-api.onrender.com/file', {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer',
      body: JSON.stringify({id, mode, quality:quality.value}),
      signal: controller.signal
    })
    clearTimeout(waiting)
    const type = response.headers.get('Content-Type') || ''
    if (type.startsWith('application/json')) {
      report((await response.json()).error || 'Не получилось скачать ролик.', true)
      return
    }
    if (!response.ok || !type.startsWith(mode === 'mp4' ? 'video/mp4' : 'audio/mpeg')) {
      report('Сервер пока недоступен. Повторите через минуту.', true)
      return
    }
    const total = Number(response.headers.get('Content-Length'))
    const reader = response.body.getReader()
    const parts = []
    let bytes = 0
    for (;;) {
      const {done, value} = await reader.read()
      if (done) break
      parts.push(value)
      bytes += value.length
      report(total ? 'Загрузка ' + Math.min(100, Math.floor(bytes * 100 / total)) + '%' : 'Получаем файл…')
    }
    if (!bytes) throw new Error()
    save.download = decodeURIComponent(response.headers.get('X-Filename') || 'Кассета.' + mode)
    save.href = URL.createObjectURL(new Blob(parts, {type}))
    save.hidden = false
    save.click()
    report('Файл передан браузеру, ' + (bytes / 1e6).toLocaleString('ru', {maximumFractionDigits:2}) + ' МБ')
  } catch {
    if (controller.signal.aborted && controller.signal.reason !== 'timeout') report('Загрузка отменена')
    else report('Соединение прервалось. Попробуйте ещё раз.', true)
  } finally {
    clearTimeout(waiting)
    clearTimeout(timeout)
    controller = null
    busy(false)
  }
}

const modal = document.querySelector('dialog')
function showInfo(steps) {
  byId('steps').hidden = !steps
  byId('policy').hidden = steps
  modal.setAttribute('aria-label', byId(steps ? 'steps' : 'policy').querySelector('h2').textContent)
  modal.showModal()
}
byId('help').onclick = () => showInfo(true)
byId('limits').onclick = () => showInfo(false)
byId('close').onclick = () => modal.close()
modal.onclick = event => {
  if (event.target === modal && !modal.matches(':hover')) modal.close()
}
choose()
