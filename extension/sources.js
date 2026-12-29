export class Problem extends Error {}

const providers = {
  rutube: {id: /^[a-z0-9]{32}$/, hosts: ['rutube.ru', 'rtbcdn.ru']},
  youtube: {id: /^[\w-]{11}$/, hosts: ['googlevideo.com']},
  vk: {id: /^-?\d{1,15}_\d{1,15}$/, hosts: ['vkuser.net', 'vk-cdn.net', 'vkvd.net', 'userapi.com', 'mycdn.me', 'okcdn.ru', 'vkvideo.ru']}
}

export function valid({site, id, mode, quality}) {
  return Object.hasOwn(providers, site) && typeof id === 'string' && providers[site].id.test(id) &&
    ((mode === 'mp4' && ['1080','720','480','360'].includes(quality)) ||
     (mode === 'mp3' && ['128','192','256'].includes(quality)))
}

export function mediaFetch(site, signal) {
  return async (url, init = {}) => {
    const target = new URL(url instanceof Request ? url.url : url)
    const allowed = providers[site].hosts.some(host => target.hostname === host || target.hostname.endsWith('.' + host))
    if (!allowed || target.protocol !== 'https:' || target.port || target.username || target.password) {
      throw new Problem('Неизвестный адрес видео')
    }
    const timer = new AbortController()
    const timeout = setTimeout(() => timer.abort(), 45000)
    return fetch(url, {
      ...init, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      signal: AbortSignal.any([signal, timer.signal, init.signal].filter(Boolean))
    }).finally(() => clearTimeout(timeout))
  }
}

async function page(url, signal) {
  const result = await fetch(url, {
    credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(25000)])
  })
  if (!result.ok) throw new Problem('Видео недоступно. Проверьте, открывается ли оно без входа')
  return result
}

function pick(items, {mode, quality}) {
  const sorted = items.filter(item => item.url).sort((a,b) => a.height - b.height)
  if (mode === 'mp3') return sorted[0]
  return sorted.filter(item => item.height <= Number(quality)).at(-1)
}

async function playlist(master, args, signal) {
  const load = mediaFetch(args.site, signal)
  const text = await (await load(master)).text()
  if (text.includes('#EXTINF:')) return {url:master, list:text}
  const variants = []
  for (const match of text.matchAll(/#EXT-X-STREAM-INF:([^\r\n]+)\r?\n([^\r\n]+)/g)) {
    const height = Number(match[1].match(/RESOLUTION=\d+x(\d+)/)?.[1])
    if (height) variants.push({height, url: new URL(match[2].trim(), master).href})
  }
  const best = pick(variants, args)
  if (!best) throw new Problem('Попробуйте выбрать качество до 1080p')
  // отдельная звуковая дорожка описана только в основном плейлисте
  if (text.includes('TYPE=AUDIO')) return {url:master}
  for (const variant of variants.filter(v => v.height === best.height)) {
    try {
      const result = await load(variant.url)
      const list = await result.text()
      if (result.ok && list.includes('#EXTINF:')) return {url:variant.url, list}
    } catch {
      signal.throwIfAborted()
    }
  }
  throw new Problem('Не удалось открыть видеопоток')
}

async function rutube(args, signal) {
  const response = await page('https://rutube.ru/api/play/options/' + args.id + '/?format=json&no_404=true', signal)
  const data = await response.json()
  const master = data.video_balancer?.m3u8 || data.video_balancer?.default
  if (data.acl_access?.allowed === false || data.drm_token || data.is_hidden || !master) {
    throw new Problem('RUTUBE не открыл видео. Нужна общедоступная запись')
  }
  return {title: data.title, ...await playlist(master, args, signal)}
}

function jsonAfter(html, pattern) {
  const match = pattern.exec(html)
  if (!match) return
  const start = match.index + match[0].length
  let depth = 0, quoted = false
  for (let i = start; i < html.length; i++) {
    const char = html[i]
    if (quoted && char === '\\') i++
    else if (char === '"') quoted = !quoted
    else if (!quoted && char === '{') depth++
    else if (!quoted && char === '}' && --depth === 0) return JSON.parse(html.slice(start, i+1))
  }
}

async function youtube(args, signal) {
  const html = await (await page('https://www.youtube.com/watch?v=' + args.id, signal)).text()
  const player = jsonAfter(html, /ytInitialPlayerResponse\s*=\s*/)
  const details = player?.videoDetails
  const streams = player?.streamingData
  if (details?.isLive || player?.playabilityStatus?.status !== 'OK' || !streams) {
    throw new Problem('YouTube не открыл видео без входа')
  }
  const audio = streams.adaptiveFormats?.find(f => f.url && f.mimeType.startsWith('audio/mp4'))
  const file = args.mode === 'mp3' && audio || pick((streams.formats || []).filter(f => f.mimeType.startsWith('video/mp4')), args)
  if (file) return {title: details?.title, url: file.url, direct: true}
  if (streams.hlsManifestUrl) return {title: details?.title, ...await playlist(streams.hlsManifestUrl, args, signal)}
  throw new Problem('Для этого видео YouTube не дал прямую ссылку на файл')
}

async function vkPlayer(owner, id, signal) {
  const frame = document.createElement('iframe')
  frame.hidden = true
  frame.referrerPolicy = 'no-referrer'
  frame.src = 'https://vkvideo.ru/video_ext.php?oid=' + owner + '&id=' + id + '#kasseta'
  const {port1, port2} = new MessageChannel()
  const stop = AbortSignal.any([signal, AbortSignal.timeout(30000)])
  try {
    return await new Promise(resolve => {
      port1.onmessage = event => resolve(event.data)
      stop.addEventListener('abort', () => resolve(null), {once:true})
      frame.onload = () => frame.contentWindow.postMessage('kasseta-vk', 'https://vkvideo.ru', [port2])
      document.body.append(frame)
    })
  } finally {
    frame.remove()
    port1.close()
  }
}

async function vk(args, signal) {
  const [owner, id] = args.id.split('_')
  const html = await (await page('https://vkvideo.ru/video_ext.php?oid=' + owner + '&id=' + id, signal)).text()
  const info = jsonAfter(html, /(?:var\s+)?playerParams\s*=\s*/)?.params?.[0]
  if (!info) {
    const video = await vkPlayer(owner, id, signal)
    if (video?.id !== args.id) throw new Problem('Для этого ролика VK не предлагает скачивание')
    const file = pick(video.formats, args)
    if (!file) throw new Problem('В этом качестве нет файла. Выберите до 1080p')
    return {title: video.title, url: file.url, direct: true}
  }
  if (info.live === 1) throw new Problem('Эфир ещё идёт')
  const files = Object.keys(info).filter(key => /^url\d+$/.test(key))
    .map(key => ({height: Number(key.slice(3)), url: info[key]}))
  const file = pick(files, args)
  if (file) return {title: info.md_title, url: file.url, direct: true}
  if (info.hls) return {title: info.md_title, ...await playlist(info.hls, args, signal)}
  throw new Problem('VK не дал ссылку на файл в этом качестве')
}

export function resolveVideo(args, signal) {
  return {rutube, youtube, vk}[args.site](args, signal)
}
