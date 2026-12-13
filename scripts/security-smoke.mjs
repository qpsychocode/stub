import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pipeline } from 'node:stream/promises'
import { attachmentPath, safeName, validId } from '../src/main/attachment-path.ts'
import { pathToFileURL } from 'node:url'
import { localReplyFile } from '../src/main/reply-file.ts'
import { writeBackup } from '../src/main/backup.ts'
import { verifyArchive, checkModelTree } from '../src/main/model-integrity.ts'
import { parseAccount, accountKey } from '../src/main/sync-folder.ts'
import { validate } from '../src/main/sync-merge.ts'

const tmp = await mkdtemp(join(tmpdir(),'stub-security-'))
try {
  const workspace=join(tmp,'workspace')
  await mkdir(workspace)
  const report=join(workspace,'мой отчёт.txt')
  await writeFile(report,'local')
  await writeFile(join(workspace,'.env'),'private')
  await writeFile(join(tmp,'outside.txt'),'outside')
  assert.equal(await localReplyFile(workspace,'мой%20отчёт.txt#L12'),await localReplyFile(workspace,report))
  assert.equal(await localReplyFile(workspace,pathToFileURL(report).href),await localReplyFile(workspace,'мой отчёт.txt:12:1'))
  for (const name of ['../outside.txt','%2e%2e/outside.txt',pathToFileURL(join(tmp,'outside.txt')).href,
    'file://server/file','//server/private.txt','.env','%2eenv','мой отчёт.txt:stream','file:////share/a.txt']) {
    await assert.rejects(localReplyFile(workspace,name))
  }
  await assert.rejects(localReplyFile(workspace,'мой отчёт.txt','wrong.txt'))
  const alias=join(tmp,'workspace-alias')
  await symlink(workspace,alias,'junction')
  assert.equal(await localReplyFile(alias,join(alias,'мой отчёт.txt')),await localReplyFile(workspace,report))
  await symlink(tmp,join(workspace,'outside'),'junction')
  await assert.rejects(localReplyFile(alias,join(alias,'outside','outside.txt')))
  await link(report,join(workspace,'alias.txt'))
  await assert.rejects(localReplyFile(workspace,report))
  const marker = randomUUID()
  const file = join(tmp,'backup.sqlite')
  const db = new DatabaseSync(join(tmp,'local.sqlite'))
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT); INSERT INTO meta VALUES('seq','42')")
    db.prepare("INSERT INTO meta VALUES('syncAccount',?)").run(marker)
    writeBackup(db,join(tmp,'first.sqlite'))
    db.exec("CREATE TABLE chat_wakeups(report TEXT); INSERT INTO chat_wakeups VALUES('one')")
    writeBackup(db,file)
    assert.equal(db.prepare("SELECT value FROM meta WHERE key='syncAccount'").get().value,marker)
    assert.equal(db.prepare('SELECT report FROM chat_wakeups').get().report,'one')
    const copy = new DatabaseSync(file,{readOnly:true})
    try {
      assert.equal(copy.prepare('SELECT value FROM meta').get().value,'42')
      assert.equal(copy.prepare('SELECT count(*) n FROM meta').get().n,1)
      assert.equal(copy.prepare('SELECT count(*) n FROM chat_wakeups').get().n,0)
      assert.equal(copy.prepare('PRAGMA quick_check').get().quick_check,'ok')
    } finally { copy.close() }
    for (const name of [file,join(tmp,'first.sqlite')]) assert(!(await readFile(name)).includes(marker))
  } finally { db.close() }
  console.log('PASS backups exclude account material and wakeups, live DB unchanged')

  const id = randomUUID()
  const root = join(tmp,'files')
  assert(!validId([id]))
  for (const name of ['.', '..', 'NUL.txt','aux .txt','LPT¹.txt','photo.png ','a/b','a\\b','a:b','a\u202eb']) assert(!safeName(name))
  const path = await attachmentPath(root,id,'Снимок.png',true)
  await writeFile(path,'123')
  assert.equal(await attachmentPath(root,id,'Снимок.png'),path)
  const other = randomUUID()
  await symlink(join(root,id),join(root,other),process.platform==='win32'?'junction':'dir')
  await assert.rejects(attachmentPath(root,other,'Снимок.png',true))
  await link(path,join(tmp,'second'))
  await assert.rejects(attachmentPath(root,id,'Снимок.png'))
  console.log('PASS attachment names, junction and hard link handling')

  const f = {id,name:'photo.png',source:'photo.png',bytes:3}
  const turn = {id:'m',ticketId:'',threadId:'t',message:'',reply:'',model:'',accountName:'',accountId:'',ticketContext:'',error:'',
    created:1,provider:'codex',status:'done',host:'remote',executableName:'cli',attachments:[f]}
  const field = value=>({value,clock:1,device:'local'})
  const thread = {id:'t',projectId:'p',title:'',brief:'',forkContext:'',ticketId:'',parentId:'',projectName:'p',updated:1,
    position:field(0),pinned:field(0),contextLimit:field(250000),entries:[{turn,seq:1}]}
  const snapshot = {version:1,threads:[thread],removed:[],deleted:[]}
  validate(snapshot)
  assert.equal(turn.host,'')
  assert(!('executableName' in turn))
  for (const change of [
    (s,t)=>s.threads.push(t), (s,t)=>t.parentId=t.id, (s,t)=>t.id=['t'], (s,t)=>t.pinned.clock=Number.MAX_SAFE_INTEGER,
    (s,t,u)=>u.status='running', (s,t,u)=>u.provider='unknown', (s,t,u)=>u.attachments.push({...f,name:'other'}),
    (s,t,u)=>u.attachments[0].id=[id], (s,t,u)=>u.attachments[0].bytes=512*1024*1024+1,
    s=>s.board={projects:[],tickets:[],seq:0,pictures:{[id]:42}}
  ]) {
    const s = structuredClone(snapshot), t = s.threads[0]
    change(s,t,t.entries[0].turn)
    assert.throws(()=>validate(s))
  }
  assert.throws(()=>parseAccount(accountKey()+' '))
  console.log('PASS sync metadata, parent chains, IDs, file budgets and board references')

  const sha = createHash('sha256').update('abc').digest('hex')
  const receive = text=>pipeline([Buffer.from(text)],verifyArchive(3,sha,()=>{}),async stream=>{
    for await (const chunk of stream) assert(chunk.length)
  })
  await receive('abc')
  for (const bad of ['abd','ab','abcd']) await assert.rejects(receive(bad))
  const model = join(tmp,'model')
  await mkdir(model)
  await writeFile(join(model,'model.onnx'),'test')
  checkModelTree(model)
  await link(path,join(model,'extra'))
  assert.throws(()=>checkModelTree(model))
  console.log('PASS model stream integrity, truncation, size limit and extracted tree checks')
} finally { await rm(tmp,{recursive:true,force:true}) }
