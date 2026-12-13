// Artificial transcripts only. Never read a real user's home, provider account
// or network. Run with --browser to exercise the DOM in an isolated Electron.
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,mkdir,rm,symlink} from 'node:fs/promises'
import {homedir,tmpdir} from 'node:os'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {crc32,deflateRawSync} from 'node:zlib'
import {importFile,importLocal,importWebAddress,readWebChat} from '../src/main/chat-import.ts'
import {storeImport} from '../src/main/import-store.ts'

async function checkStore(home,fixture) {
  const {build}=await import('vite')
  const require=createRequire(import.meta.url)
  await build({configFile:false,publicDir:false,logLevel:'error',build:{
    outDir:home,emptyOutDir:false,
    lib:{entry:'src/main/chat-service.ts',formats:['cjs'],fileName:()=> 'chat.cjs'},
    rolldownOptions:{external:['electron',/^node:/],output:{paths:{electron:require.resolve('electron')}}}
  }})
  const {ChatService}=require(join(home,'chat.cjs'))
  const db=new DatabaseSync(':memory:')
  try {
    db.exec("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE projects(id TEXT);INSERT INTO projects VALUES('p')")
    const calls=[]
    const forbidden=()=>{calls.push(true);throw Error('Imported history cannot execute actions')}
    const chat=new ChatService(db,forbidden,forbidden,forbidden,forbidden,forbidden,forbidden,forbidden)
    const create=()=>chat.createThread('p')
    const [item,incomplete]=await importFile(fixture)
    assert.deepEqual(incomplete.turns.map(t=>t.message),['One','Two','Three','Four'])
    assert(incomplete.turns.every(t=>Number.isSafeInteger(t.created) && t.created>0))
    Object.assign(item.turns[0],{status:'running',attachments:[{id:'secret'}],command:'secret',kind:'subsession-result',accountId:'secret'})
    const thread=storeImport(db,create,item)
    assert.equal(chat.thread(thread.id).title,'Imported')
    const history=chat.history(thread.id)
    assert.deepEqual(history.map(t=>[t.message,t.reply,t.created]),[
      ['First','See ./private.txt',1700000000000],['Second','2',1700000000000],['Third','3',1700000001000]
    ])
    assert(history.every(t=>t.status==='done' && t.accountId==='import' && !t.command && !t.kind && !t.attachments))
    assert.equal(chat.attachment(history[0].id,'path:./private.txt'),undefined)
    assert.equal(chat.attachment(history[0].id,'secret'),undefined)
    assert.deepEqual(calls,[])
    db.exec("CREATE TRIGGER reject_second BEFORE INSERT ON chat_turns WHEN json_extract(NEW.data,'$.message')='Second' BEGIN SELECT RAISE(ABORT,'rollback test'); END")
    assert.throws(()=>storeImport(db,create,item),/rollback test/)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chat_threads').get().n,1)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chat_turns').get().n,3)
    assert.deepEqual(chat.history(thread.id),history)
    console.log('PASS transactional import, ChatService history order, no execution or attachments, rollback')
  } finally {db.close()}
}

function zip(names) {
  const local=[],central=[]
  let pos=0
  for (const [filename,value] of Object.entries(names)) {
    const name=Buffer.from(filename),content=Buffer.from(JSON.stringify(value)),compressed=deflateRawSync(content)
    const head=Buffer.alloc(30),record=Buffer.alloc(46)
    head.writeUInt32LE(0x04034b50,0)
    head.writeUInt16LE(20,4)
    head.writeUInt16LE(8,8)
    head.writeUInt32LE(crc32(content),14)
    head.writeUInt32LE(compressed.length,18)
    head.writeUInt32LE(content.length,22)
    head.writeUInt16LE(name.length,26)
    record.writeUInt32LE(0x02014b50,0)
    head.copy(record,6,4)
    record.writeUInt32LE(pos,42)
    local.push(head,name,compressed)
    central.push(record,name)
    pos+=head.length+name.length+compressed.length
  }
  const end=Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50,0)
  end.writeUInt16LE(central.length/2,8)
  end.writeUInt16LE(central.length/2,10)
  end.writeUInt32LE(Buffer.concat(central).length,12)
  end.writeUInt32LE(pos,16)
  return Buffer.concat([...local,...central,end])
}

async function test(home) {
  const code=join(home,'.codex'),claude=join(home,'.claude'),xdg=join(home,'.local','share')
  Object.assign(process.env,{USERPROFILE:home,HOME:home,CODEX_HOME:code,CLAUDE_CONFIG_DIR:claude,XDG_DATA_HOME:xdg})
  assert.equal(homedir(),home)
  const id='12345678-9abc-4def-8901-234567890123'
  const chat='https://chatgpt.com/c/'+id
  assert.equal(importWebAddress(id,'chatgpt'),chat)
  assert.equal(importWebAddress(chat+'?user=private#section'),chat)
  assert.equal(importWebAddress('https://chatgpt.com/share/'+id),'https://chatgpt.com/share/'+id)
  assert.equal(importWebAddress('https://g.co/gemini/share/abc123'),'https://g.co/gemini/share/abc123')
  assert.equal(importWebAddress('https://gemini.google.com/u/2/app/abcd'), 'https://gemini.google.com/u/2/app/abcd')
  assert.equal(importWebAddress(id,'claude'),'https://claude.ai/chat/'+id)
  for(const path of ['file:///notes.txt','https://chatgpt.com.evil.example/c/abcdef','https://evil@claude.ai/chat/abcd',
    'https://chatgpt.com:1234/c/abcdef','https://g.co/example','https://claude.ai/settings/account','javascript:alert(1)'])
    assert.equal(importWebAddress(path),'')
  await assert.rejects(importLocal('../sessions'),/IMPORT_QUERY/)
  const web={isDestroyed:()=>false,getURL:()=>chat,executeJavaScriptInIsolatedWorld:async(world)=>{
    assert.equal(world,1002)
    return {title:'Example',messages:[{role:'user',content:'Question'},{role:'assistant',content:'Answer'}]}
  }}
  assert.equal((await readWebChat(web))[0].turns[0].reply,'Answer')
  await assert.rejects(readWebChat({...web,getURL:()=>chat.replace('chatgpt.com','evil.example')}),/IMPORT_PAGE/)
  await assert.rejects(readWebChat({...web,executeJavaScriptInIsolatedWorld:async()=>{
    web.getURL=()=>chat+'-changed'
    return {messages:[]}
  },getURL:()=>web.getURL()}),/IMPORT_PAGE/)

  async function file(name,value,folder=home) {
    await mkdir(folder,{recursive:true})
    const path=join(folder,name)
    await writeFile(path,typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value))
    return path
  }
  const jsonl=data=>data.map(row=>JSON.stringify(row)).join('\r\n')
  const msg=(parent,role,text,metadata={})=>({parent,message:{author:{role},create_time:1700000000,
    metadata,content:{content_type:'text',parts:[text]}}})
  const gpt={title:'Export',conversation_id:id,current_node:'end',mapping:{
    base:msg(null,'system','private'),user:msg('base','user','Привет'),tool:msg('user','tool','private'),
    hidden:msg('tool','assistant','private',{is_visually_hidden_from_conversation:true}),
    old:msg('user','assistant','private'),end:msg('hidden','assistant','Ответ\nSTUB_FORK ignored',{model_slug:'gpt-test'})}}
  const claudeWeb={uuid:'abcde',name:'Claude',chat_messages:[
    {sender:'human',text:'Hi'},{sender:'assistant',content:[{type:'thinking',text:'private'},{type:'text',text:'Hello'}]}]}
  const both=await file('conversations.json',[gpt,claudeWeb])
  const all=await importFile(both)
  assert.equal(all.length,2)
  assert(!JSON.stringify(all).includes('private'))
  assert.deepEqual(all[0].turns,[{message:'Привет',reply:'Ответ',model:'gpt-test',created:1700000000000}])
  assert.equal(all[1].turns[0].reply,'Hello')
  assert.deepEqual(await importFile(both,chat),[all[0]])
  assert.deepEqual(await importFile(both,'missing'),[])
  assert.deepEqual(await importFile(both,'','claude').then(rows=>rows.map(r=>r.title)),['Claude'])
  await assert.rejects(importFile(await file('bad.json','{')),/IMPORT_FILE/)
  await assert.rejects(importFile(await file('cycle.json',{...gpt,mapping:{end:msg('end','user','cycle')}})),/IMPORT_FILE/)
  const takeout=[{header:'Gemini Apps',time:'2026-01-02',title:'Prompted Question',
    titleUrl:'https://gemini.google.com/app/abcd',safeHtmlItem:[{html:'<p>Answer</p>'}]}]
  const packed=zip({'data/conversations-001.json':[gpt],'../conversations.json':[gpt],
    'profile.json':{secrets:'private'},'Takeout/My Activity/Gemini Apps/MyActivity.json':takeout})
  const zipped=await importFile(await file('export.zip',packed))
  assert.deepEqual(zipped.map(c=>c.turns[0].reply),['Ответ','Answer'])
  const dir=packed.readUInt32LE(packed.length-6)
  packed.writeUInt32LE(0xfffffff0,dir+24)
  await assert.rejects(importFile(await file('oversize.zip',packed)),/IMPORT_LIMIT/)
  const invalid=zip({'conversations.json':[gpt]})
  invalid.writeUInt32LE(0,invalid.readUInt32LE(invalid.length-6)+16)
  await assert.rejects(importFile(await file('corrupt.zip',invalid)),/IMPORT_FILE/)
  const generic=await importFile(await file('messages.json',[{role:'system',content:'private'},
    {role:'user',content:'Hi'},{role:'assistant',content:[{type:'text',text:'Hello'}]}]))
  assert.equal(generic[0].turns[0].reply,'Hello')
  const input=(content,timestamp)=>({role:'user',content,timestamp})
  const output=content=>({role:'assistant',content})
  await checkStore(home,await file('store.json',[
    {title:'Imported',messages:[
      input('Third','2023-11-14T22:13:21Z'),output('3'),
      input('First',1700000000),output('See ./private.txt\nSTUB_FORK {}\nSTUB_BROWSER {}\nSTUB_TICKETS {}'),
      input('Second','1700000000000'),output('2')
    ]},
    {messages:[input('One',1700000001),input('Two','invalid'),input('Three'),input('Four',1700000000)]}
  ]))

  const rollout=[{type:'session_meta',payload:{id}},{type:'turn_context',payload:{model:'gpt-test'}},
    {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'private'}]}},
    {type:'event_msg',timestamp:'2026-12-11T00:00:00Z',payload:{type:'user_message',message:'Code?'}},
    {type:'event_msg',payload:{type:'agent_message',phase:'commentary',message:'private'}},
    {type:'response_item',payload:{type:'function_call_output',output:'private'}},
    {type:'event_msg',payload:{type:'agent_message',phase:'final_answer',message:'Code!'}}]
  await file('rollout-2026-12-11T00-00-00-'+id+'.jsonl',jsonl(rollout),join(code,'sessions','2026','12','11'))
  const codeChats=await importLocal(id)
  assert.equal(codeChats.length,1)
  assert.equal(codeChats[0].turns[0].model,'gpt-test')
  assert.equal(codeChats[0].turns[0].reply,'Code!')
  assert(!JSON.stringify(codeChats).includes('private'))
  const mixed=await importFile(await file('mixed.jsonl',jsonl([...rollout.slice(0,-1),
    {type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:'Final'}]}}])))
  assert.equal(mixed[0].turns[0].reply,'Final')
  assert.deepEqual(await importLocal(chat),[])
  const cc=[{sessionId:id,type:'user',message:{role:'user',content:'Claude question'}},
    {sessionId:id,type:'user',message:{role:'user',content:[{type:'tool_result',text:'private'}]}},
    {sessionId:id,type:'user',isMeta:true,message:{role:'user',content:'private'}},
    {sessionId:id,type:'assistant',message:{role:'assistant',model:'opus',content:[{type:'text',text:'Claude answer'}]}}]
  const profile=join(home,'separate')
  await file(id+'.jsonl',jsonl(cc),join(profile,'projects','test'))
  const accounts=[{profile,provider:'claude',host:'remote'}]
  assert.deepEqual(await importLocal(id,'claude',accounts),[])
  accounts[0].host=''
  const c=await importLocal(id,'claude',accounts)
  const link='codex://threads/'+id
  assert.deepEqual(await importLocal(link,'auto',accounts),codeChats)
  assert.deepEqual(await importLocal(' '+link+'/?from=app#top ','codex'),codeChats)
  assert.equal(importWebAddress(link),'')
  await assert.rejects(importLocal(link,'claude'),/IMPORT_QUERY/)
  for (const bad of [link+'/other',link.replace('threads','other'),link.slice(0,-1)])
    await assert.rejects(importLocal(bad),/IMPORT_QUERY/)
  assert.equal(c[0].turns[0].reply,'Claude answer')
  assert(!JSON.stringify(c).includes('private'))
  await mkdir(join(claude,'projects'),{recursive:true})
  await symlink(join(profile,'projects','test'),join(claude,'projects','link'),'junction')
  assert.deepEqual(await importLocal(id,'claude'),[])
  await file('session-2026-12-11T00-00-'+id.slice(0,8)+'.jsonl',jsonl([
    {sessionId:id,projectHash:'app'},{id:'u',type:'user',content:[{text:'Gemini question'}]},
    {id:'a',type:'gemini',model:'gemini',content:[{text:'private',thought:true},{text:'Gemini answer'}]}
  ]),join(home,'.gemini','tmp','test','chats'))
  const g=await importLocal(id,'gemini')
  assert.equal(g[0].turns[0].reply,'Gemini answer')
  assert.deepEqual(await importLocal(id.slice(0,-1)+'4','gemini'),[])

  await mkdir(join(xdg,'opencode'),{recursive:true})
  const db=new DatabaseSync(join(xdg,'opencode','opencode.db'))
  try {
    db.exec("CREATE TABLE session(id,title);CREATE TABLE message(id,session_id,time_created,data);"+
      "CREATE TABLE part(id,session_id,message_id,time_created,data);INSERT INTO session VALUES('ses_abcd','OpenCode')")
    for(const [i,role] of ['user','assistant'].entries()) {
      db.prepare("INSERT INTO message VALUES(?,'ses_abcd',?,?)").run(i,i,JSON.stringify({role}))
      for (const [num,item] of [{type:'text',text:role},{type:'tool',text:'private'},{type:'text',synthetic:true,text:'private'}].entries())
        db.prepare("INSERT INTO part VALUES(?,'ses_abcd',?,?,?)").run(num,i,i,JSON.stringify(item))
    }
    const oc=await importLocal('ses_abcd')
    assert.equal(oc[0].turns[0].reply,'assistant')
    assert(!JSON.stringify(oc).includes('private'))
  } finally {db.close()}
  console.log('PASS provider links, private page checks, JSON/ZIP, active branch, local sessions, SQLite and tool exclusion')
}

async function browserFixture(){
  const {app,BrowserWindow,session}=require('electron')
  const {DatabaseSync}=require('node:sqlite')
  const {once}=require('node:events')
  const {ImportFlow}=require('./imports.cjs')
  const {ChatService}=require('./service.cjs')
  const assert=require('node:assert/strict')
  await app.whenReady()
  const pages=new Map([
    ['https://chatgpt.com/share/example','<aside><div data-message-author-role=user>secret</div></aside><div data-message-author-role=user>Q</div><div data-message-author-role=assistant><div class="markdown">A</div><button>Copy</button></div>'],
    ['https://claude.ai/chat/example','<div data-testid="user-message">Q</div><article class="font-claude-response"><div class="standard-markdown">A</div><button>Copy</button></article>'],
    ['https://gemini.google.com/app/example','<user-query><div class="query-text">Q</div></user-query><model-response><message-content><div class="markdown">A</div></message-content></model-response>']
  ])
  const isolated=session.fromPartition('stub-chat-import')
  for (const partition of [isolated,session.defaultSession,session.fromPartition('stub-browser-toolbar')]) {
    partition.protocol.handle('http',()=>new Response('Blocked',{status:403}))
    partition.protocol.handle('https',req=>new Response('<!doctype html><meta charset=utf-8><title>Test</title>'+
      (partition===isolated && pages.get(req.url) || ''),{headers:{'Content-Type':'text/html'}}))
  }
  app.on('browser-window-created',(_,win)=>win.hide())
  const win=new BrowserWindow({show:false,webPreferences:{sandbox:true}})
  const db=new DatabaseSync(':memory:')
  db.exec("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE projects(id TEXT);INSERT INTO projects VALUES('p')")
  const chat=new ChatService(db)
  let notifications=0,english=false
  const flow=new ImportFlow(db,chat,()=>notifications++,()=>english)
  const count=()=>db.prepare('SELECT COUNT(*) AS n FROM chat_turns').get().n
  async function open(query,source='auto') {
    const created=once(app,'browser-window-created',{signal:AbortSignal.timeout(6000)})
    const result=flow.handle(win,{op:'lookup',query,source})
    const [,toolbar]=await Promise.race([created,result.then(value=>{throw Error('Missing import window: '+JSON.stringify(value))})])
    const page=toolbar.contentView.children[0].webContents
    assert.equal(page.session,isolated)
    assert.notEqual(page.session,toolbar.webContents.session)
    await once(page,'did-finish-load',{signal:AbortSignal.timeout(6000)})
    assert.equal(await page.executeJavaScript('typeof require+" "+typeof process'),'undefined undefined')
    const button='document.querySelector(\'a[href="https://stub-browser.invalid/preview"]\')'
    assert.equal(await toolbar.webContents.executeJavaScript(button+'.textContent'),english?'Preview messages':'Прочитать сообщения')
    return {toolbar,page,result,preview:async()=>{
      await toolbar.webContents.executeJavaScript(button+'.click()')
      return result
    }}
  }
  try {
    for (const [index,address] of [...pages.keys()].entries()){
      english=index===2
      const {toolbar,page,preview}=await open(address)
      assert.equal(page.getURL(),address)
      assert.equal(count(),index)
      const pick=await preview()
      assert.equal(pick.state,'pick',JSON.stringify(pick))
      assert(toolbar.isDestroyed())
      assert.equal(count(),index)
      assert.equal(pick.items.length,1)
      const {token,...item}=pick.items[0]
      assert.deepEqual(item,{title:'Test',source:['chatgpt','claude','gemini'][index],count:1,excerpt:'Q'})
      const req={op:'commit',projectId:'p',token}
      const saved=await flow.handle(win,req)
      assert.equal(saved.state,'saved')
      const [turn]=chat.history(saved.thread.id)
      assert.equal(turn.message,'Q')
      assert.equal(turn.reply,'A')
      assert.equal(notifications,index+1)
      assert.deepEqual(await flow.handle(win,req),{state:'error',error:'IMPORT_EXPIRED'})
      assert.equal(count(),index+1)
    }
    const empty=await open('empty','chatgpt')
    assert.equal(empty.page.getURL(),'https://chatgpt.com/c/empty')
    assert.deepEqual(await empty.preview(),{state:'error',error:'IMPORT_PAGE'})
    const closed=await open('https://claude.ai/chat/example')
    closed.toolbar.destroy()
    assert.deepEqual(await closed.result,{state:'cancel'})
    const spoof=await open('https://chatgpt.com/share/example')
    const loaded=once(spoof.page,'did-finish-load',{signal:AbortSignal.timeout(6000)})
    await spoof.page.executeJavaScript('location.href="https://stub-browser.invalid/preview"')
    await loaded
    assert(!spoof.toolbar.isDestroyed())
    assert.deepEqual(await flow.handle(win,{op:'cancel'}),{state:'cancel'})
    assert.deepEqual(await spoof.result,{state:'cancel'})
    assert(spoof.toolbar.isDestroyed())
    assert.equal(count(),3)
    console.log('PASS offline Electron import toolbar, isolated DOM, preview, commit, expired token, empty page and cancellation')
  } finally {flow.clear();db.close();win.destroy()}
}
async function browser(home){
  const {build}=await import('vite')
  const {default:electron}=await import('electron')
  const {execFileSync}=await import('node:child_process')
  await build({configFile:false,publicDir:false,logLevel:'error',build:{
    outDir:home,emptyOutDir:false,
    lib:{entry:{imports:'src/main/import-flow.ts',service:'src/main/chat-service.ts'},formats:['cjs'],fileName:(_,name)=>name+'.cjs'},
    rolldownOptions:{external:['electron',/^node:/]}
  }})
  const fixture=join(home,'fixture.cjs')
  await writeFile(fixture,'('+browserFixture+')().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)})')
  execFileSync(electron,[fixture,'--user-data-dir='+home,'--disable-background-networking'],{
    env:{...process.env,HOME:home,USERPROFILE:home,CODEX_HOME:join(home,'.codex'),
      CLAUDE_CONFIG_DIR:join(home,'.claude'),XDG_DATA_HOME:join(home,'.local','share')},
    timeout:30000,windowsHide:true,stdio:'inherit'
  })
}
const home=await mkdtemp(join(tmpdir(),'stub-chat-import-'))
try {
  if(process.argv.includes('--browser')) await browser(home)
  await test(home)
}
finally {await rm(home,{recursive:true,force:true,maxRetries:4,retryDelay:200})}
