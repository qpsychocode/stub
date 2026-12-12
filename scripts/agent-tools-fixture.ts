import {app,BrowserWindow,dialog} from 'electron'
import {createServer} from 'node:http'
import assert from 'node:assert/strict'
import {agentTools} from '../src/main/agent-tools'
import {browserAddress} from '../src/shared/chat-files'

app.on('browser-window-created',(_,win)=>win.hide())
app.whenReady().then(async()=>{
  assert.equal(browserAddress('example.com/docs'),'https://example.com/docs')
  assert.equal(browserAddress('localhost:8080'),'http://localhost:8080/')
  assert.equal(browserAddress('два слова'),'https://duckduckgo.com/?q='+encodeURIComponent('два слова'))
  for (const bad of ['file:///private','javascript:alert(0)','https://usr:p@host','C:\\private']) assert.equal(browserAddress(bad),undefined)
  const server=createServer((_,res)=>{
    res.setHeader('content-type','text/html')
    res.end('<input name=q><input type=password value=secret><button onclick="document.title=document.querySelector(\'input\').value">OK</button><button onclick="this.replaceWith(this.cloneNode(true))">Replace</button><div style="height:103vh"></div><p>More content</p>')
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const url='http://127.0.0.1:'+server.address().port
  const win=new BrowserWindow({show:false})
  const confirmations=[]
  let allow=true,valid=true,calls=0
  dialog.showMessageBox=async(_,options)=>{
    assert.equal(options.defaultId,0)
    confirmations.push(options.detail)
    return {response:allow ? 1 : 0}
  }
  const harness={async buttons(data){
    calls++
    if (data.button) assert.equal(data.target.title,'Test window')
    return {buttons:['Yes','No','No'],pid:2,hwnd:10,title:'Test window'}
  }}
  const tools=agentTools(win,'Mock',new AbortController().signal,true,harness)
  const run=(action,data={})=>tools.run({action,...data},()=>valid)
  await assert.rejects(run('open',{url:'file:///private'}),{status:400})
  await assert.rejects(run('press',{app:'Calculator',button:'Yes'}),{status:409})
  assert.equal(confirmations.length,0)
  const page=await run('open',{url})
  assert.equal(page.controls.length,3)
  assert(!JSON.stringify(page).includes('secret'))
  assert(page.text.includes('Replace') && !page.text.includes('More content'))
  const sample='Привет " ); ✨'
  await run('fill',{ref:0,text:sample})
  await assert.rejects(run('click',{ref:1}),{status:409})
  await run('read')
  await run('click',{ref:1})
  const next=await run('scroll',{direction:'down'})
  assert.equal(next.title,sample)
  assert(next.text.includes('More content') && !next.text.includes('Replace'))
  await run('scroll',{direction:'up'})
  assert.equal(confirmations.length,3)
  assert(confirmations[1].includes(sample))
  await assert.rejects(run('desktop',{app:'STUB'}),{status:400})
  await run('desktop',{app:'Calculator'})
  await assert.rejects(run('press',{app:'Calculator',button:'No'}),{status:409})
  await run('desktop',{app:'Calculator'})
  await run('press',{app:'Calculator',button:'Yes'})
  assert.equal(calls,3)
  valid=false
  await assert.rejects(run('read'),{status:403})
  valid=true
  allow=false
  await assert.rejects(run('click',{ref:2}),{status:403})
  await assert.rejects(run('read'),{status:403})
  tools.close()
  server.close()
  console.log('PASS isolated page, field editing, click, consent, desktop mock, denial and revocation')
  app.exit(0)
}).catch(e=>{console.error(e);app.exit(1)})
