const deck = document.getElementById('deck')
document.addEventListener('visibilitychange', () => document.body.classList.toggle('paused', document.hidden))
document.body.classList.toggle('paused', document.hidden)

function drawTape(audio, quality) {
  const label = document.documentElement.lang === 'en' ? 'Switch to ' : 'Переключить на '
  deck.setAttribute('aria-label', label + (audio ? 'MP4' : 'MP3'))
  deck.querySelector(audio ? '.mp3 .setting' : '.mp4 .setting').textContent = quality + (audio ? ' kbps' : 'p')
}
