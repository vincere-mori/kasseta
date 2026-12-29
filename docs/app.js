import {artwork} from './art.mjs'

const get = id => document.getElementById(id)
const download = get('download')
const en = document.documentElement.lang === 'en'
const browsers = {firefox:'Firefox', chrome:'Chrome', yandex:en ? 'Yandex Browser' : 'Яндекс Браузера'}
const selected = navigator.userAgent.includes('YaBrowser') ? 'yandex' :
  navigator.userAgent.includes('Firefox') ? 'firefox' : 'chrome'

get('deck').innerHTML = artwork
get('deck').onclick = () => {
  const audio = document.body.classList.toggle('audio')
  get('kind').textContent = audio ? (en ? 'audio' : 'аудио') : (en ? 'video' : 'видео')
  drawTape(audio, audio ? 192 : 1080)
}

function choose(browser) {
  const install = browser === 'firefox'
  for (const button of document.querySelectorAll('[data-browser]')) {
    button.setAttribute('aria-pressed', String(button.dataset.browser === browser))
  }
  get('signed').hidden = !install
  get('chromium').hidden = install
  get('address').textContent = browser === 'yandex' ? 'browser://extensions' : 'chrome://extensions'
  const file = install ? 'kasseta-firefox.xpi' : 'kasseta-chromium.zip'
  download.href = en ? '../' + file : file
  download.toggleAttribute('download', !install)
  download.querySelector('span').textContent = install
    ? (en ? 'Install in Firefox' : 'Установить в Firefox')
    : (en ? 'Download for ' : 'Скачать для ') + browsers[browser]
}

for (const button of document.querySelectorAll('[data-browser]')) {
  button.onclick = () => {
    choose(button.dataset.browser)
    get('installation').open = true
  }
}
choose(selected)
