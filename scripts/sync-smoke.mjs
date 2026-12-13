import { rebaseBoard } from '../src/shared/board-rebase.ts'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHmac, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { connect, FolderSync, parseAccount } from '../src/main/sync-folder.ts'
import { initMerge, merge, validate } from '../src/main/sync-merge.ts'
import { PeerSync } from '../src/main/sync-peer.ts'
import createTestnet from 'hyperdht/testnet.js'
import Hyperswarm from 'hyperswarm'
import RPC from 'protomux-rpc'
import { setTimeout as sleep } from 'node:timers/promises'

const root = await mkdtemp(join(tmpdir(),'stub-sync-'))
const shared = join(root,'shared')
const clients = []
const ticket = (d,id='board')=>JSON.parse(d.db.prepare('SELECT data FROM tickets WHERE id=? AND deleted_at IS NULL').get(id)?.data || 'null')
function save(d,patch={}) {
  const t = {id:'board',projectId:'p',key:'T-001',title:'Private task',body:'text',status:'todo',order:-0.5,
    createdAt:101,updatedAt:101,source:'manual',sentTo:[{prompt:'PRIVATE-DEVICE'}],...ticket(d,patch.id),...patch}
  d.db.prepare('INSERT OR REPLACE INTO tickets VALUES(?,?,NULL)').run(t.id,JSON.stringify(t))
}
const snapshot = d=>merge(d.db,d.config.device,[]).snapshot
async function device(code) {
  const config = await connect(shared,code)
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE chat_threads(id TEXT PRIMARY KEY,projectId TEXT,ticketId TEXT DEFAULT '',title TEXT,updated INTEGER DEFAULT 1,
    pinned INTEGER DEFAULT 0,position INTEGER,brief TEXT DEFAULT '',parentId TEXT DEFAULT '',forkContext TEXT DEFAULT '',contextLimit INTEGER DEFAULT 250000);
    CREATE TABLE chat_turns(id TEXT PRIMARY KEY,conversation TEXT,state TEXT,data TEXT);
    CREATE TABLE chat_memory(conversation TEXT PRIMARY KEY,through INTEGER,summary TEXT);
    CREATE TABLE chat_wakeups(parent TEXT, report TEXT);
    CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT,position INTEGER);
    CREATE TABLE tickets(id TEXT PRIMARY KEY,data TEXT,deleted_at INTEGER);
    CREATE TABLE ticket_history(ticket_id TEXT,at INTEGER,action TEXT,data TEXT);
    CREATE TABLE images(id TEXT PRIMARY KEY,png BLOB,created_at INTEGER);
    CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO meta VALUES('syncDevice','test');
    CREATE TABLE chat_accounts(id TEXT,config TEXT);
    INSERT INTO chat_accounts VALUES('cli','PRIVATE-CLI-PATH');
    INSERT INTO projects VALUES('p','Secret project',0); INSERT INTO meta VALUES('seq','0'),('activeProjectId','p');`)
  initMerge(db)
  const files = join(root,config.device)
  const peer = new FolderSync(db,files,config,()=>{})
  const client = {
    db, config, files, peer,
    create: (id='t',parent='')=>db.prepare("INSERT INTO chat_threads(id,projectId,title,parentId) VALUES(?,'p','Sensitive title',?)").run(id,parent),
    add: (id,created=1,threadId='t',attachments=[],status='done')=>{
      const turn = {id,created,threadId,attachments,status,message:'secret chat message',reply:'answer',accountId:'cli',accountName:'CLI',
        host:'PRIVATE-HOST',provider:'codex',ticketContext:'',ticketId:'',error:'',model:'test'}
      db.prepare('INSERT INTO chat_turns VALUES(?,?,?,?)').run(id,threadId,status,JSON.stringify(turn))
    },
    ids: ()=>db.prepare("SELECT id FROM chat_turns WHERE conversation='t' ORDER BY rowid").all().map(row=>row.id),
    del: ()=>db.exec("DELETE FROM chat_turns WHERE conversation='t'; DELETE FROM chat_threads WHERE id='t'"),
    sync: async force=>peer.sync(force)
  }
  clients.push(client)
  return client
}
try {
  await mkdir(shared)
  const a = await device()
  const b = await device(a.config.code)
  const dir = join(shared,'STUB-'+parseAccount(a.config.code).id)
  await assert.rejects(connect(shared,a.config.code+'x'))
  await assert.rejects(connect(root,a.config.code))
  const one=await device(),two=await device(one.config.code)
  one.db.exec("INSERT INTO projects VALUES('q','Empty',1); INSERT INTO meta VALUES('projectData','PRIVATE-FOLDER')")
  const pic = {id:randomUUID(),thumb:'data:image/jpeg;base64,/9j/',width:12,height:15}
  save(one,{images:[pic],dueAt:103})
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB','base64')
  one.db.prepare('INSERT INTO images VALUES(?,?,1)').run(pic.id,png)
  const before = snapshot(one)
  assert(!JSON.stringify(before).includes('PRIVATE-'))
  await one.sync()
  await two.sync()
  assert.equal(ticket(two).dueAt,103)
  assert.deepEqual(ticket(two).sentTo,[])
  assert.deepEqual(Buffer.from(two.db.prepare('SELECT png FROM images').get().png),png)
  assert.equal(two.db.prepare("SELECT name FROM projects WHERE id='q'").get().name,'Empty')
  two.db.exec("UPDATE projects SET name='Renamed' WHERE id='p'")
  save(two,{status:'doing',startedAt:106})
  save(one,{title:'Edited'})
  save(one,{id:'work',key:'T-002'})
  save(two,{id:'home',key:'T-002'})
  await two.sync()
  await one.sync()
  await two.sync()
  assert.equal(ticket(one).status,'doing')
  assert.equal(ticket(two).title,'Edited')
  assert.equal(ticket(one).sentTo[0].prompt,'PRIVATE-DEVICE')
  assert.equal(one.db.prepare("SELECT name FROM projects WHERE id='p'").get().name,'Renamed')
  assert.notEqual(ticket(one,'home').key,ticket(one,'work').key)
  assert.deepEqual(snapshot(one).board,snapshot(two).board)
  one.db.exec("UPDATE tickets SET deleted_at=100 WHERE id='board'; DELETE FROM projects WHERE id='q'")
  await one.sync()
  await two.sync()
  assert.equal(ticket(two),null)
  assert.equal(merge(two.db,two.config.device,[before]).changed,false)
  assert.equal(ticket(two),null)
  assert.equal(two.db.prepare("SELECT count(*) n FROM projects").get().n,1)
  two.db.exec("UPDATE tickets SET deleted_at=NULL WHERE id='board'")
  await two.sync()
  await one.sync()
  assert.equal(ticket(one).title,'Edited')
  const stale = structuredClone(before)
  stale.board.tickets[0].fields.title.clock = 100
  assert.equal(merge(one.db,one.config.device,[stale]).changed,false)
  assert.equal(ticket(one).title,'Edited')
  const unchanged=snapshot(one)
  assert.equal(merge(one.db,one.config.device,[snapshot(two)]).changed,false)
  assert.deepEqual(snapshot(one),unchanged)
  const bad=structuredClone(before)
  bad.board.projects[0].fields.folder=bad.board.projects[0].fields.name
  assert.throws(()=>validate(bad))
  delete bad.board
  validate(bad)
  const base={projects:[{id:'p',name:'p'}],tickets:[ticket(one)],seq:1,activeProjectId:'p'}
  const result=rebaseBoard(base,{...base,tickets:[{...ticket(one),title:'Typing'}]},
    {...base,tickets:[{...ticket(one),status:'done'},ticket(one,'work')],seq:2})
  assert.equal(result.tickets.length,2)
  assert.equal(result.tickets[0].status,'done')
  assert.equal(result.tickets[0].title,'Typing')
  const concurrent = rebaseBoard(base,
    {...base,seq:2,tickets:[...base.tickets,{id:'draft',key:'T-002',projectId:'p'}]},
    {...base,seq:2,tickets:[...base.tickets,{id:'agent',key:'T-002',projectId:'p'}]})
  assert.equal(concurrent.seq,3)
  assert.equal(concurrent.tickets.find(t=>t.id==='draft').key,'T-003')
  assert.equal(concurrent.tickets.find(t=>t.id==='agent').key,'T-002')
  console.log('PASS board field merge, pictures, local privacy, concurrent IDs, tombstones, restore and delayed autosave')
  const left=await device(),right=await device(left.config.code)
  left.db.exec("INSERT INTO projects VALUES('extra','Moved',1)")
  await left.sync()
  await right.sync()
  left.db.exec("UPDATE projects SET position=1-position")
  await left.sync()
  await right.sync()
  assert.equal(right.db.prepare("SELECT id FROM projects WHERE position=0").get().id,'extra')
  right.db.exec("DELETE FROM projects WHERE id='extra'")
  save(left,{projectId:'extra'})
  await right.sync()
  await left.sync()
  await right.sync()
  assert.equal(ticket(right).projectId,'extra')
  assert.equal(right.db.prepare("SELECT name FROM projects WHERE id='extra'").get().name,'Moved')
  console.log('PASS project reorder and concurrent delete versus new ticket')
  a.create()
  const file = {id:randomUUID(),source:'private.txt',name:'private.txt',bytes:12}
  await mkdir(join(a.files,file.id),{recursive:true})
  await writeFile(join(a.files,file.id,file.name),'secret bytes')
  a.add('seed',20,'t',[file])
  a.db.exec(`UPDATE chat_turns SET data=json_set(data,'$.queueSending',json('true'),'$.clarifications',json('["follow-up"]'),
    '$.attachments[0].origin','user','$.attachments[0].clarification',0) WHERE id='seed'`)
  await a.sync()
  await b.sync()
  assert.deepEqual(b.ids(),['seed'])
  const synced=JSON.parse(b.db.prepare("SELECT data FROM chat_turns WHERE id='seed'").get().data)
  assert.equal(synced.queueSending,undefined)
  assert.equal(synced.clarifications[synced.attachments[0].clarification],'follow-up')
  assert.equal(await readFile(join(b.files,file.id,file.name),'utf8'),'secret bytes')
  assert(!b.db.prepare('SELECT data FROM chat_turns').get().data.includes('PRIVATE-HOST'))
  for (const f of await readdir(dir)) {
    const data = await readFile(join(dir,f))
    for (const word of ['secret bytes','private.txt','Sensitive title','Secret project','secret chat message',a.config.code]) assert(!data.includes(word))
  }
  const other = await device()
  await other.sync()
  assert.deepEqual(other.ids(),[])
  console.log('PASS isolated accounts, encrypted history and files, key and directory checks')

  await rename(shared,shared+'-offline')
  a.add('from-a',8)
  b.add('from-b',7)
  b.db.exec("UPDATE chat_threads SET pinned=1; INSERT INTO chat_memory VALUES('t',1,'stale')")
  a.db.exec('UPDATE chat_threads SET contextLimit=500000')
  await assert.rejects(a.sync())
  await rename(shared+'-offline',shared)
  await Promise.all([a.sync(),b.sync()])
  for (const d of [a,b,a,b]) {
    await d.sync()
    assert.deepEqual(d.ids(),['seed','from-b','from-a'])
    assert.equal(d.db.prepare('SELECT pinned FROM chat_threads').get().pinned,1)
    assert.equal(d.db.prepare('SELECT contextLimit FROM chat_threads').get().contextLimit,500000)
    assert.equal(d.db.prepare('SELECT * FROM chat_memory').get(),undefined)
  }
  console.log('PASS offline divergence, causal order, independent metadata, summary invalidation, idempotency')

  a.create('child','t')
  a.add('child1',2,'child')
  a.add('reply',3)
  b.add('pending',4,'t',[],'running')
  await a.sync()
  await b.sync()
  assert(!b.ids().includes('reply'))
  assert(b.ids().includes('pending'))
  assert.equal(b.db.prepare("SELECT parentId FROM chat_threads WHERE id='child'").get().parentId,'t')
  assert.equal(b.db.prepare('SELECT * FROM chat_wakeups').get(),undefined)
  b.db.exec("UPDATE chat_turns SET state='done',data=json_set(data,'$.status','done') WHERE id='pending'")
  await b.sync()
  await a.sync()
  assert.deepEqual(a.ids(),b.ids())
  assert(a.ids().includes('reply') && a.ids().includes('pending'))
  a.create('leaf','child')
  a.add('leaf1',5,'leaf',[],'running')
  b.add('whileBusy',6)
  await b.sync()
  await a.sync()
  assert(!a.ids().includes('whileBusy'))
  a.db.exec("UPDATE chat_turns SET state='done',data=json_set(data,'$.status','done') WHERE id='leaf1'")
  await a.sync()
  await b.sync()
  assert(a.ids().includes('whileBusy'))
  assert.equal(b.db.prepare("SELECT parentId FROM chat_threads WHERE id='leaf'").get().parentId,'child')
  assert.equal(b.db.prepare('SELECT * FROM chat_wakeups').get(),undefined)
  console.log('PASS active stream deferred, nested subsessions copied without launching an agent')

  const c = await device(a.config.code)
  await c.sync()
  a.del()
  b.add('offline')
  await a.sync()
  await b.sync()
  await a.sync()
  await c.sync()
  for (const d of [a,b,c]) assert.deepEqual(d.ids(),['offline'])
  b.del()
  await b.sync()
  await a.sync()
  await c.sync()
  for (const d of [a,b,c]) assert.equal(d.db.prepare("SELECT * FROM chat_threads WHERE id='t'").get(),undefined)
  console.log('PASS delete vs append, stale third replica, full deletion')

  const damaged = join(dir,b.config.device+'.stub')
  const original = await readFile(damaged)
  const corrupt = Buffer.from(original)
  corrupt[18] ^= 1
  await writeFile(damaged,corrupt)
  await assert.rejects(c.sync(true))
  assert.deepEqual(c.db.prepare('SELECT id FROM chat_turns ORDER BY id').all().map(row=>row.id),['child1','leaf1'])
  await writeFile(damaged,original)
  await c.sync(true)
  console.log('PASS tamper rejection and recovery')
  const live=await device()
  const second=await device(live.config.code)
  const make=d=>new PeerSync(d.db,d.files,{...d.config,folder:''},()=>{},()=>{},0)
  const x=make(live),y=make(second),z=make(other)
  try {
    live.create()
    save(live,{images:[pic]})
    live.db.prepare('INSERT INTO images VALUES(?,?,1)').run(pic.id,png)
    await mkdir(join(live.files,file.id),{recursive:true})
    await writeFile(join(live.files,file.id,file.name),'secret bytes')
    live.add('common',10,'t',[file])
    const host=await x.endpoint()
    assert.equal((await z.sync(true,host)).devices,1)
    assert.deepEqual(other.ids(),[])
    assert.equal((await y.sync(true,host)).devices,2)
    assert.deepEqual(second.ids(),['common'])
    assert.equal(await readFile(join(second.files,file.id,file.name),'utf8'),'secret bytes')
    assert.deepEqual(Buffer.from(second.db.prepare('SELECT png FROM images').get().png),png)
    assert.equal(ticket(second).title,'Private task')
    save(live,{body:'only ticket changed'})
    await y.sync()
    assert.equal(ticket(second).body,'only ticket changed')
    live.add('work',13)
    second.add('home',12)
    await Promise.all([x.sync(),y.sync()])
    await x.sync()
    await y.sync()
    assert.deepEqual(live.ids(),['common','home','work'])
    assert.deepEqual(second.ids(),live.ids())
    second.del()
    await x.sync()
    assert.deepEqual(live.ids(),[])
    console.log('PASS live bidirectional peer transfer, encrypted attachment, foreign account rejection, delete')
  } finally { x.close(); y.close(); z.close() }

  // Only Windows can dial the Mac. The reverse route must work for all
  // objects, not just for presence. No broadcasts or Internet fallback here.
  const win=await device(),mac=await device(win.config.code)
  const w=make(win),m=make(mac)
  w.local={name:'Office-PC',system:'Windows'}
  m.local={name:'MacBook',system:'macOS'}
  try {
    const endpoint=await m.endpoint()
    await w.endpoint()
    await new Promise(resolve=>w.server.close(resolve))
    win.create()
    win.add('windows',1,'t',[file])
    await mkdir(join(win.files,file.id),{recursive:true})
    await writeFile(join(win.files,file.id,file.name),'secret bytes')
    save(win,{images:[pic]})
    win.db.prepare('INSERT INTO images VALUES(?,?,1)').run(pic.id,png)
    mac.create()
    mac.add('mac',2)
    // Older builds can pull but do not know how to offer a reverse channel.
    const offer=w.offerReverse
    w.offerReverse=async()=>{}
    assert.equal((await w.sync(true,endpoint)).devices,2)
    const legacy=await m.sync()
    assert.equal(legacy.devices,1)
    assert.equal(legacy.incomingOnly,true)
    assert.deepEqual(mac.ids(),['mac'])
    w.offerReverse=offer
    assert.equal((await w.sync()).devices,2)
    const connected=await m.sync()
    assert.equal(connected.devices,2)
    assert.equal(connected.incomingOnly,false)
    assert.deepEqual(w.deviceList.map(d=>[d.name,d.system,d.via]),[['Office-PC','Windows','self'],['MacBook','macOS','lan']])
    assert.deepEqual(m.deviceList.map(d=>[d.name,d.system,d.via]),[['MacBook','macOS','self'],['Office-PC','Windows','lan']])
    assert.deepEqual(mac.ids(),win.ids())
    assert.equal(await readFile(join(mac.files,file.id,file.name),'utf8'),'secret bytes')
    assert.deepEqual(Buffer.from(mac.db.prepare('SELECT png FROM images').get().png),png)
    assert.equal(ticket(mac).title,'Private task')
    win.add('more',3)
    await m.sync()
    await m.sync()
    assert.equal(m.deviceList[1].name,'Office-PC')
    assert.deepEqual(mac.ids(),win.ids())
    // A sleeping laptop may lose its existing connection. The next cycle
    // should restore it even if neither side changed its snapshot yet.
    for (const socket of w.tunnels) socket.destroy()
    for (let i=0;i<100 && m.reverse.size;i++) await sleep(10)
    assert.equal(m.reverse.size,0)
    await w.sync()
    win.add('resumed',4)
    assert.equal((await m.sync()).devices,2)
    assert.deepEqual(mac.ids(),win.ids())
    w.close()
    assert.deepEqual(w.deviceList,[])
    await sleep(50)
    const disconnected=await m.sync()
    assert.equal(disconnected.devices,1)
    assert.equal(disconnected.incomingOnly,false)
    assert.deepEqual(m.deviceList.map(d=>d.name),['MacBook'])
    console.log('PASS one-way LAN reachability, both device names, two-way merge, reverse attachments and disconnect')
  } finally { w.close(); m.close() }

  // Isolated DHT routing nodes. No LAN broadcasts, IP hints or shared folders.
  const net=await createTestnet(5)
  const home=await device(),work=await device(home.config.code)
  const desktop=make(home),laptop=make(work),foreign=make(other)
  const waitFor=async check=>{
    for (let i=0;i<200;i++) {
      if (await check()) return
      await sleep(100)
    }
    assert.fail('Timed out waiting for P2P discovery: '+desktop.internetState+' / '+laptop.internetState)
  }
  try {
    home.create()
    const picture = Buffer.concat([png,Buffer.alloc(500000)])
    save(home,{status:'done',images:[pic]})
    home.db.prepare('INSERT INTO images VALUES(?,?,1)').run(pic.id,picture)
    const bytes=Buffer.alloc(2400000)
    for (let i=0;i<bytes.length;i+=65536) bytes[i]=i/65536
    await mkdir(join(home.files,file.id),{recursive:true})
    await writeFile(join(home.files,file.id,file.name),bytes)
    home.add('office',1,'t',[{...file,bytes:bytes.length}])
    home.db.exec("UPDATE chat_turns SET data=json_set(data,'$.message',hex(zeroblob(180000)))")
    desktop.setInternet(true,net.bootstrap)
    foreign.setInternet(true,net.bootstrap)
    await waitFor(()=>desktop.internetState==='searching')
    // Knowing a public discovery tag is insufficient, even with a valid Noise socket.
    const outsider=new Hyperswarm({dht:net.createNode()})
    let refused=false, exposed=false
    try {
      outsider.on('connection',socket=>{
        socket.on('error',()=>{})
        const rpc=new RPC(socket,{protocol:'stub-chat/1',handshake:Buffer.alloc(32)})
        rpc.once('open',()=>{
          void rpc.request('read',Buffer.from('//0'),{timeout:3000}).then(
            ()=>{ exposed=true },()=>{ refused=true })
        })
      })
      const topic=createHmac('sha256',parseAccount(home.config.code).key).update('STUB/internet/v1/discovery').digest()
      outsider.join(topic,{client:true,server:false})
      await waitFor(()=>refused || exposed)
      assert(!exposed && refused)
      assert.equal(desktop.internetState,'searching')
      console.log('PASS known discovery tag without proof of account key rejected')
    } finally { await outsider.destroy() }
    laptop.setInternet(true,net.bootstrap)
    await waitFor(()=>desktop.internetState==='connected' && laptop.internetState==='connected')
    // Drop a block after the first window without changing the snapshot. The
    // following poll must retry the attachment even when history is unchanged.
    const channel=laptop.internet.peers.get(home.config.device).rpc
    const request=channel.request.bind(channel)
    channel.request=async (method,data,options)=>{
      if (data.toString().startsWith(file.id+'/') && data.toString().endsWith('/1048576')) throw Error('interrupted')
      return request(method,data,options)
    }
    const partial=await laptop.sync()
    assert.equal(partial.remote,1)
    assert.equal(laptop.deviceList[1].via,'internet')
    assert(laptop.deviceList[1].name)
    assert.equal(partial.missing,1)
    assert.deepEqual(await readdir(join(work.files,file.id)),[])
    channel.request=request
    assert.equal((await laptop.sync()).missing,0)
    assert.deepEqual(work.ids(),['office'])
    assert.deepEqual(Buffer.from(work.db.prepare('SELECT png FROM images').get().png),picture)
    assert.equal(ticket(work).status,'done')
    assert.deepEqual(await readFile(join(work.files,file.id,file.name)),bytes)
    assert.equal((await foreign.sync()).devices,1)
    assert.deepEqual(other.ids(),[])
    laptop.setInternet(false)
    assert.equal(laptop.internetState,'off')
    assert.equal(laptop.deviceList.length,1)
    await waitFor(()=>desktop.internetState!=='connected')
    work.add('remote-edit',3)
    home.add('local-edit',2)
    assert.equal((await desktop.sync()).devices,1)
    laptop.setInternet(true,net.bootstrap)
    await waitFor(()=>desktop.internetState==='connected' && laptop.internetState==='connected')
    await Promise.all([desktop.sync(),laptop.sync()])
    await desktop.sync()
    await laptop.sync()
    assert.deepEqual(work.ids(),['office','local-edit','remote-edit'])
    assert.deepEqual(home.ids(),work.ids())
    work.del()
    await desktop.sync()
    assert.deepEqual(home.ids(),[])
    const result=await laptop.sync(true,await desktop.endpoint())
    assert.equal(result.devices,2)
    assert.equal(result.remote,0)
    assert.equal(laptop.deviceList.length,2)
    assert.equal(laptop.deviceList[1].via,'lan')
    console.log('PASS account discovery on isolated DHT, multi-chunk chat and file, disconnect, rejoin, merge and LAN preference')
  } finally {
    desktop.close(); laptop.close(); foreign.close()
    await net.destroy()
  }
} finally {
  for (const d of clients) { d.peer.close(); d.db.close() }
  await rm(root,{recursive:true,force:true})
}
