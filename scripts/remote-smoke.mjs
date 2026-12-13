// Node 24, loopback and an in-memory board. The client uses WebCrypto as an
// independent implementation of the protocol in ios/STUB/Connection.swift.
import assert from 'node:assert/strict'
import { randomUUID, randomBytes, subtle } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeBackup } from '../src/main/backup.ts'
import { RemoteHost } from '../src/main/remote-host.ts'
import { remoteWorkspace } from '../src/main/remote-workspace.ts'
import { TicketApi } from '../src/main/ticket-api.ts'

async function phone(qr) {
  const [version,ip,port,id,pub] = qr.split('|')
  assert.equal(version,'stub1')
  assert.equal(ip,'127.0.0.1')
  const url = 'http://'+ip+':'+port+'/v1'
  const desktop = await subtle.importKey('raw',Buffer.from(pub,'base64'),'X25519',false,[])
  const key = await subtle.generateKey('X25519',true,['deriveBits'])
  const publicKey = Buffer.from(await subtle.exportKey('raw',key.publicKey)).toString('base64')
  const shared = await subtle.deriveBits({name:'X25519',public:desktop},key.privateKey,256)
  const base = await subtle.importKey('raw',shared,'HKDF',false,['deriveBits'])
  const secret = await subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt:Buffer.from(id),info:Buffer.from('STUB Remote v1')},base,256)
  const digest = Buffer.from(await subtle.digest('SHA-256',secret))
  const code = String(digest.readUIntBE(0,3) % 1000000).padStart(6,'0')
  const aes = await subtle.importKey('raw',secret,'AES-GCM',false,['encrypt','decrypt'])
  const prepare = async req=>{
    const {challenge} = await (await fetch(url+'/challenge',{headers:{connection:'close'}})).json()
    const nonce = randomBytes(12)
    const context = id+'/'+challenge
    const aad = Buffer.from('STUB1/request/'+context)
    const data = await subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:aad},aes,Buffer.from(JSON.stringify(req)))
    const box = Buffer.concat([nonce,Buffer.from(data)]).toString('base64')
    return {challenge,id,box,publicKey}
  }
  const submit = async payload=>{
    const res = await fetch(url+'/request',{method:'POST',headers:{'content-type':'application/json',connection:'close'},body:JSON.stringify(payload)})
    if (res.status !== 200) return res.status
    const {box} = await res.json()
    const raw = Buffer.from(box,'base64')
    const nonce = Buffer.from(payload.box,'base64').subarray(0,12).toString('base64')
    const aad = Buffer.from('STUB1/response/'+id+'/'+payload.challenge+'/'+nonce)
    const plain = await subtle.decrypt({name:'AES-GCM',iv:raw.subarray(0,12),additionalData:aad},aes,raw.subarray(12))
    return JSON.parse(Buffer.from(plain).toString('utf8'))
  }
  return {code,url,id,prepare,submit,run:async req=>submit(await prepare(req))}
}

const db = new DatabaseSync(':memory:')
db.exec('CREATE TABLE tickets(id TEXT PRIMARY KEY,data TEXT,deleted_at INTEGER);'+
  'CREATE TABLE chat_threads(id TEXT PRIMARY KEY,projectId TEXT);'+
  'CREATE TABLE chat_turns(id TEXT PRIMARY KEY,conversation TEXT,state TEXT,data TEXT)')
const board = {projects:[{id:'p',name:'Проект',folder:'PRIVATE'},{id:'q',name:'Other'}],tickets:[],seq:0,activeProjectId:'p'}
let events = 0, grant, profile = 'config 1', stopped = ''
const store = {readBoard:()=>board,editBoard:fn=>{
  const result = fn(board)
  for (const t of board.tickets) db.prepare('INSERT OR REPLACE INTO tickets VALUES(?,?,NULL)').run(t.id,JSON.stringify(t))
  return result
}}
const tickets = new TicketApi(store,()=>events++,async()=>false)
const threads = []
const actions = []
let controlState = 'active'
const chat = {
  threads:id=>threads.filter(t=>t.projectId===id),thread:id=>threads.find(t=>t.id===id),
  account:id=>({id,name:'Test Agent',executable:'PRIVATE'}),
  queueControl:()=>controlState,
  queueMode:(_,t)=>t.queueEditing || t.afterSuccess || controlState==='paused' ? undefined : 'steer',
  async queueChange(thread,action) {
    await new Promise(resolve=>setImmediate(resolve))
    actions.push({thread,action})
    if(action.now) throw Error('STUB_DELIVERY_UNKNOWN')
  },
  start:r=>{
    assert.equal(r.model,'')
    assert.equal(r.accountId,'fixed')
    assert.equal(r.enqueue,true)
    assert(!r.worker && !r.executable)
    if (chat.thread(r.threadId)) {
      db.prepare('INSERT INTO chat_turns VALUES(?,?,?,?)').run(r.id,r.threadId,'queued',JSON.stringify({...r,status:'queued'}))
      return
    }
    const t = {id:r.threadId,projectId:r.newThreadProject,title:'Ответ',ticketId:r.ticketId,updated:Date.now(),brief:'PRIVATE'}
    threads.push(t)
    db.prepare('INSERT INTO chat_threads VALUES(?,?)').run(t.id,t.projectId)
    db.prepare('INSERT INTO chat_turns VALUES(?,?,?,?)').run(r.id,t.id,'running',JSON.stringify({
      ...r,status:'running',reply:'Partial',ticketContext:'PRIVATE',steps:[
        {kind:'thinking',title:'PRIVATE',detail:'PRIVATE'}, {kind:'status',commentary:true,title:'PRIVATE',detail:'PRIVATE'},
        {kind:'tool',title:'Shell',detail:'npm test PRIVATE',output:'PRIVATE',status:'running'}
      ],error:'PRIVATE',attachments:['PRIVATE']
    }))
  },stop:(_,turn)=>{stopped=turn}
}
const options = {
  port:0,load:()=>grant,save:g=>grant=g,profile:id=>id==='fixed'?profile:undefined,changed:()=>{},
  handle:remoteWorkspace({db,chat,tickets,readBoard:store.readBoard,changed:()=>events++})
}
let host = new RemoteHost(options)
const enable = {kind:'on',address:'127.0.0.1'}
const hello = {kind:'hello'}, sync = {kind:'sync',project:'p'}
try {
  const unavailable = new RemoteHost({...options,load:async()=>{throw Error('locked')}})
  assert.equal((await unavailable.action(enable)).unavailable,'storage')
  assert(!unavailable.status().address)
  assert.equal((await unavailable.action({kind:'revoke'})).unavailable,undefined)
  unavailable.close()
  assert(!host.status().address)
  assert.equal((await host.action({kind:'on',address:'0.0.0.0'})).unavailable,'listen')
  const first = await host.action(enable)
  const old = await phone(first.invitation.qr)
  assert.equal((await fetch(old.url+'/challenge',{headers:{origin:'https://example.test',connection:'close'}})).status,403)
  assert.equal((await fetch(old.url+'/request',{method:'POST',headers:{'content-type':'application/json',connection:'close'},body:'{'})).status,403)
  const waiting = await old.prepare(hello)
  const now = Date.now
  try {
    Date.now = ()=>now()+16000
    assert.equal(await old.submit(waiting),403)
    Date.now = ()=>now()+121000
    assert.equal(await old.run(hello),403)
  } finally { Date.now = now }
  await host.action({kind:'cancel'})
  assert.equal(await old.run(hello),403)
  const invite = (await host.action({kind:'invite'})).invitation
  const client = await phone(invite.qr)
  const second = await phone(invite.qr)
  assert.equal(await client.run(sync),403)
  assert.deepEqual(await client.run(hello),{pending:true})
  assert.equal(await second.run(hello),403)
  assert.equal(host.status().invitation.code,client.code)
  assert.equal((await host.action({kind:'approve',id:invite.id,code:'wrong'})).unavailable,'expired')
  assert(!grant)
  const pendingHello = await client.prepare(hello)
  const premature = await client.prepare(sync)
  assert.equal((await host.action({kind:'approve',id:invite.id,code:client.code})).paired.id,invite.id)
  assert.deepEqual(await client.submit(pendingHello),{ok:true})
  assert.equal(await client.submit(pendingHello),403)
  assert.equal(await client.submit(premature),403)
  assert(!JSON.stringify(host.status()).includes(grant.key))
  const folder = mkdtempSync(join(tmpdir(),'stub-phone-check-'))
  try {
    db.exec('CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)')
    db.prepare('INSERT INTO meta VALUES(?,?)').run('remotePhone',grant.key)
    const snapshot = join(folder,'board.sqlite')
    writeBackup(db,snapshot)
    assert(!readFileSync(snapshot).includes(grant.key))
    assert.equal(db.prepare("SELECT value FROM meta WHERE key='remotePhone'").get().value,grant.key)
  } finally { rmSync(folder,{recursive:true,force:true}) }
  assert.deepEqual(await client.run(hello),{ok:true})
  assert.equal(await second.run(hello),403)
  const {board:before} = await client.run(sync)
  assert.equal(before.agentAccess,'')
  assert.equal((await client.run({kind:'run',path:'x'})).error,'invalid')
  assert.equal((await client.run({...sync,thread:123})).error,'invalid')
  assert.deepEqual(before.projects[0],{id:'p',name:'Проект'})
  assert.deepEqual(await client.run({...sync,revision:before.revision}),{unchanged:true})
  assert.equal((await client.run({...sync,project:'q',revision:before.revision})).board.project,'q')
  const create = {kind:'ticket',project:'p',id:randomUUID(),title:'Привет 👋',body:'Body',status:'todo'}
  const packet = await client.prepare(create)
  const tampered = Buffer.from(packet.box,'base64')
  tampered[13] ^= 1
  assert.equal(await client.submit({...packet,box:tampered.toString('base64')}),403)
  assert.equal(events,0)
  const card = (await client.submit(packet)).ticket
  assert.equal(card.id,create.id)
  assert.equal(card.key,'T-001')
  assert.equal(await client.submit(packet),403)
  assert.equal((await client.run(create)).ticket.id,card.id)
  assert.equal(events,1)
  const edit = {...create,id:randomUUID(),key:card.id,status:'doing',ifUpdatedAt:card.updatedAt}
  assert.equal((await client.run(edit)).ticket.status,'doing')
  assert.equal((await client.run({...edit,status:'done'})).error,'conflict')
  assert.equal((await client.run({...edit,project:'q'})).error,'missing')
  assert.equal((await client.run({...create,id:randomUUID(),status:'delete'})).error,'invalid')
  assert.equal((await client.run({...create,id:randomUUID(),project:'missing'})).error,'missing')
  const send = {kind:'send',project:'p',id:randomUUID(),thread:randomUUID(),create:true,ticket:card.id,message:'Read',accountId:'other',executable:'bad',model:'other'}
  assert.equal((await client.run(send)).error,'denied')
  assert.equal((await host.action({kind:'agent',account:'missing'})).unavailable,'profile')
  await host.action({kind:'agent',account:'fixed'})
  assert.equal((await client.run(send)).error,'denied')
  const firstAccess = (await client.run(sync)).board
  await host.action({kind:'agent',account:''})
  await host.action({kind:'agent',account:'fixed'})
  const refreshed = (await client.run({...sync,revision:firstAccess.revision})).board
  assert.notEqual(firstAccess.agentAccess,refreshed.agentAccess)
  assert.equal((await client.run({...send,agentAccess:firstAccess.agentAccess})).error,'denied')
  send.agentAccess = refreshed.agentAccess
  assert.equal((await client.run({...send,ticket:false})).error,'invalid')
  assert((await client.run(send)).ok)
  const state = (await client.run({...sync,thread:send.thread})).board
  assert.equal(state.agent,'Test Agent')
  assert.equal(state.turns[0].reply,'Partial')
  assert.deepEqual(state.turns[0].progress,['Выполняет тесты'])
  assert.equal(state.threads[0].running,send.id)
  assert.equal(state.threads[0].canStop,true)
  assert(!JSON.stringify(state).includes('PRIVATE'))
  const followup = {...send,id:randomUUID(),message:'Follow up',create:false}
  assert((await client.run(followup)).ok)
  const queued = (await client.run({...sync,thread:send.thread})).board
  assert.deepEqual(queued.turns.map(t=>[t.id,t.status]),[[send.id,'running'],[followup.id,'queued']])
  assert(!JSON.stringify(queued).includes('PRIVATE'))
  const control={kind:'queue',agentAccess:state.agentAccess,project:'p',thread:send.thread,turn:followup.id,
    version:queued.turns[1].queue.version,action:'edit'}
  const fresh=async()=> (await client.run({...sync,thread:send.thread})).board.turns.find(t=>t.id===followup.id)
  assert.equal(queued.turns[1].queue.now,'steer')
  controlState='paused'
  const paused=(await client.run({...sync,thread:send.thread,revision:queued.revision})).board
  assert.equal(paused.turns[1].queue.now,undefined)
  assert.equal(paused.turns[1].queue.version,control.version)
  assert.equal((await client.run({...control,action:'steer',activeId:send.id})).error,'queueChanged')
  controlState='active'
  assert.equal((await client.run({...sync,thread:send.thread,revision:paused.revision})).board.turns[1].queue.now,'steer')
  assert.equal((await client.run({...control,agentAccess:firstAccess.agentAccess})).error,'denied')
  assert.equal((await client.run({...control,project:'q'})).error,'missing')
  assert.equal((await client.run({...control,turn:send.id})).error,'queueChanged')
  assert.equal((await client.run({...control,version:'stale'})).error,'queueChanged')
  assert.equal((await client.run({...control,action:'background'})).error,'queueChanged')
  assert.equal((await client.run({...control,action:'save',message:'no lock'})).error,'queueChanged')
  assert.equal(actions.length,0)
  assert((await client.run({...control,model:'other',accountId:'other',worker:'other',message:'ignore'})).ok)
  assert.deepEqual(actions.at(-1),{thread:send.thread,action:{id:followup.id,edit:'phone',expectedMessage:'Follow up',expectedEdit:undefined}})
  const replaceQueued=extra=>db.prepare('UPDATE chat_turns SET data=? WHERE id=?')
    .run(JSON.stringify({id:followup.id,message:followup.message,accountId:'fixed',model:'',status:'queued',ticketContext:'PRIVATE',...extra}),followup.id)
  replaceQueued({queueEditing:'phone-PRIVATE'})
  const editing=await fresh()
  assert(!!editing.queue.editing && !editing.queue.now && !JSON.stringify(editing).includes('PRIVATE'))
  const save={...control,action:'save',version:editing.queue.version}
  assert.equal((await client.run({...control,action:'remove'})).error,'queueChanged')
  assert.equal((await client.run({...save,message:' '})).error,'invalid')
  assert.equal((await client.run({...save,message:'a'.repeat(16001)})).error,'invalid')
  assert((await client.run({...save,message:'Updated'})).ok)
  assert.equal(actions.at(-1).action.expectedEdit,'phone-PRIVATE')
  assert.equal(actions.at(-1).action.message,'Updated')
  for(const restricted of [{accountId:'other'},{queueEditing:'desktop-PRIVATE'},{queueSending:true},
    {attachments:[{id:'PRIVATE'}]},{queuedWorker:{accountId:'other'}},{message:'x'.repeat(16001)}]) {
    replaceQueued(restricted)
    assert(!(await fresh()).queue)
    assert.equal((await client.run(control)).error,'denied')
  }
  replaceQueued({message:'changed on desktop'})
  assert.equal((await client.run({...control,action:'remove'})).error,'queueChanged')
  replaceQueued({})
  assert.equal((await client.run({...control,action:'steer',activeId:send.id})).error,'deliveryUnknown')
  assert.equal(actions.at(-1).action.now,'steer')
  assert.equal(actions.at(-1).action.activeId,send.id)
  assert((await client.run({...control,action:'remove'})).ok)
  assert.equal(actions.at(-1).action.remove,true)
  const secondQueued = {...followup,id:randomUUID(),message:'Next task'}
  assert((await client.run(secondQueued)).ok)
  const shortPage = (await client.run({...sync,thread:send.thread,limit:1})).board
  assert.equal(shortPage.queued,2)
  assert.equal(shortPage.earlier,true)
  assert.deepEqual(shortPage.turns.map(t=>t.id),[send.id,secondQueued.id])
  assert.deepEqual(shortPage.turns[0].progress,['Выполняет тесты'])
  assert.equal((await client.run({...sync,project:'q',thread:send.thread})).board.turns.length,0)
  const stop = {kind:'stop',agentAccess:state.agentAccess,project:'p',thread:send.thread,turn:send.id}
  assert.equal((await client.run({...stop,agentAccess:firstAccess.agentAccess})).error,'denied')
  assert.equal((await client.run({...stop,project:'q'})).error,'missing')
  db.prepare("UPDATE chat_turns SET data=json_set(data,'$.accountId','other','$.reply',?) WHERE id=?").run('🚀'.repeat(48500),send.id)
  assert.equal((await client.run(stop)).error,'denied')
  assert.equal((await client.run(control)).error,'denied')
  assert(!(await fresh()).queue)
  assert.equal((await client.run({...followup,id:randomUUID()})).error,'busy')
  const other = (await client.run({...sync,thread:send.thread})).board
  assert.equal(other.threads[0].canStop,false)
  assert.equal(other.turns[0].clipped,true)
  assert.equal(other.turns[0].reply,'🚀'.repeat(48000))
  assert(!stopped)
  db.prepare("UPDATE chat_turns SET data=json_set(data,'$.accountId','fixed') WHERE id=?").run(send.id)
  assert((await client.run(stop)).ok)
  assert.equal(stopped,send.id)
  profile = 'config 2'
  assert.equal((await client.run(send)).error,'denied')
  const unconsumed = await client.prepare(sync)
  const port = host.status().port
  host.close()
  assert(!host.status().address)
  await assert.rejects(client.run(hello),/fetch failed/)
  host = new RemoteHost({...options,port,load:async()=>grant})
  assert(!host.status().address)
  await host.action(enable)
  assert.equal(await client.submit(unconsumed),403)
  assert.equal((await client.run(sync)).board.agent,'')
  const replace = await phone((await host.action({kind:'invite'})).invitation.qr)
  assert.deepEqual(await replace.run(hello),{pending:true})
  let release
  const saving = new Promise(resolve=>{release=resolve})
  const asyncHost = new RemoteHost({...options,load:()=>({...grant,address:'192.168.10.1'}),save:()=>saving})
  try {
    const changed = await asyncHost.action(enable)
    assert(changed.paired.addressChanged && changed.invitation)
    const newPhone = await phone(changed.invitation.qr)
    assert.deepEqual(await newPhone.run(hello),{pending:true})
    const approval = asyncHost.action({kind:'approve',id:newPhone.id,code:newPhone.code})
    await new Promise(resolve=>setImmediate(resolve))
    assert(!asyncHost.status().paired)
    assert.deepEqual(await newPhone.run(hello),{pending:true})
    release()
    assert.equal((await approval).paired.id,newPhone.id)
    assert.deepEqual(await newPhone.run(hello),{ok:true})
  } finally { release(); asyncHost.close() }
  const shutdown = new RemoteHost({...options,load:async()=>grant})
  const opening = shutdown.action(enable)
  shutdown.close()
  assert(!(await opening).address)
  await host.action({kind:'revoke'})
  assert(!grant && !host.status().address)
  await host.action(enable)
  assert.equal(await client.run(hello),403)
  assert.equal(await replace.run(hello),403)
  const next = await phone(host.status().invitation.qr)
  assert.deepEqual(await next.run(hello),{pending:true})
  await Promise.all([host.action({kind:'approve',id:next.id,code:next.code}),host.action({kind:'revoke'})])
  assert(!grant && !host.status().paired && !host.status().address)
  console.log('PASS remote pairing, approval, expiry, backup, integrity, replay, ticket retry/conflict, streamed chat, agent isolation, restart and revoke')
} finally { host.close(); tickets.close(); db.close() }
