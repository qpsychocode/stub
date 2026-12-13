// Run after npm run build. All tickets, profiles and subprocess fixtures belong to this temporary instance.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { createServer as httpServer } from 'node:http'
import { unlinkSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import electron from 'electron'

const profile = mkdtempSync(join(tmpdir(), 'stub-chat-test-'))
const audio = join(profile, 'dictation-fixture.wav')
const wav = Buffer.alloc(44 + 16000 * 2)
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40)
for (let i = 0; i < 16000; i++) wav.writeInt16LE(Math.round(4000 * Math.sin(i / 12)), 44 + 2 * i)
writeFileSync(audio, wav)
const adapter = join(profile, process.platform === 'win32' ? 'adapter.cmd' : 'adapter')
const fixture = join(profile, 'fixture.cjs')
writeFileSync(fixture, String.raw`
  if (process.argv[2] === '--auth-status') {
    console.log(JSON.stringify({ loggedIn: true }))
    process.exit(0)
  }
  let input = ''
  process.stdin.setEncoding('utf8').on('data', chunk => input += chunk).on('end', async () => {
    const t = JSON.parse(input.slice(input.indexOf('\n') + 1))
    if (typeof t.transcript === 'string') {
      const corpus = t.previousMemory + ' ' + t.transcript
      return console.log(['early-choice-742','late-check-931'].filter(f=>corpus.includes(f)).join(' ') || 'No new decisions.')
    }
    if (t.user === 'hello') {
      const assert = require('node:assert/strict')
      assert(Array.isArray(t.attachments), 'Pasted file must reach the agent')
      assert.equal(t.attachments.length,1)
      const [input] = t.attachments
      assert.equal(input.name,'paste.txt')
      assert.equal(input.origin,'user')
      assert.equal(require('node:fs').readFileSync(input.path,'utf8'),'Проверка буфера')
    }
    if (t.user === 'tickets-api' || t.user === 'tickets-scope') {
      const assert = require('node:assert/strict')
      const url = process.env.STUB_API_URL
      assert(url.startsWith('http://127.0.0.1:'))
      const headers = {authorization:'Bearer '+process.env.STUB_API_TOKEN,'content-type':'application/json'}
      const api = async (path,method='GET',body,status=200)=>{
        const result = await fetch(url+path,{method,headers,body:JSON.stringify(body)})
        assert.equal(result.status,status,method+' '+path+' returned '+result.status)
        return result.json()
      }
      const root = await api('')
      assert.equal(root.project.id,t.host.project)
      assert(root.computer.actions.includes('read') && t.host.computer.includes('STUB_API_URL'))
      await api('/computer','POST',{action:'open',url:'file:///private'},400)
      assert(root.routes['PATCH /tickets/:key'] && t.host.tickets.usage.includes('STUB_API_URL'))
      if (t.user === 'tickets-scope') {
        await api('/tickets/a','PATCH',{title:'Wrong project'},404)
        assert(!(await api('/tickets')).tickets.some(item=>item.projectId==='test' || item.id==='a'))
        return console.log('isolated')
      }
      assert.equal((await fetch(url)).status,401)
      assert.equal((await fetch(url,{headers:{...headers,origin:'https://example.com'}})).status,403)
      await api('/tickets','POST',{title:'bad',projectId:'spare'},400)
      await api('/tickets','POST',{title:'bad',status:'invalid'},400)
      const created = await api('/tickets','POST',{title:'Board API card',body:'Привет',status:'doing'},201)
      assert.equal(created.status,'doing')
      assert.equal((await api('/tickets/'+created.key)).body,'Привет')
      const moved = await api('/tickets/'+created.id,'PATCH',{status:'todo',position:0,ifUpdatedAt:created.updatedAt})
      await api('/tickets/'+created.key,'PATCH',{status:'done',ifUpdatedAt:created.updatedAt},409)
      assert.equal((await api('/tickets?status=todo')).tickets[0].id,moved.id)
      assert(!('sentTo' in moved))
      return console.log(created.key)
    }
    if (t.user === 'ticket-batch' || t.user === 'ticket-rollback') {
      const actions = t.user === 'ticket-batch' ? [{title:'Batch card'},{key:t.history[0].assistant,status:'done'}] :
        [{title:'Must roll back'},{key:'missing',status:'todo'}]
      return console.log('STUB_TICKETS '+JSON.stringify({token:t.host.tickets.token,actions}))
    }
    if (t.user === 'context-seed') return console.log('early-choice-742 ' + ' test'.repeat(250010) + ' late-check-931')
    if (t.user === 'recall-memory') return console.log(JSON.stringify({memory:t.memory || '',rows:t.history.length,model:process.env.STUB_MODEL}))
    if (t.user?.startsWith('media-test ')) {
      const url = t.user.slice(11)
      console.log(['![Photo](<my photo.png>)','[Movie](clip.webm)','[Audio](tone.wav)','[Notes](notes.txt)','[Private](.env)','[Missing](../private.txt)',url,'![Remote]('+url+'external.png)',
        'STUB_BROWSER '+JSON.stringify({token:t.host.browser.token,url})].join('\n'))
      return
    }
    if (t.user === 'defer worker') {
      process.stdout.write('Planning\n')
      const deadline = Date.now()+30000
      while (!require('node:fs').existsSync(require('node:path').join(__dirname,'worker-chosen'))) {
        if (Date.now()>deadline) process.exit(2)
        await require('node:timers/promises').setTimeout(50)
      }
      for (const task of ['First part','Second part']) console.log('STUB_FORK '+JSON.stringify({token:t.host.createSubsession.token,task}))
      return
    }
    if (t.user === 'answer directly') return console.log('Default '+(t.host.createSubsession?.worker?.model||'none'))
    if (t.completedReports) {
      const reports = t.history.filter(row => t.completedReports.includes(row.id))
      console.log(JSON.stringify({tasks:reports.map(r=>r.task),results:reports.map(r=>r.result), hasUser:Object.hasOwn(t,'user')}))
    } else if (t.user === 'delegate') {
      console.log('Created\nSTUB_FORK ' + JSON.stringify({ token: t.host.createSubsession.token, task: 'child work' }))
    } else if (t.user === 'child work' || t.user === 'hold parent') {
      const gate = require('node:path').join(__dirname,t.user === 'hold parent' ? 'finish-parent' : 'finish-child')
      const deadline = Date.now() + 30000
      while (!require('node:fs').existsSync(gate)) {
        if (Date.now() > deadline) process.exit(2)
        await require('node:timers/promises').setTimeout(50)
      }
      console.log(JSON.stringify({parent:t.host.parent,session:process.env.STUB_SESSION_ID,app:process.env.STUB_HOST,history:t.host.inherited,recursive:!!t.host.createSubsession}))
    } else if (t.user === 'reports') {
      console.log(JSON.stringify(t.history.filter(row => row.type === 'subsession-result')))
    } else if (t.user === 'wait') {
      process.stdout.write('partial')
      setTimeout(() => process.exit(0),30000)
    } else console.log([process.env.STUB_MODEL,t.user,t.history.map(h=>h.assistant).join('|')].join('/'))
  })
`)
writeFileSync(adapter, process.platform === 'win32' ? '@echo off\r\n"' + process.execPath + '" "' + fixture + '" %*\r\n' : '#!/bin/sh\nexec "' + process.execPath + '" "' + fixture + '" "$@"\n', {mode:0o700})
const probe = join(profile, 'profile.cjs')
const profileCli = join(profile, process.platform === 'win32' ? 'profile.cmd' : 'profile-cli')
writeFileSync(probe, `
  // Managed profiles emulate older CLI builds with the raw catalog only.
  if (process.argv[2] === 'app-server' && process.env.CODEX_HOME?.includes('chat-profiles')) process.exit(1)
  if (process.argv[2] === 'app-server') {
    const fs = require('node:fs'), path = require('node:path')
    if (process.env.CODEX_HOME && path.dirname(process.env.CODEX_HOME) === path.join(__dirname,'chat-profiles')) process.exit(1)
    console.log('CLI startup diagnostic')
    let model
    const reply = (id,result) => console.log(JSON.stringify({id,result}))
    require('node:readline').createInterface({input:process.stdin}).on('line',line => {
      const {id,method,params} = JSON.parse(line)
      if (method === 'initialize') reply(id,{})
      if (method === 'thread/start') {
        model = params.model
        return reply(id,{thread:{id:'memory-thread'}})
      }
      if (method === 'turn/start') {
        const input = params.input[0].text
        const turn = JSON.parse(input.slice(input.indexOf('\\n') + 1))
        if (turn.user !== 'recall-memory' || params.threadId !== 'memory-thread') process.exit(2)
        const delta = JSON.stringify({memory:turn.memory || '',rows:turn.history.length,model})
        const threadId = params.threadId, turnId = 'memory-turn'
        reply(id,{turn:{id:turnId}})
        console.log(JSON.stringify({method:'item/agentMessage/delta',params:{threadId,turnId,itemId:'answer',delta}}))
        return console.log(JSON.stringify({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}}))
      }
      if (method === 'getAuthStatus') {
        if (!params.includeToken) process.exit(2)
        fs.appendFileSync(path.join(__dirname,'voice-auth-calls'),'profile checked\\n')
        reply(id,{authMethod:null,authToken:null})
      }
      if (method === 'model/list') {
        if (params.includeHidden !== false) process.exit(2)
        if (!params.cursor) return reply(id,{data:[{id:'base',displayName:'Base Model'},{id:'hidden',hidden:true}],nextCursor:'second'})
        const data = fs.existsSync(path.join(__dirname,'astra-published')) ? [{
          id:'catalog-alias',model:'gpt-6.3-astra',displayName:'GPT-6.3-Astra',
          supportedReasoningEfforts:[{reasoningEffort:'persistent'},{reasoningEffort:'high'},{reasoningEffort:'low'}],defaultReasoningEffort:'low'
        }] : []
        reply(id,{data,nextCursor:null})
      }
    })
    return
  }
  if (process.env.EDITOR?.startsWith('stub-voice-')) {
    const fs = require('node:fs')
    const isClaude = process.argv[2] === '--settings'
    if (isClaude) {
      const {voice} = JSON.parse(fs.readFileSync(process.argv[3],'utf8'))
      if (!voice.enabled || voice.mode !== 'hold' || voice.autoSubmit !== false) process.exit(2)
    }
    process.stdin.setRawMode(true)
    let marker = '', active = false, release
    const render = () => process.stdout.write('\\x1b[2J\\x1b[H' + [
      isClaude ? 'Claude Code' : 'Antigravity CLI','─'.repeat(65),
      '> ' + marker + (active ? ' native partial' : ''),'─'.repeat(65),
      active ? (isClaude ? 'listening…' : '● Recording 0:02   enter or f5 to insert') : 'ready'
    ].join('\\r\\n'))
    render()
    process.stdin.on('data', chunk => {
      const key = chunk.toString()
      if (key.includes('\\r')) process.exit(3)
      if (key.includes('stubvoice')) marker = key.trim()
      else if (isClaude && key.trim() === '' && marker) {
        active = true
        clearTimeout(release)
        release = setTimeout(()=>{ active = false; render() },150)
      } else if (!isClaude && key.includes('\\x1b[15~') && marker) active = !active
      else if (chunk.includes(7) && !active && marker) {
        fs.writeFileSync('prompt.txt',marker+' native draft fixture')
        require('node:child_process').execFileSync(process.env.EDITOR,['prompt.txt'],{shell:process.platform === 'win32'})
      }
      render()
    })
    return
  }
  if (process.argv[2] === 'usage') {
    if (process.argv[3] !== '--json') process.exit(2)
    console.log(JSON.stringify({status:'SUCCESS',command:{name:'usage',data:{groups:[
      {name:'Gemini Models',buckets:[{window:'5h',remaining_fraction:0.68}]}
    ]}}}))
    process.exit(0)
  }
  if (process.argv[2] === 'auth') { console.log('{"loggedIn":true}'); process.exit(0) }
  if (process.argv[2] === 'models') { console.log(['example-high\\tExample (High)','example-x-high\\tExample (X-High)','example-medium\\tExample (Medium)','example-low\\tExample (Low)','orchestrator\\tOrchestrator'].join('\\n')); process.exit(0) }
  if (process.argv[2] === 'login') { console.log('Logged in'); process.exit(0) }
  if (process.argv[2] === 'debug') { console.log(JSON.stringify({models:[{slug:'test-model',display_name:'Test Model',supported_reasoning_levels:[{effort:'high'},{effort:'xhigh'},{effort:'low'}],default_reasoning_level:'low'}, {slug:'google/gemini-4-neon'}, {slug:'openai/gpt-5.5'}, {slug:'deepseek/deepseek-r1'}, {slug:'sonnet'}]})); process.exit(0) }
  let input = ''
  process.stdin.setEncoding('utf8').on('data', chunk => input += chunk).on('end', () => {
    if (!input) return console.log('{"models":[]}')
    const stream = process.argv.includes('--input-format')
    const prompt = stream ? JSON.parse(input).message.content : input
    const turn = JSON.parse(prompt.slice(prompt.indexOf('\\n') + 1))
    if (stream) {
      const fork = turn.host.createSubsession
      const response = turn.completedReports ? 'Continued ' + turn.history.find(r=>r.type==='subsession-result').result :
        fork?.worker?.provider === 'codex' && fork.worker.model === 'test-model'
          ? 'Planned\\nSTUB_FORK '+JSON.stringify({token:fork.token,task:'write module'})
          : 'No worker'
      return console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response}}))
    }
    if (turn.user === 'write module' && (turn.host.inherited || !turn.host.createSubsession || !turn.host.parent)) process.exit(9)
    if (turn.user === 'recall-memory') return console.log(JSON.stringify({memory:turn.memory || '',rows:turn.history.length,model:process.argv[process.argv.indexOf('--model')+1]}))
    const name = require('node:fs').readFileSync(require('node:path').join(process.env.CODEX_HOME, 'test-account'), 'utf8')
    console.log(JSON.stringify({name, previous: turn.history.at(-1)?.user, args: process.argv.slice(2)}))
  })
`)
writeFileSync(profileCli, process.platform === 'win32' ? '@echo off\r\n"' + process.execPath + '" "' + probe + '" %*\r\n' : '#!/bin/sh\nexec "' + process.execPath + '" "' + probe + '" "$@"\n', {mode:0o700})
const base = {projectId:'test',status:'todo',source:'manual',order:0,createdAt:Date.now(),updatedAt:Date.now(),sentTo:[],body:'Use no tools. Only answer the current message.'}
writeFileSync(join(profile,'stub-data.json'), JSON.stringify({settings:{modelDir:process.env.STUB_TEST_ASR_MODEL || ''},projects:[{id:'test',name:'Harness'},{id:'spare',name:'Spare'}],tickets:[
  {...base,id:'a',key:'T-001',title:'Проверка передачи контекста'}, {...base,id:'b',key:'T-002',title:'Независимый тикет',order:1}
]}))
// Seed the 0.1.8 partition layout before running the production migration.
const legacy = new DatabaseSync(join(profile,'stub.db'))
legacy.exec('CREATE TABLE chat_turns(id TEXT PRIMARY KEY, ticket TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL)')
legacy.prepare('INSERT INTO chat_turns VALUES (?,?,?,?)').run('legacy','a','done',JSON.stringify({
  id:'legacy',ticketId:'a',accountId:'two',accountName:'Fixture',provider:'custom',host:'',model:'',
  ticketContext:'T-001',message:'old question',reply:'old answer',created:1,status:'done',error:''
}))
legacy.close()
const env = {...process.env}
const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH'
if (process.env.STUB_TEST_SCAN) {
  env.CLAUDE_CONFIG_DIR = join(profile, 'second claude')
  mkdirSync(env.CLAUDE_CONFIG_DIR)
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), '{}')
  writeFileSync(join(profile,process.platform === 'win32' ? 'claude.cmd' : 'claude'),process.platform === 'win32' ? '@exit /b 99' : '#!/bin/sh\nexit 99\n',{mode:0o700})
  env[pathKey] = profile + delimiter + env[pathKey]
}
if (process.env.STUB_TEST_ISOLATED_CLI && process.platform === 'win32') {
  env.USERPROFILE = env.APPDATA = env.LOCALAPPDATA = profile
  env[pathKey] = [profile, join(env.SystemRoot,'System32'), join(env.SystemRoot,'System32','WindowsPowerShell','v1.0')].join(delimiter)
  mkdirSync(join(profile,'droid.exe'))
}
if (process.env.STUB_TEST_DISCOVERY_FIXTURE) {
  const name = process.platform === 'win32' ? 'gemini.cmd' : 'gemini'
  writeFileSync(join(profile,name),process.platform === 'win32' ? '@exit /b 99' : '#!/bin/sh\nexit 99\n',{mode:0o700})
  env[pathKey] = profile + delimiter + env[pathKey]
}
delete env.ELECTRON_RUN_AS_NODE
let app, ws, seq = 0
async function start() {
  const socket = createServer().listen(0,'127.0.0.1')
  await once(socket,'listening')
  const port = socket.address().port
  await new Promise(r=>socket.close(r))
  const binary = process.env.STUB_TEST_BINARY || electron
  // Keep the real permission handler active. Only the input devices are simulated.
  app = spawn(binary, [...(process.env.STUB_TEST_BINARY ? [] : ['.']), '--use-fake-device-for-media-stream',
    // Offscreen Windows runners may otherwise suspend requestAnimationFrame during transitions.
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
    '--use-file-for-fake-audio-capture='+(process.env.STUB_TEST_VOICE_WAV || audio),
    '--user-data-dir='+profile, '--remote-debugging-port='+port], {env,windowsHide:!process.env.STUB_TEST_BINARY,stdio:['ignore','ignore','pipe']})
  let diagnostics = ''
  app.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-4096) })
  for (let i=0;i<150;i++) {
    if (app.exitCode !== null) throw Error('STUB exited before opening the test window\n' + diagnostics.trim())
    const pages = await fetch('http://127.0.0.1:'+port+'/json').then(r=>r.json()).catch(()=>[])
    const page = pages.find(p=>p.url.endsWith('index.html'))
    if (page) {
      ws = new WebSocket(page.webSocketDebuggerUrl)
      await once(ws,'open')
      await until('!!window.api?.chat')
      return
    }
    await wait(200)
  }
  throw Error('Test window did not appear')
}
async function rpc(method,params) {
  const id = ++seq
  return new Promise((resolve,reject)=>{
    const onMessage = event=>{
      const msg = JSON.parse(event.data)
      if (msg.id !== id) return
      ws.removeEventListener('message',onMessage)
      if (msg.error) reject(Error(msg.error.message))
      else resolve(msg.result)
    }
    ws.addEventListener('message',onMessage)
    ws.send(JSON.stringify({id,method,params}))
  })
}
async function js(expression) {
  const result = await rpc('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
  return result.result.value
}
async function until(expression,timeout=15000) {
  const limit = Date.now()+timeout
  do { const value = await js('(async()=>('+expression+'))()'); if (value) return value; await wait(100) } while (Date.now()<limit)
  throw Error('Timed out waiting for '+expression)
}
async function closeWindow() {
  const closed = once(ws,'close')
  await js("setTimeout(()=>window.api.app.close(),10)")
  await closed
  if (process.platform !== 'darwin' && app.exitCode === null && app.signalCode === null) await once(app,'exit')
  await close()
}
async function close() {
  if (app && app.exitCode === null && app.signalCode === null) {
    const exited = once(app,'exit')
    app.kill()
    await exited
  }
  app?.stderr?.destroy()
  ws?.close()
}
const call = (name,...args)=>js('window.api.chat.'+name+'('+args.map(arg=>JSON.stringify(arg)).join(',')+')')
let chatId
const request = (id,accountId,message,model='')=>({id,threadId:chatId,ticketId:'',accountId,model,message})
const finished = (id,timeout)=>until("(await window.api.chat.history("+JSON.stringify(chatId)+")).find(t=>t.id==="+JSON.stringify(id)+" && t.status!=='running')",timeout)
try {
  await start()
  assert(existsSync(join(profile,'stub.db')))
  await until("!!document.querySelector('.tb-btn[aria-expanded]')")
  if (process.env.STUB_TEST_SYNC_UI) {
    const created=await call('sync','create','',false,false)
    assert.equal(created.deviceList.length,1)
    assert.equal(created.deviceList[0].via,'self')
    await js("localStorage.setItem('stub-settings-tab','sync'); document.querySelector('.tb-btn[aria-expanded]').click()")
    await until("document.querySelector('.sync-devices li span')?.textContent")
    assert.equal(await js("document.querySelector('.sync-devices li span').textContent"),created.deviceList[0].name)
    await js("document.querySelector('.sync-leave').click()")
    await until("!document.querySelector('.sync-leave')")
    await js("document.querySelector('.sync-panel .is-ghost').click()")
    await until("!!document.querySelector('.sync-leave')")
    assert.equal((await call('sync','status')).id,created.id)
    const projects=await js("window.api.store.load().then(data=>data.projects.length)")
    await js("document.querySelector('.sync-leave').click()")
    await until("!document.querySelector('.sync-leave')")
    await js("document.querySelector('.sync-panel .is-primary').click()")
    await until("!document.querySelector('.sync-devices')")
    assert.deepEqual(await call('sync','status'),{})
    assert.equal(await js("window.api.store.load().then(data=>data.projects.length)"),projects)
    await js("document.querySelector('.tb-btn[aria-expanded]').click()")
    await until("!document.querySelector('.sync-panel')")
    console.log('PASS account device name, cancel unlink, disconnect from sync and retain projects')
  }
  await js("localStorage.setItem('stub-settings-tab','voice'); document.querySelector('.tb-btn[aria-expanded]').click()")
  await until("document.querySelectorAll('.voice-section').length === 2")
  assert.equal(await js("document.querySelectorAll('.voice-section[open]').length"),0)
  await js("document.querySelector('.voice-section:last-child summary').click()")
  const refineSwitch = "document.querySelector('.voice-section [role=switch]')"
  assert.equal(await js(refineSwitch+".getAttribute('aria-checked')"),'false')
  await js(refineSwitch+".click()")
  await until("(await window.api.store.load()).settings.refine === true")
  await until("!!document.querySelector('.voice-section:last-child .model-row')")
  await js("document.querySelector('.tb-btn[aria-expanded]').click()")
  await js("document.querySelector('.tb-btn[aria-expanded]').click()")
  await until("!!document.querySelector('.voice-section:last-child summary')")
  await js("document.querySelector('.voice-section:last-child summary').click()")
  assert.equal(await js(refineSwitch+".getAttribute('aria-checked')"),'true')
  await js(refineSwitch+".click()")
  await until("(await window.api.store.load()).settings.refine === false")
  await js("document.querySelector('.voice-section:last-child summary').click(); document.querySelector('.voice-section:first-child summary').click()")
  await until("!!document.querySelector('.model-row .icon-btn')")
  assert(await js("Array.from(document.querySelectorAll('.model-row .model-title')).every(el => el.textContent.trim() && el.getBoundingClientRect().width > 50 && el.closest('.model-pick').getBoundingClientRect().width > 80)"))
  await js("document.querySelector('.tb-btn[aria-expanded]').click()")
  if (process.env.STUB_TEST_BINARY) {
    // Detection only includes visible desktop apps. Wait for the packaged window to be shown.
    await rpc('Page.bringToFront')
    await until("document.visibilityState==='visible' && document.title.length>0")
    const detect = "window.api.harness.detect([{id:'self',processNames:['STUB']},{id:'missing',processNames:['stub-smoke-nonexistent-993405']}])"
    const flags = await until(`(flags=>flags.self && flags)(await ${detect})`, 10000)
    assert.deepEqual(flags,{self:true, missing:false})
  }
  const installed = await js('window.api.harness.installed()')
  const available = await js('window.api.terminals.available()')
  const providers = ['codex','claude','antigravity','opencode','droid'].filter(id => available[id])
  assert.deepEqual((await call('accounts')).map(a => a.id).sort(), [...providers].sort())
  if (process.env.STUB_TEST_ISOLATED_CLI && process.platform === 'win32') {
    assert.deepEqual(providers,[])
    assert.equal(available.droid,false)
    const manual = {id:'claude',name:'Claude explicit path',provider:'claude',host:'',profile:'',remoteFolder:'',executable:adapter}
    await call('saveAccount',manual)
    assert.deepEqual(await call('accounts'),[manual])
    await call('removeAccount','claude')
  }
  for (const id of (process.env.STUB_EXPECT_DESKTOP || '').split(',').filter(Boolean)) assert(installed.includes(id),id)
  for (const id of (process.env.STUB_EXPECT_CLI || '').split(',').filter(Boolean)) assert(available[id],id)
  if (process.env.STUB_TEST_DISCOVERY_FIXTURE) assert.equal(available.gemini,true)
  await until("document.querySelectorAll('.project-tab').length === 2")
  await js("(()=>{const tabs=document.querySelectorAll('.project-tab'), dataTransfer=new DataTransfer(); tabs[0].dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer})); tabs[1].dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer}))})()")
  await until("document.querySelector('.project-tab-name')?.textContent==='Spare'")
  await until("(await window.api.store.load()).projects[0]?.id==='spare'")
  const targetNames = await js('window.api.store.load().then(s=>s.settings.targets)')
  for (const id of installed) {
    const target = targetNames.find(t => t.id === id)
    const name = target?.name
    assert(name,id)
    await until("Array.from(document.querySelectorAll('.socket-name')).some(el=>el.textContent==="+JSON.stringify(name)+")")
    if (target.builtin) {
      const loaded = await js(`(async () => {
        const label = [...document.querySelectorAll('.socket-name')].find(el => el.textContent === ${JSON.stringify(name)})
        const logo = label.closest('.socket').querySelector('.socket-glyph .socket-logo')
        if (!logo || !logo.getBoundingClientRect().width) return false
        const image = new Image()
        image.src = logo.getAttribute('src') || getComputedStyle(logo).maskImage.slice(5, -2)
        await image.decode()
        return image.naturalWidth > 0
      })()`)
      assert(loaded, 'Missing desktop logo for ' + id)
    }
  }
  if (process.env.STUB_TEST_SCAN && installed.length) {
    const target = targetNames.find(t => installed.includes(t.id) && t.builtin)
    if (target) {
      const row = "Array.from(document.querySelectorAll('.socket-name')).find(el=>el.textContent==="+JSON.stringify(target.name)+")"
      await js(row+".closest('.socket').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))")
      await until("!!document.querySelector('.pop-form .is-danger')")
      await js("document.querySelector('.pop-form .is-danger').click()")
      await until("!("+row+")")
      await until("(await window.api.store.load()).settings.hiddenTargets?.includes("+JSON.stringify(target.id)+")")
      await js("document.querySelector('.rail-add').click()")
      const restore = "Array.from(document.querySelectorAll('.pop-form .chat-quiet')).find(el=>el.textContent==="+JSON.stringify(target.name)+")"
      await until("!!("+restore+")")
      await js(restore+".click()")
      await until("!!("+row+")")
      await until("!(await window.api.store.load()).settings.hiddenTargets?.includes("+JSON.stringify(target.id)+")")
      console.log('PASS remove and restore detected harness')
    }
  }
  console.log('PASS discovered desktops: '+installed.join(', ')+'; terminal agents: '+Object.keys(available).filter(k=>available[k]&&k!=='shell').join(', ')+'; chat agents: '+providers.join(', '))
  await call('saveAccount',{id:'remote-test',name:'SSH test',provider:'antigravity',host:'test-agent',remoteFolder:'/project',profile:'',executable:''})
  assert((await call('accounts')).some(a=>a.id==='remote-test'))
  await call('removeAccount','remote-test')
  await call('saveAccount',{id:'agy-test',name:'Catalog fixture',provider:'antigravity',host:'',remoteFolder:'',profile:'',executable:profileCli})
  const voice = {id:'voice-test',name:'Voice test',provider:'codex',host:'',remoteFolder:'',profile:'',executable:profileCli,muteUpdates:true}
  await call('saveAccount',voice)
  assert.deepEqual((await call('catalog',voice.id)).map(m => m.id),['base'])
  assert.deepEqual((await call('accounts')).find(a => a.id === voice.id),voice)
  await assert.rejects(call('nativeVoice',voice.id))
  await call('saveAccount',{...voice,id:'claude-test',provider:'claude'})
  if (process.env.STUB_VERIFY_CODEX_CATALOG) {
    const astra = (await call('catalog','codex')).find(m => m.id === 'gpt-6.3-astra')
    assert(astra?.levels.length, 'GPT-6.3 Astra was absent from the installed Codex CLI')
    console.log('PASS installed Codex modelCatalog', JSON.stringify(astra))
  }
  const agyModels = await call('catalog','agy-test')
  assert.deepEqual(agyModels.map(m => [m.label,m.levels]),[['Example',['low','medium','high','x-high']],['Orchestrator',[]]])
  const quota = await call('quota','agy-test','gemini-test')
  assert.equal(quota.group,'Gemini Models')
  assert.equal(quota.windows[0].used,32)
  assert.equal((await call('threads','test'))[0].id,'a')
  assert.equal((await call('history','a'))[0].reply,'old answer')
  await call('saveAccount',{id:'signed-out',name:'Signed out',provider:'codex',host:'',remoteFolder:'',profile:'',executable:join(profile,'missing')})
  assert.equal(await call('signedIn','signed-out'),false)
  for (const id of ['one','two']) await call('saveAccount',{id,name:id,provider:'custom',host:'',remoteFolder:'',profile:'',executable:adapter})
  for (const brand of ['DeepSeek','Hermes Agent']) await call('saveAccount',{id:brand.split(' ')[0],name:brand,provider:'custom',host:'',remoteFolder:'',profile:'',executable:adapter})
  if (process.env.STUB_TEST_COMPOSER_PICTURE) await call('saveAccount',{...voice,id:'demo',name:'Codex · Работа'})
  await js("window.dispatchEvent(new Event('stub-connections'))")
  await openChat()
  await until("!!document.querySelector('.chat-ticket')")
  assert.equal(await js("document.querySelector('#chat-tickets-list').offsetHeight"),0)
  await js("document.querySelector('.toggle-tickets[aria-controls]').click()")
  await until("document.querySelector('.conversation')?.dataset.empty==='true'")
  assert(await js(`(() => {
    const {bottom} = document.querySelector('.conversation').getBoundingClientRect()
    const {bottom:top} = document.querySelector('.conversation-head').getBoundingClientRect()
    const box = document.querySelector('.chat-composer').getBoundingClientRect()
    return Math.abs(box.top + box.bottom - top - bottom) < 3 && !document.querySelector('.chat-intro')
  })()`))
  await js("document.querySelector('.worker-choice').click()")
  await until("!!document.querySelector('.worker-edit')")
  await js("document.querySelector('.worker-edit').click()")
  const agyChoice = "document.querySelector('.model-columns nav button[aria-label*=Antigravity]')"
  await until("!!"+agyChoice)
  const primary = await js("document.querySelector('.agent-choice').dataset.account")
  await js(agyChoice+".click()")
  const example = "Array.from(document.querySelectorAll('.model-list button')).find(el=>el.textContent==='Example')"
  await until("!!"+example)
  assert.equal(await js("!!document.querySelector('.model-custom input')"),false)
  await js(example+".dispatchEvent(new PointerEvent('pointerover',{bubbles:true}))")
  await until("!!document.querySelector('.reasoning-levels button')")
  assert(await js("document.querySelector('.reasoning-levels').getBoundingClientRect().left >= "+example+".getBoundingClientRect().right-1"))
  await js("Array.from(document.querySelectorAll('.reasoning-levels button')).find(el=>el.textContent==='high').click()")
  await until("document.querySelector('.worker-choice')?.title.includes('example · high')")
  if (primary) assert.equal(await js("document.querySelector('.agent-choice').dataset.account"),primary)
  if (process.env.STUB_TEST_COMPOSER_PICTURE) {
    await js("document.querySelector('.agent-choice').click()")
    await js(agyChoice+".click()")
    await js("document.querySelector('.model-manual').click()")
    await js(`{const el=document.querySelector('.model-custom input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'gemini-4-neon'); el.dispatchEvent(new Event('input',{bubbles:true}))}`)
    await js("document.querySelector('.model-custom').requestSubmit()")
    await js("document.querySelector('.worker-choice').click()")
    await until("!!document.querySelector('.worker-edit')")
    await js("document.querySelector('.worker-edit').click()")
    const codexChoice = "document.querySelector('.model-columns nav button[aria-label*=Codex]')"
    await until("!!"+codexChoice)
    await js(codexChoice+".click()")
    await until("!!document.querySelector('.profile-choice option[value=demo]')")
    await js("{const s=document.querySelector('.profile-choice select');s.value='demo';s.dispatchEvent(new Event('change',{bubbles:true}))}")
    await js("document.querySelector('.model-manual').click()")
    await js("{const el=document.querySelector('.model-custom input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'gpt-6.3-astra'); el.dispatchEvent(new Event('input',{bubbles:true}))}")
    await js("document.querySelector('.model-custom').requestSubmit()")
    await until("document.querySelector('.worker-choice')?.title.includes('gpt-6.3-astra')")
    const fillDraft = value => js(`{const el=document.querySelector('.chat-composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(value)}); el.dispatchEvent(new Event('input',{bubbles:true})); el.focus()}`)
    await fillDraft('Составь план импорта задач. Поручи GPT написать парсер и тесты, а затем проверь результат.')
    await new Promise(resolve=>setTimeout(resolve,400))
    writeFileSync(process.env.STUB_TEST_COMPOSER_PICTURE,Buffer.from((await rpc('Page.captureScreenshot',{format:'png'})).data,'base64'))
    await fillDraft('')
    await call('removeAccount','demo')
  }
  await js("document.querySelector('.worker-choice').click()")
  await until("!!document.querySelector('.worker-selection button:last-child')")
  await js("document.querySelector('.worker-selection button:last-child').click()")
  await until("!document.querySelector('.worker-selection')")
  {
    const input="document.querySelector('.chat-composer textarea')"
    const fill=async v=>js(`{const el=${input}; el.focus(); el.dispatchEvent(new InputEvent('beforeinput',{bubbles:true,inputType:'insertFromPaste'})); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(v)}); el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste'}))}`)
    const shortcut=async(code,opts)=>js(`${input}.dispatchEvent(new KeyboardEvent('keydown',{code:'Key${code}',key:'я',bubbles:true,cancelable:true,...${JSON.stringify(opts)}}))`)
    await fill('Привет')
    await js(input+'.setSelectionRange(1,4)')
    await fill('Паста')
    await shortcut('Z',{ctrlKey:true})
    assert.equal(await js(input+'.value'),'Привет')
    assert.equal(await js(input+'.selectionStart'),1)
    await shortcut('Y',{ctrlKey:true})
    assert.equal(await js(input+'.value'),'Паста')
    await shortcut('Z',{metaKey:true})
    await shortcut('Z',{metaKey:true,shiftKey:true})
    assert.equal(await js(input+'.value'),'Паста')
    await shortcut('Z',{ctrlKey:true})
    await fill('')
    await shortcut('Y',{ctrlKey:true})
    assert.equal(await js(input+'.value'),'')
    console.log('PASS Russian-layout undo, redo, selection and redo invalidation')
  }
  console.log('PASS centered composer and independent worker picker')
  await js("document.querySelector('.voice-options').click()")
  assert.equal(await js("document.querySelector('.chat-voice-panel select').value"),'local')
  assert.equal(await js("document.querySelectorAll('.chat-voice-panel select').length"),1)
  await js("document.querySelector('.voice-options').click()")
  const pickVoice = id => js(`{
    const s = document.querySelector('.chat-voice-panel select')
    s.value = ${JSON.stringify(id)}; s.dispatchEvent(new Event('change',{bubbles:true}))
    document.querySelector('.voice-options').click()
  }`)
  await js("document.querySelector('.voice-options').click()")
  await until("!!document.querySelector('.chat-voice-panel option[value=\"profile:voice-test\"]')")
  await pickVoice('profile:voice-test')
  const pressVoice = () => js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'n',code:'KeyN',ctrlKey:true,bubbles:true,cancelable:true}))")
  // Wait for PCM, not a timer after getUserMedia. macOS runners may have no
  // audio output. Use a silent Web Audio sink and a known tone there, keeping
  // the microphone permission check, recorder, worklet and profile IPC intact.
  const testTone = !process.env.STUB_TEST_VOICE_WAV && (process.platform === 'darwin' || process.env.STUB_TEST_TONE === '1')
  await js(`{
    const OriginalContext = window.AudioContext, OriginalNode = window.AudioWorkletNode
    if (${testTone}) window.AudioContext = class extends OriginalContext {
      constructor(options) { super({...options,sinkId:{type:'none'}}) }
      createMediaStreamSource(stream) {
        if (!stream.getAudioTracks().some(track=>track.readyState==='live')) throw Error('Missing audio track')
        const tone = this.createOscillator()
        tone.start()
        return tone
      }
    }
    window.stubAudioFrames = 0
    window.AudioWorkletNode = class extends OriginalNode {
      constructor(...args) {
        super(...args)
        this.port.addEventListener('message',e=>{
          if (e.data?.some(v=>Math.abs(v)>0.0001)) window.stubAudioFrames++
        })
      }
    }
    window.restoreCapture = () => {
      window.AudioContext = OriginalContext
      window.AudioWorkletNode = OriginalNode
      delete window.restoreCapture
      delete window.stubAudioFrames
    }
  }`)
  const authError = "/Codex.*ChatGPT|ChatGPT.*Codex/"
  await pressVoice()
  await until("!!document.querySelector('.chat-voice [data-recording=true]')")
  await until("window.stubAudioFrames>=3")
  await pressVoice()
  await until(authError+".test(document.querySelector('.toasts')?.textContent || '')")
  assert(existsSync(join(profile,'voice-auth-calls')))
  await until("!!document.querySelector('.voice-recovery .is-ghost')")
  await js("document.querySelector('.voice-recovery .is-ghost').click()")
  await until("!document.querySelector('.chat-composer textarea').readOnly")
  assert.equal(await js("document.querySelector('.chat-composer textarea').value"),'')
  await js("document.querySelector('.term-toggle[aria-pressed=true]').click()")
  await until("document.querySelector('.mic-btn')?.dataset.disabled==='false'")
  await js("window.stubAudioFrames=0; document.querySelector('.mic-btn').click()")
  await until("!!document.querySelector('.rec-edit')")
  await until("window.stubAudioFrames>=3")
  await pressVoice()
  await until("!!document.querySelector('.voice-recovery .is-ghost')")
  await js("document.querySelector('.voice-recovery .is-ghost').click()")
  await until("!document.querySelector('.rec-edit') && !!document.querySelector('.mic-btn')")
  assert.equal(readFileSync(join(profile,'voice-auth-calls'),'utf8').trim().split(/\r?\n/).length,2)
  await js("window.restoreCapture()")
  await openChat()
  await until("!!document.querySelector('.voice-options')")
  await js("document.querySelector('.voice-options').click()")
  assert.equal(await js("document.querySelector('.chat-voice-panel select').value"),'profile:voice-test')
  await pickVoice('local')
  console.log('PASS ChatGPT Dictation selection shared by Chat shortcuts and board mic without local ASR')

  const voiceProfile = "document.querySelector('.profile-choice option[value=\"voice-test\"]')"
  const baseModel = "Array.from(document.querySelectorAll('.model-list button')).some(el=>el.textContent==='Base Model')"
  const openVoiceModels = async () => {
    await js("document.querySelector('.agent-choice').click()")
    await until("!!document.querySelector('.model-columns nav button[aria-label*=Codex]')")
    await js("document.querySelector('.model-columns nav button[aria-label*=Codex]').click()")
    await until("!!("+voiceProfile+") || document.querySelector('.agent-choice').dataset.account === 'voice-test' || ("+baseModel+")")
    if (await js("!!("+voiceProfile+")")) await js("{ const s=document.querySelector('.profile-choice select'); s.value='voice-test'; s.dispatchEvent(new Event('change',{bubbles:true})) }")
  }
  await openVoiceModels()
  await until(baseModel)
  await js("document.querySelector('.model-picker header button').click()")
  writeFileSync(join(profile,'astra-published'),'')
  await openVoiceModels()
  const astraButton = "Array.from(document.querySelectorAll('.model-list button')).find(el=>el.textContent==='GPT-6.3-Astra')"
  await until("!!("+astraButton+")")
  await js(astraButton+".click()")
  assert.deepEqual(await js("Array.from(document.querySelectorAll('.reasoning-levels button'), el => el.textContent)"), ['low','high','persistent'])
  await js("document.querySelector('.reasoning-levels button:last-child').click()")
  await until("document.querySelector('.long-mode button')?.textContent==='low'")
  assert.equal(await js("document.querySelector('.long-mode input').checked"),false)
  await js("document.querySelector('.long-mode button').click()")
  await until("document.querySelector('.agent-choice').textContent.includes('low') && !document.querySelector('.long-mode')")
  await js("document.querySelector('.agent-choice').click()")
  await until("!!"+agyChoice)
  await js(agyChoice+".click()")
  await until("!!("+example+")")
  await js(example+".click()")
  await js("Array.from(document.querySelectorAll('.reasoning-levels button')).find(el=>el.textContent==='high').click()")
  await call('removeAccount',voice.id)
  console.log('PASS Codex app-server pagination, model IDs, reasoning and refresh on picker reopen')
  let expectedDraft = ''
  for (const kind of ['agy','claude']) {
    await js("document.querySelector('.voice-options').click()")
    await until("!!document.querySelector('.chat-voice-panel option[value=\"profile:"+kind+"-test\"]')")
    await js("{ const s=document.querySelector('.chat-voice-panel select'); s.value='profile:"+kind+"-test'; s.dispatchEvent(new Event('change',{bubbles:true})) }")
    await js("document.querySelector('.voice-options').click()")
    await js("document.querySelector('.chat-voice > button').click()")
    await until("document.querySelector('.chat-composer textarea').value.endsWith('native partial')")
    assert(await js("!document.querySelector('.chat-submit').disabled && !document.querySelector('.native-dictation')"))
    await js("document.querySelector('.chat-voice > button').click()")
    expectedDraft = [expectedDraft,'native draft fixture'].filter(Boolean).join(' ')
    await until("!document.querySelector('.chat-composer textarea').readOnly && document.querySelector('.chat-composer textarea').value === "+JSON.stringify(expectedDraft))
    assert.equal((await call('threads','test')).length,1)
  }
  await js("document.querySelector('.chat-voice > button').click()")
  await until("document.querySelector('.chat-composer textarea').value.endsWith('native partial')")
  await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
  await until("!document.querySelector('.chat-composer textarea').readOnly && document.querySelector('.chat-composer textarea').value === "+JSON.stringify(expectedDraft))
  await js("document.querySelector('.voice-options').click()")
  await js("{ const s=document.querySelector('.chat-voice-panel select'); s.value='local'; s.dispatchEvent(new Event('change',{bubbles:true})); document.querySelector('.voice-options').click() }")
  await js("const el=document.querySelector('.chat-composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,''); el.dispatchEvent(new Event('input',{bubbles:true}))")
  await call('removeAccount','claude-test')
  await call('removeAccount','agy-test')
  console.log('PASS Claude and Antigravity inline partials, stop, append, cancel and unsent drafts')
  if (process.env.STUB_TEST_VOICE_WAV) {
    await until("(await window.api.asr.status()).state === 'ready'",45000)
    if (process.env.STUB_TEST_EARLY_STOP) {
      await js("document.querySelector('.chat-voice > button').click()")
      await until("document.querySelector('.chat-voice [data-recording=true]') !== null",20000)
      const state = await js("(async()=> (await window.api.asr.status()).state)()")
      await js("document.querySelector('.chat-voice > button').click()")
      await until("!document.querySelector('.chat-voice > button').disabled && !document.querySelector('.chat-composer textarea').readOnly && (await window.api.asr.status()).state === 'ready'",60000)
      await js("{const el=document.querySelector('.chat-composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,''); el.dispatchEvent(new Event('input',{bubbles:true}))}")
      console.log('PASS stop immediately after starting the microphone, model state:',state)
    }
    await js("document.querySelector('.chat-voice > button').click()")
    await until("document.querySelector('.chat-voice [data-recording=true]') !== null",20000)
    await until("document.querySelector('.chat-composer textarea').value.trim().length > 4",30000)
    await js("document.querySelector('.chat-voice > button').click()")
    await until("!document.querySelector('.chat-composer textarea').readOnly && document.querySelector('.chat-composer textarea').value.trim().length > 4",60000)
    assert.equal((await call('threads','test')).length,1)
    console.log('PASS recorded audio, local ASR and editable unsent chat draft')
  }
  await js("document.querySelector('.ticket-filters [data-status=done]').click()")
  assert.equal(await js("document.querySelectorAll('.chat-ticket').length"),0)
  await js("document.querySelector('.ticket-filters [data-status=todo]').click()")
  await js("const transfer=new DataTransfer(); document.querySelector('.chat-ticket').dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:transfer})); document.querySelector('.conversation').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}))")
  await until("document.querySelector('.chat-composer textarea').value.includes('T-001')")
  await js("document.querySelector('.chat-ticket').click()")
  await until("!!document.querySelector('.agent-choice')")
  assert.equal((await call('threads','test')).length,1)
  await until("!!document.querySelector('.ticket-preview')")
  await js("document.querySelector('.ticket-insert').click()")
  await until("document.querySelector('.chat-composer textarea').value.split('T-001').length===3")
  assert.equal((await call('threads','test')).length,1)
  assert(!await js("!!document.querySelector('.chat-intro')"))
  await js("document.querySelector('.agent-choice').click()")
  await until("Array.from(document.querySelectorAll('.model-columns nav button')).some(el=>el.textContent.includes('Custom CLI'))")
  for (const brand of ['DeepSeek','Hermes Agent']) {
    await until("Array.from(document.querySelectorAll('.model-columns nav button')).some(el=>el.textContent==="+JSON.stringify(brand)+" && el.querySelector('img, .monochrome-logo'))")
  }
  await js("Array.from(document.querySelectorAll('.model-columns nav button')).find(el=>el.textContent.includes('Custom CLI')).click()")
  await until("!!document.querySelector('.profile-choice select option[value=one]')")
  assert(await js("document.querySelector('.model-picker').getBoundingClientRect().bottom <= document.querySelector('.chat-composer').getBoundingClientRect().top + 8"))
  assert(!await js("!!document.querySelector('dialog:modal')"))
  await js("const pick=document.querySelector('.profile-choice select');pick.value='one';pick.dispatchEvent(new Event('change',{bubbles:true}))")
  assert(!await js("!!document.querySelector('.profile-choice option[value=signed-out]')"))
  await js("document.querySelector('.model-list button').click()")
  await js("document.querySelector('.context-limit summary').click(); document.querySelectorAll('.context-presets button')[1].click()")
  await until("document.querySelector('.context-limit summary').dataset.limit==='500000'")
  assert.equal((await call('threads','test')).length,1)
  await js("{const data=new DataTransfer();data.items.add(new File(['Проверка буфера'],'paste.txt',{type:'text/plain'}));document.querySelector('.chat-composer textarea').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}))}")
  await until("document.querySelector('.chat-input')?.textContent.includes('paste.txt') && !document.querySelector('.chat-submit').disabled")
  await js("const box=document.querySelector('.chat-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(box,'hello');box.dispatchEvent(new Event('input',{bubbles:true}))")
  await until("!document.querySelector('.chat-submit').disabled")
  await js("document.querySelector('.chat-submit').click()")
  await until("document.querySelector('.chat-reply')?.textContent==='/hello/'")
  await until("document.querySelector('.conversation-title-text h2')?.textContent==='hello' && document.querySelector('.sent-inputs')?.textContent.includes('paste.txt') && !document.querySelector('.chat-input')")
  chatId = (await call('threads','test'))[0].id
  assert.notEqual(chatId,'a')
  assert.equal((await call('threads','test'))[0].ticketId,'')
  assert.equal((await call('threads','test'))[0].contextLimit,500000)
  if(process.env.STUB_TEST_LATENCY) {
    // No network or provider credentials. Compare a bare Node CLI against
    // the same program via STUB's custom adapter, including its wrapper.
    const timings={direct:[],stub:[],prepare:[],first:[]}
    for(let i=0;i<10;i++) {
      const probe=await call('createThread','spare')
      const before=performance.now()
      const child=spawn(process.execPath,[fixture],{windowsHide:true})
      const closed=once(child,'close')
      child.stdin.end(JSON.stringify({user:'latency',history:[]}))
      assert.equal((await closed)[0],0)
      const bare=performance.now()-before
      const id='latency-'+i
      await call('start',{id,threadId:probe.id,ticketId:'',accountId:'two',model:'',message:'latency'})
      const row=await until("(await window.api.chat.history("+JSON.stringify(probe.id)+"))[0]?.status==='done' && (await window.api.chat.history("+JSON.stringify(probe.id)+"))[0]")
      assert.equal(row.reply,'/latency/')
      if(i) {
        timings.direct.push(Math.round(bare))
        timings.stub.push(row.elapsedMs)
        timings.prepare.push(row.timing.prepared)
        timings.first.push(row.timing.first)
      }
      await call('deleteThread',probe.id)
    }
    console.log('CLI baseline and STUB in milliseconds',JSON.stringify(timings))
  }
  await call('start',request('second','two','again','model-b'))
  assert.equal((await finished('second')).reply,'model-b/again//hello/')
  await js("document.querySelector('.chat-composer textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'k',code:'KeyK',ctrlKey:true,bubbles:true,cancelable:true}))")
  await until("document.activeElement?.matches('.project-search input')")
  await js("{const el=document.activeElement;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'MODEL-B/AGAIN');el.dispatchEvent(new Event('input',{bubbles:true}))}")
  await until("document.querySelector('.project-search [role=option] mark')?.textContent==='model-b/again'")
  await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))")
  await until("!document.querySelector('.project-search') && !!document.querySelector('[data-turn=second][data-search-match]')")
  assert.deepEqual(await call('history','b'),[])
  await call('start',request('second','two','again','model-b'))
  assert.equal((await call('history',chatId)).length,2)
  await assert.rejects(call('start',request('second','two','changed')),/ID already in use/)
  await call('start',request('paused','one','wait'))
  await assert.rejects(call('start',{...request('busy','two','new'),enqueue:false}),/active turn/)
  await until("(await window.api.chat.history("+JSON.stringify(chatId)+")).at(-1)?.reply==='partial'")
  await js("{const box=document.querySelector('.chat-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(box,'cancel before launch');box.dispatchEvent(new Event('input',{bubbles:true}))}")
  await until("document.querySelector('.chat-composer .queue-submit:not(:disabled)')?.getAttribute('aria-label')==='В очередь' && !!document.querySelector('.chat-stop')")
  await js("document.querySelector('.chat-composer textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true}))")
  await until("document.querySelector('.chat-queue')?.textContent.includes('cancel before launch')")
  const pending = (await call('history',chatId)).at(-1)
  assert.equal(pending.status,'queued')
  assert.equal(pending.message,'cancel before launch')
  await js("document.querySelector('.chat-queue button[aria-label=\"Убрать из очереди\"]').click()")
  await until("!document.querySelector('.chat-queue')")
  const afterCancel = await call('history',chatId)
  assert(!afterCancel.some(t=>t.id===pending.id))
  assert.equal(afterCancel.at(-1).id,'paused')
  assert.equal(afterCancel.at(-1).status,'running')
  console.log('PASS Enter queues a message and cancelling it keeps the current agent running')
  await call('stop',chatId,'paused')
  assert.equal((await finished('paused')).status,'interrupted')
  // Shrink the log during delivery of a previous automatic scroll, as when
  // a pasted file preview is followed immediately by a window resize.
  const checkScroll = await js(`(async () => {
    const log = document.querySelector('.chat-log')
    const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const bottomGap = () => log.scrollHeight - log.clientHeight - log.scrollTop
    try {
      log.style.height = '210px'
      log.scrollTop = log.scrollHeight
      log.dispatchEvent(new Event('scroll'))
      await settle()
      const shrink = () => { log.style.height = '80px' }
      log.addEventListener('scroll', shrink, {capture:true, once:true})
      log.style.height = '170px'
      await settle()
      await settle()
      log.removeEventListener('scroll', shrink, true)
      const followed = log.style.height === '80px' && Math.abs(bottomGap()) < 2
      log.scrollTop = 0
      await settle()
      log.style.height = '140px'
      await settle()
      return {followed, reading:log.scrollTop === 0 && bottomGap() > 70}
    } finally { log.style.removeProperty('height') }
  })()`)
  assert.deepEqual(checkScroll,{followed:true,reading:true})
  console.log('PASS resizing follows the latest answer and preserves manual scrollback')
  const memoryChat = await call('createThread','spare')
  const memoryRequest = (id,accountId,model,message) => ({id,threadId:memoryChat.id,ticketId:'',accountId,model,message})
  const memoryTurn = id => until("(await window.api.chat.history("+JSON.stringify(memoryChat.id)+")).find(t=>t.id==="+JSON.stringify(id)+" && t.status!=='running')",60000)
  await call('start',memoryRequest('seed-memory','one','model-a','context-seed'))
  const seed = await memoryTurn('seed-memory')
  assert.equal(seed.status,'done',seed.error)
  assert(seed.reply.length>1000000)
  await call('start',memoryRequest('check-memory','two','model-b','recall-memory'))
  const compacted = await memoryTurn('check-memory')
  assert.equal(compacted.status,'done',compacted.error)
  assert.equal(compacted.contextCompacted,true)
  assert.deepEqual(JSON.parse(compacted.reply),{memory:'early-choice-742 late-check-931',rows:0,model:'model-b'})
  assert.equal((await call('history',memoryChat.id))[0].reply,seed.reply)
  for(const n of [500000,1000000,32768]) {
    await call('setContextLimit',memoryChat.id,n)
    assert.equal((await call('threads','spare')).find(t=>t.id===memoryChat.id).contextLimit,n)
  }
  await assert.rejects(call('setContextLimit',memoryChat.id,0))
  await call('removeAccount','one')
  await call('saveAccount',{id:'broken',name:'Broken CLI',provider:'custom',host:'',profile:'',remoteFolder:'',executable:join(profile,'missing-cli')})
  await call('start',{...request('missing','broken','run'),threadId:undefined,ticketId:'b'})
  await until("(await window.api.chat.history('b')).some(t=>t.id==='missing' && t.status==='error')")
  await call('removeAccount','broken')
  for (const ticketId of ['a','']) {
    const separate = await call('createThread','test',ticketId)
    await call('start',{...request('separate-'+separate.id,'two','isolated'),threadId:separate.id,ticketId})
    await until("(await window.api.chat.history("+JSON.stringify(separate.id)+"))[0]?.status==='done'")
    const [turn] = await call('history',separate.id)
    assert.equal(turn.reply,'/isolated/')
    assert.equal(Boolean(turn.ticketContext),Boolean(ticketId))
  }
  assert.equal((await call('history',chatId)).length,3)
  const disposable = await call('createThread','test')
  await call('pinThread',disposable.id,true)
  assert.equal((await call('threads','test'))[0].id,disposable.id)
  await call('deleteThread',disposable.id)
  assert(!(await call('threads','test')).some(row => row.id === disposable.id))
  const parent = await call('createThread','test')
  await call('start',{...request('delegate','two','delegate','test-model'),threadId:parent.id,ticketId:''})
  const child = await until("(await window.api.chat.threads('test')).find(t => t.parentId === "+JSON.stringify(parent.id)+")")
  assert.equal(child.workStatus,'running')
  await until("Array.from(document.querySelectorAll('.history-item')).some(el=>el.textContent==='delegate')")
  await js("Array.from(document.querySelectorAll('.history-item')).find(el=>el.textContent==='delegate').click()")
  await until("document.querySelector('.history-row[data-child=true][data-state=running]')?.textContent.includes('child work')")
  assert(!await js("!!document.querySelector('.history-row .socket-logo, .history-tools, .history-item .lucide-message-square')"))
  await js("document.querySelector('.history-toggle[aria-expanded=true]').click()")
  await until("!document.querySelector('.history-row[data-child=true]')")
  await js("document.querySelector('.history-toggle[aria-expanded=false]').click()")
  await until("!!document.querySelector('.history-row[data-child=true]')")
  const parentRequest = (id,message) => ({...request(id,'two',message),threadId:parent.id,ticketId:''})
  await call('start',parentRequest('parallel','continue'))
  await until("(await window.api.chat.history("+JSON.stringify(parent.id)+")).find(t=>t.id==='parallel' && t.status==='done')")
  assert.equal((await call('history',child.id))[0].status,'running')
  writeFileSync(join(profile,'finish-child'),'ok')
  await until("document.querySelector('.subsession-result .chat-reply')?.textContent.includes('STUB')")
  const result = await until("(await window.api.chat.history("+JSON.stringify(child.id)+")).find(t=>t.status==='done')")
  const parentTurns = "(await window.api.chat.history("+JSON.stringify(parent.id)+"))"
  const followup = await until(parentTurns+".find(t=>t.kind==='continuation' && t.status==='done')")
  assert.deepEqual(JSON.parse(followup.reply),{tasks:['child work'],results:[result.reply],hasUser:false})
  assert.equal(followup.model,'')
  await until("document.querySelector('.continuation .chat-reply')?.textContent.includes('child work')")
  assert.equal(result.model,'test-model')
  const host = JSON.parse(result.reply)
  assert.equal(host.app,'STUB')
  assert.equal(host.session,child.id)
  assert.equal(host.parent,parent.id)
  assert.equal(host.recursive,true)
  assert.match(host.history,/delegate/)
  const [delegated] = await call('history',parent.id)
  assert.equal(delegated.reply,'Created')
  assert.equal(delegated.childId,child.id)
  await call('start',parentRequest('inbox','reports'))
  const inbox = await until("(await window.api.chat.history("+JSON.stringify(parent.id)+")).find(t=>t.id==='inbox' && t.status==='done')")
  assert.deepEqual(JSON.parse(inbox.reply),[{type:'subsession-result',id:'subsession:'+result.id,session:child.id,provider:result.provider,model:result.model,task:'child work',status:'done',result:result.reply,error:''}])
  await call('start',parentRequest('busy-parent','hold parent'))
  await js("const draftBox=document.querySelector('.chat-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(draftBox,'manual work');draftBox.dispatchEvent(new Event('input',{bubbles:true}))")
  await until("!document.querySelector('.delegate-task').disabled")
  await js("document.querySelector('.delegate-task').click()")
  await until("document.querySelectorAll('.subsession-result').length === 2")
  await call('forkThread',parent.id,'another child',{accountId:'two',model:''})
  await until(parentTurns+".filter(t=>t.kind==='subsession-result').length===3")
  assert.equal((await call('history',parent.id)).filter(t=>t.kind==='continuation').length,1)
  writeFileSync(join(profile,'finish-parent'),'ok')
  const batch = await until(parentTurns+".find(t=>t.kind==='continuation' && t.reportIds.length===2 && t.status==='done')")
  assert.deepEqual(JSON.parse(batch.reply).tasks,['manual work','another child'])
  assert.equal((await call('history',parent.id)).find(t=>t.id==='busy-parent').status,'done')
  assert.equal(await js("document.querySelector('.conversation-head h2').textContent"),'delegate')
  const manual = await call('forkThread',parent.id,'manual branch')
  await call('pinThread',manual.id,true)
  await call('moveThread',child.id,manual.id)
  assert.deepEqual((await call('threads','test')).slice(0,2).map(t=>t.id),[child.id,manual.id])
  const unfinished = await call('forkThread',parent.id,'wait',{accountId:'two',model:''})
  await call('start',parentRequest('busy-at-exit','wait'))
  await call('forkThread',parent.id,'pending at restart',{accountId:'two',model:''})
  await until(parentTurns+".some(t=>t.kind==='subsession-result' && t.message==='pending at restart')")
  await call('start',request('crash','two','wait'))
  await until("(await window.api.chat.history("+JSON.stringify(chatId)+")).at(-1)?.reply==='partial'")
  // Simulate a crash after the partial answer reached SQLite. The fixture also exits on its own.
  await close()
  await start()
  await call('saveAccount',voice)
  await call('start',memoryRequest('restored-memory',voice.id,'model-c','recall-memory'))
  const restoredMemory = await memoryTurn('restored-memory')
  assert.equal(restoredMemory.status,'done',restoredMemory.error)
  assert.equal(restoredMemory.provider,'codex')
  await call('removeAccount',voice.id)
  assert.deepEqual(JSON.parse(restoredMemory.reply),{memory:'early-choice-742 late-check-931',rows:1,model:'model-c'})
  assert.equal((await call('threads','spare')).find(t=>t.id===memoryChat.id).contextLimit,32768)
  console.log('PASS 250k-token compaction, full SQLite history, custom settings and durable cross-model recall')
  const restoredInbox = (await call('history',parent.id)).filter(t=>t.kind==='subsession-result')
  assert.equal(restoredInbox.length,5)
  assert.equal(restoredInbox.find(t=>t.childId===unfinished.id).status,'interrupted')
  await until(parentTurns+".filter(t=>t.kind==='continuation' && t.status==='done').length===3")
  await call('deleteThread',parent.id)
  assert.equal((await call('threads','test')).find(t=>t.id===child.id).parentId,'')
  assert.equal((await call('history',chatId)).at(-1).status,'interrupted')
  assert.equal((await call('history',chatId))[0].accountName,'one')
  assert(!(await call('accounts')).some(a=>a.id==='one'))
  assert.deepEqual((await call('threads','test')).slice(0,2).map(t=>t.id),[child.id,manual.id])
  assert.equal(await js("window.api.store.load().then(s=>s.projects[0].id)"),'spare')
  console.log('PASS project and chat ordering, native dictation transfer, parent and child sessions after restart')
  console.log('PASS desktop composer, account handoff, ticket isolation, deduplication, stop, restart and history')
  for (const id of (process.env.STUB_TEST_PROVIDERS||'').split(',').filter(Boolean)) {
    const models = await call('models',id).catch(e=>{ console.log(id+' catalog: '+e.message.slice(0,200));return [] })
    const turnId = 'live-'+id
    await call('start',request(turnId,id,'Use no tools. Reply with exactly STUB_OK.'))
    const turn = await finished(turnId,180000)
    console.log(JSON.stringify({provider:id,models:models.length,status:turn.status,matched:turn.reply.includes('STUB_OK'),error:turn.error.slice(-300)}))
  }
  await openChat()
  await until("!!document.querySelector('.agent-choice')")
  await until("Array.from(document.querySelectorAll('.history-item')).some(el=>el.textContent==='hello')")
  await js("Array.from(document.querySelectorAll('.history-item')).find(el=>el.textContent==='hello').click()")
  if (process.env.STUB_TEST_PICTURE) {
    await until("!!document.querySelector('.chat-reply')")
    writeFileSync(process.env.STUB_TEST_PICTURE,Buffer.from((await rpc('Page.captureScreenshot',{format:'png'})).data,'base64'))
  }
  // The managed profiles below emulate older Codex builds with only the exec CLI.
  for (const project of ['test','spare']) await call('projectMode',project,{git:false,isolate:false,interactive:false})
  const saved = []
  for (const [i,name] of ['Personal fixture','Work fixture'].entries()) {
    await js("document.querySelector('.chat-actions > button:last-child').click()")
    await until("!!document.querySelector('.manage-connections')")
    await js("document.querySelector('.manage-connections').click()")
    await until("!!document.querySelector('.connection-layout form')")
    assert(await js("!!document.querySelector('.connection-layout h3 .socket-logo')"))
    await js(i ? "document.querySelector('.add-account').click()" : "document.querySelector('.connection-layout aside > button').click()")
    await until("document.querySelector('.connection-layout form select')?.value==='codex'")
    assert(await js("!!document.querySelector('.provider-field .socket-logo[data-brand=codex]')"))
    assert(await js(`(() => {
      const field=document.querySelector('.provider-field select')
      return getComputedStyle(field).appearance==='base-select' && Array.from(field.options).every(o=>{
        const icon=getComputedStyle(o,'::before')
        return icon.backgroundImage!=='none' || icon.maskImage!=='none'
      })
    })()`))
    if (i) assert.equal(await js("document.querySelector('.connection-layout form select:last-of-type option:checked[value=create]')?.value"),'create')
    await js(`(() => {
      const form = document.querySelector('.connection-layout form')
      const profile = form.querySelector('option[value=create]').parentElement
      profile.value='create'; profile.dispatchEvent(new Event('change',{bubbles:true}))
      const inputs = form.querySelectorAll('input:not([type=checkbox])')
      for (const [index,value] of [[0,${JSON.stringify(name)}],[inputs.length-1,${JSON.stringify(profileCli)}]]) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(inputs[index],value)
        inputs[index].dispatchEvent(new Event('input',{bubbles:true}))
      }
      form.requestSubmit()
    })()`)
    await until("!document.querySelector('.connection-layout')")
    const account = (await call('accounts')).find(a => a.name === name)
    assert(account && existsSync(account.profile))
    await until("document.querySelector('.agent-choice')?.dataset.account==="+JSON.stringify(account.id))
    await until("document.querySelector('.agent-choice img')?.naturalWidth > 0")
    writeFileSync(join(account.profile,'test-account'),name)
    const [model] = await call('catalog',account.id)
    assert.deepEqual(model.levels,['low','high','xhigh'])
    await js("document.querySelector('.agent-choice').click()")
    await until("Array.from(document.querySelectorAll('.model-list button')).some(el=>el.textContent==='Test Model')")
    await js("Array.from(document.querySelectorAll('.model-list button')).find(el=>el.textContent==='Test Model').click()")
    assert.deepEqual(await js("Array.from(document.querySelectorAll('.model-list [data-brand]'),el=>el.dataset.brand)"),['gemini-model','chatgpt','deepseek','claude-model'])
    assert.deepEqual(await js("Array.from(document.querySelectorAll('.reasoning-levels button'),el=>el.textContent)"),['low','high','x-high'])
    await js("Array.from(document.querySelectorAll('.reasoning-levels button')).find(el=>el.textContent==='high').click()")
    await until("document.querySelector('.agent-choice').textContent.includes('test-model · high')")
    await call('start',{...request('profile-'+i,account.id,'profile '+i,model.id),reasoning:'high'})
    const turn = await finished('profile-'+i)
    assert.equal(turn.status,'done',turn.error)
    const result = JSON.parse(turn.reply)
    assert.equal(result.name,name)
    assert(result.args.includes('model_reasoning_effort=high'))
    if (i) assert.equal(result.previous,'profile 0')
    saved.push(account)
  }
  assert.notEqual(saved[0].profile,saved[1].profile)
  await call('saveAccount',{id:'supervisor',name:'Coordinator',provider:'antigravity',host:'',remoteFolder:'',profile:'',executable:profileCli})
  const cross = await call('createThread','spare')
  const plan = {...request('plan-cross','supervisor','plan with Neon','example'),threadId:cross.id,ticketId:'',reasoning:'high',
    worker:{accountId:saved[1].id,model:'test-model',reasoning:'xhigh'}}
  await assert.rejects(call('start',{...plan,worker:{accountId:'missing',model:''}}))
  await call('start',plan)
  const records = "(await window.api.chat.history("+JSON.stringify(cross.id)+"))"
  const first = await until(records+".find(t=>t.id==='plan-cross' && t.status!=='running')")
  assert.equal(first.status,'done',first.error)
  assert(first.childId)
  const work = await until(records.replace(cross.id,first.childId)+".find(t=>t.status!=='running')")
  assert.equal(work.status,'done',work.error)
  assert.equal(work.accountId,saved[1].id)
  assert.equal(work.model,'test-model')
  assert(JSON.parse(work.reply).args.includes('model_reasoning_effort=xhigh'))
  const continued = await until(records+".find(t=>t.kind==='continuation' && t.status!=='running')")
  assert.equal(continued.status,'done',continued.error)
  assert.equal(continued.accountId,'supervisor')
  assert.equal(continued.model,'example')
  assert.equal(continued.reply,'Continued '+work.reply)
  await call('removeAccount','supervisor')
  console.log('PASS Antigravity → isolated Codex worker → Antigravity continuation')
  await closeWindow()
  await start()
  const restored = await call('accounts')
  for (const account of saved) assert.deepEqual(restored.find(a => a.id === account.id),account)
  await openChat()
  await until("Array.from(document.querySelectorAll('.history-item')).some(el=>el.textContent==='hello')")
  await js("Array.from(document.querySelectorAll('.history-item')).find(el=>el.textContent==='hello').click()")
  await until("document.querySelector('.agent-choice')?.dataset.account==="+JSON.stringify(saved[1].id))
  const server = {...saved[0],id:'remote-second',host:'worker@agent',sshPort:2222,remoteFolder:'/project',profile:'/profile',executable:''}
  await call('saveAccount',server)
  await assert.rejects(call('saveAccount',{...server,container:'wrong'}))
  await assert.rejects(call('saveAccount',{...server,sshPort:70000}))
  await assert.rejects(call('saveAccount',server,true))
  assert.deepEqual((await call('accounts')).find(a=>a.id===server.id),server)
  console.log('PASS two Codex profiles created in UI, independent CLI logins, shared ticket history, saved SSH settings and restart')
  if (process.env.STUB_TEST_ISOLATED_CLI) {
    const source=join(saved[1].profile,'sessions')
    mkdirSync(source,{recursive:true})
    const fixtureId='d5c56b1a-37ce-496a-8fb1-cc8b6a45e972'
    const pairs=[{type:'session_meta',payload:{id:fixtureId}},
      {type:'turn_context',payload:{model:'gpt-test'}},
      {type:'event_msg',payload:{type:'user_message',message:'Import example'}},
      {type:'event_msg',payload:{type:'agent_message',phase:'final_answer',message:'Imported reply'}}]
    writeFileSync(join(source,'rollout-'+fixtureId+'.jsonl'),pairs.map(v=>JSON.stringify(v)).join('\n'))
    const before=(await call('threads','test')).length
    await js("document.querySelector('.history-menu').click()")
    await until("!!document.querySelector('.chat-import-button')")
    await js("document.querySelector('.chat-import-button').click()")
    await until("!!document.querySelector('.chat-import input')")
    await js("(()=>{const el=document.querySelector('.chat-import input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,"+JSON.stringify(fixtureId)+");el.dispatchEvent(new Event('input',{bubbles:true}))})()")
    await js("document.querySelector('.chat-import form').requestSubmit()")
    await until("document.querySelector('.import-list')?.textContent.includes('Import example')")
    assert.equal((await call('threads','test')).length,before)
    await js("document.querySelector('.chat-import .is-primary').click()")
    await until("document.querySelector('.chat-log')?.textContent.includes('Imported reply')")
    assert.equal((await call('threads','test')).length,before+1)
    await js("Array.from(document.querySelectorAll('.history-item')).find(el=>el.textContent==='hello').click()")
    await until("document.querySelector('.agent-choice')?.dataset.account==="+JSON.stringify(saved[1].id))
    await until("document.querySelector('.agent-choice')?.textContent.includes('test-model · high')")
    assert(await js("!!document.querySelector('.chat-send-actions .chat-voice + .chat-submit')"))
    // Opening the conversation scrolls its log, which dismisses any pending hint.
    await until(`(() => {
      const button = document.querySelector('.titlebar button[data-tip][aria-keyshortcuts]')
      if (button && document.querySelector('.toolbar-hint')?.textContent === button.dataset.tip) return true
      button?.dispatchEvent(new PointerEvent('pointerover',{bubbles:true}))
      return false
    })()`)
    assert(await js("document.querySelector('.toolbar-hint').getBoundingClientRect().top>=document.querySelector('.titlebar').getBoundingClientRect().bottom-5"))
    console.log('PASS ID import preview, commit, settings restore, microphone and app toolbar hints')
  }
  if (process.env.STUB_TEST_SCAN) {
    const before = await call('accounts')
    const results = await call('discover','')
    const current = results.find(a=>a.provider==='claude' && !a.profile)
    const second = results.find(a=>a.provider==='claude' && a.profile===env.CLAUDE_CONFIG_DIR)
    assert(current && second)
    if (process.env.STUB_EXPECT_PROFILE) assert(results.some(a=>a.profile.endsWith(process.env.STUB_EXPECT_PROFILE)))
    await assert.rejects(call('discover','-oProxyCommand=invalid'))
    await js("document.querySelector('.board-toggle').click()")
    await until("!!document.querySelector('.rail-add')")
    await js("document.querySelector('.rail-add').click()")
    await until("!!Array.from(document.querySelectorAll('button')).find(el=>el.textContent==='Найти CLI и профили' || el.textContent==='Find CLIs and profiles')")
    await js("Array.from(document.querySelectorAll('button')).find(el=>el.textContent==='Найти CLI и профили' || el.textContent==='Find CLIs and profiles').click()")
    await until("!!document.querySelector('.discovered-list label')")
    assert(await js("Array.from(document.querySelectorAll('.discovered-list legend')).every(el => el.querySelector('.socket-logo'))"))
    await js("Array.from(document.querySelectorAll('.discovered-row')).find(row=>row.textContent.includes('second claude')).querySelector('button').click()")
    await until("!document.querySelector('.chat-dialog')")
    const after = await call('accounts')
    assert.equal(after.length,before.length+1)
    const imported = after.find(a=>a.profile===second.profile)
    assert(imported)
    assert.deepEqual(await call('importAccounts',[current,second]),['claude',imported.id])
    assert.equal((await call('accounts')).length,after.length)
    console.log('PASS local discovery, UI profile selection, imported accounts and duplicate prevention')
  }
  if (process.env.STUB_TEST_PTY) {
    await until("document.querySelector('.agent-choice')?.dataset.account==="+JSON.stringify(saved[1].id))
    assert.equal(await js("!!document.querySelector('.chat-actions [aria-label*=CLI]')"),false)
    await js("document.querySelector('.chat-actions > button:last-child').click()")
    await until("!!document.querySelector('.manage-connections')")
    await js("document.querySelector('.manage-connections').click()")
    await until("!!document.querySelector('.connection-layout form footer button.is-ghost')")
    await js("document.querySelector('.connection-layout form footer button.is-ghost').click()")
    await until("document.querySelector('.term-tab-open')?.textContent.includes('Work fixture') && !!document.querySelector('.term-stage .xterm')")
    if (process.env.STUB_TEST_DISCOVERY_FIXTURE) await until("Array.from(document.querySelectorAll('.term-launch')).some(el=>el.textContent==='Gemini CLI')")
    await js("document.querySelector('.term-tab-close').click()")
    console.log('PASS selected account in native terminal')
    await openChat()
  }
  const folder = join(profile,'chat-workspaces','test')
  writeFileSync(join(folder,'my photo.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL5sAAAAASUVORK5CYII=','base64'))
  writeFileSync(join(folder,'clip.webm'),Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHLTbuMU6uEElTDZ1OsggEY7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmpSrXsYMPQkBNgIxMYXZmNjEuNy4xMDBXQYxMYXZmNjEuNy4xMDAWVK5ryK4BAAAAAAAAP9eBAXPFiDVms0pgmttInIEAIrWcg3VuZIiBAIaFVl9WUDiDgQEj44OEE95DVeCQsIEQuoEQmoECVbCEVbmBARJUw2fXc3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2MS43LjEwMHNzsmPAi2PFiDVms0pgmttIZ8ihRaOHRU5DT0RFUkSHlExhdmM2MS4xOS4xMDAgbGlidnB4H0O2de/ngQCjvIEAAICwAgCdASoQABAAAEcIhYWIhYSIAgICdaoD+AIM/SgA/v9NEv/8WFfxYV/FhX/xYV/8/M7txfzmAKOVgQFNALEBAAUQrAAYABhYL/QACAAAo5WBApsAsQEABRCsABgAGFgv9AAIAAA=','base64'))
  const wave = Buffer.alloc(16044)
  wave.write('RIFF'); wave.writeUInt32LE(wave.length-8,4); wave.write('WAVEfmt ',8)
  wave.writeUInt32LE(16,16); wave.writeUInt16LE(1,20); wave.writeUInt16LE(1,22)
  wave.writeUInt32LE(8000,24); wave.writeUInt32LE(16000,28); wave.writeUInt16LE(2,32); wave.writeUInt16LE(16,34)
  wave.write('data',36); wave.writeUInt32LE(wave.length-44,40)
  writeFileSync(join(folder,'tone.wav'),wave)
  writeFileSync(join(folder,'notes.txt'),'hello')
  writeFileSync(join(folder,'.env'),'fixture only')
  writeFileSync(join(folder,'..','private.txt'),'outside workspace')
  let isolatedVisits = 0, externalVisits = 0
  const site = httpServer((req,res) => {
    if (req.url === '/external.png') externalVisits++
    if (req.url === '/isolated') isolatedVisits++
    res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'})
    res.end('<script>if (!window.api && !window.require) fetch("/isolated")</script>')
  }).listen(0,'127.0.0.1')
  await once(site,'listening')
  try {
    await call('start',request('files','two','media-test http://127.0.0.1:'+site.address().port+'/'))
    const turn = await finished('files')
    assert.equal(turn.status,'done',turn.error)
    assert.equal(turn.attachments.filter(f=>f.id).length,4)
    assert(!turn.attachments.find(f=>f.name==='private.txt')?.id)
    assert(!turn.attachments.find(f=>f.name==='.env')?.id)
    assert(!turn.reply.includes('STUB_BROWSER'))
    const deadline = Date.now()+10000
    while (!isolatedVisits && Date.now()<deadline) await wait(100)
    assert(isolatedVisits,'Agent opened isolated browser')
    const note=turn.attachments.find(f=>f.name==='notes.txt')
    await assert.rejects(call('fileAction','files','path:../private.txt','copyPath'))
    await assert.rejects(call('fileAction','files','path:.env','copyPath'))
    await assert.rejects(call('fileAction','files','path:unmentioned.txt','copyPath'))
    // Only the disposable hosted runners may overwrite the system clipboard.
    if(process.env.GITHUB_ACTIONS==='true' && process.env.RUNNER_ENVIRONMENT==='github-hosted') {
      const readClipboard=files=>{
        if(process.platform==='win32') return execFileSync('powershell.exe',['-NoProfile','-STA','-Command',files?
          'Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Clipboard]::GetFileDropList()[0]':'Get-Clipboard -Raw'],{encoding:'utf8'}).trim()
        return execFileSync('/usr/bin/osascript',['-e',files?'POSIX path of (the clipboard as alias)':'the clipboard as text'],{encoding:'utf8'}).trim()
      }
      await call('fileAction','files',note.id,'copyPath')
      assert.equal(readFileSync(readClipboard(false),'utf8'),readFileSync(join(folder,note.name),'utf8'))
      await call('fileAction','files',note.id,'copyFile')
      assert.equal(readFileSync(readClipboard(true),'utf8'),readFileSync(join(folder,note.name),'utf8'))
    }
    for (const f of turn.attachments.filter(f=>f.id)) unlinkSync(join(folder,f.name))
    await close()
    await start()
    await openChat()
    await until("Array.from(document.querySelectorAll('.history-item')).some(el=>el.textContent==='hello')")
    await js("Array.from(document.querySelectorAll('.history-item')).find(el=>el.textContent==='hello').click()")
    await until("!!document.querySelector('.reply-image img')")
    await js("document.querySelector('.reply-image img').scrollIntoView()")
    await until("document.querySelector('.reply-image img')?.naturalWidth === 1")
    await until("document.querySelector('.reply-file video')?.videoWidth === 16 && document.querySelector('.reply-file audio')?.duration === 1")
    await js("document.querySelector('.reply-file video').muted=true; document.querySelector('.reply-file video').play()")
    await until("document.querySelector('.reply-file video').currentTime > 0")
    await js("document.querySelector('.reply-file audio').currentTime=0.5")
    await until("document.querySelector('.reply-file audio').currentTime >= 0.5")
    await js("document.querySelector('.reply-image').click()")
    await until("document.querySelector('.reply-photo[open] img')?.naturalWidth === 1")
    await js("document.querySelector('.reply-photo header button').click(); document.querySelector('.reply-link').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}))")
    await until("document.querySelector('.reply-menu[open]')?.textContent.match(/Копировать ссылку|Copy link/)")
    await js("document.querySelector('.reply-menu[open]').close()")
    await js("document.querySelector('.reply-file-chip[title=\"notes.txt\"] + .reply-options').click()")
    await until("document.querySelector('.reply-menu[open]')?.textContent.match(/Копировать файл|Copy file/)")
    assert(await js("!!document.querySelector('.reply-menu[open]').textContent.match(/Показать в папке|Show in folder/i)"))
    await js("document.querySelector('.reply-menu[open] button').click()")
    await until("document.querySelector('.side-preview header span')?.textContent==='notes.txt'")
    const closePreview=async()=>{
      await js("document.querySelector('.side-preview header > button:last-child').click()")
      await until("!document.querySelector('.side-preview')")
    }
    await closePreview()
    await js("document.querySelector('.chat-actions > .chat-quiet[aria-expanded]').click()")
    await until("!!document.querySelector('.open-browser')")
    await js("document.querySelector('.open-browser').click()")
    await until("document.activeElement===document.querySelector('.side-preview input')")
    const visit=async address=>js('{'+"const el=document.querySelector('.side-preview input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,"+JSON.stringify(address)+"); el.dispatchEvent(new Event('input',{bubbles:true}));el.form.requestSubmit()}")
    await visit('file:///etc/passwd')
    await until("!!document.querySelector('.address-error')")
    const count=isolatedVisits
    await visit('127.0.0.1:'+site.address().port+'/')
    const end=Date.now()+10000
    while(isolatedVisits===count && Date.now()<end) await wait(100)
    assert(isolatedVisits>count,'Isolated browser opened from toolbar')
    await closePreview()
    console.log('PASS attachment menu, preview after source removal and address bar isolation')
    assert.equal(externalVisits,0)
    assert(await js(`!!document.querySelector('.reply-link[href$="external.png"]')`))
    await assert.rejects(call('browse','file:///etc/passwd'))
    console.log('PASS attachment snapshots, workspace boundary, image viewer, video playback, audio seek, link menu, isolated browser and restart')
  } finally { site.closeAllConnections(); site.close() }
  const apiTurn = async (threadId,message)=>{
    await call('start',{...request(message,'two',message),threadId,ticketId:''})
    return until("(await window.api.chat.history("+JSON.stringify(threadId)+")).find(t=>t.id==="+JSON.stringify(message)+" && t.status!=='running')")
  }
  const apiThread = await call('createThread','test')
  const boardResult = await apiTurn(apiThread.id,'tickets-api')
  assert.equal(boardResult.status,'done',boardResult.error)
  assert.match(boardResult.reply,/^T-\d+$/)
  await js("document.querySelector('.ticket-filters [data-status=todo]').click()")
  await until("Array.from(document.querySelectorAll('.chat-ticket')).some(el=>el.textContent.includes('Board API card'))")
  assert.equal((await apiTurn((await call('createThread','spare')).id,'tickets-scope')).reply,'isolated')
  assert.equal((await apiTurn(apiThread.id,'ticket-rollback')).status,'error')
  const ticketBatch = await apiTurn(apiThread.id,'ticket-batch')
  assert.equal(ticketBatch.status,'done',ticketBatch.error)
  assert(ticketBatch.reply.includes(boardResult.reply+' → done'))
  await until("Array.from(document.querySelectorAll('.chat-ticket')).some(el=>el.textContent.includes('Batch card'))")
  console.log('PASS ticket API discovery, access controls, create, move, conflict, chat fallback and live board')
  await close()
  await start()
  const cards = await js("window.api.store.load().then(data=>data.tickets)")
  assert(cards.some(t=>t.title==='Board API card' && t.status==='done'))
  assert(cards.some(t=>t.title==='Batch card') && !cards.some(t=>t.title==='Must roll back'))
  console.log('PASS ticket API rollback and restart')

  await call('saveAccount',{id:'one',name:'one',provider:'custom',host:'',remoteFolder:'',profile:'',executable:adapter})
  await openChat()
  // The saved chat tab can mount before the out-of-band account write finishes.
  await js("window.dispatchEvent(new Event('focus'))")
  await js("document.querySelector('.toggle-tickets[aria-controls]').click()")
  await until("!document.querySelector('#chat-tickets-list').offsetHeight")
  const live = await call('createThread','test')
  const liveTurns = "(await window.api.chat.history("+JSON.stringify(live.id)+"))"
  const liveRow = "Array.from(document.querySelectorAll('.history-item')).find(el=>el.textContent==='defer worker')"
  await call('start',{...request('live-default','one','defer worker'),threadId:live.id,ticketId:''})
  await until(liveTurns+".some(t=>t.reply.includes('Planning') && t.status==='running')")
  await until("!!"+liveRow)
  await js(liveRow+".click()")
  await until(liveRow+"?.getAttribute('aria-pressed')==='true'")
  await js("document.querySelector('.worker-choice').click()")
  await until("!!document.querySelector('.worker-edit')")
  await js("document.querySelector('.worker-edit').click()")
  const customGroup = "Array.from(document.querySelectorAll('.model-columns nav button')).find(el=>el.textContent.includes('Custom CLI'))"
  await until("!!"+customGroup)
  await js(customGroup+".click()")
  await until("!!document.querySelector('.profile-choice option[value=two]')")
  await js("{const s=document.querySelector('.profile-choice select');s.value='two';s.dispatchEvent(new Event('change',{bubbles:true}))}")
  await js("document.querySelector('.model-manual').click()")
  await js("{const input=document.querySelector('.model-custom input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'worker-model');input.dispatchEvent(new Event('input',{bubbles:true}))}")
  await js("document.querySelector('.model-custom').requestSubmit()")
  const chosen = "document.querySelector('.worker-choice')?.title.includes('worker-model')"
  await until(chosen)
  writeFileSync(join(profile,'worker-chosen'),'go')
  await until(liveTurns+".filter(t=>t.kind==='subsession-result').length===2 && !"+liveTurns+".some(t=>t.status==='running')")
  const workers = (await call('threads','test')).filter(t=>t.parentId===live.id)
  assert.equal(workers.length,2)
  await until("document.querySelectorAll('.chat-turn:first-of-type .child-link').length===2")
  for (const w of workers) {
    const [job] = await call('history',w.id)
    assert.equal(job.accountId,'two')
    assert.equal(job.model,'worker-model')
  }
  await until(liveRow+".closest('.history-branch').querySelectorAll('.history-row[data-child=true]').length===2")
  assert(await js("Array.from(document.querySelectorAll('.chat-tickets .history-row')).every(el=>el.offsetHeight<=32 && getComputedStyle(el).borderTopWidth==='0px')"))
  // Close the window normally so Chromium persists local preferences.
  assert.equal(await js("localStorage.getItem('stub-hide-chat-tickets-test')"),'1')
  assert.equal(await js("document.querySelectorAll('.child-link .worker-badge').length>=2"),true)
  await js("document.querySelector('.child-link').click()")
  await until("document.querySelector('.agent-choice')?.textContent.includes('worker-model') && !!document.querySelector('.worker-choice')")
  await js(liveRow+".click()")
  await until(chosen)
  await closeWindow()
  await start()
  await openChat()
  await until("!!"+liveRow)
  assert.equal(await js("localStorage.getItem('stub-hide-chat-tickets-test')"),'1')
  assert.equal(await js("document.querySelector('#chat-tickets-list').offsetHeight"),0)
  await js("document.querySelector('.toggle-tickets[aria-controls]').click()")
  await until("document.querySelector('#chat-tickets-list').offsetHeight>0")
  await js(liveRow+".click()")
  await until(chosen)
  await js("{const box=document.querySelector('.chat-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(box,'answer directly');box.dispatchEvent(new Event('input',{bubbles:true}))}")
  await until("!!document.querySelector('.chat-submit:not(:disabled)')")
  await js("document.querySelector('.chat-submit').click()")
  const direct = await until(liveTurns+".find(t=>t.message==='answer directly' && t.status!=='running')")
  assert.equal(direct.status,'done',direct.error)
  assert.equal(direct.reply,'Default worker-model')
  assert(!direct.childId && await js(chosen))
  console.log('PASS compact history, hidden tickets, live worker selection, two delegated tasks and optional default across restart')
  if (process.env.STUB_TEST_API) await checkEndpoint()
} finally { await close() }

async function openChat() {
  // The saved tab can be active before its lazy component has mounted.
  await until("!!document.querySelector('.term-toggle')")
  await js("if (document.querySelector('.term-toggle:not(.board-toggle)').getAttribute('aria-pressed') === 'false') document.querySelector('.term-toggle:not(.board-toggle)').click()")
  await until("!!document.querySelector('.ticket-chat')")
}

async function checkEndpoint() {
  const credential='fixture-token-'+Date.now()
  const traffic=[]
  const server=httpServer(async(req,res)=>{
    let input=''
    for await(const part of req) input+=part
    traffic.push({auth:req.headers.authorization,url:req.url,input})
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify(req.method==='GET'?{data:[{id:'sample-model'}]}:{choices:[{message:{content:'API local response'}}]}))
  }).listen(0,'127.0.0.1')
  await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port+'/v1'
  const fill=(selector,value)=>js("(()=>{const e=document.querySelector("+JSON.stringify(selector)+");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,"+JSON.stringify(value)+");e.dispatchEvent(new Event('input',{bubbles:true}))})()")
  try {
    await js("document.querySelector('.chat-actions > button:last-child').click()")
    await until("!!document.querySelector('.manage-connections')")
    await js("document.querySelector('.manage-connections').click()")
    await until("!!document.querySelector('.add-api')")
    await js("document.querySelector('.add-api').click()")
    await until("document.querySelector('.api-preset select')?.options.length>=7")
    await js("const pickApi=document.querySelector('.api-preset select');pickApi.value='custom';pickApi.dispatchEvent(new Event('change',{bubbles:true}))")
    await until("document.querySelector('.api-address input')?.readOnly===false")
    await fill('.api-address input',base)
    await fill('.connection-layout input[type=password]',credential)
    await fill('.connection-layout input[maxlength="180"]','sample-model')
    await js("document.querySelector('.connection-layout form').requestSubmit()")
    await until("!document.querySelector('.connection-layout') || document.querySelector('.connection-layout [role=alert]')?.textContent")
    const accounts=await call('accounts')
    const endpoint=accounts.find(a=>a.api?.baseUrl===base)
    assert(endpoint,'API connection should be saved')
    assert(!JSON.stringify(accounts).includes(credential))
    await until("document.querySelector('.agent-choice')?.dataset.account==="+JSON.stringify(endpoint.id))
    assert(!await js("!!document.querySelector('.worker-choice, .worker-selection, .model-quota')"))
    const sendApi=async message=>{
      await js("const fieldApi=document.querySelector('.chat-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(fieldApi,"+JSON.stringify(message)+");fieldApi.dispatchEvent(new Event('input',{bubbles:true}))")
      await until("!!document.querySelector('.chat-submit:not(:disabled)')")
      await js("document.querySelector('.chat-submit').click()")
      await until("Array.from(document.querySelectorAll('.chat-reply')).at(-1)?.textContent==='API local response'")
    }
    await sendApi('test synthetic provider')
    assert(traffic.some(r=>r.url==='/v1/chat/completions' && r.auth==='Bearer '+credential && r.input.includes('test synthetic provider')))
    assert(!traffic.some(r=>r.input.includes(credential)||r.input.includes('STUB_API_TOKEN')||r.input.includes('STUB_FORK')))
    assert(!await js("JSON.stringify(localStorage).includes("+JSON.stringify(credential)+")"))
    await close()
    await start()
    await openChat()
    assert.equal(await call('signedIn',endpoint.id),true)
    assert.equal((await call('catalog',endpoint.id))[0].id,'sample-model')
    await call('saveEndpoint',{...endpoint,api:{...endpoint.api,model:''}},'')
    assert.equal((await call('catalog',endpoint.id))[0].id,'sample-model')
    assert(traffic.some(r=>r.url==='/v1/models' && r.auth==='Bearer '+credential))
    await call('removeAccount',endpoint.id)
    assert(!(await call('accounts')).some(a=>a.id===endpoint.id))
    console.log('PASS API form, encrypted key across restart, chat, model catalog and deletion')
  } finally {server.closeAllConnections();server.close()}
}
