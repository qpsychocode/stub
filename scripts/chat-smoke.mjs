// Run after npm run build. All tickets, profiles and subprocess fixtures belong to this temporary instance.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import electron from 'electron'

const profile = mkdtempSync(join(tmpdir(), 'stub-chat-test-'))
const adapter = join(profile, process.platform === 'win32' ? 'adapter.cmd' : 'adapter')
const fixture = join(profile, 'fixture.cjs')
writeFileSync(fixture, "let input=''; process.stdin.setEncoding('utf8').on('data',d=>input+=d).on('end',()=>{const t=JSON.parse(input.slice(input.indexOf('\\n')+1));if(t.user==='wait'){process.stdout.write('partial');setTimeout(()=>process.exit(0),10000)}else console.log([process.env.STUB_MODEL,t.user,t.history.map(h=>h.assistant).join('|')].join('/'))})")
writeFileSync(adapter, process.platform === 'win32' ? '@echo off\r\n"' + process.execPath + '" "' + fixture + '"\r\n' : '#!/bin/sh\nexec "' + process.execPath + '" "' + fixture + '"\n', {mode:0o700})
const probe = join(profile, 'profile.cjs')
const profileCli = join(profile, process.platform === 'win32' ? 'profile.cmd' : 'profile-cli')
writeFileSync(probe, `
  if (process.argv[2] === 'debug') { console.log('{"models":[]}'); process.exit(0) }
  let input = ''
  process.stdin.setEncoding('utf8').on('data', chunk => input += chunk).on('end', () => {
    if (!input) return console.log('{"models":[]}')
    const turn = JSON.parse(input.slice(input.indexOf('\\n') + 1))
    const name = require('node:fs').readFileSync(require('node:path').join(process.env.CODEX_HOME, 'test-account'), 'utf8')
    console.log(JSON.stringify({name, previous: turn.history.at(-1)?.user}))
  })
`)
writeFileSync(profileCli, process.platform === 'win32' ? '@echo off\r\n"' + process.execPath + '" "' + probe + '" %*\r\n' : '#!/bin/sh\nexec "' + process.execPath + '" "' + probe + '" "$@"\n', {mode:0o700})
const base = {projectId:'test',status:'todo',source:'manual',order:0,createdAt:Date.now(),updatedAt:Date.now(),sentTo:[],body:'Use no tools. Only answer the current message.'}
writeFileSync(join(profile,'stub-data.json'), JSON.stringify({projects:[{id:'test',name:'Harness'}],tickets:[
  {...base,id:'a',key:'T-001',title:'Проверка передачи контекста'}, {...base,id:'b',key:'T-002',title:'Независимый тикет',order:1}
]}))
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
  app = spawn(binary, [...(process.env.STUB_TEST_BINARY ? [] : ['.']), '--user-data-dir='+profile, '--remote-debugging-port='+port], {env,windowsHide:true,stdio:['ignore','ignore','pipe']})
  app.stderr.resume()
  for (let i=0;i<150;i++) {
    if (app.exitCode !== null) throw Error('STUB exited before opening the test window')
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
async function close() {
  if (app && app.exitCode === null && app.signalCode === null) {
    const exited = once(app,'exit')
    app.kill()
    await exited
  }
  ws?.close()
}
const call = (name,...args)=>js('window.api.chat.'+name+'('+args.map(arg=>JSON.stringify(arg)).join(',')+')')
const request = (id,accountId,message,model='')=>({id,ticketId:'a',accountId,model,message})
const finished = (id,timeout)=>until("(await window.api.chat.history('a')).find(t=>t.id==="+JSON.stringify(id)+" && t.status!=='running')",timeout)
try {
  await start()
  assert(existsSync(join(profile,'stub.db')))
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
  console.log('PASS discovered desktops: '+installed.join(', ')+'; terminal agents: '+Object.keys(available).filter(k=>available[k]&&k!=='shell').join(', ')+'; chat agents: '+providers.join(', '))
  await call('saveAccount',{id:'remote-test',name:'SSH test',provider:'antigravity',host:'test-agent',remoteFolder:'/project',profile:'',executable:''})
  assert((await call('accounts')).some(a=>a.id==='remote-test'))
  await call('removeAccount','remote-test')
  for (const id of ['one','two']) await call('saveAccount',{id,name:id,provider:'custom',host:'',remoteFolder:'',profile:'',executable:adapter})
  await until("!!document.querySelector('.term-toggle')")
  await js("document.querySelector('.term-toggle').click()")
  await until("document.querySelector('.chat-ticket') && document.querySelector('.chat-tools select')?.options.length>="+(providers.length+2))
  await js("const pick=document.querySelector('.chat-tools select'); pick.value='one';pick.dispatchEvent(new Event('change',{bubbles:true}));const box=document.querySelector('.chat-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(box,'hello');box.dispatchEvent(new Event('input',{bubbles:true}))")
  await until("!document.querySelector('.chat-submit').disabled")
  await js("document.querySelector('.chat-submit').click()")
  await until("document.querySelector('.chat-reply')?.textContent==='/hello/'")
  await call('start',request('second','two','again','model-b'))
  assert.equal((await finished('second')).reply,'model-b/again//hello/')
  assert.deepEqual(await call('history','b'),[])
  await call('start',request('second','two','again','model-b'))
  assert.equal((await call('history','a')).length,2)
  await assert.rejects(call('start',request('second','two','changed')),/ID already in use/)
  await call('start',request('paused','one','wait'))
  await assert.rejects(call('start',request('busy','two','new')),/active turn/)
  await until("(await window.api.chat.history('a')).at(-1)?.reply==='partial'")
  await call('stop','a','paused')
  assert.equal((await finished('paused')).status,'interrupted')
  await call('removeAccount','one')
  await call('saveAccount',{id:'broken',name:'Broken CLI',provider:'custom',host:'',profile:'',remoteFolder:'',executable:join(profile,'missing-cli')})
  await call('start',{...request('missing','broken','run'),ticketId:'b'})
  assert.equal((await call('history','b'))[0].status,'error')
  await call('removeAccount','broken')
  await call('start',request('crash','two','wait'))
  await until("(await window.api.chat.history('a')).at(-1)?.reply==='partial'")
  // Simulate a crash after the partial answer reached SQLite. The fixture also exits on its own.
  await close()
  await start()
  assert.equal((await call('history','a')).at(-1).status,'interrupted')
  assert.equal((await call('history','a'))[0].accountName,'one')
  assert(!(await call('accounts')).some(a=>a.id==='one'))
  console.log('PASS desktop composer, account handoff, ticket isolation, deduplication, stop, restart and history')
  for (const id of (process.env.STUB_TEST_PROVIDERS||'').split(',').filter(Boolean)) {
    const models = await call('models',id).catch(e=>{ console.log(id+' catalog: '+e.message.slice(0,200));return [] })
    const turnId = 'live-'+id
    await call('start',request(turnId,id,'Use no tools. Reply with exactly STUB_OK.'))
    const turn = await finished(turnId,180000)
    console.log(JSON.stringify({provider:id,models:models.length,status:turn.status,matched:turn.reply.includes('STUB_OK'),error:turn.error.slice(-300)}))
  }
  await until("!!document.querySelector('.term-toggle')")
  if (!await js("!!document.querySelector('.ticket-chat')")) await js("document.querySelector('.term-toggle').click()")
  await until("document.querySelector('.chat-tools select')?.options.length>="+(providers.length+1))
  if (process.env.STUB_TEST_PICTURE) {
    await until("!!document.querySelector('.chat-reply')")
    writeFileSync(process.env.STUB_TEST_PICTURE,Buffer.from((await rpc('Page.captureScreenshot',{format:'png'})).data,'base64'))
  }
  const saved = []
  for (const [i,name] of ['Personal fixture','Work fixture'].entries()) {
    await js("document.querySelector('.chat-actions button:last-child').click()")
    await until("!!document.querySelector('.connection-layout form')")
    assert(await js("!!document.querySelector('.connection-layout h3 .socket-logo')"))
    await js(i ? "document.querySelector('.add-account').click()" : "document.querySelector('.connection-layout aside > button').click()")
    await until("document.querySelector('.connection-layout form select')?.value==='codex'")
    if (i) assert.equal(await js("document.querySelector('.connection-layout form select:last-of-type option:checked[value=create]')?.value"),'create')
    await js(`(() => {
      const form = document.querySelector('.connection-layout form')
      const profile = form.querySelector('option[value=create]').parentElement
      profile.value='create'; profile.dispatchEvent(new Event('change',{bubbles:true}))
      const inputs = form.querySelectorAll('input')
      for (const [index,value] of [[0,${JSON.stringify(name)}],[inputs.length-1,${JSON.stringify(profileCli)}]]) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(inputs[index],value)
        inputs[index].dispatchEvent(new Event('input',{bubbles:true}))
      }
      form.requestSubmit()
    })()`)
    await until("!document.querySelector('.connection-layout')")
    const account = (await call('accounts')).find(a => a.name === name)
    assert(account && existsSync(account.profile))
    assert.equal(await js("document.querySelector('.chat-tools select').value"), account.id)
    await until("document.querySelector('.chat-account-label img')?.naturalWidth > 0")
    writeFileSync(join(account.profile,'test-account'),name)
    await call('start',request('profile-'+i,account.id,'profile '+i))
    const turn = await finished('profile-'+i)
    assert.equal(turn.status,'done',turn.error)
    const result = JSON.parse(turn.reply)
    assert.equal(result.name,name)
    if (i) assert.equal(result.previous,'profile 0')
    saved.push(account)
  }
  assert.notEqual(saved[0].profile,saved[1].profile)
  await close()
  await start()
  const restored = await call('accounts')
  for (const account of saved) assert.deepEqual(restored.find(a => a.id === account.id),account)
  await until("!!document.querySelector('.term-toggle')")
  if (!await js("!!document.querySelector('.ticket-chat')")) await js("document.querySelector('.term-toggle').click()")
  await until("document.querySelector('.chat-tools select')?.value==="+JSON.stringify(saved[1].id))
  const server = {...saved[0],id:'remote-second',host:'worker@agent',sshPort:2222,remoteFolder:'/project',profile:'/profile',executable:''}
  await call('saveAccount',server)
  await assert.rejects(call('saveAccount',{...server,container:'wrong'}))
  await assert.rejects(call('saveAccount',{...server,sshPort:70000}))
  await assert.rejects(call('saveAccount',server,true))
  assert.deepEqual((await call('accounts')).find(a=>a.id===server.id),server)
  console.log('PASS two Codex profiles created in UI, independent CLI logins, shared ticket history, saved SSH settings and restart')
  if (process.env.STUB_TEST_SCAN) {
    const before = await call('accounts')
    const results = await call('discover','')
    const current = results.find(a=>a.provider==='claude' && !a.profile)
    const second = results.find(a=>a.provider==='claude' && a.profile===env.CLAUDE_CONFIG_DIR)
    assert(current && second)
    if (process.env.STUB_EXPECT_PROFILE) assert(results.some(a=>a.profile.endsWith(process.env.STUB_EXPECT_PROFILE)))
    await assert.rejects(call('discover','-oProxyCommand=invalid'))
    await js("document.querySelector('.chat-actions button:last-child').click()")
    await until("!!document.querySelector('.find-connections')")
    await js("document.querySelector('.find-connections').click()")
    await until("!!document.querySelector('.discovered-list label')")
    assert(await js("Array.from(document.querySelectorAll('.discovered-list legend')).every(el => el.querySelector('.socket-logo'))"))
    await js("Array.from(document.querySelectorAll('.discovered-list label')).find(l=>l.textContent.includes('second claude')).click()")
    await js("document.querySelector('.discover-connections footer .is-primary').click()")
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
    await js("const pick=document.querySelector('.chat-tools select'); pick.value='codex';pick.dispatchEvent(new Event('change',{bubbles:true}))")
    await until("document.querySelectorAll('.chat-actions button').length===2")
    await js("document.querySelector('.chat-actions button').click()")
    await until("document.querySelector('.term-tab-open')?.textContent.includes('Codex') && !!document.querySelector('.term-stage .xterm')")
    if (process.env.STUB_TEST_DISCOVERY_FIXTURE) await until("Array.from(document.querySelectorAll('.term-launch')).some(el=>el.textContent==='Gemini CLI')")
    await js("document.querySelector('.term-tab-close').click()")
    console.log('PASS selected account in native terminal')
  }
} finally { await close() }
