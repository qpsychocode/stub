import assert from 'node:assert/strict'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { turnRequestText } from '../src/shared/chat.ts'

// Use a disposable service with separately controlled turn completion and
// steering acknowledgement. No installed agent, credentials or network.
export async function verifyQueueNow({ChatService,ChatInputs,scratch,waitFor}) {
  const db=new DatabaseSync(':memory:')
  db.exec("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT,position INTEGER);CREATE TABLE tickets(id TEXT PRIMARY KEY,data TEXT,deleted_at INTEGER);INSERT INTO projects VALUES('p','project',0)")
  const folder=join(scratch,'queue-now')
  const root=join(scratch,'queue-files')
  await mkdir(folder)
  const runs=[],received=[]
  const hold=new Map()
  let ack,refresh=0
  const open=()=>new ChatService(db,()=>({text:'',folder}),async (account,model,ctx,prompt,signal,update,effort)=>{
    if(ctx.summarize) return update('Queue')
    const request=JSON.parse(prompt.slice(prompt.indexOf('\n')+1))
    runs.push({request,effort,fast:ctx.fast,model})
    if(hold.has(request.user)) {
      ctx.interactive?.({paused:false,async direct(action,files) {
        received.push({action,files})
        await ack.promise
      }})
      try { await hold.get(request.user).promise }
      finally { ctx.interactive?.() }
    }
    update('done')
  },()=>{},async()=>[],()=>{},async()=>undefined,async()=>'',()=>refresh++,new ChatInputs(db,root,async()=>{}))
  const service=open()
  const account=service.accounts().find(a=>a.provider==='codex')
  const file={type:'file',name:'proof.txt',data:Buffer.from('confirmed')}
  const history=id=>service.history(id)
  const request=(threadId,message)=>({id:message,threadId,ticketId:'',accountId:account.id,model:'test',message})
  const send=(thread,id,now,activeId,extra={})=>service.queueChange(thread,{id,now,activeId,expectedMessage:id,...extra})
  const queue=id=>history(id).filter(t=>t.status==='queued').map(t=>t.id)
  const held=async (name,interactive=true)=>{
    const thread=service.createThread('p').id
    service.projectMode('p',{interactive})
    hold.set(name,Promise.withResolvers())
    service.start(request(thread,name))
    await waitFor(()=>runs.some(r=>r.request.user===name))
    return thread
  }
  const done=thread=>waitFor(()=>history(thread).every(t=>t.status!=='running'))

  const first=await held('working')
  service.start(request(first,'earlier'))
  await service.submit({...request(first,'urgent'),inputs:[file]})
  service.start(request(first,'later'))
  const steer=()=>send(first,'urgent','steer','working')
  await assert.rejects(send(first,'urgent','steer','old-turn'),/Queue changed/)
  await assert.rejects(send(first,'urgent','background','working'),/Queue changed/)
  await assert.rejects(send(first,'urgent','steer','working',{expectedMessage:'stale'}),/Queue changed/)
  service.queueChange(first,{id:'urgent',afterSuccess:true})
  await assert.rejects(steer(),/Queue changed/)
  service.queueChange(first,{id:'urgent',afterSuccess:false})
  service.saveAccount({...account,profile:folder})
  await assert.rejects(steer(),/STUB_PROFILE_CHANGED/)
  service.saveAccount(account)
  ack=Promise.withResolvers()
  const sending=steer()
  await waitFor(()=>received.length===1)
  assert.equal(history(first).find(t=>t.id==='urgent').queueSending,true)
  assert.throws(()=>service.queueChange(first,{id:'urgent',edit:'desktop',expectedMessage:'urgent'}),/Queue changed/)
  assert.throws(()=>service.queueChange(first,{id:'urgent',remove:true,expectedMessage:'urgent'}),/Queue changed/)
  await assert.rejects(steer(),/Queue changed/)
  await assert.rejects(service.direct(first,'working',{op:'steer',text:'racing composer'}),/Task ended/)
  await assert.rejects(service.background(first,'',undefined,undefined,'working'),/TASK_ENDED/)
  assert.throws(()=>service.queueChange(first,{id:'urgent',message:'replacement'}),/Queue changed/)
  service.stop(first,'urgent',true)
  assert.deepEqual(queue(first),['earlier','urgent','later'])
  assert.equal(received[0].action.op,'steer')
  assert.equal(received[0].action.text,'urgent')
  assert.equal(await readFile(join(folder,received[0].files[0].path),'utf8'),'confirmed')
  // The runner finishes in the same interval. The next agent must not
  // receive the reserved item as a standalone prompt, even on a double click.
  hold.get('working').resolve()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(runs.length,1)
  const before=refresh
  ack.resolve()
  await sending
  await done(first)
  assert(refresh>before)
  assert.deepEqual(runs.map(r=>r.request.user),['working','earlier','later'])
  assert.deepEqual(runs[1].request.history[0].clarifications,['urgent'])
  assert.deepEqual(history(first).map(t=>t.id),['working','earlier','later'])
  assert.equal(history(first)[0].attachments[0].name,file.name)
  assert.equal(history(first)[0].attachments[0].clarification,0)
  assert.equal((await service.search.find('p','urgent'))[0].turnId,'working')
  assert.deepEqual(await readdir(folder),[])
  service.start(request(first,'urgent'))
  assert.equal(history(first).length,3)

  const second=await held('busy')
  await service.submit({...request(second,'refused'),inputs:[file]})
  service.start(request(second,'waiting'))
  for(const [failure,expected] of [['rejected',/STUB_STEER_REJECTED/],['STUB_DELIVERY_UNKNOWN',/STUB_DELIVERY_UNKNOWN/]]) {
    ack=Promise.withResolvers()
    const count=received.length
    const result=assert.rejects(send(second,'refused','steer','busy'),expected)
    await waitFor(()=>received.length>count)
    ack.reject(Error(failure))
    await result
    const saved=history(second).find(t=>t.id==='refused')
    assert(!saved.queueSending && saved.attachments[0].id)
    if(failure==='rejected') {
      assert.deepEqual(queue(second),['refused','waiting'])
      assert.deepEqual(await readdir(folder),[])
    } else {
      assert(saved.workStarted && saved.unsent && saved.status==='interrupted')
      assert.deepEqual(queue(second),['waiting'])
    }
  }
  hold.get('busy').resolve()
  await done(second)
  assert.equal(runs.at(-1).request.user,'waiting')
  assert(!JSON.stringify(runs.at(-1).request.history).includes('refused'))
  assert.deepEqual(await readdir(folder),[])

  // The chosen instruction must survive an agent failure. The original
  // request alone could omit an important restriction from the follow-up.
  const retry=await held('recover')
  ack=Promise.withResolvers()
  const composing=service.direct(retry,'recover',{op:'steer',text:'only locally'})
  await service.submit({...request(retry,'new-input'),inputs:[file]})
  await assert.rejects(send(retry,'new-input','steer','recover'),/Queue changed/)
  ack.resolve()
  await composing
  await send(retry,'new-input','steer','recover')
  hold.get('recover').reject(Object.assign(Error('agent stopped'),{started:true}))
  await done(retry)
  const failed=history(retry)[0]
  assert.equal(failed.status,'error')
  assert.equal(failed.attachments[0].clarification,1)
  const message=turnRequestText(failed)
  assert.equal(message,'recover\n\nonly locally\n\nnew-input')
  const repeat={...request(retry,'repeat'),retryOf:failed.id}
  await assert.rejects(service.submit({...repeat,message:failed.message}),/Invalid retry/)
  await service.submit({...repeat,message})
  await done(retry)
  assert.equal(runs.at(-1).request.user,message)
  assert.equal(runs.at(-1).request.attachments[0].name,file.name)
  assert.equal(history(retry).at(-1).attachments[0].clarification,undefined)

  const storeError=await held('acknowledged')
  service.start(request(storeError,'one-shot'))
  db.exec("CREATE TEMP TRIGGER fail_steer BEFORE INSERT ON chat_steered BEGIN SELECT RAISE(ABORT,'write failure'); END")
  await assert.rejects(send(storeError,'one-shot','steer','acknowledged'),/STUB_STEER_SAVE_FAILED/)
  db.exec('DROP TRIGGER fail_steer')
  hold.get('acknowledged').resolve()
  await done(storeError)
  assert.equal(history(storeError).at(-1).error,'STUB_STEER_SAVE_FAILED')
  assert.equal(received.filter(r=>r.action.text==='one-shot').length,1)
  assert(!runs.some(r=>r.request.user==='one-shot'))

  // Pausing the queue lets the owner launch just one task, preserving the
  // other rows and their pause. The prior turn id cannot be reused.
  const paused=await held('pausing',false)
  for(const text of ['leave','chosen']) service.start(request(paused,text))
  service.queueChange(paused,{id:'leave',pause:true})
  hold.get('pausing').resolve()
  await done(paused)
  await assert.rejects(send(paused,'chosen','background','pausing'),/Queue changed/)
  await send(paused,'chosen','start','')
  await done(paused)
  assert.deepEqual(queue(paused),['leave'])
  assert(history(paused).find(t=>t.id==='leave').queuePaused)
  assert.equal(runs.at(-1).request.user,'chosen')
  service.queueChange(paused,{id:'leave',pause:false})
  await done(paused)

  const parent=await held('background',false)
  service.start(request(parent,'fifo'))
  await service.submit({...request(parent,'priority'),inputs:[file],fast:true,reasoning:'medium'})
  const launch=()=>send(parent,'priority','background','background',{expectedEffort:'medium'})
  const children=()=>service.threads('p').filter(t=>t.parentId===parent)
  db.exec("CREATE TEMP TRIGGER fail_launch BEFORE UPDATE ON chat_turns WHEN NEW.id='priority' AND NEW.state='running' BEGIN SELECT RAISE(ABORT,'write failure'); END")
  await assert.rejects(launch(),/write failure/)
  assert.equal(children().length,0)
  assert.deepEqual(history(parent).map(t=>t.status),['running','queued','queued'])
  db.exec('DROP TRIGGER fail_launch')
  await launch()
  await assert.rejects(launch(),/Queue changed/)
  await done(parent)
  assert.equal(children().length,1)
  assert.equal(history(children()[0].id)[0].status,'running')
  assert.deepEqual(runs.slice(-3).map(r=>r.request.user),['background','priority','fifo'])
  const priority=runs.at(-2)
  assert(priority.fast && priority.effort==='medium' && priority.request.attachments[0].name===file.name)
  assert.deepEqual(priority.request.history,[])
  hold.get('background').resolve()
  await waitFor(()=>history(parent).some(t=>t.kind==='subsession-result'))
  assert.equal(history(parent).filter(t=>t.kind==='subsession-result').length,1)
  assert.equal(runs.filter(r=>r.request.user==='background').length,1)

  // Editing locks the row, not the entire queue. A finishing agent must
  // never launch the old text or overtake the editor with a later prompt.
  const editing=await held('editing')
  const change=action=>service.queueChange(editing,action)
  await service.submit({...request(editing,'draft'),inputs:[file],reasoning:'medium',fast:true})
  const draft=()=>history(editing).find(t=>t.id==='draft')
  const attachment=draft().attachments[0].id
  for(const name of ['following','next','remove-me']) service.start(request(editing,name))
  const version={id:'draft',expectedMessage:'draft'}
  assert.throws(()=>change({...version,edit:'desktop',expectedMessage:'old'}),/Queue changed/)
  change({...version,edit:'desktop'})
  const saving={...version,expectedEdit:draft().queueEditing}
  assert.match(saving.expectedEdit,/^desktop-/)
  await assert.rejects(send(editing,'draft','steer','editing',{expectedEffort:'medium'}),/Queue changed/)
  assert.throws(()=>change({...version,edit:'phone'}),/Queue changed/)
  assert.throws(()=>change({...version,remove:true}),/Queue changed/)
  assert.throws(()=>change({...saving,message:'   '}),/Invalid text/)
  assert.throws(()=>change({...saving,message:'x'.repeat(200001)}),/Invalid text/)
  assert.throws(()=>change({...saving,message:'stale',expectedEdit:'old'}),/Queue changed/)
  assert.throws(()=>change({id:'following',combine:'draft'}),/Incompatible tasks/)
  change({id:'next',before:'draft'})
  change({id:'remove-me',remove:true,expectedMessage:'remove-me'})
  assert.throws(()=>change({id:'remove-me',remove:true,expectedMessage:'remove-me'}),/Queue changed/)
  assert.throws(()=>change({id:'editing',remove:true,expectedMessage:'editing'}),/Queue changed/)
  assert.deepEqual(queue(editing),['next','draft','following'])
  hold.get('editing').resolve()
  await done(editing)
  assert.equal(runs.at(-1).request.user,'next')
  assert.deepEqual(queue(editing),['draft','following'])
  assert.equal(draft().queueEditing,saving.expectedEdit)
  assert.equal(draft().attachments[0].id,attachment)
  change({...saving,message:'  New text\nwith two lines.  '})
  await done(editing)
  assert.deepEqual(runs.slice(-2).map(r=>r.request.user),['New text\nwith two lines.','following'])
  assert(!runs.some(r=>r.request.user==='draft' || r.request.user==='remove-me'))
  assert.equal(runs.at(-2).request.attachments[0].name,file.name)
  assert(runs.at(-2).fast && runs.at(-2).effort==='medium')
  assert(!draft().queueEditing && draft().attachments[0].id===attachment)

  const cancel=await held('cancel')
  const old={id:'original',expectedMessage:'original'}
  service.start(request(cancel,'original'))
  service.start(request(cancel,'unused'))
  const edit=action=>service.queueChange(cancel,action)
  const token=()=>history(cancel).find(t=>t.id===old.id).queueEditing
  edit({...old,edit:'phone'})
  const firstVersion=token()
  edit({id:old.id,pause:true})
  hold.get('cancel').resolve()
  await done(cancel)
  edit({...old,edit:'cancel',expectedEdit:firstVersion})
  assert.deepEqual(queue(cancel),['original','unused'])
  edit({...old,edit:'desktop'})
  assert.throws(()=>edit({...old,message:'stale',expectedEdit:firstVersion}),/Queue changed/)
  edit({...old,message:'revised',expectedEdit:token()})
  assert.throws(()=>edit({...old,remove:true}),/Queue changed/)
  edit({id:'unused',remove:true,expectedMessage:'unused'})
  edit({id:old.id,edit:'desktop',expectedMessage:'revised'})
  edit({id:old.id,pause:false})
  assert.deepEqual(queue(cancel),['original'])
  edit({id:old.id,edit:'cancel',expectedMessage:'revised',expectedEdit:token()})
  await done(cancel)
  assert.equal(runs.at(-1).request.user,'revised')
  assert.equal(runs.filter(r=>r.request.user==='revised').length,1)

  // A crash in the acknowledgement window must not turn a possibly
  // delivered clarification back into an automatically resumable task.
  const interrupted=await held('closing')
  service.start(request(interrupted,'unconfirmed'))
  service.start(request(interrupted,'untouched'))
  service.queueChange(interrupted,{id:'untouched',edit:'desktop',expectedMessage:'untouched'})
  ack=Promise.withResolvers()
  const awaiting=send(interrupted,'unconfirmed','steer','closing')
  assert(history(interrupted).some(t=>t.queueSending))
  service.close()
  ack.reject(Error('STUB_DELIVERY_UNKNOWN'))
  hold.get('closing').resolve()
  await awaiting
  const restored=open()
  const [,unknown,normal]=restored.history(interrupted)
  assert.equal(unknown.error,'STUB_DELIVERY_UNKNOWN')
  assert(!unknown.resumable && unknown.workStarted && !unknown.queueSending)
  assert(normal.resumable && normal.error==='STUB_QUEUE_ENDED' && !normal.queueEditing)
  assert.throws(()=>restored.queueChange(interrupted,{resume:['unconfirmed']}))
  restored.close()
  db.close()
  console.log('PASS send now from queue: steer, acknowledgement races, uploads, restart, pause, atomic handoff, FIFO')
}
