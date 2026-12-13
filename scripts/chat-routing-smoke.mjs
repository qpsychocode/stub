// Run with node --experimental-vm-modules. Uses no Electron window or online speech service.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { promisify } from 'node:util'
import { stripTypeScriptTypes } from 'node:module'
import vm from 'node:vm'
import * as shared from '../src/shared/chat.ts'

const window = Object.assign(new EventTarget(), { setTimeout, clearTimeout })
const storage = new Map()
const localStorage = {
  get length() { return storage.size },
  key: i => [...storage.keys()][i],
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key)
}
const context = vm.createContext({ window, localStorage, Event, CustomEvent, Float32Array, Error, Buffer, process, setTimeout, clearTimeout })
async function load(path, imports = {}) {
  const file = new URL('../src/' + path + '.ts', import.meta.url)
  const source = stripTypeScriptTypes(await readFile(file, 'utf8'), { mode: 'transform' })
  const module = new vm.SourceTextModule(source, { context, identifier: file.href })
  await module.link(async name => {
    const exports = imports[name] ?? await import(name)
    return new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value)
    }, { context })
  })
  await module.evaluate()
  return module.namespace
}

const account = { ...shared.defaultAccounts()[0], id: 'voice-profile' }
const modelRequests = []
const speechCalls = []
const localCalls = []
let speechError = false
const api = {
  chat: {
    accounts: async () => [account, {id:'claude-test',provider:'claude'}, {id:'agy-test',provider:'antigravity'}],
    catalog: id => new Promise(resolve => modelRequests.push({ id, resolve })),
    transcribe: async (id, audio, language) => {
      assert.equal(language,'ru')
      speechCalls.push(id)
      assert.equal(audio.length,2)
      assert(audio.some(Boolean))
      if (speechError) throw Error('ChatGPT profile is signed out')
      return 'Remote speech'
    }
  },
  asr: {
    onPartial: () => () => {},
    ...Object.fromEntries(['start', 'push', 'stop', 'cancel'].map(name => [name, () => localCalls.push(name)]))
  }
}
const { cachedCatalog, warmCatalog, watchCatalog, invalidateCatalogs, catalogChanged, prepareAccount, profileDisconnected, recentlyConfirmed } = await load('renderer/src/lib/catalogs', { '../api': { api } })
const astra = [{ id: 'gpt-6.3-astra', levels: ['low', 'persistent'] }]
assert.equal(shared.routineEffort({...astra[0], defaultLevel:'low'}), 'low')
assert.equal(shared.routineEffort({...astra[0], defaultLevel:'medium'}), 'low')
assert.equal(shared.routineEffort({levels:['low','medium','high','persistent'],defaultLevel:'persistent'}), 'medium')
assert.equal(shared.routineEffort({levels:['medium','high','persistent'],defaultLevel:'high'}), 'high')
assert.equal(shared.routineEffort({levels:['persistent']}), '')
assert.equal(shared.routineEffort(undefined), '')
const pending = warmCatalog(account)
modelRequests.shift().resolve([])
await pending
assert.equal(cachedCatalog(account).models.length, 0)
const stale = warmCatalog(account, true)
const old = modelRequests.shift()
await warmCatalog(account)
assert.equal(modelRequests.length, 0)
const invalidated = new Promise(resolve => window.addEventListener(catalogChanged, resolve, { once: true }))
invalidateCatalogs('codex')
assert.equal((await invalidated).detail, 'codex')
assert.equal(cachedCatalog(account), undefined)
const fresh = warmCatalog(account, true)
modelRequests.shift().resolve(astra)
await fresh
old.resolve([])
await stale
assert.equal(cachedCatalog(account).models[0].id, astra[0].id)
const flags = []
const unwatch = watchCatalog(account,models=>flags.push(!!models[0]?.fast))
assert.deepEqual(flags,[false])
const upgraded = warmCatalog(account,true)
modelRequests.shift().resolve([{...astra[0],fast:true}])
await upgraded
assert.deepEqual(flags,[false,true])
invalidateCatalogs('codex')
assert.deepEqual(flags,[false,true,false])
const reloaded = warmCatalog(account)
modelRequests.shift().resolve([{...astra[0],fast:true}])
await reloaded
unwatch()
assert.deepEqual(flags,[false,true,false,true])
console.log('PASS model catalog refresh, update invalidation and stale response handling')

{
  const {fastEnabled, saveFast, watchFast, pendingFastModel} = await load('renderer/src/lib/fast-mode')
  const model = astra[0].id
  const legacy = 'stub-fast-' + JSON.stringify(['first',account.id,model])
  localStorage.setItem(legacy,'1')
  assert(fastEnabled(account,'first',model))
  assert(!fastEnabled(account,'second',model))
  const changes = []
  const stop = watchFast(()=>changes.push(fastEnabled(account,'first',model)))
  saveFast(account,model,false)
  assert(!fastEnabled(account,'first',model))
  saveFast(account,model,true)
  stop()
  assert.deepEqual(changes,[false,true])
  const reopened = await load('renderer/src/lib/fast-mode')
  assert(reopened.fastEnabled(account,'second',model))
  assert(!fastEnabled({...account,id:'another'},'second',model))
  assert(!fastEnabled(account,'second','other'))
  const catalog = async()=>[{id:model,isDefault:true,fast:true}]
  assert.equal(await pendingFastModel(account,'second','',catalog),model)
  assert.equal(await pendingFastModel(account,'second',model,async()=>astra),'')
  assert.equal(await pendingFastModel(account,'second',model,async()=>{throw Error('offline')}),'')
  saveFast(account,model,false)
  assert.equal(await pendingFastModel(account,'first',model,()=>assert.fail('Off should not wait for models')),'')
  localStorage.removeItem(legacy)
  console.log('PASS Fast preference across chats, reload, explicit off, profile isolation and cold catalog')
}

// Offline CLI catalogs. Do not rely on the developer's login or call a model.
{
  let version = '2.1.346'
  let rawCatalog = false
  function fakeSpawn() {
    if (rawCatalog) throw Error('app-server unavailable')
    const child = Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
    child.stdin.on('data',packet=>{
      const {id,method,params} = JSON.parse(String(packet))
      if (method==='initialized') return
      const result = method==='initialize' ? {} : params.cursor ? {
        data:[{id:'alias',model:'current',serviceTiers:[{id:'priority'}]},{id:'hidden',hidden:true,additionalSpeedTiers:['fast']}]
      } : {data:[{id:'legacy',isDefault:true,additionalSpeedTiers:['fast']},{id:'standard',serviceTiers:[{id:'flex'}]}],nextCursor:'two'}
      child.stdout.write(JSON.stringify({id,result})+'\n')
    })
    return child
  }
  function fakeExec() { throw Error('Use promisify') }
  fakeExec[promisify.custom] = (_file,args) => {
    const stdout = args.includes('--version') ? version+' (Claude Code)' : args.includes('debug') ?
      JSON.stringify({models:[{slug:'known',service_tiers:[{id:'priority'}]},{slug:'older',additional_speed_tiers:['fast']},{slug:'plain'}]}) :
      ['Available Models:', '  gpt-test  Test (default)','  gpt-test-fast  Test Fast Mode',
        '  retired  Old','  retired-fast  Old Fast Mode [Deprecated]','  standard  Other','Reasoning:',
        '  - Test: supports reasoning: Yes; supported: [high, low]; default: high',
        '  - Test Fast Mode: supports reasoning: Yes; supported: [high, low]; default: high'].join('\n')
    return Object.assign(Promise.resolve({stdout,stderr:''}),{child:{}})
  }
  const {modelCatalog,launchSpec} = await load('main/chat-runner',{
    '../shared/chat':shared, './chat-stream':await import('../src/main/chat-stream.ts'),
    '../shared/chat-errors':await import('../src/shared/chat-errors.ts'),
    'node:child_process':{spawn:fakeSpawn,execFile:fakeExec}
  })
  const catalog = provider=>modelCatalog({...account,provider},process.cwd(),()=>process.execPath)
  const codex = await catalog('codex')
  assert.deepEqual(Array.from(codex,m=>[m.id,!!m.fast,!!m.isDefault]),[['legacy',true,true],['standard',false,false],['current',true,false]])
  rawCatalog=true
  assert.deepEqual(Array.from(await catalog('codex'),m=>!!m.fast),[true,true,false])
  const droid = await catalog('droid')
  assert.equal(droid[0].isDefault,true)
  assert.deepEqual([...droid[0].levels],['low','high'])
  assert.deepEqual(Array.from(droid.filter(m=>m.fast),m=>m.id),['gpt-test'])
  const args = (provider,model,fast=true,summary=false,bin=process.execPath)=>launchSpec({...account,provider},model,process.cwd(),()=>bin,'chat','',undefined,summary,[],fast)
  assert(args('droid','gpt-test').args.includes('gpt-test-fast'))
  assert(args('droid','gpt-test').args.includes('stream-json'))
  assert(args('droid','gpt-test',false).args.includes('gpt-test'))
  assert(args('droid','gpt-test',true,true).args.includes('gpt-test'))
  const localTools=(provider,mode='chat',summary=false)=>launchSpec({...account,provider},'standard',process.cwd(),()=>process.execPath,mode,'',undefined,summary,[],false,'http://127.0.0.1:1234/v1').args.join(' ')
  assert(localTools('codex').includes('stub_control.url'))
  assert(localTools('codex','app-server').includes('bearer_token_env_var'))
  assert(localTools('claude').includes('Bearer $'+'{STUB_API_TOKEN}'))
  assert(!localTools('codex','chat',true).includes('stub_control'))
  assert(!localTools('claude','terminal').includes('stub_control'))
  assert(!args('codex','standard',false).args.some(a=>a.includes('service_tier')))
  assert(!args('codex','current',true,true).args.some(a=>a.includes('service_tier')))
  assert(!args('claude','sonnet').args.includes('--settings'))
  assert(!args('claude','opus',true,true).args.includes('--settings'))
  assert(args('claude','opus').args.includes('{"fastMode":true}'))
  if (process.env.CLAUDE_CODE_DISABLE_FAST_MODE!=='1') {
    assert((await catalog('claude')).find(m=>m.id==='opus').fast)
    assert(!(await catalog('claude')).find(m=>m.id==='sonnet').fast)
    version='2.1.100'
    assert(!(await catalog('claude')).some(m=>m.fast))
  }
  if (process.platform==='win32') {
    const dir = await mkdtemp(join(tmpdir(),'stub fast args-'))
    try {
      const shim = join(dir,'fixture.cmd')
      await writeFile(join(dir,'argv.cjs'),'console.log(JSON.stringify(process.argv.slice(2)))')
      await writeFile(shim,'@echo off\r\n"'+process.execPath+'" "%~dp0argv.cjs" %*\r\n')
      const spec = args('claude','opus',true,false,shim)
      const result = await promisify(execFile)(spec.file,spec.args,{...spec,windowsHide:true})
      const received = JSON.parse(result.stdout)
      assert.deepEqual(JSON.parse(received[received.indexOf('--settings')+1]),{fastMode:true})
    } finally { await rm(dir,{recursive:true,force:true}) }
  }
  console.log('PASS Fast mode in paginated and fallback Codex catalogs, Droid pairs and Claude CLI settings')
}

const { PhraseTranscription } = await load('renderer/src/audio/phrase-transcription')
const slots = []
let index = 0
const react = {
  useState(initial) {
    const slot = index++
    if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial
    return [slots[slot], value => { slots[slot] = value }]
  },
  useRef(value) { return slots[index++] ??= { current: value } },
  useCallback: fn => fn,
  useEffect(effect) {
    const slot = index++
    if (!(slot in slots)) { slots[slot] = true; effect() }
  }
}
let microphoneBatch
const { useDictation } = await load('renderer/src/store/useDictation', {
  react, '../api': { api }, '../audio/phrase-transcription': { PhraseTranscription },
  '../audio/recorder': {
    startRecorder: async ({ onBatch }) => {
      microphoneBatch = onBatch
      onBatch(Float32Array.of(0.3, 0.5))
      return { stop: async () => {} }
    }
  },
  '../components/ImageStrip': { uploadImages() {} }, '../lib/format': { deriveTitle: text => text },
  '../lib/replacements': await load('renderer/src/lib/replacements'), '../lib/layers': { useEscLayer() {} },
  '../lib/i18n': { tr: text => text }
})
const toasts = []
const opts = { settings: { taskProcessor: 'off', language:'auto', uiLanguage:'ru' }, asr: { state: 'no-model' }, toast: t => toasts.push(t) }
const tick = () => new Promise(resolve => setImmediate(resolve))
const render = () => { index = 0; return useDictation(opts) }
localStorage.setItem('stub-chat-asr', 'profile:' + account.id)
assert(render().engineHint)
await tick()
await render().start()
await render().stop()
assert.equal(render().draft.body, 'Remote speech')
render().cancel()
let chatText
const unregister = render().registerChatShortcut(() => { void render().startChat(async text => { chatText = text }) })
render().toggle()
await tick()
assert.equal(render().chatVoice, true)
render().toggle()
await tick()
assert.equal(chatText, 'Remote speech')
unregister()
speechError = true
await render().start()
await render().stop()
assert.equal(render().phase, 'recovery')
assert.equal(toasts.at(-1).text, 'ChatGPT profile is signed out')
assert.deepEqual(speechCalls, [account.id, account.id, account.id])
speechError = false
await render().stop()
assert.equal(render().draft.body, 'Remote speech')
render().cancel()
await render().startChat(async text => { chatText = text }, 'Intro', 'one')
assert.equal(await render().stop(), 'Intro Remote speech')
assert.equal(chatText,'Intro Remote speech')
assert.deepEqual(localCalls, [])
opts.settings.replacements = 'Remote speech = Codex'
await render().startChat(async text => { chatText = text }, 'Remote speech')
assert.equal(render().cloud,true)
assert.equal(await render().stop(),'Remote speech Codex')
render().setPreview(true)
await render().startChat(async text => { chatText = text })
assert.equal(render().cloud,false)
assert.equal(await render().stop(),'Codex')
await render().startChat(async () => {})
const lateBatch = microphoneBatch
render().cancel()
await render().startChat(async () => {})
lateBatch(new Float32Array(16000).fill(0.5))
assert.equal(await render().stop(),'Codex')
assert.equal(render().phase,'idle')

opts.asr.state='ready'
api.asr.start = async () => {}
api.asr.stop = async () => ({text:'коды',refined:'Codex'})
render().setEngine('local')
await render().startChat(async () => {},'Проверь')
assert.equal(await render().stop(),'Проверь Codex')

// The same microphone input should produce one contextual request by default.
for (const preview of [false,true]) {
  const clips=[]
  const stream=new PhraseTranscription(async audio=>{ clips.push(audio.length); return 'ok' },()=>{},preview)
  for(let second=0;second<25;second++){
    for(let i=0;i<10;i++)stream.push(new Float32Array(1600).fill(second%5===4 ? 0 : 0.1))
  }
  await stream.finish()
  assert.equal(clips.length,preview ? 3 : 1)
  assert.equal(clips.reduce((a,b)=>a+b),25*16000)
}
{
  const audio=new Float32Array(93*16000).fill(0.1)
  audio.fill(0,84*16000,84*16000+3200)
  const clips=[]
  const stream=new PhraseTranscription(async clip=>{ clips.push(clip); return 'ok' },()=>{})
  for(let i=0;i<audio.length;i+=1600)stream.push(audio.subarray(i,i+1600))
  await stream.finish()
  assert.equal(clips.length,2)
  assert.ok(clips[0].length>84*16000 && clips[0].length<84*16000+3200)
  assert.deepEqual(Buffer.concat(clips.map(c=>Buffer.from(c.buffer,c.byteOffset,c.byteLength))),Buffer.from(audio.buffer))
}
const attempts=[]
const phrases = new PhraseTranscription(async audio=>{
  attempts.push(audio[0])
  if(attempts.length===2) throw Error('fetch failed')
  return String(audio[0])
},()=>{})
for(const n of [1,2,3]) {
  phrases.push(new Float32Array(60*16000).fill(n))
  phrases.push(new Float32Array(16000))
}
await assert.rejects(phrases.finish(),/fetch failed/)
assert.equal(await phrases.finish(true),'1 2 3')
assert.deepEqual(attempts,[1,2,2,3])
for (const id of ['claude-test','agy-test']) {
  api.chat.nativeVoice = async (profile,language) => {
    assert.equal(profile,id)
    assert.equal(language,'ru')
    return 'voice-session'
  }
  api.chat.nativeStatus = async () => ({recording:true, text:'пожалуйста проверь код'})
  const separate = id==='agy-test'
  api.chat.nativeDraft = async () => separate ? 'Пожалуйста, проверь код. Не публикуй обновление.' : 'Пожалуйста, проверь код и не публикуй обновление.'
  render().setEngine('profile:'+id)
  await render().startChat(async text => { chatText = text })
  assert.equal(render().transcript,'пожалуйста проверь код')
  render().editTranscript(separate ? 'Проверь код.' : 'Проверь код')
  assert.equal(await render().stop(),separate ? 'Проверь код. Не публикуй обновление.' : 'Проверь код и не публикуй обновление.')
}
console.log('PASS contextual clips, quiet cuts, retries and native dictation edits')
{
  // Simulate a terminal redraw and a delayed final phrase before Ctrl+G.
  let marker, footer, input, editorDir, poll
  const workspace=await mkdtemp(join(tmpdir(),'stub-test-speech-'))
  const line=i=>['────────────','> '+marker+' '+input,'────────────',footer][i] || ''
  class Terminal {
    rows=4
    buffer={active:{viewportY:0,getLine:i=>({translateToString:()=>line(i)})}}
    onData(){}
    dispose(){}
  }
  Object.assign(context,{require:()=>({Terminal}),setInterval,clearInterval})
  const native=await load('main/native-dictation',{
    './chat-runner': {launchSpec:()=>({args:[],env:{}})},
    'node:timers/promises':{setTimeout:async ()=>{
      poll++
      if(poll===5)input='проверь код и не публикуй'
    }},
    './terminals':{
      findChatCli(){},killTerminal(){},
      spawnTerminal(provider,_file,_args,_cwd,env){
        editorDir=env.PATH.split(process.platform==='win32'?';':':')[0]
        return provider
      },
      writeTerminal(_id,key){
        if(key.startsWith('stubvoice'))marker=key.trim()
        if(key==='\x07'){
          assert.ok(poll>=11)
          writeFileSync(join(editorDir,'draft'),marker+' '+input)
        }
      }
    }
  })
  try {
    for (const provider of ['claude','antigravity']) {
      marker=footer=input=''
      const id=await native.nativeDictation({provider},workspace,'ru')
      if(provider==='claude')assert.equal(JSON.parse(await readFile(join(workspace,'stub-voice-settings.json'),'utf8')).language,'ru')
      const status=()=>native.nativeStatus(id,workspace,()=>false)
      await status()
      await status()
      footer=provider==='claude'?'listening':'Recording 0:01'
      input='проверь код'
      assert.equal((await status()).recording,true)
      footer=''
      assert.equal((await status()).ended,false)
      poll=0
      assert.equal(await native.readNativeDraft(id),'проверь код и не публикуй')
    }
  } finally {
    native.closeNativeSessions()
    await rm(workspace,{recursive:true,force:true})
  }
}
const agyUsage=JSON.stringify({status:'SUCCESS', usage:{total_tokens:0}, command:{name:'usage', data:{groups:[
  {name:'Gemini Models',buckets:[
    {remaining_fraction:0.68,window:'weekly',reset_time:'2026-03-16T04:05:06Z'},
    {remaining_fraction:1,window:'5h'},
    {remaining_fraction:2,window:'1h'},
    {remaining_fraction:null,window:'1h'}
  ]},
  {name:'Claude and GPT models',buckets:[{remaining_fraction:0,window:'5h',reset_time:'invalid'}]}
]}}})
let agyCalls=0
const {selectQuota,profileQuota,rememberQuota}=await load('main/chat-usage',{'./chat-runner':{
  withCodexAppServer(){},
  async signedIn(profile,_cwd,_locate,record) {
    agyCalls++
    if(profile.id==='fail') throw Error('CLI unavailable')
    record(agyUsage)
    return true
  }
}})
const rates = {rateLimitsByLimitId:{codex:{primary:{usedPercent:42}},alpha:{primary:{usedPercent:0},secondary:{usedPercent:95,resetsAt:500}}}}
assert.equal(selectQuota(rates,'alpha').windows[1].resetsAt,500000)
assert.equal(selectQuota(rates,'alpha').model,'alpha')
assert.equal(selectQuota(rates,'alpha').windows[0].used,0)
assert.equal(selectQuota(rates,'beta').model,undefined)
assert.equal(selectQuota(rates,'beta').windows[0].used,42)
assert.equal(selectQuota({},'alpha'),null)
const agyProfile={...account,provider:'antigravity'}
const [geminiQuota,claudeQuota]=await Promise.all(['gemini-4-neon','claude-opus-5-5'].map(model=>profileQuota(agyProfile,model)))
assert.equal(agyCalls,1)
assert.equal(geminiQuota.group,'Gemini Models')
assert.equal(geminiQuota.windows.length,2)
assert.equal(geminiQuota.windows[0].used,32)
assert.equal(geminiQuota.windows[0].minutes,7*24*60)
assert.equal(geminiQuota.windows[0].resetsAt,Date.parse('2026-03-16T04:05:06Z'))
assert.equal(geminiQuota.windows[1].used,0)
assert.equal(geminiQuota.windows[1].minutes,300)
assert.equal(claudeQuota.group,'Claude and GPT models')
assert.equal(claudeQuota.windows[0].used,100)
assert.equal(claudeQuota.windows[0].resetsAt,undefined)
assert.equal((await profileQuota(agyProfile,'gpt-6')).group,claudeQuota.group)
assert.equal((await profileQuota(agyProfile,'')).groups.length,2)
assert.equal((await profileQuota(agyProfile,'unknown')).windows.length,0)
assert.equal(await profileQuota({...agyProfile,host:'remote'},''),null)
assert.equal(await profileQuota({...agyProfile,container:'test'},''),null)
const newProfile={...agyProfile,id:'auth-warm'}
rememberQuota(newProfile,agyUsage)
assert.equal((await profileQuota(newProfile,'gemini-4-neon')).group,'Gemini Models')
const partial=JSON.parse(agyUsage)
partial.command.data.groups.pop()
rememberQuota(newProfile,JSON.stringify(partial))
assert.equal((await profileQuota(newProfile,'claude-opus-5-5')).windows.length,0)
assert.equal((await profileQuota(newProfile,'google/gemini4')).group,'Gemini Models')
for(const invalid of ['{"status":"FAILED"}','not JSON','{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[]}}}']) {
  rememberQuota(newProfile,invalid)
  assert.equal(await profileQuota(newProfile,'gemini-4-neon'),null)
}
assert.equal(agyCalls,1)
assert.equal(await profileQuota({...agyProfile,id:'fail'},'gemini-4-neon'),null)
assert.equal(agyCalls,2)
for(const endpoint of [{host:'remote'},{container:'test'}]) {
  const peer={...agyProfile,...endpoint,remoteFolder:'/project'}
  const before=agyCalls
  assert.equal(await profileQuota(peer,'gemini-4-neon'),null)
  assert.equal(agyCalls,before,'rendering the ring must not launch a remote command')
  const opened=await Promise.all(Array.from({length:50},()=>profileQuota(peer,'gemini-4-neon','',undefined,true)))
  assert.ok(opened.every(q=>q.group==='Gemini Models'))
  assert.equal((await profileQuota(peer,'claude-opus-5-5')).group,'Claude and GPT models')
  assert.equal(agyCalls,before+1,'the remote quota query must be shared between views')
  assert.equal(await profileQuota({...peer,id:'fail'},'gemini-4-neon','',undefined,true),null)
  assert.equal(await profileQuota({...peer,id:'fail'},'gemini-4-neon','',undefined,true),null)
  assert.equal(agyCalls,before+2,'a broken remote must not be retried on each open')
}
console.log('PASS profile and model quotas, Antigravity pools, reset times and CLI login cache')
console.log('PASS restored ChatGPT profile, board and Chat shortcuts, visible error and zero local ASR calls')

let uploads=0
Object.assign(context,{AbortSignal,FormData,Blob,fetch:async (_url,opts)=>{
  assert.equal(opts.redirect,'error')
  if (++uploads<3) throw TypeError('fetch failed')
  return Response.json({text:'retried'})
}})
const tasks=await load('main/task-commands',{'./terminals':{findCli(){}}})
const {requestTranscript}=tasks
assert.equal(await requestTranscript('https://example.invalid/',new FormData(),'test'),'retried')
assert.equal(uploads,3)
context.fetch=async ()=>{uploads++;return new Response('',{status:403})}
await assert.rejects(requestTranscript('https://example.invalid/',new FormData(),'test'),/HTTP 403/)
assert.equal(uploads,4)
console.log('PASS transient upload retries, no retry on HTTP 403, quota scope and phrase recovery')

const agent = shared.defaultAccounts().find(a=>a.provider==='antigravity')
api.chat.signedIn = async ()=>{ throw Error('Error invoking remote method: STUB_ELIGIBILITY_DISCONNECTED') }
assert(!await prepareAccount(agent))
assert(profileDisconnected(agent) && !recentlyConfirmed(agent))
api.chat.signedIn = async ()=>true
assert(await prepareAccount(agent,true))
assert(recentlyConfirmed(agent) && !profileDisconnected(agent))
modelRequests.shift().resolve([])
api.chat.signedIn = async ()=>false
assert(!await prepareAccount(agent,true))
assert(!recentlyConfirmed(agent) && !profileDisconnected(agent))
api.chat.signedIn = async ()=>{ throw Error('Error invoking remote method: STUB_PROFILE_UNAVAILABLE') }
assert(!await prepareAccount(account,true))
assert(profileDisconnected(account) && !recentlyConfirmed(account))
api.chat.signedIn = async ()=>true
assert(!await prepareAccount(account)) // cache keeps the unconfirmed profile blocked
assert(await prepareAccount(account,true))
assert(recentlyConfirmed(account) && !profileDisconnected(account))
modelRequests.shift()?.resolve([])
console.log('PASS profile eligibility disconnect, manual recheck and actual signed-out state')

for (const provider of ['codex','claude','droid']) {
  const bin = process.env['STUB_'+provider.toUpperCase()+'_BIN']
  if (!bin) continue
  const { modelCatalog } = await load('main/chat-runner', {
    '../shared/chat': shared, './chat-stream': await import('../src/main/chat-stream.ts'),
    '../shared/chat-errors': await import('../src/shared/chat-errors.ts')
  })
  const models = await modelCatalog({...account,provider},process.cwd(),()=>bin)
  if (provider==='codex') assert(models.find(row=>row.id==='gpt-6.3-astra')?.levels.includes('persistent'))
  if (provider==='droid') assert(models.every(row=>!row.fast || models.some(v=>v.id===row.id+'-fast')))
  assert(models.length>0)
  console.log('PASS installed',provider,'modelCatalog',models.length,'models,',models.filter(row=>row.fast).length,'fast')
}

const authChecks=[]
const {transcribeCodex}=await load('main/chat-speech',{
  './chat-runner':{withCodexAppServer:async (profile,_cwd,_locate,fn)=>{
    assert.equal(profile.id,account.id)
    return fn((method,params)=>{
      assert.equal(method,'getAuthStatus')
      authChecks.push(params.refreshToken)
      return {authMethod:'chatgpt',authToken:params.refreshToken?'fresh':'stale'}
    })
  }},
  './terminals':{findChatCli(){}},'./task-commands':tasks
})
context.fetch=async (url,opts)=>{
  assert.equal(url,'https://chatgpt.com/backend-api/transcribe')
  assert.equal(opts.body.get('file').type,'audio/wav')
  assert.equal(opts.headers['Accept-Language'],'ru')
  return opts.headers.Authorization==='Bearer fresh'?Response.json({text:'voice'}):new Response('',{status:401})
}
assert.equal(await transcribeCodex(account,new Float32Array([0.4]),'.','ru'),'voice')
assert.deepEqual(authChecks,[false,true])
context.fetch=async (url,{body})=>{
  assert.equal(url,'https://api.openai.com/v1/audio/transcriptions')
  assert.equal(body.has('language'),false)
  assert.deepEqual(body.getAll('languages[]'),['ru'])
  assert.ok(body.getAll('keywords[]').includes('STUB'))
  return Response.json({text:'ok'})
}
const originalProcess=context.process
context.process={env:{OPENAI_API_KEY:'fake'}}
try { assert.equal(await tasks.transcribeTask(Float32Array.of(0.3),'ru'),'ok') }
finally { context.process=originalProcess }
console.log('PASS ChatGPT audio endpoint and Codex login refresh')

let view,handler,available=true
const isolated=Object.assign(new EventEmitter(),{
  setPermissionCheckHandler(){},setPermissionRequestHandler(){},setDevicePermissionHandler(){},
  protocol:{handle(_scheme,fn){handler=fn},unhandle(){handler=undefined}},
  webRequest:{onBeforeRequest(){}}
})
class View {
  constructor({webPreferences:p}){
    assert(p.contextIsolation && p.sandbox && p.webSecurity && !p.nodeIntegration && !p.preload)
    this.webContents=Object.assign(new EventEmitter(),{setWindowOpenHandler(){},isDestroyed:()=>false,close(){},loadURL:async url=>this.url=url})
  }
  setBounds(b){this.bounds=b}
  setVisible(v){this.visible=v}
}
const win=Object.assign(new EventEmitter(),{
  webContents:Object.assign(new EventEmitter(),{getZoomFactor:()=>1}),
  contentView:{addChildView(v){view=v},removeChildView(){view=undefined}},
  getContentSize:()=>[1120,760],isDestroyed:()=>false
})
context.Response=Response
const {sideView}=await load('main/chat-side',{
  electron:{session:{fromPartition:()=>isolated},WebContentsView:View},
  './chat-files':{previewPath:async()=>{if(!available) throw Error('gone');return 'index.html'}},'../shared/chat-files':await import('../src/shared/chat-files.ts'),
  'node:fs/promises':{stat:async()=>({size:23}),readFile:async()=>Buffer.from('<script>void 0</script>')}
})
const side=req=>sideView(win,req,()=>({file:{name:'index.html'}}),()=>{})
await assert.rejects(side({action:'web',url:'file:///test'}),/Invalid preview/)
await side({action:'web',url:'https://example.invalid/'})
await side({action:'layout',x:600,y:100,width:520,height:660})
assert(view.visible)
await side({action:'layout',x:10,y:15,width:520,height:660})
assert(!view.visible)
await side({action:'file',turn:'test',id:'file'})
assert.match((await handler({url:view.url,method:'GET'})).headers.get('Content-Type'),/^text\/plain/)
assert.equal((await handler({url:view.url+'/x',method:'GET'})).status,403)
available=false
assert.equal((await handler({url:view.url,method:'GET'})).status,404)
win.webContents.emit('did-start-loading')
assert(!view && !handler)
console.log('PASS isolated side panel, bounds, inert preview and reload cleanup')
