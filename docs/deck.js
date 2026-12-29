const repeat = (n, shape) => Array.from({length:n}, (_, i) => shape(i)).join('')
const screws = points => points.map(([x,y], j) => `<g transform="translate(${x} ${y}) rotate(${j*39+8})">
  <circle r="8" fill="#000" opacity=".35"/><circle r="6" fill="url(#metal)" stroke="#292318" stroke-width="1.5"/>
  <path d="M-4 0h8M0-4v8" stroke="#433936" stroke-width="2"/></g>`).join('')

function spool(x, y, scale=1) {
  return `<g transform="translate(${x} ${y}) scale(${scale})">
    <circle r="107" fill="#161616"/>
    ${repeat(38, i => `<circle r="${103-i*1.65}" fill="none" stroke="${i%3 ? '#363534' : '#272625'}" stroke-width="1.15"/>`)}
    <circle r="48" fill="#a29a8c" stroke="#111" stroke-width="4"/>
    <g class="reel"><g class="hub">
      <circle r="45" fill="url(#ivory)"/>
      ${repeat(18, i=>`<rect x="-1" y="-44" width="2" height="5" rx=".8" fill="#927c63" transform="rotate(${20*i})"/>`)}
      <circle r="34" fill="#151413" stroke="#c5b8a7" stroke-width="3"/>
      <circle r="29" fill="#222120"/><circle cx="11" cy="-38" r="2.4" fill="#613b25"/>
      ${repeat(6,i=>`<path d="M-7-36h14v14l-3 3h-8l-3-3Z" transform="rotate(${60*i})" fill="#f6f0da"/>`)}
    </g></g>
  </g>`
}

const defs = `<defs>
  <linearGradient id="shell" x2=".24" y2="1"><stop stop-color="#ff6636"/><stop offset=".4" stop-color="#ff5020"/><stop offset="1" stop-color="#ec360e"/></linearGradient>
  <linearGradient id="edge" x2=".3" y2="1"><stop stop-color="#f03d07"/><stop offset=".8" stop-color="#b22d0c"/><stop offset="1" stop-color="#851b06"/></linearGradient>
  <linearGradient id="black" x2=".3" y2="1"><stop stop-color="#474541"/><stop offset=".37" stop-color="#242526"/><stop offset=".89" stop-color="#131313"/><stop offset="1" stop-color="#2e2d2c"/></linearGradient>
  <linearGradient id="ivory" x2=".45" y2="1"><stop stop-color="#fffcee"/><stop offset="1" stop-color="#e7dfcb"/></linearGradient>
  <linearGradient id="metal" x2=".8" y2="1"><stop stop-color="#736966"/><stop offset=".35" stop-color="#f7f0de"/><stop offset="1" stop-color="#968880"/></linearGradient>
  <linearGradient id="glass" x2=".9" y2=".35"><stop stop-color="white" stop-opacity=".12"/><stop offset=".42" stop-color="white" stop-opacity=".02"/><stop offset=".43" stop-color="white" stop-opacity=".12"/><stop offset=".56" stop-color="white" stop-opacity=".04"/><stop offset=".58" stop-color="white" stop-opacity=".01"/><stop offset="1" stop-color="#000" stop-opacity=".12"/></linearGradient>
  <linearGradient id="film"><stop stop-color="#161516"/><stop offset=".4" stop-color="#36312f"/><stop offset=".55" stop-color="#151414"/><stop offset=".7" stop-color="#423d3a"/><stop offset=".86" stop-color="#100f10"/><stop offset="1" stop-color="#2e2c2b"/></linearGradient>
  <pattern id="grip" width="4" height="4" patternUnits="userSpaceOnUse"><path d="M0 0h4v4H0z" fill="#cd310a"/><path d="m0 1 2 2 2-2" stroke="#f95a2e" fill="none"/></pattern>
  <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".54" numOctaves="3" stitchTiles="stitch"/><feComposite in2="SourceGraphic" operator="in"/></filter>
  <filter id="blur" x="-50%" y="-100%" width="200%" height="300%"><feGaussianBlur stdDeviation="17"/></filter>
  <filter id="soft" x="-50%" y="-100%" width="200%" height="300%"><feGaussianBlur stdDeviation="4"/></filter>
</defs>`

function videoTape() {
  const window = (x,i) => `<clipPath id="window${i}"><rect x="${x}" y="146" width="135" height="154" rx="9"/></clipPath>
    <rect x="${x-5}" y="141" width="145" height="166" rx="14" fill="#ff7041" stroke="#a62a0f" stroke-width="3"/>
    <rect x="${x-3}" y="142" width="141" height="162" rx="12" fill="#181716"/>
    <g clip-path="url(#window${i})">${spool(x+67,222)}<rect x="${x}" y="146" width="135" height="154" fill="url(#glass)"/>
    <rect x="${x}" y="146" width="135" height="154" fill="none" stroke="#100905" stroke-width="11" opacity=".48" rx="9"/></g>`
  return `<g transform="translate(0 3)">
    <rect x="79" y="97" width="567" height="321" fill="#392115" opacity=".28" filter="url(#blur)" rx="23"/>
    <rect x="75" y="90" width="570" height="319" rx="17" filter="url(#soft)" fill="#311409" opacity=".4"/>
    <rect x="73" y="77" width="574" height="328" rx="16" fill="url(#edge)"/>
    <rect x="74" y="68" width="572" height="327" rx="15" fill="url(#shell)" stroke="#e2430d" stroke-width="2"/>
    <path d="M79 384V86q0-13 15-13h537" stroke="#ff996b" opacity=".83" fill="none" stroke-width="3"/>
    <rect x="88" y="87" width="545" height="259" rx="9" fill="url(#grip)"/>
    <rect x="100" y="105" width="520" height="222" rx="18" fill="url(#shell)" stroke="#bd300a" stroke-width="2"/>
    <path d="M109 124h500m-500 193h500" fill="none" stroke="#ff8653" stroke-width="2"/>
    ${window(115,1)}${window(470,2)}
    <rect x="260" y="123" width="200" height="194" rx="8" fill="#bb300b" stroke="#ff683d" stroke-width="2"/>
    <rect x="264" y="126" width="192" height="185" rx="5" fill="url(#ivory)" stroke="#e1bd9c"/>
    <g fill="#1b1a19" font-family="Onest,Arial,sans-serif">
      <text x="276" y="150" font-size="12" font-weight="850" letter-spacing="1.6">VIDEO</text>
      <text x="443" y="150" font-size="12" font-weight="700" class="setting" text-anchor="end">1080p</text>
      <path d="M277 158H443" stroke="#191919" stroke-width="2"/>
      <text x="274" y="216" font-size="72" font-weight="900" letter-spacing="-4.5" textLength="166" lengthAdjust="spacingAndGlyphs">MP4</text>
      <path d="M264 229h192v21H264z"/><path d="M264 253h192v8H264z" fill="#ff4c1a"/>
      ${repeat(5,i=>`<path d="M${343+19*i} 229h10l-11 21h-10z" fill="#f6edda"/>`)}
      <path d="M277 292H442" stroke="#aaa298" stroke-width="1"/>
      <text x="277" y="283" font-size="11" font-weight="700" letter-spacing="1.2">КАССЕТА</text>
      <path d="M432 273v11l10-5.5z"/>
    </g>
    ${screws([[95,89],[625,89],[95,336],[625,336]])}
    <path d="M350 113h20l-10-10z" fill="#a2290c"/>
    <path d="M77 353h566" stroke="#972100" stroke-width="3"/>
    <rect x="73" y="356" width="574" height="49" rx="8" fill="url(#black)"/>
    <path d="M76 358H644M76 398H644" stroke="#58544d" stroke-width="1.4"/>
    ${repeat(2,j=>`<g transform="translate(${98+387*j} 362)">${repeat(26,i=>`<path d="M${i*5} 0v29" stroke="#111" stroke-width="2.4"/><path d="M${i*5+1.4} 0v29" stroke="#484848"/>`)}</g>`)}
    <rect x="270" y="369" width="180" height="15" rx="2" fill="#181818" stroke="#444"/>
    ${repeat(39,i=>`<rect x="${281+i*4.1}" y="372" width="${1+i%2}" height="${i%4?6:9}" fill="#807b73"/>`)}
    <rect x="76" y="70" width="568" height="327" rx="14" opacity=".17" filter="url(#grain)" style="mix-blend-mode:soft-light"/>
  </g>`
}

function audioTape() {
  return `<rect x="86" y="98" width="555" height="327" rx="15" fill="#2a1b0b" opacity=".33" filter="url(#blur)"/>
    <rect x="80" y="93" width="560" height="322" rx="20" fill="#161514"/>
    <rect x="80" y="78" width="560" height="326" rx="17" fill="url(#black)" stroke="#141414" stroke-width="2"/>
    <rect x="93" y="91" width="534" height="296" rx="12" fill="none" stroke="#111" stroke-width="2"/>
    ${repeat(2,j=>repeat(14,i=>`<path d="M${89+522*j} ${190+i*6}h20" stroke="#101010" stroke-width="3"/>`))}
    <rect x="116" y="103" width="488" height="207" rx="13" fill="url(#ivory)"/>
    <path d="M116 177h488v90H116z" fill="url(#shell)"/>
    <g fill="#171818" font-family="Onest,Arial,sans-serif" font-weight="850">
    <text x="133" y="157" font-size="53" letter-spacing="-3">MP3</text>
    <text x="583" y="137" font-size="15" letter-spacing="3" text-anchor="end">STEREO</text>
    <path d="M267 153h316" stroke="#39342d" stroke-width="2"/>
    <text x="136" y="294" font-size="15" letter-spacing="1.8">КАССЕТА</text><text x="586" y="294" font-size="15" text-anchor="end" class="setting">192 kbps</text>
    <text x="140" y="233" font-size="36">A</text>
    ${repeat(12,i=>`<rect x="${509+i*6}" y="${223-(i*17)%30}" width="4" height="${3+2*((i*17)%30)}"/>`)}
    </g>
    <clipPath id="slot"><rect x="195" y="182" width="298" height="80" rx="40"/></clipPath>
    <rect x="190" y="177" width="308" height="90" rx="45" fill="#191818"/>
    <g clip-path="url(#slot)">${spool(238,222,.81)}${spool(450,222,.81)}<rect x="195" y="182" width="298" height="80" fill="url(#glass)"/></g>
    ${repeat(19,i=>`<rect x="${289+i*6}" y="218" width="2" height="${i%3?6:13}" fill="#eee9da"/>`)}
    <path d="M174 403 197 329Q199 323 208 323H512Q520 323 523 329L546 403Z" stroke="#111" stroke-width="3" fill="url(#black)"/>
    ${[236,291,429,484].map((x,i)=>`<circle cx="${x}" cy="${i===0||i===3?371:362}" r="12" fill="#ede8da" stroke="#0d0c0a" stroke-width="6"/>`).join('')}
    ${screws([[101,100],[619,100],[101,382],[619,382],[360,344]])}
    <rect x="82" y="81" width="556" height="322" opacity=".14" filter="url(#grain)" style="mix-blend-mode:soft-light"/>
  `
}

const deck = document.getElementById('deck')
const tape = deck.querySelector('.cassette')
const tail = 'M540 381C702 480 758 268 683 276C618 282 741 504 927 354'
const face = (mode, shape) => `<svg class="${mode}" viewBox="0 0 720 490" xmlns="http://www.w3.org/2000/svg">
  ${defs}${shape}
</svg>`.replaceAll('id="', 'id="' + mode).replaceAll('url(#', 'url(#' + mode)

tape.innerHTML = face('mp4', videoTape()) + face('mp3', audioTape())
deck.insertAdjacentHTML('afterbegin', `<svg class="film" viewBox="0 0 720 490" aria-hidden="true">
  <path d="${tail}" stroke="#301a0c" stroke-width="12" fill="none" transform="translate(2 11)" opacity=".23" filter="url(#mp4soft)"/>
  <path d="${tail}" stroke="url(#mp4film)" stroke-width="13" fill="none"/>
</svg>`)

function drawTape(audio, quality) {
  deck.setAttribute('aria-label', audio ? 'Переключить на MP4' : 'Переключить на MP3')
  tape.querySelector(audio ? '.mp3 .setting' : '.mp4 .setting').textContent = quality + (audio ? ' kbps' : 'p')
}
