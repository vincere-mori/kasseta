const deck = document.getElementById('deck')
document.addEventListener('visibilitychange', () => document.body.classList.toggle('paused', document.hidden))
document.body.classList.toggle('paused', document.hidden)

function drawTape(audio, quality) {
  deck.setAttribute('aria-label', audio ? 'Переключить на MP4' : 'Переключить на MP3')
  deck.querySelector(audio ? '.mp3 .setting' : '.mp4 .setting').textContent = quality + (audio ? ' kbps' : 'p')
}
