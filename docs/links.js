function parseLink(text) {
  const raw = text.match(/(?:^|[\s("'«<])((?:https?:\/\/|\/\/)?(?:(?:www|m|music)\.)?(?:rutube\.ru|youtu\.be|youtube\.com|youtube-nocookie\.com|vk\.com|vk\.ru|vkvideo\.ru)\/[^\s<>"'»]+)/i)?.[1]
  if (!raw) return
  const link = new URL('https://' + raw.replace(/^(?:https?:)?\/\//i, '').replace(/[.,!?:;)\]]+$/, ''))
  const host = link.hostname.replace(/^(?:www|m|music)\./, '')
  const path = link.pathname
  const query = link.searchParams
  if (host === 'rutube.ru') {
    const id = path.match(/^\/(?:(?:live\/)?video|shorts|(?:(?:play|video)\/)?embed)\/([a-z0-9]{32})\/?$/i)?.[1]
    if (id) return {site: 'rutube', id: id.toLowerCase()}
  } else if (['vk.com', 'vk.ru', 'vkvideo.ru'].includes(host)) {
    const item = query.get('z') || path
    const id = path === '/video_ext.php' ? query.get('oid') + '_' + query.get('id') :
      item.match(/^\/?(?:video|clip)(-?\d+_\d+)(?:\/|$)/)?.[1]
    if (/^-?\d{1,15}_\d{1,15}$/.test(id)) return {site: 'vk', id}
  } else if (['youtu.be', 'youtube.com', 'youtube-nocookie.com'].includes(host)) {
    const id = host === 'youtu.be' ? path.split('/')[1] : path === '/watch' ? query.get('v') :
      path.match(/^\/(?:shorts|embed|live|v)\/([\w-]+)\/?$/)?.[1]
    if (/^[\w-]{11}$/.test(id)) return {site: 'youtube', id}
  }
}
