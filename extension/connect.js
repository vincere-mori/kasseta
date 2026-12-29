if (window === window.top && location.pathname.startsWith('/kasseta/')) {
  const frame = document.createElement('iframe')
  frame.id = 'kasseta-extension'
  frame.title = 'Кассета'
  frame.hidden = true
  frame.src = chrome.runtime.getURL('frame.html')
  document.body.append(frame)
}
