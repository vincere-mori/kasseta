import {artwork} from './art.mjs'

const get = id => document.getElementById(id)
const download = get('download')
const browsers = {firefox:'Firefox', chrome:'Chrome', yandex:'Яндекс Браузера'}
let selected = navigator.userAgent.includes('YaBrowser') ? 'yandex' :
  navigator.userAgent.includes('Firefox') ? 'firefox' : 'chrome'

get('deck').innerHTML = artwork
get('deck').onclick = () => {
  const audio = document.body.classList.toggle('audio')
  get('kind').textContent = audio ? 'аудио' : 'видео'
  drawTape(audio, audio ? 192 : 1080)
}

function choose(browser) {
  selected = browser
  const install = browser === 'firefox'
  for (const button of document.querySelectorAll('[data-browser]')) {
    button.setAttribute('aria-pressed', String(button.dataset.browser === browser))
  }
  get('signed').hidden = !install
  get('chromium').hidden = install
  get('address').textContent = browser === 'yandex' ? 'browser://extensions' : 'chrome://extensions'
  download.href = install ? 'kasseta-firefox.xpi' : 'kasseta-chromium.zip'
  download.toggleAttribute('download', !install)
  download.querySelector('span').textContent = install ? 'Установить в Firefox' : 'Скачать для ' + browsers[browser]
}

for (const button of document.querySelectorAll('[data-browser]')) {
  button.onclick = () => {
    choose(button.dataset.browser)
    get('installation').open = true
  }
}
choose(selected)
