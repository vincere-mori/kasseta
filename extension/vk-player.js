// только встроенный плеер, который открыла Кассета
if (parent !== window && location.hash === '#kasseta') {
  const load = window.fetch
  let resolve
  const metadata = new Promise(done => { resolve = done })
  window.fetch = async function (...args) {
    const response = await load.apply(this, args)
    if (response.url.startsWith('https://api.vk.ru/method/video.getEmbed?')) {
      window.fetch = load
      response.clone().json().then(({response}) => {
        const video = response?.video
        if (!video?.can_download || video.live || !video.files) return resolve(null)
        const files = Object.entries(video.files).filter(([key]) => /^mp4_\d+$/.test(key))
        resolve({
          id: video.owner_id + '_' + video.id,
          title: video.title,
          formats: files.map(([key, url]) => ({height: Number(key.slice(4)), url}))
        })
      }).catch(() => resolve(null))
    }
    return response
  }
  addEventListener('message', event => {
    if (event.source !== parent || !/^(moz|chrome)-extension:\/\//.test(event.origin)) return
    if (event.data === 'kasseta-vk' && event.ports[0]) {
      metadata.then(info => event.ports[0].postMessage(info))
    }
  })
}
