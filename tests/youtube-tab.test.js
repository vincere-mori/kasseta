import {test} from 'node:test'
import assert from 'node:assert/strict'
import {UmpWriter, CompositeBuffer} from 'googlevideo/ump'
import {MediaHeader, FormatInitializationMetadata, UMPPartId as Part} from 'googlevideo/protos'

globalThis.chrome = {runtime:{getURL:path => path}, i18n:{getMessage:key => key}}
const {readTab, matchesVideo, movePlayer} = await import('../extension/youtube-tab.js')
const {umpTracks,umpReader} = await import('../extension/ump.js')
const videoId = 'abcdef01234'
const url = 'https://www.youtube.com/watch?v=' + videoId
const args = {id:videoId, tabId:5}
const signal = new AbortController().signal

function sample({id=videoId, onlyLast=false, encrypted=false}={}) {
  const buffer = new CompositeBuffer()
  const writer = new UmpWriter(buffer)
  for (const [itag, mimeType] of [[134, 'video/mp4'],[140, 'audio/mp4']]) {
    if (!onlyLast) {
      writer.write(Part.FORMAT_INITIALIZATION_METADATA, FormatInitializationMetadata.encode({
        videoId:id, formatId:{itag}, mimeType, endTimeMs:'8000', endSegmentNum:'2'
      }).finish())
    }
    for (const n of onlyLast ? [2] : [0,1]) {
      writer.write(Part.MEDIA_HEADER, MediaHeader.encode({
        videoId:id, headerId:1, itag, segmentNum:n, isInitializationSegment:n===0,
        startMs:String(n===2 ? 4000 : 0), durationMs:String(n ? 4000 : 0)
      }).finish())
      const payload = encrypted ? [101,110,99,118] : [itag,n]
      writer.write(Part.MEDIA, Uint8Array.of(1, ...payload))
      writer.write(Part.MEDIA_END, Uint8Array.of(1))
    }
  }
  return new Blob(buffer.chunks)
}

test('для вкладки нужны обе полные дорожки выбранного видео', async () => {
  const append = umpTracks(videoId)
  assert.equal(await append(sample(),signal),undefined)
  assert.equal(await append(sample({id:'other',onlyLast:true}),signal),undefined)
  assert.equal(await append(sample(),signal),undefined)
  const [v,a] = await append(sample({onlyLast:true}),signal)
  assert.deepEqual([...await v.bytes()],[134,0,134,1,134,2])
  assert.deepEqual([...await a.bytes()],[140,0,140,1,140,2])
  await assert.rejects(umpTracks(videoId)(sample({encrypted:true}),signal), /protectedVideo/)
})

function player() {
  const streams = []
  const event = () => ({
    addListener(fn) { this.fn = fn },
    removeListener(fn) { assert.equal(fn,this.fn); this.fn = undefined }
  })
  const onHeadersReceived = event()
  const tabs = {
    get:async () => ({url,active:true,title:'Test - YouTube'}),
    onRemoved:event(), onUpdated:event(),
    reload:async key => assert.equal(key,args.tabId)
  }
  const webRequest = {
    onHeadersReceived, filterResponseData() {
      const stream = {
        writes:[], write(data) { this.writes.push(data) },
        close() { this.closed = true }, disconnect() { this.detached = true }
      }
      streams.push(stream)
      return stream
    }
  }
  globalThis.browser = {tabs,webRequest}
  function respond(change={}) {
    onHeadersReceived.fn({tabId:5,frameId:0,statusCode:200,method:'POST',documentUrl:url,
      responseHeaders:[{name:'content-type',value:'application/vnd.yt-ump'}], ...change})
  }
  return {tabs, streams, respond, onHeadersReceived}
}

test('Кассета читает только UMP выбранной вкладки и возвращает байты плееру', async () => {
  const {respond,streams,onHeadersReceived,tabs} = player()
  assert.equal(matchesVideo('https://www.youtube.com.example.org/watch?v=' + videoId,videoId),false)
  const job = readTab(args,signal,()=>{})
  await Promise.resolve()
  for (const change of [{tabId:6},{frameId:2},{method:'GET'},{documentUrl:url+'9'},
    {statusCode:403},{responseHeaders:[]}]) respond(change)
  assert.equal(streams.length,0)
  for (const onlyLast of [false,true]) {
    respond()
    const stream = streams.at(-1)
    const data = await sample({onlyLast}).arrayBuffer()
    stream.ondata({data})
    assert.equal(stream.writes[0],data)
    stream.onstop()
    assert.ok(stream.closed)
  }
  const result = await job
  assert.equal(result.title,'Test')
  assert.equal(result.tracks.length,2)
  assert.ok(!onHeadersReceived.fn && !tabs.onRemoved.fn && !tabs.onUpdated.fn)
})

test('отмена и смена ролика отключают чтение без закрытия ответа плеера', async () => {
  for (const leave of [true,false]) {
    const {respond,streams,tabs,onHeadersReceived} = player()
    const controller = new AbortController()
    const job = readTab(args,controller.signal,()=>{})
    await Promise.resolve()
    respond()
    if (leave) tabs.onUpdated.fn(5,{url:'https://www.youtube.com/'})
    else controller.abort()
    await assert.rejects(job,leave ? /tabChanged/ : /abort/i)
    assert.ok(streams[0].detached && !streams[0].closed)
    assert.ok(!onHeadersReceived.fn && !tabs.onRemoved.fn && !tabs.onUpdated.fn)
  }
})

test('таймер не прерывает загрузку, повтор фрагмента не увеличивает процент', async t => {
  const {respond,streams} = player()
  const positions = []
  t.mock.timers.enable({apis:['setTimeout','setInterval']})
  const job = readTab(args, signal, (text, progress) => {
    if (text === 'tabProgress') positions.push(progress)
  })
  await Promise.resolve()
  for (const onlyLast of [false,false,true]) {
    t.mock.timers.tick(22000)
    respond()
    const filter = streams.at(-1)
    filter.ondata({data:await sample({onlyLast}).arrayBuffer()})
    filter.onstop()
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal((await job).tracks.length,2)
  assert.deepEqual(positions,[50])
})

test('ускорение ограничено загруженной частью и не меняет скорость видео', t => {
  const video = {
    duration:1612, currentTime:4, readyState:4, paused:false, playbackRate:1,
    buffered:{length:1,start:()=>0,end:()=>80}
  }
  const player = {classList:{contains:()=>false},querySelector:()=>video}
  globalThis.location = {href:url}
  globalThis.document = {querySelector:()=>player}
  t.after(()=>{delete globalThis.document; delete globalThis.location})
  assert.equal(movePlayer(videoId,35,false),'playing')
  assert.equal(video.currentTime,33)
  movePlayer(videoId,250,false)
  assert.equal(video.currentTime,78)
  video.currentTime=10
  movePlayer('other',42,false)
  assert.equal(video.currentTime,10)
  video.mediaKeys={}
  assert.equal(movePlayer(videoId,42,false),'protected')
  assert.equal(video.currentTime,10)
  assert.equal(video.playbackRate,1)
})

test('быстрый режим использует отдельную вкладку и закрывает её после получения обеих дорожек',async () => {
  const {respond,tabs,streams}=player()
  const events=[]
  tabs.get=async()=>({url,windowId:42})
  tabs.create=async opts=>{events.push(opts);return {id:8}}
  tabs.update=async (key,opts)=>events.push([key, opts])
  tabs.remove=async key=>events.push(key)
  const result=readTab({...args,quality:'fast'},signal,()=>{})
  await new Promise(resolve=>setImmediate(resolve))
  respond()
  assert.equal(streams.length,0)
  for(const onlyLast of [false,true]){
    respond({tabId:8})
    const filter=streams.at(-1)
    filter.ondata({data:await sample({onlyLast}).arrayBuffer()})
    filter.onstop()
  }
  assert.equal((await result).tracks.length,2)
  assert.equal(events[0].openerTabId,args.tabId)
  assert.equal(events[0].windowId,42)
  assert.deepEqual(events[1],[8,{muted:true,url:url+'&t=1s'}])
  assert.equal(events[2],8)
})

test('готовый MP4 скачивается одним запросом без управления плеером', async t => {
  const {readyVideo,download} = await import('../extension/frame.js')
  const file = 'https://sample.googlevideo.com/clip.mp4'
  const data = {
    playabilityStatus:{status:'OK'}, videoDetails:{title:'Clip',videoId},
    streamingData:{formats:[{url:file,mimeType:'video/mp4',height:360}]}
  }
  let requests = 0
  t.mock.method(globalThis,'fetch',async url => {
    if (url !== file) return new Response('var ytInitialPlayerResponse = ' + JSON.stringify(data))
    requests++
    return new Response(Uint8Array.of(1,2,3),{headers:{'Content-Type':'video/mp4'}})
  })
  const stream = await readyVideo(videoId,signal)
  const bytes = []
  const title = await download({site:'youtube',id:videoId,mode:'mp4',quality:'1080'},
    signal,()=>{},part=>bytes.push(...part.data),stream)
  assert.equal(title,'Clip')
  assert.equal(requests,1)
  assert.deepEqual(bytes,[1,2,3])
})

test('первые фрагменты обрабатываются до окончания ответа и запускают переход без таймера', async () => {
  const {respond,tabs,streams}=player()
  const calls=[]
  tabs.create=async()=>({id:8})
  tabs.update=async()=>{}
  tabs.remove=async()=>{}
  browser.scripting={executeScript:async request=>{
    calls.push([request.target.tabId,request.args[1]])
    return [{result:'playing'}]
  }}
  const result=readTab({...args,quality:'fast'},signal,()=>{})
  await new Promise(resolve=>setImmediate(resolve))
  respond({tabId:8})
  const stream=streams[0]
  for (const onlyLast of [false,true]) {
    const data=await sample({onlyLast}).arrayBuffer()
    for (let p=0;p<data.byteLength;p+=3) stream.ondata({data:data.slice(p,p+3)})
    if (!onlyLast) {
      await new Promise(resolve=>setImmediate(resolve))
      assert.deepEqual(calls,[[8,4]])
      assert.ok(!stream.closed)
    }
  }
  stream.onstop()
  const {tracks}=await result
  assert.deepEqual([...await tracks[0].bytes()],[134,0,134,1,134,2])
  assert.deepEqual([...await tracks[1].bytes()],[140,0,140,1,140,2])
})

test('YouTube возобновил просмотр на 4:12 после старта плеера', async t => {
  const video = {
    duration:1612, currentTime:0, readyState:4, paused:false, seeking:false,
    buffered:{length:1,start:()=>0,end:()=>300}
  }
  const root = {classList:{contains:()=>false},querySelector:()=>video}
  globalThis.location = {href:url+'&t=1s'}
  globalThis.document = {querySelector:()=>root}
  t.after(()=>{delete globalThis.document;delete globalThis.location})
  assert.equal(movePlayer(videoId,0,null),'playing')
  video.currentTime = 252.4
  const progress = []
  const append = umpTracks(videoId,null,s=>progress.push(s))
  const formats = new Map([[134,{kind:'video',count:322}],[140,{kind:'audio',count:162}]])
  const part = (id,n,start,duration=0) => ({id,n,start,duration,data:new Blob([String(n)])})
  const send = segments => append.parts({videoId,formats,segments},signal)
  await send([part(134,0,0),part(140,0,0),part(134,51,252.4,5),part(140,26,250,10)])
  assert.equal(progress.at(-1).gapAt,0)
  assert.equal(progress.at(-1).until,0)
  const before = progress.at(-1).bytes
  video.buffered.length=0
  assert.equal(movePlayer(videoId,0,progress.at(-1).gapAt),'repairing')
  assert.equal(video.currentTime,0)
  video.buffered.length=1
  await send([part(134,1,0,5),part(134,2,5,5),part(140,1,0,10)])
  assert.ok(progress.at(-1).bytes > before)
  assert.equal(progress.at(-1).until,10)
  assert.equal(movePlayer(videoId,10,progress.at(-1).gapAt),'playing')
  assert.equal(video.currentTime,8)
  video.currentTime=29
  assert.equal(movePlayer(videoId,10,progress.at(-1).gapAt),'cached')
  assert.equal(video.currentTime,29)
  video.buffered.length=0
  assert.equal(movePlayer(videoId,10,progress.at(-1).gapAt),'repairing')
  assert.equal(video.currentTime,9.75)
  video.currentTime=45
  video.seeking=true
  movePlayer(videoId,10,10)
  assert.equal(video.currentTime,45)
})

test('пропуск только в звуке не позволяет перескочить недостающий фрагмент',async()=>{
  const events=[]
  const append=umpTracks(videoId,null,p=>events.push(p))
  const formats=new Map([[134,{count:3,kind:'video'}],[140,{count:3,kind:'audio'}]])
  const part=(id,n)=>({id,n,start:n?5*(n-1):0,duration:5,data:new Blob([Uint8Array.of(n)])})
  await append.parts({videoId,formats,segments:[...[0,1,2,3].map(i=>part(134,i)),...[0,1,3].map(i=>part(140,i))]},signal)
  assert.equal(events.at(-1).until,5)
  assert.equal(events.at(-1).gapAt,5)
  const tracks=await append.parts({videoId,formats,segments:[part(140,2)]},signal)
  assert.deepEqual([...await tracks[1].bytes()],[0,1,2,3])
})

test('перемотка прерывает ответ, плеер повторяет сегмент в следующем', async () => {
  const {respond, streams} = player()
  const job = readTab(args,signal,()=>{})
  await Promise.resolve()
  const last = sample({onlyLast:true})
  const send = async blob => {
    respond()
    const stream = streams.at(-1)
    const data = await blob.arrayBuffer()
    stream.ondata({data})
    stream.onstop()
    assert.equal(stream.writes[0],data)
  }
  await send(sample())
  await send(last.slice(0,-3))
  await send(last)
  const {tracks} = await job
  assert.deepEqual([...await tracks[0].bytes()],[134,0,134,1,134,2])
  assert.deepEqual([...await tracks[1].bytes()],[140,0,140,1,140,2])
})

test('обрыв внутри сегмента и ответ без заголовка не портят готовые части', async () => {
  const {respond, streams} = player()
  const job = readTab(args,signal,()=>{})
  await Promise.resolve()
  const parts = new CompositeBuffer()
  const writer = new UmpWriter(parts)
  writer.write(Part.MEDIA_HEADER, MediaHeader.encode({
    videoId, headerId:1, itag:134, segmentNum:2, startMs:'4000', durationMs:'4000', segmentLengthBytes:'12'
  }).finish())
  writer.write(Part.MEDIA, Uint8Array.of(1,99,99))
  writer.write(Part.MEDIA_END, Uint8Array.of(1))
  const stray = new CompositeBuffer()
  new UmpWriter(stray).write(Part.MEDIA, Uint8Array.of(2,11,12))
  for (const blob of [sample(),new Blob(parts.chunks),new Blob(stray.chunks),sample({onlyLast:true})]) {
    respond()
    const stream = streams.at(-1)
    stream.ondata({data:await blob.arrayBuffer()})
    stream.onstop()
  }
  const {tracks} = await job
  assert.deepEqual([...await tracks[0].bytes()],[134,0,134,1,134,2])
})

test('защищённая дорожка останавливает загрузку из вкладки', async () => {
  const {respond, streams} = player()
  const job = readTab(args,signal,()=>{})
  await Promise.resolve()
  respond()
  streams[0].ondata({data:await sample({encrypted:true}).arrayBuffer()})
  streams[0].onstop()
  await assert.rejects(job, /protectedVideo/)
})

test('пауза служебного плеера снимается без звука', t => {
  let plays = 0
  const video = {
    duration:1612, currentTime:826, readyState:4, paused:true, seeking:false,
    muted:false, buffered:{length:0},
    async play() { assert.ok(this.muted); plays++; this.paused = false }
  }
  const root = {classList:{contains:()=>false},querySelector:()=>video}
  globalThis.location = {href:url}
  globalThis.document = {querySelector:()=>root}
  t.after(()=>{delete globalThis.document; delete globalThis.location})
  movePlayer(videoId,826,null)
  movePlayer(videoId,826,null)
  assert.equal(plays,1)
})

test('тот же пропуск возвращает только служебную вкладку за звуком', async t => {
  const {tabs,respond,streams}=player()
  const changes=[]
  t.mock.timers.enable({apis:['Date','setInterval'],now:100000})
  tabs.create=async()=>({id:8})
  tabs.update=async (key,opts)=>changes.push([key,opts])
  tabs.remove=async()=>{}
  browser.scripting={executeScript:async request=>[{result:request.args[2]==null?'playing':'repairing'}]}
  const job=readTab({...args,quality:'fast'},signal,()=>{})
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  await flush()
  async function send(blob) {
    respond({tabId:8})
    const stream=streams.at(-1)
    stream.ondata({data:await blob.arrayBuffer()})
    stream.onstop()
    await flush()
  }
  const early=sample()
  const data=new Uint8Array(await early.arrayBuffer())
  // в первом ответе нет последней части аудио
  await send(early.slice(0,data.length-3))
  await send(sample({onlyLast:true}))
  assert.equal(changes.length,1)
  t.mock.timers.tick(1000)
  await flush()
  t.mock.timers.tick(5000)
  await flush()
  assert.deepEqual(changes.at(1),[8,{muted:true,url:url+'&t=1s'}])
  await send(early)
  const {tracks}=await job
  assert.deepEqual([...await tracks[1].bytes()],[140,0,140,1,140,2])
})

test('ожидание в фоне не обрывает загрузку, повтор начинается рядом с готовой частью',async t=>{
  const {tabs,respond,streams}=player()
  const changes=[]
  t.mock.timers.enable({apis:['Date','setInterval'],now:100000})
  tabs.create=async()=>({id:8})
  tabs.update=async (key,opts)=>changes.push([key,opts])
  tabs.remove=async()=>{}
  browser.scripting={executeScript:async()=>[{result:'playing'}]}
  const job=readTab({...args,quality:'h264'},signal,()=>{})
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  await flush()
  respond({tabId:8})
  const stream=streams[0]
  stream.ondata({data:await sample().arrayBuffer()})
  await flush()
  t.mock.timers.tick(19000)
  await flush()
  assert.equal(changes.length,1)
  t.mock.timers.tick(1000)
  await flush()
  assert.deepEqual(changes[1],[8,{muted:true,url:url+'&t=2s'}])
  stream.ondata({data:await sample({onlyLast:true}).arrayBuffer()})
  stream.onstop()
  assert.equal((await job).tracks.length,2)
})

test('предпочтение MP4 ограничено служебной страницей и снимается после загрузки', async () => {
  const {respond,tabs,streams}=player()
  const updates=[]
  const registrations=[]
  tabs.create=async()=>({id:8})
  tabs.update=async (key,opts)=>updates.push([key,opts])
  tabs.remove=async()=>{}
  browser.scripting={
    registerContentScripts:async ([script])=>registrations.push(script),
    unregisterContentScripts:async ({ids})=>registrations.push(ids),
    executeScript:async()=>[{result:'playing'}]
  }
  const job=readTab({...args,quality:'fast'},signal,()=>{})
  await new Promise(resolve=>setImmediate(resolve))
  const script=registrations[0]
  assert.equal(script.persistAcrossSessions,false)
  assert.deepEqual(script.matches,[url+'&t=*s'])
  assert.deepEqual(updates,[[8,{muted:true,url:url+'&t=1s#kasseta-mp4'}]])
  for (const onlyLast of [false,true]) {
    respond({tabId:8})
    streams.at(-1).ondata({data:await sample({onlyLast}).arrayBuffer()})
    streams.at(-1).onstop()
  }
  await job
  assert.deepEqual(registrations[1],[script.id])
})

test('если нет подходящих дорожек, плеер возвращается к обычному выбору', async t=>{
  const {tabs}=player()
  const urls=[]
  const control=new AbortController()
  t.mock.timers.enable({apis:['Date','setInterval'],now:100000})
  tabs.create=async()=>({id:8})
  tabs.update=async(key,opts)=>urls.push(opts.url)
  tabs.remove=async()=>{}
  browser.scripting={
    registerContentScripts:async()=>{},
    unregisterContentScripts:async()=>{},
    executeScript:async()=>[{result:'playing'}]
  }
  const job=readTab({...args,quality:'fast'},control.signal,()=>{})
  await new Promise(resolve=>setImmediate(resolve))
  t.mock.timers.tick(20000)
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(urls,[url+'&t=1s#kasseta-mp4',url+'&t=0s'])
  control.abort()
  await assert.rejects(job,/abort/i)
})

test('вставка на паузе продолжается без перемотки и звука', t => {
  const video = {
    currentTime:3, duration:15, paused:true, muted:false,
    async play(){this.paused=false}
  }
  globalThis.location={href:url}
  globalThis.document={querySelector:()=>({classList:{contains:()=>true},querySelector:()=>video})}
  t.after(()=>{delete globalThis.location; delete globalThis.document})
  assert.equal(movePlayer(videoId,500,0),'ad')
  assert.equal(video.paused,false)
  assert.equal(video.muted,true)
  assert.equal(video.currentTime,3)
})

test('готовый фрагмент ждёт буфера плеера, повтор начинается через 120 мс', async t => {
  const {respond,tabs,streams}=player()
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:10000})
  const times=[]
  tabs.create=async()=>({id:8})
  tabs.update=async()=>{}
  tabs.remove=async()=>{}
  tabs.get=async()=>({url,title:'(12) Test - YouTube'})
  browser.scripting={executeScript:async()=>{
    times.push(Date.now())
    return [{result:times.length===1?'buffering':'playing'}]
  }}
  const job=readTab({...args,quality:'fast'},signal,()=>{})
  await new Promise(resolve=>setImmediate(resolve))
  respond({tabId:8})
  const stream=streams[0]
  stream.ondata({data:await sample().arrayBuffer()})
  await new Promise(resolve=>setImmediate(resolve))
  t.mock.timers.tick(120)
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(times,[10000,10120])
  stream.ondata({data:await sample({onlyLast:true}).arrayBuffer()})
  stream.onstop()
  assert.equal((await job).title,'Test')
  t.mock.timers.tick(2000)
  assert.equal(times.length,2)
})

test('после отмены во время подготовки Кассета не открывает ролик', async () => {
  const {tabs,onHeadersReceived}=player()
  const entered=Promise.withResolvers()
  const pause=Promise.withResolvers()
  const control=new AbortController()
  const calls=[]
  tabs.create=async()=>({id:8})
  tabs.update=async()=>calls.push('open')
  tabs.remove=async key=>calls.push(key)
  browser.scripting={
    registerContentScripts:async()=>{entered.resolve();await pause.promise},
    unregisterContentScripts:async()=>calls.push('release')
  }
  const job=readTab({...args,quality:'fast'},control.signal,()=>{})
  await entered.promise
  control.abort()
  await new Promise(resolve=>setImmediate(resolve))
  pause.resolve()
  await assert.rejects(job,/abort/i)
  assert.deepEqual(calls,['release',8])
  assert.equal(onHeadersReceived.fn,undefined)
})

test('переход на другую страницу во время подготовки не закрывает её', async () => {
  const {tabs}=player()
  const entered=Promise.withResolvers()
  const pause=Promise.withResolvers()
  const calls=[]
  tabs.create=async()=>({id:8})
  tabs.update=async()=>calls.push('open')
  tabs.remove=async()=>calls.push('remove')
  browser.scripting={
    registerContentScripts:async()=>{entered.resolve();await pause.promise},
    unregisterContentScripts:async()=>calls.push('release')
  }
  const job=readTab({...args,quality:'fast'},signal,()=>{})
  await entered.promise
  tabs.onUpdated.fn(8,{url:'https://www.youtube.com/watch?v=other012345'})
  pause.resolve()
  await assert.rejects(job,/tabChanged/)
  assert.deepEqual(calls,['release'])
})

test('повторный запрос после быстрого старта не мешает ещё идущему ответу',async t=>{
  const {respond,streams,tabs}=player()
  t.mock.timers.enable({apis:['Date','setInterval','setTimeout'],now:100000})
  const updates=[]
  tabs.create=async()=>({id:8})
  tabs.update=async(key,opts)=>updates.push(opts.url)
  tabs.remove=async()=>{}
  browser.scripting={executeScript:async()=>[{result:'playing'}]}
  const control=new AbortController()
  const job=readTab({...args,quality:'fast'},control.signal,()=>{})
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  await flush()
  for(let i=0;i<6;i++) {
    const out=new CompositeBuffer()
    const writer=new UmpWriter(out)
    for(const [itag,mimeType] of [[134,'video/mp4'],[140,'audio/mp4']]){
      writer.write(Part.FORMAT_INITIALIZATION_METADATA,FormatInitializationMetadata.encode({
        videoId,formatId:{itag},mimeType,endTimeMs:'120000',endSegmentNum:'12'
      }).finish())
      writer.write(Part.MEDIA_HEADER,MediaHeader.encode({
        videoId,headerId:1,itag,segmentNum:i,isInitializationSegment:!i,
        startMs:String(Math.max(0,i-1)*10000),durationMs:String(i?10000:0)
      }).finish())
      writer.write(Part.MEDIA,Uint8Array.of(1,itag,i))
      writer.write(Part.MEDIA_END,Uint8Array.of(1))
    }
    t.mock.timers.tick(500)
    respond({tabId:8})
    streams.at(-1).ondata({data:await new Blob(out.chunks).arrayBuffer()})
    streams.at(-1).onstop()
    await flush()
  }
  t.mock.timers.tick(7000)
  await flush()
  respond({tabId:8})
  streams.at(-1).ondata({data:Uint8Array.of(20).buffer})
  await flush()
  t.mock.timers.tick(2000)
  await flush()
  assert.equal(updates.length,1)
  t.mock.timers.tick(3000)
  await flush()
  assert.deepEqual(updates,[url+'&t=1s',url+'&t=48s'])
  control.abort()
  await assert.rejects(job,/abort/i)
})

test('звук ещё идёт в первом ответе, поэтому возврата и повторной загрузки нет', async t => {
  const {tabs,respond,streams}=player()
  const changes=[]
  const moves=[]
  t.mock.timers.enable({apis:['Date','setInterval'],now:100000})
  tabs.create=async()=>({id:8})
  tabs.update=async(key,opts)=>changes.push(opts.url)
  tabs.remove=async()=>{}
  browser.scripting={executeScript:async({args})=>{
    moves.push(args.slice(1))
    return [{result:args[2]==null?'playing':'repairing'}]
  }}
  const job=readTab({...args,quality:'fast'},signal,()=>{})
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  await flush()
  respond({tabId:8})
  const first=sample()
  streams[0].ondata({data:await first.slice(0,-3).arrayBuffer()})
  await flush()
  respond({tabId:8})
  streams[1].ondata({data:await sample({onlyLast:true}).arrayBuffer()})
  streams[1].onstop()
  await flush()
  for(let i=0;i<7;i++){
    t.mock.timers.tick(1000)
    await flush()
  }
  assert.ok(moves.length>2)
  assert.ok(moves.every(([end,repair])=>end===0 && repair===null))
  streams[0].ondata({data:await first.slice(-3).arrayBuffer()})
  streams[0].onstop()
  const {tracks}=await job
  assert.equal(changes.length,1)
  assert.deepEqual([...await tracks[1].bytes()],[140,0,140,1,140,2])
})

test('поздняя часть из другого ответа закрывает пропуск до первой перемотки',async()=>{
  const {tabs,respond,streams}=player()
  const repairs=[]
  tabs.create=async()=>({id:8})
  tabs.update=async()=>{}
  tabs.remove=async()=>{}
  browser.scripting={executeScript:async({args})=>{
    if(args[2]!=null)repairs.push(args[2])
    return [{result:'playing'}]
  }}
  const job=readTab({...args,quality:'fast'},signal,()=>{})
  await new Promise(resolve=>setImmediate(resolve))
  for(const file of [sample().slice(0,-3),sample({onlyLast:true}),sample()]){
    respond({tabId:8})
    streams.at(-1).ondata({data:await file.arrayBuffer()})
    streams.at(-1).onstop()
    await new Promise(resolve=>setImmediate(resolve))
  }
  assert.equal((await job).tracks.length,2)
  assert.deepEqual(repairs,[])
})

test('если плеер закончился раньше последнего ответа, догружаем хвост',async t=>{
  const {tabs,respond,streams}=player()
  const updates=[]
  t.mock.timers.enable({apis:['Date','setInterval'],now:100000})
  tabs.create=async()=>({id:8})
  tabs.update=async(key,opts)=>updates.push(opts.url)
  tabs.remove=async()=>{}
  browser.scripting={executeScript:async()=>[{result:'ended'}]}
  const job=readTab({...args,quality:'fast'},signal,()=>{})
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  await flush()
  respond({tabId:8})
  streams[0].ondata({data:await sample().arrayBuffer()})
  await flush()
  assert.equal(updates.length,1)
  streams[0].onstop()
  await flush()
  t.mock.timers.tick(1000)
  await flush()
  assert.deepEqual(updates,[url+'&t=1s',url+'&t=2s'])
  respond({tabId:8})
  streams[1].ondata({data:await sample({onlyLast:true}).arrayBuffer()})
  streams[1].onstop()
  assert.equal((await job).tracks.length,2)
})

test('после смены качества находим пропуск у основной дорожки и не смешиваем разрешения', async()=>{
  const reports=[]
  const append=umpTracks(videoId,null,progress=>reports.push(progress))
  const formats=new Map([[135,{count:4,kind:'video'}],[299,{count:4,kind:'video'}],[140,{count:4,kind:'audio'}]])
  const part=(id,n)=>({id,n,start:n?5*(n-1):0,duration:5,data:new Blob([Uint8Array.of(id%256,n)])})
  const send=segments=>append.parts({videoId,formats,segments},signal)
  await send([part(135,0),part(135,1),...[0,1,2,3,4].map(n=>part(140,n))])
  await send([0,2,3,4].map(n=>part(299,n)))
  const last=reports.at(-1)
  assert.equal(last.percent,75)
  assert.equal(last.gapAt,0)
  assert.deepEqual(last.next,[{id:299,n:1,end:0,gap:true}])
  const [audio,v]=await send([part(299,1)])
  assert.equal((await audio.bytes())[0],140)
  assert.deepEqual([...await v.bytes()],[43,0,43,1,43,2,43,3,43,4])
})

test('закрытый пропуск позволяет перескочить уже сохранённый участок за буфером', t=>{
  const video={duration:120,currentTime:8,readyState:4,buffered:{length:1,start:()=>0,end:()=>15},pause(){this.paused=true}}
  const player={classList:{contains:()=>false},querySelector:()=>video}
  globalThis.location={href:url}
  globalThis.document={querySelector:()=>player}
  t.after(()=>{delete globalThis.document;delete globalThis.location})
  assert.equal(movePlayer(videoId,90,null,false,true),'playing')
  assert.equal(video.currentTime,88)
  assert.equal(movePlayer(videoId,110,null,true,true),'held')
  assert.equal(video.paused,true)
  assert.equal(video.currentTime,88)
})

test('три неудачных повтора оставляют готовые части для ручного продолжения',async t=>{
  const {tabs,respond,streams}=player()
  const updates=[], statuses=[], recovery={}
  t.mock.timers.enable({apis:['Date','setInterval'],now:100000})
  tabs.create=async()=>({id:8})
  tabs.update=async(key,opts)=>updates.push(opts.url)
  tabs.remove=async()=>{}
  browser.scripting={executeScript:async()=>[{result:'ended'}]}
  const job=readTab({...args,quality:'fast'},signal,text=>statuses.push(text),null,recovery)
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  await flush()
  async function send(blob){
    respond({tabId:8})
    streams.at(-1).ondata({data:await blob.arrayBuffer()})
    streams.at(-1).onstop()
    await flush()
  }
  await send(sample())
  for(const ms of [1000,9000,14000,20000,90000]){
    t.mock.timers.tick(ms)
    await flush()
  }
  assert.equal(statuses.at(-1),'tabRetry')
  assert.deepEqual(updates,[1,2,0,4].map(n=>url+'&t='+n+'s'))
  recovery.resume()
  await flush()
  assert.equal(updates.length,5)
  assert.equal(updates.at(-1),url+'&t=2s')
  await send(sample({onlyLast:true}))
  const {tracks}=await job
  assert.deepEqual([...await tracks[0].bytes()],[134,0,134,1,134,2])
  assert.equal(recovery.resume,null)
})

test('выбор качества ограничен служебной вкладкой и не меняется на рекламе',async()=>{
  const {runInNewContext}=await import('node:vm')
  const {readFile}=await import('node:fs/promises')
  const code=await readFile(new URL('../extension/youtube-codecs.js',import.meta.url),'utf8')
  const listeners={}, calls=[]
  let ad=false, now=0, available=['hd2160','hd1080','hd720']
  const video={}
  const player={
    querySelector:()=>video,classList:{contains:()=>ad},
    getAvailableQualityLevels:()=>available,
    getPlaybackQuality:()=> 'medium',
    setPlaybackQualityRange:(...v)=>calls.push(v)
  }
  const page={
    location:{hash:'',search:'?v='+videoId},performance:{now:()=>now},
    document:{querySelector:()=>player,addEventListener:(name,fn)=>{listeners[name]=fn}},
    MediaSource:{isTypeSupported:()=>true}, HTMLMediaElement:{prototype:{canPlayType:()=>''}}
  }
  runInNewContext(code,page)
  assert.equal(Object.keys(listeners).length,0)
  page.location.hash='#kasseta-mp4'
  runInNewContext(code,page)
  const event={target:video}
  ad=true
  listeners.playing(event)
  assert.equal(calls.length,0)
  ad=false
  listeners.loadedmetadata(event)
  listeners.resize(event)
  assert.deepEqual(calls,[['hd1080','hd1080']])
  now=5000
  available=['medium','hd720']
  listeners.resize(event)
  assert.deepEqual(calls.at(-1),['hd720','hd720'])
  page.location.search='?v=other'
  now+=5000
  listeners.playing(event)
  assert.equal(calls.length,2)
})

test('переход срабатывает сразу после короткого ответа и не ждёт конца длинного',async t=>{
  const {tabs,respond,streams}=player()
  const seen=[]
  const control=new AbortController()
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:100000})
  tabs.create=async()=>({id:8})
  tabs.update=async()=>{}
  tabs.remove=async()=>{}
  browser.scripting={executeScript:async({args})=>{
    seen.push([args[1],Date.now()-100000])
    return [{result:'playing'}]
  }}
  const job=readTab({...args,quality:'fast'},control.signal,()=>{})
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  await flush()
  for (const n of [1,2]) {
    const parts=new CompositeBuffer()
    const writer=new UmpWriter(parts)
    for(const [itag,mimeType] of [[134,'video/mp4'],[140,'audio/mp4']]) {
      if(n===1) writer.write(Part.FORMAT_INITIALIZATION_METADATA,FormatInitializationMetadata.encode({
        videoId,formatId:{itag},mimeType,endTimeMs:'30000',endSegmentNum:'3'
      }).finish())
      for(const k of n===1 ? [0,1] : [2]) {
        writer.write(Part.MEDIA_HEADER,MediaHeader.encode({
          videoId,headerId:1,itag,segmentNum:k,isInitializationSegment:k===0,
          startMs:String(k===2?10000:0),durationMs:String(k?10000:0)
        }).finish())
        writer.write(Part.MEDIA,Uint8Array.of(1,itag,k))
        writer.write(Part.MEDIA_END,Uint8Array.of(1))
      }
    }
    respond({tabId:8})
    const stream=streams.at(-1)
    stream.ondata({data:await new Blob(parts.chunks).arrayBuffer()})
    await flush()
    assert.equal(seen.length,n-1)
    if(n===1) stream.onstop()
    await flush()
    t.mock.timers.tick(n===1?16:180)
    await flush()
    if(n===2) stream.onstop()
    await flush()
  }
  assert.deepEqual(seen,[[10,16],[20,196]])
  control.abort()
  await assert.rejects(job,/abort/i)
  t.mock.timers.tick(10000)
  assert.equal(seen.length,2)
})

test('при повторе пропускаем готовое видео и принимаем недостающий звук',async()=>{
  const append=umpTracks(videoId)
  const first=sample()
  const reader=umpReader({streaming:true,hasSegment:append.hasSegment})
  await reader.feed(await first.slice(0,-3).bytes())
  await append.parts(reader.take(),signal)
  reader.finish()
  assert.equal(append.hasSegment(videoId,134,1),true)
  assert.equal(append.hasSegment('other',134,1),false)
  const retry=umpReader({streaming:true,hasSegment:append.hasSegment})
  await retry.feed(await first.bytes())
  const batch=retry.take()
  retry.finish()
  assert.deepEqual(batch.segments.filter(s=>s.n).map(s=>s.id),[140])
  await append.parts(batch,signal)
  const [v,a]=await append(sample({onlyLast:true}),signal)
  assert.deepEqual([...await v.bytes()],[134,0,134,1,134,2])
  assert.deepEqual([...await a.bytes()],[140,0,140,1,140,2])
})

test('ускорение работает только для ролика, при пропуске и перед концом включается 1x',t=>{
  const video={duration:180,currentTime:3,readyState:4,paused:false,muted:false,playbackRate:1,
    buffered:{length:1,start:()=>0,end:()=>140}}
  let ad=true
  const player={classList:{contains:()=>ad},querySelector:()=>video}
  globalThis.location={href:url}
  globalThis.document={querySelector:()=>player}
  t.after(()=>{delete globalThis.document;delete globalThis.location})
  const run=(boost,gap=null)=>movePlayer(videoId,4,gap,false,false,boost)
  assert.equal(run(true),'ad')
  assert.equal(video.playbackRate,1)
  ad=false
  assert.equal(run(true),'playing')
  assert.equal(video.playbackRate,16)
  assert.equal(video.muted,true)
  video.currentTime=65
  assert.equal(run(false,40),'cached')
  assert.equal(video.currentTime,65)
  assert.equal(video.playbackRate,1)
  run(true)
  video.currentTime=175
  run(true)
  assert.equal(video.playbackRate,1)
  video.currentTime=2
  Object.defineProperty(video,'playbackRate',{get:()=>1,set:()=>{throw Error('unsupported')}})
  assert.equal(movePlayer(videoId,40,null,false,false,true),'playing')
  assert.equal(video.currentTime,38)
})

const flush = () => new Promise(resolve => setImmediate(resolve))

function turboPlayer() {
  const {tabs,streams} = player()
  const listeners = new Map()
  const updates = new Map()
  const pages = new Map([[5,url]])
  const events = handlers => ({
    addListener(fn,{tabId}) { handlers.set(tabId,fn) },
    removeListener(fn) {
      for (const [key,handler] of handlers) if (handler === fn) handlers.delete(key)
    }
  })
  browser.webRequest.onHeadersReceived = events(listeners)
  tabs.onUpdated = events(updates)
  tabs.get = async id => ({url:pages.get(id),windowId:1})
  let key = 7
  tabs.create = async options => {
    assert.equal(options.active,false)
    pages.set(++key,options.url)
    return {id:key}
  }
  tabs.update = async (id,options) => {
    assert.equal(options.muted,true)
    pages.set(id,options.url)
  }
  tabs.remove = async id => pages.delete(id)
  browser.scripting = {executeScript:async () => [{result:'playing'}]}

  async function send(id,nums,{length=400,lang='ru',end=true}={}) {
    listeners.get(id)({tabId:id,frameId:0,statusCode:200,method:'POST',documentUrl:pages.get(id),
      responseHeaders:[{name:'Content-Type',value:'application/vnd.yt-ump'}]})
    const stream = streams.at(-1)
    const data = new CompositeBuffer()
    const writer = new UmpWriter(data)
    for (const [itag,kind] of [[134,'video'],[140,'audio']]) {
      const formatId = {itag,xtags:kind==='audio' ? lang : ''}
      writer.write(Part.FORMAT_INITIALIZATION_METADATA,FormatInitializationMetadata.encode({
        videoId, formatId, mimeType:kind + '/mp4', endTimeMs:String(length*1000), endSegmentNum:'4'
      }).finish())
      for (const n of nums) {
        writer.write(Part.MEDIA_HEADER,MediaHeader.encode({
          videoId,headerId:1,formatId,segmentNum:n,isInitializationSegment:n===0,
          startMs:String(Math.max(0,n-1)*length*250),durationMs:String(n ? length*250 : 0)
        }).finish())
        writer.write(Part.MEDIA,Uint8Array.of(1,itag,n))
        writer.write(Part.MEDIA_END,Uint8Array.of(1))
      }
    }
    stream.ondata({data:await new Blob(data.chunks).arrayBuffer()})
    if (end) stream.onstop()
    await flush()
    return stream
  }
  return {tabs,listeners,updates,pages,send}
}

const turboArgs = {...args, quality:'turbo'}

test('Турбо соединяет две половины по порядку без повторов на стыке',async () => {
  const {pages,listeners,send,updates} = turboPlayer()
  const progress = []
  const job = readTab(turboArgs,signal,(_,n)=>{if(n) progress.push(n)})
  await flush()
  assert.deepEqual([...listeners.keys()],[8])
  await send(8,[0,1])
  assert.equal(pages.get(9),url+'&t=200s')
  await send(9,[0,2,3,4])
  assert.equal(progress.at(-1),75)
  await send(8,[2,3])
  const {tracks} = await job
  for (const [idx,id] of [134,140].entries()) {
    assert.deepEqual([...await tracks[idx].bytes()],[id,0,id,1,id,2,id,3,id,4])
  }
  assert.deepEqual([...pages.keys()],[5])
  assert.equal(listeners.size+updates.size,0)
})

test('Турбо не открывает вторую копию короткого видео',async () => {
  const {pages,send} = turboPlayer()
  const job = readTab(turboArgs,signal,()=>{})
  await flush()
  await send(8,[0,1],{length:299})
  assert.deepEqual([...pages.keys()],[5,8])
  await send(8,[2,3,4],{length:299})
  assert.equal((await job).tracks.length,2)
})

test('Турбо не собирает вместе разные языки озвучки',async () => {
  const {pages,send,listeners} = turboPlayer()
  const job = readTab(turboArgs,signal,()=>{})
  await flush()
  await send(8,[0,1],{length:300})
  assert.equal(pages.get(9),url+'&t=150s')
  await send(9,[0,3,4],{length:300,lang:'en'})
  assert.equal(listeners.has(9),false)
  assert.equal(pages.has(9),false)
  await send(8,[2,3,4],{length:300})
  assert.equal((await job).tracks.length,2)
})

test('при переходе на другую страницу чтение второй вкладки прекращается, первая продолжает загрузку',async () => {
  const {pages,send,updates,listeners} = turboPlayer()
  const job = readTab(turboArgs,signal,()=>{})
  await flush()
  await send(8,[0,1])
  const stream = await send(9,[0,3],{end:false})
  pages.set(9,'https://www.youtube.com/')
  updates.get(9)(9,{url:pages.get(9)})
  assert.ok(stream.detached)
  assert.equal(listeners.has(9),false)
  await send(8,[2,3,4])
  assert.equal((await job).tracks.length,2)
  assert.deepEqual([...pages.keys()],[5,9])
})

test('отмена во время открытия второй вкладки не оставляет её в браузере',async () => {
  const {pages,send,tabs,listeners,updates} = turboPlayer()
  const cancel = new AbortController()
  const job = readTab(turboArgs,cancel.signal,()=>{})
  await flush()
  const pending = Promise.withResolvers()
  tabs.create = () => pending.promise
  await send(8,[0,1])
  cancel.abort()
  pages.set(9,'about:blank')
  pending.resolve({id:9})
  await assert.rejects(job,{name:'AbortError'})
  assert.deepEqual([...pages.keys()],[5])
  assert.equal(listeners.size+updates.size,0)
})

test('неверный адрес и адрес с учётными данными не подходят для чтения',() => {
  assert.equal(matchesVideo('broken url',videoId),false)
  assert.equal(matchesVideo(url.replace('https://','https://user@'),videoId),false)
})

test('одна отмена сразу закрывает обе вкладки Турбо, даже пока Firefox закрывает первую',async () => {
  const {tabs,pages,listeners,updates,send} = turboPlayer()
  const cancel = new AbortController()
  const job = readTab(turboArgs,cancel.signal,()=>{})
  await flush()
  await send(8,[0,1])
  const head = await send(8,[2],{end:false})
  const tail = await send(9,[3],{end:false})
  const closing = Promise.withResolvers()
  const requests = []
  tabs.remove = async id => {
    requests.push(id)
    await closing.promise
    pages.delete(id)
  }
  cancel.abort()
  await flush()
  try {
    assert.deepEqual(requests.sort(),[8,9])
    assert.ok(head.detached && tail.detached)
    assert.equal(listeners.size+updates.size,0)
  } finally {
    closing.resolve()
    await assert.rejects(job,{name:'AbortError'})
  }
  assert.deepEqual([...pages.keys()],[5])
})
