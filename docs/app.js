const byId = id => document.getElementById(id)
const form = document.querySelector('form')
const url = byId('url')
const quality = byId('quality')
const message = byId('status')
const hint = message.textContent
const formats = {
  mp4: [['1080', 'До 1080p'], ['720', 'До 720p'], ['480', 'До 480p'], ['360', 'До 360p']],
  mp3: [['192', '192 кбит/с'], ['128', '128 кбит/с'], ['256', '256 кбит/с']]
}
const picked = {}
let controller
let extension
let extensionOrigin

window.addEventListener('message', event => {
  const frame = byId('kasseta-extension')
  if (event.data !== 'kasseta-ready' || !frame || event.source !== frame.contentWindow) return
  if (!/^(chrome|moz)-extension:\/\//.test(event.origin)) return
  extension = event.source
  extensionOrigin = event.origin
  if (!controller) reset()
})

function report(text, error = false) {
  message.textContent = text
  message.classList.toggle('error', error)
}

function reset() {
  url.removeAttribute('aria-invalid')
  byId('paste').hidden = !!url.value
  byId('clear').hidden = !url.value
  report(extension ? 'Файл сохранится на этом устройстве' : hint)
  byId('install').hidden = !!extension
}

function choose() {
  const mode = form.elements.mode.value
  const audio = mode === 'mp3'
  byId('kind').textContent = audio ? 'аудио' : 'видео'
  document.body.classList.toggle('audio', audio)
  quality.replaceChildren(...formats[mode].map(([key, text]) => new Option(text, key)))
  if (picked[mode]) quality.value = picked[mode]
  byId('download').querySelector('span').textContent = 'Скачать ' + mode.toUpperCase()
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
    report('Вставьте ссылку вручную в поле выше.')
  }
  url.focus()
}
byId('cancel').onclick = () => controller?.abort()

function busy(active) {
  deck.disabled = active
  document.body.classList.toggle('busy', active)
  for (const input of form.querySelectorAll('input, select, button:not(#cancel)')) input.disabled = active
  byId('download').hidden = active
  byId('cancel').hidden = !active
  byId(active ? 'cancel' : 'download').focus({preventScroll:true})
}

const modal = document.querySelector('dialog')
function showInfo(id) {
  for (const item of modal.querySelectorAll('article')) item.hidden = item.id !== id
  modal.setAttribute('aria-label', byId(id).querySelector('h2').textContent)
  modal.showModal()
}
byId('help').onclick = () => showInfo('steps')
byId('limits').onclick = () => showInfo('policy')
byId('install').onclick = () => showInfo('setup')
byId('close').onclick = () => modal.close()
modal.onclick = event => {
  const box = modal.getBoundingClientRect()
  if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) modal.close()
}
choose()

async function receive(args, signal) {
  const root = await navigator.storage.getDirectory()
  const folder = await root.getDirectoryHandle('kasseta', {create: true})
  // после закрытия вкладки таймер очистки уже не выполнится
  for await (const key of folder.keys()) {
    if (/^tmp-\d{13}-[a-f0-9-]+$/.test(key) && Date.now() - Number(key.split('-')[1]) > 86400000) {
      await folder.removeEntry(key).catch(() => {})
    }
  }
  const name = 'tmp-' + Date.now() + '-' + crypto.randomUUID()
  const file = await folder.getFileHandle(name, {create: true})
  const writer = await file.createWritable()
  const {port1, port2} = new MessageChannel()
  let title = 'Кассета'
  let timeout
  try {
    await new Promise((resolve, reject) => {
      const stop = () => reject(new Error('Загрузка отменена'))
      signal.addEventListener('abort', stop, {once:true})
      signal.throwIfAborted()
      const wait = () => {
        clearTimeout(timeout)
        timeout = setTimeout(() => reject(new Error('Нет ответа. Обновите страницу и попробуйте ещё раз')), 120000)
      }
      wait()
      port1.onmessage = async ({data}) => {
        wait()
        if (data.error) return reject(new Error(data.error))
        if (data.title) title = data.title
        if (data.progress != null) report('Загрузка ' + data.progress + '%')
        if (data.mb != null) report('Загружено ' + data.mb + ' МБ')
        if (data.bytes) {
          try {
            await writer.write({type:'write', position:data.position, data:data.bytes})
            port1.postMessage('written')
          } catch (error) { reject(error) }
        }
        if (data.done) resolve()
      }
      extension.postMessage(args, extensionOrigin, [port2])
    })
    signal.throwIfAborted()
    await writer.close()
    const result = await file.getFile()
    signal.throwIfAborted()
    if (!result.size) throw new Error('Пустой файл. Попробуйте другое качество')
    const save = document.createElement('a')
    save.download = title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim().slice(0,120) + '.' + args.mode
    save.href = URL.createObjectURL(result)
    save.click()
    setTimeout(() => {
      URL.revokeObjectURL(save.href)
      folder.removeEntry(name).catch(() => {})
    }, 300000)
    report('Проверьте загрузки браузера')
  } catch (error) {
    port1.postMessage('cancel')
    await writer.abort().catch(() => {})
    await folder.removeEntry(name).catch(() => {})
    throw error
  } finally {
    clearTimeout(timeout)
    port1.close()
  }
}

form.onsubmit = async event => {
  event.preventDefault()
  if (controller) return
  reset()
  const video = parseLink(url.value)
  if (!video) {
    byId('install').hidden = true
    report('Вставьте ссылку на видео с RUTUBE, YouTube или VK', true)
    url.setAttribute('aria-invalid', 'true')
    url.focus()
    return
  }
  if (!extension) return showInfo('setup')
  controller = new AbortController()
  const args = {...video, mode: form.elements.mode.value, quality: quality.value}
  busy(true)
  report('Открываем видео…')
  try {
    await receive(args, controller.signal)
  } catch (error) {
    if (controller.signal.aborted) report('Загрузка отменена')
    else if (error.name === 'QuotaExceededError') report('Не хватает места на диске', true)
    else report(error.name === 'Error' ? error.message : 'Не удалось записать файл. Проверьте доступ к хранилищу браузера', true)
  } finally {
    controller = null
    busy(false)
  }
}

byId(/Firefox/.test(navigator.userAgent) ? 'firefox' : 'chromium').open = true
url.value = sessionStorage.getItem('kasseta-link') || ''
sessionStorage.removeItem('kasseta-link')
reset()
byId('refresh').onclick = () => {
  sessionStorage.setItem('kasseta-link', url.value)
  location.reload()
}
