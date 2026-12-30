// только служебная вкладка, пока плеер выбирает дорожки
if (location.hash === '#kasseta-mp4') {
  // при смене качества фрагменты попадают в разные дорожки
  const watch = location.search
  const levels = ['hd1080', 'hd720', 'large', 'medium', 'small', 'tiny']
  let requested
  let lastRequest = -Infinity
  function keepQuality(event) {
    if (location.search !== watch || location.hash !== '#kasseta-mp4') return
    const player = document.querySelector('#movie_player')
    if (!player || player.classList.contains('ad-showing') || event.target !== player.querySelector('video') ||
        event.target.mediaKeys || typeof player.setPlaybackQualityRange !== 'function') return
    try {
      const available = player.getAvailableQualityLevels?.()
      const level = levels.find(name => available?.includes(name))
      if (!level || (level === requested && (performance.now() - lastRequest < 3000 ||
          player.getPlaybackQuality?.() === level))) return
      requested = level
      lastRequest = performance.now()
      player.setPlaybackQualityRange(level, level)
    } catch {
      // в некоторых версиях плеера доступен только автоматический выбор
    }
  }
  for (const name of ['loadedmetadata', 'playing', 'resize']) {
    document.addEventListener(name, keepQuality, true)
  }

  const alternate = /^(?:video|audio)\/webm|\b(?:av01|vp0?[89]|opus|vorbis|hev1|hvc1)\b/i
  const supports = MediaSource.isTypeSupported
  MediaSource.isTypeSupported = function(type) {
    return !alternate.test(type) && supports.call(this, type)
  }

  const canPlay = HTMLMediaElement.prototype.canPlayType
  HTMLMediaElement.prototype.canPlayType = function(type) {
    return alternate.test(type) ? '' : canPlay.call(this, type)
  }
}
