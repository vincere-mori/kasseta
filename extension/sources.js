let messages
export async function setLanguage(language) {
  if (chrome.i18n || messages) return
  const locale = language === 'ru' ? 'ru' : 'en'
  messages = await (await fetch(chrome.runtime.getURL('_locales/' + locale + '/messages.json'))).json()
}

export const t = (key, value) => chrome.i18n ? chrome.i18n.getMessage(key, value) :
  messages[key].message.replace('$1', value)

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
      throw new Problem(t('unknown'))
    }
    const timer = new AbortController()
    const timeout = setTimeout(() => timer.abort(), 45000)
    return fetch(url, {
      ...init, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      signal: AbortSignal.any([signal, timer.signal, init.signal].filter(Boolean))
    }).finally(() => clearTimeout(timeout))
  }
}

async function page(url, signal, credentials = 'omit') {
  const result = await fetch(url, {
    credentials, referrerPolicy: 'no-referrer', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(25000)])
  })
  if (!result.ok) throw new Problem(t('unavailable'))
  return result
}

function pick(items, {mode, quality}) {
  const sorted = items.filter(item => item.url).sort((a,b) => a.height - b.height)
  if (mode === 'mp3') return sorted[0]
  return sorted.filter(item => item.height <= Number(quality)).at(-1)
}

export async function playlist(master, args, signal) {
  const load = mediaFetch(args.site, signal)
  const text = await (await load(master)).text()
  if (text.includes('#EXTINF:')) return {url:master, list:text}
  const variants = []
  for (const match of text.matchAll(/#EXT-X-STREAM-INF:([^\r\n]+)\r?\n([^\r\n]+)/g)) {
    const height = Number(match[1].match(/RESOLUTION=\d+x(\d+)/)?.[1])
    if (height) variants.push({height, url: new URL(match[2].trim(), master).href})
  }
  const best = pick(variants, args)
  if (!best) throw new Problem(t('tryQuality'))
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
  throw new Problem(t('stream'))
}

async function rutube(args, signal) {
  const response = await page('https://rutube.ru/api/play/options/' + args.id + '/?format=json&no_404=true', signal)
  const data = await response.json()
  const master = data.video_balancer?.m3u8 || data.video_balancer?.default
  if (data.acl_access?.allowed === false || data.drm_token || data.is_hidden || !master) {
    throw new Problem(t('rutube'))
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
  const url = 'https://www.youtube.com/watch?v=' + args.id
  async function readPlayer(credentials) {
    const html = await (await page(url, signal, credentials)).text()
    return jsonAfter(html, /ytInitialPlayerResponse\s*=\s*/)
  }

  let player = await readPlayer('omit')
  if (player?.playabilityStatus?.status === 'LOGIN_REQUIRED') {
    player = await readPlayer('include')
  }

  const status = player?.playabilityStatus
  const details = player?.videoDetails
  const streams = player?.streamingData
  if (details?.isLive || status?.status === 'LIVE_STREAM_OFFLINE') throw new Problem(t('live'))
  if (status?.status === 'LOGIN_REQUIRED') {
    const verification = /not a bot|не (?:робот|бот)/i.test(status.reason)
    throw new Problem(t(verification ? 'youtubeVerify' : 'youtubeLogin'))
  }
  if (!status || (details?.videoId && details.videoId !== args.id)) throw new Problem(t('youtubePlayer'))
  if (status.status !== 'OK') throw new Problem(t('youtubeUnavailable'))
  if (!streams) throw new Problem(t('youtubeLink'))
  const available = f => f.url && !f.drmFamilies?.length && !f.licenseInfos?.length
  const tracks = (streams.adaptiveFormats || []).filter(available)
  const audio = tracks.filter(f => f.mimeType?.startsWith('audio/mp4'))
    .sort((a, b) => Number(!!b.audioTrack?.audioIsDefault) - Number(!!a.audioTrack?.audioIsDefault) ||
      (b.bitrate || 0) - (a.bitrate || 0))[0]
  const files = (streams.formats || []).filter(f => available(f) && f.mimeType?.startsWith('video/mp4'))
  const choices = []
  if (args.mode === 'mp3') {
    if (audio) choices.push({url:audio.url, direct:true})
    for (const file of files.sort((a,b) => a.height - b.height)) choices.push({url:file.url, direct:true})
  } else {
    const videos = audio ? tracks.filter(f => f.mimeType?.startsWith('video/mp4') &&
      /avc1|av01|vp09/.test(f.mimeType)) : []
    const heights = new Set([...files, ...videos].map(f => f.height).filter(h => h > 0 && h <= Number(args.quality)))
    for (const height of [...heights].sort((a,b) => b - a)) {
      // при равном качестве готовый файл не требует сборки
      for (const f of files.filter(f => f.height === height)) choices.push({url:f.url, direct:true})
      const variants = videos.filter(f => f.height === height)
        .sort((a,b) => Number(b.mimeType.includes('avc1')) - Number(a.mimeType.includes('avc1')))
      for (const f of variants) choices.push({url:f.url, audioUrl:audio.url})
    }
  }
  if (streams.hlsManifestUrl) choices.push({url:streams.hlsManifestUrl, hls:true})
  if (!choices.length) throw new Problem(t('youtubeLink'))
  return {title:details?.title, ...choices[0], alternatives:choices.slice(1)}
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
    if (video?.id !== args.id) throw new Problem(t('vkDownload'))
    const file = pick(video.formats, args)
    if (!file) throw new Problem(t('qualityUnavailable'))
    return {title: video.title, url: file.url, direct: true}
  }
  if (info.live === 1) throw new Problem(t('live'))
  const files = Object.keys(info).filter(key => /^url\d+$/.test(key))
    .map(key => ({height: Number(key.slice(3)), url: info[key]}))
  const file = pick(files, args)
  if (file) return {title: info.md_title, url: file.url, direct: true}
  if (info.hls) return {title: info.md_title, ...await playlist(info.hls, args, signal)}
  throw new Problem(t('vkQuality'))
}

export function resolveVideo(args, signal) {
  return {rutube, youtube, vk}[args.site](args, signal)
}
