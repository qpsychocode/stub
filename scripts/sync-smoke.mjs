import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { connect, FolderSync, parseAccount } from '../src/main/sync-folder.ts'
import { initMerge } from '../src/main/sync-merge.ts'
import { PeerSync } from '../src/main/sync-peer.ts'

const root = await mkdtemp(join(tmpdir(),'stub-sync-'))
const shared = join(root,'shared')
const clients = []
async function device(code) {
  const config = await connect(shared,code)
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE chat_threads(id TEXT PRIMARY KEY,projectId TEXT,ticketId TEXT DEFAULT '',title TEXT,updated INTEGER DEFAULT 1,
    pinned INTEGER DEFAULT 0,position INTEGER,brief TEXT DEFAULT '',parentId TEXT DEFAULT '',forkContext TEXT DEFAULT '',contextLimit INTEGER DEFAULT 250000);
    CREATE TABLE chat_turns(id TEXT PRIMARY KEY,conversation TEXT,state TEXT,data TEXT);
    CREATE TABLE chat_memory(conversation TEXT PRIMARY KEY,through INTEGER,summary TEXT);
    CREATE TABLE chat_wakeups(parent TEXT, report TEXT);
    CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT);
    CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO meta VALUES('syncDevice','test');
    CREATE TABLE chat_accounts(id TEXT,config TEXT);
    INSERT INTO chat_accounts VALUES('cli','PRIVATE-CLI-PATH');
    INSERT INTO projects VALUES('p','Secret project');`)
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
  a.create()
  const file = {id:randomUUID(),source:'private.txt',name:'private.txt',bytes:12}
  await mkdir(join(a.files,file.id),{recursive:true})
  await writeFile(join(a.files,file.id,file.name),'secret bytes')
  a.add('seed',20,'t',[file])
  await a.sync()
  await b.sync()
  assert.deepEqual(b.ids(),['seed'])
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
  console.log('PASS active stream deferred, subsessions copied without launching an agent')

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
  assert.equal(c.db.prepare('SELECT COUNT(*) AS n FROM chat_turns').get().n,1)
  await writeFile(damaged,original)
  await c.sync(true)
  console.log('PASS tamper rejection and recovery')
  const live=await device()
  const second=await device(live.config.code)
  const make=d=>new PeerSync(d.db,d.files,{...d.config,folder:''},()=>{},()=>{},0)
  const x=make(live),y=make(second),z=make(other)
  try {
    live.create()
    await mkdir(join(live.files,file.id),{recursive:true})
    await writeFile(join(live.files,file.id,file.name),'secret bytes')
    live.add('common',10,'t',[file])
    const host=await x.endpoint()
    assert.equal((await z.sync(true,host)).devices,1)
    assert.deepEqual(other.ids(),[])
    assert.equal((await y.sync(true,host)).devices,2)
    assert.deepEqual(second.ids(),['common'])
    assert.equal(await readFile(join(second.files,file.id,file.name),'utf8'),'secret bytes')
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
} finally {
  for (const d of clients) { d.peer.close(); d.db.close() }
  await rm(root,{recursive:true,force:true})
}
