// Run with node --experimental-vm-modules. Uses no Electron window or online speech service.
import assert from 'node:assert/strict'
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
const context = vm.createContext({ window, localStorage, CustomEvent, Float32Array, Error, Buffer, process, setTimeout, clearTimeout })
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
    accounts: async () => [account],
    catalog: id => new Promise(resolve => modelRequests.push({ id, resolve })),
    transcribe: async (id, audio) => {
      speechCalls.push(id)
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
  assert(args('droid','gpt-test',false).args.includes('gpt-test'))
  assert(args('droid','gpt-test',true,true).args.includes('gpt-test'))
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
const { useDictation } = await load('renderer/src/store/useDictation', {
  react, '../api': { api }, '../audio/phrase-transcription': { PhraseTranscription },
  '../audio/recorder': {
    startRecorder: async ({ onBatch }) => {
      onBatch(Float32Array.of(0.3, 0.5))
      return { stop: async () => {} }
    }
  },
  '../components/ImageStrip': { uploadImages() {} }, '../lib/format': { deriveTitle: text => text },
  '../lib/replacements': { applyReplacements: text => text }, '../lib/layers': { useEscLayer() {} },
  '../lib/i18n': { tr: text => text }
})
const toasts = []
const opts = { settings: { taskProcessor: 'off' }, asr: { state: 'no-model' }, toast: t => toasts.push(t) }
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
assert.equal(render().phase, 'idle')
assert.equal(toasts.at(-1).text, 'ChatGPT profile is signed out')
assert.deepEqual(speechCalls, [account.id, account.id, account.id])
assert.deepEqual(localCalls, [])
console.log('PASS restored ChatGPT profile, board and Chat shortcuts, visible error and zero local ASR calls')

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
