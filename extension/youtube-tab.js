import {umpTracks, umpReader} from './ump.js'
import {Problem, t} from './sources.js'

export function matchesVideo(url, id) {
  if (!URL.canParse(url)) return false
  const page = new URL(url)
  return !page.username && !page.password && page.origin === 'https://www.youtube.com' &&
    (page.pathname === '/watch' && page.searchParams.get('v') === id || page.pathname === '/shorts/' + id)
}

// выполняется только в созданной Кассетой вкладке
export function movePlayer(id, until, gapAt, hold, skipAhead, boost) {
  const page = new URL(location.href)
  if (page.username || page.password || page.origin !== 'https://www.youtube.com' || page.pathname !== '/watch' || page.searchParams.get('v') !== id) return
  const player = document.querySelector('#movie_player')
  if (!player) return
  const ad = player.classList.contains('ad-showing')
  const video = player.querySelector('video')
  if (!video) return
  if (video.mediaKeys) return 'protected'
  if (hold && !ad) {
    if (!video.paused) video.pause()
    return 'held'
  }
  if (video.paused && !video.ended) {
    // заглушённая вкладка не всегда означает, что сам плеер запущен без звука
    video.muted = true
    video.play().catch(() => {})
  }
  if (ad) return 'ad'
  if (!Number.isFinite(video.duration) || video.readyState < 1) return
  if (boost !== undefined && !video.ended) {
    const speed = boost && video.duration - video.currentTime > 18 ? 16 : 1
    try {
      if (speed > 1 && !video.muted) video.muted = true
      if (video.playbackRate !== speed) video.playbackRate = speed
    } catch {
      // если скорость недоступна, остаются переходы по буферу
    }
  }
  if (Number.isFinite(gapAt) && video.currentTime > gapAt + 1 && !video.seeking) {
    // плеер не запросит повторно участок, который уже есть в его буфере
    const ranges = video.buffered
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= gapAt + 0.1 && ranges.end(i) >= gapAt + 1) return 'cached'
    }
    video.currentTime = Math.max(0, gapAt - 0.25)
    return 'repairing'
  }
  if (video.ended) return 'ended'
  if (until <= video.currentTime + 5) return 'playing'
  if (video.seeking) return 'seeking'
  if (skipAhead && until > video.currentTime + 12) {
    // этот участок уже на диске, даже если плеер очистил буфер
    video.currentTime = Math.min(until, video.duration) - 2
    return 'playing'
  }
  const buffered = video.buffered
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) > video.currentTime + 0.2 || buffered.end(i) < video.currentTime) continue
    const target = Math.min(until, buffered.end(i), video.duration) - 2
    if (target > video.currentTime + 3) {
      video.currentTime = target
      return 'playing'
    }
    break
  }
  return 'buffering'
}

export async function readTab({id, tabId, quality}, signal, update, store, recovery = {}) {
  const {tabs, webRequest} = browser
  const tab = await tabs.get(tabId)
  signal.throwIfAborted()
  if (!matchesVideo(tab.url, id)) throw new Problem(t('tabChanged'))
  const title = tab.title?.replace(/^\(\d+\)\s+(?=.+ - YouTube$)/, '').replace(/ - YouTube$/, '') || id
  const turbo = quality === 'turbo'
  const fast = turbo || quality === 'fast' || quality === 'h264'
  const url = 'https://www.youtube.com/watch?v=' + id
  const target = fast ? (await tabs.create({url:'about:blank', active:false, windowId:tab.windowId, openerTabId:tabId})).id : tabId
  const codecScript = 'kasseta-mp4-' + target
  let preferMp4 = false
  const playerUrl = start => url + '&t=' + start + 's' + (preferMp4 ? '#kasseta-mp4' : '')
  const filters = new Map()
  const result = Promise.withResolvers()
  let closed = false
  let leaveOpen = false
  let queue = Promise.resolve()
  let lastBytes = 0
  let percent = 0
  let until = 0
  let lastChange = Date.now()
  let lastChunk = lastChange
  let polling = false
  let retryTick
  let quickChecks = 0
  let pendingMove
  let pace = 1000
  let intervals = 0
  let gapAt = null
  let gapSince = 0
  let next = []
  let lastRepair = -Infinity
  let retries = 0
  let skipAhead = false
  let retryNow = false
  const samples = [{at:lastChange, bytes:0}]
  let interval
  const cancel = () => result.reject(signal.reason)
  // вторая вкладка только подаёт фрагменты в общую очередь
  let second
  let secondTask
  let split = 0
  let secondBusy = false
  let secondMove
  let secondChange = 0
  const tail = new Map()

  function stopSecond(leave = false) {
    if (!second) return
    const key = second
    second = null
    clearTimeout(secondMove)
    tabs.onUpdated.removeListener(changedSecond)
    webRequest.onHeadersReceived.removeListener(receiveSecond)
    for (const [filter, info] of filters) {
      if (!info.extra) continue
      filters.delete(filter)
      try { filter.disconnect() } catch {}
    }
    if (!leave) return closePlayer(key)
  }

  async function closePlayer(key) {
    const page = await tabs.get(key).catch(() => null)
    if (page && (matchesVideo(page.url, id) || page.url === 'about:blank')) {
      await tabs.remove(key).catch(() => {})
    }
  }

  async function openSecond() {
    const page = await tabs.create({url:'about:blank', active:false, windowId:tab.windowId, openerTabId:target})
    if (closed || signal.aborted || until >= split) return closePlayer(page.id)
    second = page.id
    secondChange = Date.now()
    tabs.onUpdated.addListener(changedSecond, {tabId:second, properties:['url']})
    webRequest.onHeadersReceived.addListener(receiveSecond, {
      tabId:second, urls:['https://*.googlevideo.com/videoplayback*'], types:['xmlhttprequest']
    }, ['blocking','responseHeaders'])
    await tabs.update(second, {muted:true, url:playerUrl(split)})
  }

  async function driveSecond() {
    if (!second || secondBusy || closed || signal.aborted) return
    if (recovery.resume || Date.now() - secondChange > 15000) return stopSecond()
    secondBusy = true
    try {
      const end = Math.min(...tail.values())
      const [state] = await browser.scripting.executeScript({
        target:{tabId:second, frameIds:[0]}, func:movePlayer,
        args:[id, end, null, false, end === split, end > split]
      })
      if (state?.result === 'protected') result.reject(new Problem(t('protectedVideo')))
      if (state?.result === 'ended' && ![...filters.values()].some(info => info.extra)) await stopSecond()
    } catch {
      // вторая вкладка ещё открывается или уже закрыта
    } finally {
      secondBusy = false
    }
  }

  function receiveSecond(event) {
    if (second && event.tabId === second) receive(event, true)
  }

  function removed(key) {
    if (key === second) {
      stopSecond(true)
      return
    }
    if (key !== target) return
    leaveOpen = true
    if (interval !== undefined) result.reject(new Problem(t('tabChanged')))
  }
  function changedSecond(key, info) {
    if (key === second && info.url && !matchesVideo(info.url, id)) stopSecond(true)
  }
  function changed(key, info) {
    if (key === target && info.url && !matchesVideo(info.url, id)) removed(key)
  }

  const append = umpTracks(id, store, (progress, extra) => {
    if (closed) return
    if (turbo && !secondTask && progress.duration >= 300 && progress.next.length === 2 &&
        progress.until > 0 && progress.until < progress.duration / 2 && progress.gapAt == null) {
      split = Math.floor(progress.duration / 2)
      for (const part of progress.next) tail.set(part.id, split)
      secondTask = openSecond().catch(() => stopSecond())
    }
    next = progress.next
    if (progress.bytes === lastBytes && progress.until === until && progress.gapAt === gapAt) return
    lastBytes = progress.bytes
    const now = Date.now()
    const elapsed = now - lastChange
    if (!extra && elapsed >= 80 && elapsed < 20000) {
      pace = pace * 0.75 + elapsed * 0.25
      intervals++
    }
    if (!extra) lastChange = now
    percent = progress.percent
    const advanced = progress.until > until || progress.gapAt !== gapAt
    if ((gapAt != null || split) && progress.until > until + 12) skipAhead = true
    if (second && progress.until >= split && Math.min(...tail.values()) > progress.until + 15) {
      // если между частями остался пропуск, основная вкладка соберёт его по порядку
      void stopSecond()
    }
    until = progress.until
    if (gapAt !== progress.gapAt) gapSince = now
    if (gapAt !== progress.gapAt || (gapAt == null && advanced)) {
      recovery.resume = null
      retryNow = false
      lastRepair = -Infinity
      retries = 0
    }
    gapAt = progress.gapAt
    if (recovery.resume) return
    const size = (lastBytes / 1048576).toFixed(1)
    samples.push({at:now, bytes:lastBytes})
    while (samples.length > 2 && samples[1].at < now - 20000) samples.shift()
    const seconds = (now - samples[0].at) / 1000
    if (seconds >= 3) {
      const speed = ((lastBytes - samples[0].bytes) / seconds / 1048576).toFixed(2)
      update(t('tabSpeed', [String(percent), size, speed]), percent)
    } else {
      update(t('tabProgress', [String(percent), size]), percent)
    }
    if (fast && advanced) {
      quickChecks = 0
      clearTimeout(retryTick)
      if (until > 5 && gapAt == null && mainReceiving()) {
        // окончание короткого ответа будит плеер сразу, длинный поток не блокирует переход
        pendingMove ??= setTimeout(advance, 180)
      } else {
        advance()
      }
    }
  })

  function advance() {
    clearTimeout(pendingMove)
    pendingMove = undefined
    void tick()
  }

  function mainReceiving() {
    for (const info of filters.values()) if (!info.extra) return true
    return false
  }

  function inFlight() {
    for (const {reader, at} of filters.values()) {
      if (Date.now() - at < 8000 && reader.receiving(id, next)) return true
    }
    return false
  }

  function mediaTime(at) {
    return Math.floor(at / 60) + ':' + String(Math.floor(at % 60)).padStart(2,'0')
  }

  function holdForRetry(at) {
    recovery.resume = () => {
      recovery.resume = null
      retryNow = true
      retries = 0
      update(t('tabResume', String(percent)), percent)
      void tick()
    }
    update(t('tabRetry', [String(percent), mediaTime(at)]), percent)
  }

  async function tick() {
    if (closed || polling || signal.aborted) return
    if (!recovery.resume && !retryNow && !retries && Date.now() - lastChange > 30000) {
      update(t(fast ? 'fastWaiting' : 'tabWaiting', String(percent)), percent)
    }
    if (!fast) return
    const frontier = until
    const missing = gapAt
    const delay = [5000, 9000, 14000, 20000][Math.min(retries, 3)]
    // соседние ответы могут прийти в произвольном порядке
    const waiting = pendingMove !== undefined || inFlight() || (missing != null && Date.now() - gapSince < Math.min(2500, Math.max(600, pace)))
    const repair = !waiting && !retryNow && retries === 0 && !Number.isFinite(lastRepair) ? missing : null
    const skip = !waiting && skipAhead
    const joined = !!second && until > split + 1 && missing == null
    const boost = until > 0 && missing == null && !retryNow
    polling = true
    try {
      const [state] = await browser.scripting.executeScript({
        target:{tabId:target, frameIds:[0]}, func:movePlayer,
        args:[id, waiting ? 0 : until, repair, !!recovery.resume || joined, skip, boost]
      })
      if (state?.result === 'protected') return result.reject(new Problem(t('protectedVideo')))
      if (state?.result === 'ad' || joined || recovery.resume) return
      if (closed || signal.aborted || missing !== gapAt || frontier !== until || waiting || inFlight()) return
      if (skip && state?.result === 'playing') skipAhead = false
      if (preferMp4 && !lastBytes && Date.now() - lastChange >= 20000) {
        // если плеер не нашёл пару для MP4, снова разрешаем исходные кодеки
        const current = await tabs.get(target).catch(() => null)
        if (!current || closed || signal.aborted || until || !matchesVideo(current.url, id)) return
        preferMp4 = false
        await tabs.update(target, {muted:true, url:playerUrl(0)}).catch(() => removed(target))
        return
      }
      const busy = state?.result === 'seeking' || state?.result === 'buffering'
      if (busy && quickChecks < 2) {
        // фрагмент уже на диске, но браузер ещё не добавил его в буфер
        clearTimeout(retryTick)
        retryTick = setTimeout(tick, ++quickChecks * 120)
      }
      const cached = state?.result === 'cached' && repair != null
      const repairing = state?.result === 'repairing' && repair != null
      const stallDelay = intervals < 5 ? 20000 : Math.max(8000, Math.min(20000, pace * 5))
      const stale = missing != null ? 5000 : stallDelay
      const idle = (state?.result === 'playing' || busy) && until > 0 &&
        Date.now() - lastChunk >= 5000 &&
        Date.now() - Math.max(lastChange, lastRepair) >= Math.max(stale, delay)
      const stuck = missing != null && Number.isFinite(lastRepair) &&
        Date.now() - Math.max(gapSince, lastRepair) >= delay
      const ended = state?.result === 'ended' && !mainReceiving()
      if (ended) {
        await queue
        if (closed || signal.aborted || until !== frontier || missing !== gapAt || mainReceiving()) return
        if (!lastBytes) return result.reject(new Problem(t('tabPartial')))
        if (!retryNow && Date.now() - lastRepair < delay) return
      }
      if (repairing || cached || idle || ended || stuck || retryNow) {
        if (!retryNow && retries >= 3) return holdForRetry(missing ?? until)
        const reopen = cached || ended || idle || stuck || retryNow
        lastRepair = Date.now()
        update(idle ? t('tabResume', String(percent)) :
          t('tabRepair', [String(percent), mediaTime(missing ?? until)]), percent)
        if (reopen) {
          // если плеер уже держит фрагмент в буфере, перемотка не запросит его снова
          const current = await tabs.get(target)
          if (closed || signal.aborted || gapAt !== missing || frontier !== until || inFlight() || !matchesVideo(current.url, id)) return
          if (idle && !retryNow && Date.now() - lastChunk < 5000) return
          const at = Math.floor(missing ?? until)
          const start = at < 3 ? [1, 0, 2][retries] : [at - 2, Math.max(0, at - 7), at][retries]
          retryNow = false
          retries++
          if (current.url === playerUrl(start)) await tabs.reload(target)
          else await tabs.update(target, {muted:true, url:playerUrl(start)})
        }
      }
    } catch {
      // вкладка ещё загружается или уже закрыта
    } finally {
      polling = false
      if (until > frontier || missing !== gapAt) void tick()
    }
  }

  function receive(event, extra = false) {
    if (closed || event.tabId !== (extra ? second : target) || event.frameId !== 0 || event.statusCode !== 200 ||
        event.method !== 'POST' || !matchesVideo(event.documentUrl, id)) return
    const type = event.responseHeaders?.find(h => h.name.toLowerCase() === 'content-type')
    if (!/^application\/vnd\.yt-ump(?:\s*;|$)/i.test(type?.value || '')) return
    const filter = webRequest.filterResponseData(event.requestId)
    const reader = umpReader({streaming:true, hasSegment:append.hasSegment})
    const incoming = {reader, extra, at:Date.now()}
    filters.set(filter,incoming)
    filter.ondata = ({data}) => {
      // Firefox получает исходный блок сразу, на диск пишем готовые фрагменты
      incoming.at = Date.now()
      if (!extra) lastChunk = incoming.at
      const copy = new Uint8Array(data.slice(0))
      filter.write(data)
      queue = queue.then(async () => {
        if (closed || extra && !second) return
        await reader.feed(copy)
        const batch = reader.take()
        if (!batch || batch.videoId !== id) return
        if (extra) {
          if (!second) return
          if (!append.compatible(batch)) return stopSecond()
          batch.segments = batch.segments.filter(s => tail.has(s.id) && (!s.n || s.start + s.duration > split))
          if (!batch.segments.length) return
        }
        const tracks = await append.parts(batch, signal, extra)
        if (extra && !tracks && second) {
          for (const part of batch.segments) {
            const end = part.start + part.duration
            if (end <= tail.get(part.id)) continue
            tail.set(part.id, end)
            secondChange = Date.now()
          }
          secondMove ??= setTimeout(() => {
            secondMove = undefined
            void driveSecond()
          }, 180)
        }
        if (tracks) result.resolve({tracks, title})
      }).catch(result.reject)
    }
    function finish() {
      queue = queue.then(() => {
        filters.delete(filter)
        reader.finish()
        if (!closed && extra && secondMove !== undefined) {
          clearTimeout(secondMove)
          secondMove = setTimeout(() => {
            secondMove = undefined
            void driveSecond()
          }, 16)
        }
        if (!closed && !extra && pendingMove !== undefined && !mainReceiving()) {
          clearTimeout(pendingMove)
          pendingMove = setTimeout(advance, 16)
        }
      }).catch(result.reject)
    }
    filter.onerror = finish
    filter.onstop = () => {
      filter.close()
      finish()
    }
  }

  try {
    signal.throwIfAborted()
    tabs.onRemoved.addListener(removed)
    tabs.onUpdated.addListener(changed, {tabId:target, properties:['url']})
    webRequest.onHeadersReceived.addListener(receive, {
      tabId:target, urls:['https://*.googlevideo.com/videoplayback*'], types:['xmlhttprequest']
    }, ['blocking','responseHeaders'])
    update(t(fast ? 'tabStarting' : 'tabReading'))
    if (fast) {
      if (browser.scripting?.registerContentScripts) {
        try {
          await browser.scripting.registerContentScripts([{
            id:codecScript, matches:[url + '&t=*s'], js:['youtube-codecs.js'],
            runAt:'document_start', world:'MAIN', persistAcrossSessions:false
          }])
          preferMp4 = true
        } catch {
          // оставляем обычный выбор формата
        }
      }
      if (leaveOpen) throw new Problem(t('tabChanged'))
      signal.throwIfAborted()
      tabs.update(target, {muted:true, url:playerUrl(1)}).catch(() => removed(target))
    } else {
      tabs.reload(target).catch(() => removed(target))
    }
    signal.addEventListener('abort', cancel, {once:true})
    interval = setInterval(() => {
      void tick()
      if (second) void driveSecond()
    }, fast ? 1000 : 10000)
    return await result.promise
  } finally {
    closed = true
    recovery.resume = null
    clearInterval(interval)
    clearTimeout(retryTick)
    clearTimeout(pendingMove)
    signal.removeEventListener('abort', cancel)
    tabs.onRemoved.removeListener(removed)
    tabs.onUpdated.removeListener(changed)
    webRequest.onHeadersReceived.removeListener(receive)
    const cleanup = [queue, secondTask, stopSecond()]
    for (const filter of filters.keys()) {
      try { filter.disconnect() } catch {}
    }
    if (fast && browser.scripting?.unregisterContentScripts) {
      cleanup.push(browser.scripting.unregisterContentScripts({ids:[codecScript]}).catch(() => {}))
    }
    if (fast && !leaveOpen) cleanup.push(closePlayer(target))
    await Promise.all(cleanup)
  }
}
