import {test} from 'node:test'
import assert from 'node:assert/strict'

test('закрытие окна не прерывает фоновую задачу, отмена освобождает файл и отключает таймер', async t => {
  let channel, receive, tick
  const states = []
  const removed = []
  const badge = []
  const alarms = new Set()
  let started = Promise.withResolvers()
  const sender = {id:'test', url:'moz-extension://test/popup.html'}
  globalThis.chrome = globalThis.browser = {
    runtime:{
      id:sender.id, getURL:path => 'moz-extension://test/' + path,
      getBrowserInfo:() => ({}), onMessage:{addListener:fn => {receive = fn}}
    },
    i18n:{getMessage:key => key},
    alarms:{
      create:name => alarms.add(name), clear:name => alarms.delete(name),
      onAlarm:{addListener:fn => {tick = fn}}
    },
    action:{setBadgeText:({text}) => badge.push(text)}
  }
  globalThis.BroadcastChannel = class {
    constructor() { channel = this }
    postMessage({state}) { states.push({...state}) }
  }
  const folder = {
    keys:() => [],
    getFileHandle:() => ({createWritable:() => ({abort:async () => {}})}),
    removeEntry:async name => { removed.push(name) }
  }
  Object.defineProperty(navigator, 'storage', {configurable:true, value:{
    getDirectory:() => ({getDirectoryHandle:() => folder})
  }})
  const mockFetch = t.mock.method(globalThis, 'fetch', async (url, {signal}) => {
    started.resolve()
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {once:true})
    })
  })
  await import('../extension/runner.js')
  const state = {id:'first', mode:'mp4', quality:'360'}
  const args = {...state, site:'youtube', id:'Abcd-efg_01'}
  for (const url of ['moz-extension://test/runner.html','https://www.youtube.com/']) {
    assert.equal(receive({type:'run',state,args}, {...sender,url}),undefined)
  }
  assert.equal(receive({type:'run'},sender),undefined)
  assert.equal(states.length,0)
  const job = receive({type:'run', state, args}, sender)
  await started.promise
  assert.ok(alarms.has('progress'))
  assert.deepEqual(badge,['…'])
  tick({name:'progress'})
  assert.deepEqual(badge,['…'])
  channel.onmessage({data:{query:true}})
  assert.equal(states.at(-1).id, 'first')
  let current
  receive({type:'run', state:{id:'second'}, args}, sender, reply => {current = reply})
  assert.equal(current.id, 'first')
  channel.onmessage({data:{cancel:'first'}})
  assert.equal(states.at(-1).cancelling,true)
  const reports = states.length
  channel.onmessage({data:{cancel:'first'}})
  assert.equal(states.length,reports)
  channel.onmessage({data:{query:true}})
  assert.equal(states.at(-1).cancelling,true)
  await job
  assert.equal(states.at(-1).cancelling,false)
  assert.equal(states.at(-1).text, 'cancelled')
  assert.equal(removed.length, 1)
  assert.equal(alarms.size, 0)
  assert.equal(badge.at(-1), '')

  started = Promise.withResolvers()
  const again = receive({type:'run', state:{id:'again',mode:'mp4',quality:'360'}, args}, sender)
  await started.promise
  channel.onmessage({data:{cancel:'first'}})
  channel.onmessage({data:{query:true}})
  assert.equal(states.at(-1).id,'again')
  assert.ok(!states.at(-1).end)
  channel.onmessage({data:{cancel:'again'}})
  await again
  assert.equal(removed.length,2)
  assert.equal(alarms.size,0)

  const source = 'https://r1.googlevideo.com/videoplayback'
  const player = {playabilityStatus:{status:'OK'},streamingData:{
    formats:[{url:source,height:360,mimeType:'video/mp4'}]
  }}
  const data = new ReadableStream({start(controller){
    for(const n of [1,2,1]) controller.enqueue(new Uint8Array(n))
    controller.close()
  }})
  mockFetch.mock.mockImplementation(async url=>String(url)===source ?
    new Response(data,{headers:{'Content-Type':'video/mp4','Content-Length':'4'}}) :
    new Response('ytInitialPlayerResponse = '+JSON.stringify(player)))
  folder.getFileHandle=async()=>({
    createWritable:async()=>({write:async()=>{},close:async()=>{},abort:async()=>{}}),
    getFile:async()=>new Blob(['test'])
  })
  browser.downloads={download:async()=>1,search:async()=>[{state:'complete'}]}
  badge.length=0
  await receive({type:'run',state:{id:'closed',mode:'mp4',quality:'360'},args},sender)
  assert.equal(states.at(-1).text,'complete')
  assert.deepEqual(badge,['…','25%','75%','100%',''])
})

test('сохранение прямого MP4 учитывает имена Windows и очищает временные файлы', async () => {
  globalThis.chrome = globalThis.browser = {
    runtime:{getURL:path=>path},i18n:{getMessage:key=>key},
    downloads:{
      async download({filename}){names.push(filename);return 12},
      async search(){return [{state:'complete'}]}
    }
  }
  const names=[], removed=[]
  let content
  const folder={
    keys:()=>[],
    getFileHandle:async()=>({
      createWritable:async()=>({
        write:async({data})=>{content=new Blob([data])},close:async()=>{},abort:async()=>{}
      }),
      getFile:async()=>content
    }),
    removeEntry:async name=>removed.push(name)
  }
  Object.defineProperty(navigator,'storage',{configurable:true,value:{
    getDirectory:async()=>({getDirectoryHandle:async()=>folder})
  }})
  const {processFile}=await import('../extension/process.js')
  const args={site:'youtube',id:'Abcd-efg_01',mode:'mp4',quality:'1080'}
  for (const title of ['Clip  / Part 2','CON','...','A'.repeat(119)+' .123']) {
    const response=new Response(Uint8Array.of(1,2,3),{headers:{'Content-Type':'video/mp4'}})
    await processFile(args,new AbortController().signal,()=>{},null,{direct:true,title,response})
  }
  assert.deepEqual(names,['Clip Part 2.mp4','_CON.mp4','appName.mp4','A'.repeat(119)+'.mp4'])
  assert.equal(removed.length,4)
  folder.getFileHandle = async () => ({createWritable:async () => { throw new Error('full') }})
  await assert.rejects(processFile(args,new AbortController().signal,()=>{}),/full/)
  assert.equal(removed.length,5)
})

test('отмена при запуске Турбо освобождает разрешения и не открывает вкладки',async t => {
  const requests = t.mock.method(globalThis,'fetch',async () => {throw new Error('unexpected request')})
  let receive, channel
  const removed = []
  const states = []
  const check = Promise.withResolvers()
  const entered = Promise.withResolvers()
  const sender = {id:'test',url:'moz-extension://test/popup.html'}
  const event = {addListener(){}}
  globalThis.chrome = globalThis.browser = {
    runtime:{
      id:sender.id,getURL:path=>'moz-extension://test/'+path,getBrowserInfo:()=>({}),
      onStartup:event,onMessage:{addListener:fn=>{receive=fn}}
    },
    action:{setBadgeText(){}},
    alarms:{onAlarm:event,create(){},clear(){}},
    permissions:{
      onAdded:event,
      contains(){entered.resolve();return check.promise},
      remove({permissions}){removed.push(permissions)}
    },
    i18n:{getMessage:key=>key}
  }
  globalThis.BroadcastChannel = class {
    constructor(){channel=this}
    postMessage({state}){states.push({...state})}
  }
  await import('../extension/runner.js?turbo-cancel')
  await receive({type:'release'}, sender)
  assert.deepEqual(removed,[['webRequest','webRequestBlocking','webRequestFilterResponse','scripting']])

  const args = {quality:'turbo',mode:'mp4',site:'youtube',id:'abcdef01234',tabId:5}
  const job = receive({type:'run',state:{id:'turbo'},args},sender)
  await entered.promise
  await receive({type:'release'},sender)
  assert.equal(removed.length,1)
  channel.onmessage({data:{cancel:'turbo'}})
  check.resolve(true)
  await job
  assert.equal(removed.length,2)
  assert.equal(states.at(-1).text,'cancelled')
  assert.ok(states.at(-1).end)
  for (const call of requests.mock.calls) assert.ok(call.arguments[1].signal.aborted)
})
