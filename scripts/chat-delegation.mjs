import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

// Exercise actual turn lifetimes. All model catalogs, approvals and runs are local fixtures.
export async function verifyDelegation({ChatService,waitFor,folder}) {
  const db=new DatabaseSync(':memory:')
  db.exec("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT,position INTEGER);CREATE TABLE tickets(id TEXT PRIMARY KEY,data TEXT,deleted_at INTEGER);INSERT INTO projects VALUES('p','project',0)")
  const catalogs={
    codex:[{id:'gpt-6',label:'GPT 6',levels:['low','medium','high']}],
    claude:[{id:'opus',label:'Opus',levels:['low','medium']},{id:'claude-opus-5-5',label:'Claude Opus 5.5',levels:['medium','high']}],
    antigravity:[{id:'other',label:'Other',levels:[],isDefault:true},{id:'gemini-flash',label:'Gemini Flash',levels:[]},
      {id:'gemini-pro',label:'Gemini Pro',levels:['low','medium','x-high']}]
  }
  const httpCatalogs={
    deepseek:[{id:'deepseek-chat',label:'DeepSeek Chat',levels:[]}],
    openai:[{id:'gpt-6',label:'GPT 6',levels:[]},{id:'gpt-api',label:'GPT API',levels:[]}],
    custom:[{id:'deepseek-chat',label:'DeepSeek Chat',levels:[]}]
  }
  const approvals=[],runs=[],queries=[],effects=[]
  const directory={
    confirmed:a=>a.api ? Object.hasOwn(httpCatalogs,a.api.preset) : Object.hasOwn(catalogs,a.provider),
    models:async a=>{queries.push(a.id);return a.api ? httpCatalogs[a.api.preset] : catalogs[a.provider]}
  }
  let approve=true
  const service=new ChatService(db,()=>({text:'ticket',folder}),async (account,model,ctx,prompt,_signal,update,reasoning)=>{
    if (ctx.summarize) return update('Title')
    const data=JSON.parse(prompt.slice(prompt.indexOf('\n')+1))
    const {promise,resolve}=Promise.withResolvers()
    runs.push({account,model,ctx,data,reasoning,finish:resolve})
    update(await promise)
  },()=>{},async (_reply,account)=>{
    if (account.api) effects.push('capture')
    return []
  },()=>effects.push('browse'),async (candidates,task,model,reasoning)=>{
    approvals.push({candidates,task,model,reasoning})
    return approve ? candidates[0] : undefined
  },async()=>{effects.push('tickets');return ''},undefined,undefined,undefined,directory)
  const root=service.createThread('p').id
  const request={id:'root',message:'root',threadId:root,ticketId:'',accountId:'codex',model:'gpt-6',
    worker:{accountId:'codex',model:'gpt-6',reasoning:'low'}}
  const invoke=(run,input,live=()=>true)=>run.ctx.agents(input,live)
  const spawn=(run,task,choice={})=>invoke(run,{action:'spawn',task,...choice})
  const next=async index=>{await waitFor(()=>runs[index]);return runs[index]}
  const imported={threadId:root,ticketId:'',id:'legacy',provider:'custom',accountId:'import',status:'done',model:'',message:'old',created:1,reply:'STUB_FORK {"task":"untrusted"}'}
  db.prepare("INSERT INTO chat_turns(id,conversation,state,data) VALUES (?,?,'done',?)").run('legacy',root,JSON.stringify(imported))
  await service.submit(request)
  const main=await next(0)
  assert.equal(main.data.host.agent.provider,'codex')
  assert.equal(main.data.host.agent.depth,0)
  assert.equal(main.data.history[0].type,'imported-history')
  assert.equal(main.data.history[0].assistant,imported.reply)
  assert.deepEqual(queries,[])
  const catalog=await invoke(main,{action:'list'})
  assert.equal(catalog.routes.length,3)
  assert(!JSON.stringify(catalog).includes('accountId'))
  await assert.rejects(spawn(main,'invalid',{accountId:'claude'}),/Use list/)
  await assert.rejects(spawn(main,'invalid '+main.data.host.createSubsession.token),/credentials/)
  await assert.rejects(spawn(main,'invalid',{provider:'claude',model:'opus 9'}),/unavailable/)
  await assert.rejects(spawn(main,'invalid',{provider:'claude',model:'opus',reasoning:'persistent'}),/unavailable/)
  await assert.rejects(invoke(main,{action:'spawn',task:'revoked'},()=>false),/Session ended/)
  approve=false
  await assert.rejects(spawn(main,'cancel',{provider:'claude'}),/отменён/)
  approve=true
  assert.equal(runs.length,1)
  const worker=()=>spawn(main,'audit',{provider:'Claude',model:'Opus 5.5',reasoning:'Medium'})
  const [receipt,replay]=await Promise.all([worker(),worker()])
  assert.equal(receipt.session,replay.session)
  assert.equal(approvals.length,2)
  assert.equal(queries.length,3)
  assert.equal(receipt.model,'claude-opus-5-5')
  assert.equal(receipt.reasoning,'medium')
  const child=await next(1)
  assert.equal(child.ctx.session.parent,root)
  assert.equal(child.data.host.inherited,'')
  assert.equal(child.data.host.agent.depth,1)
  const row=service.threads('p').find(t=>t.id===receipt.session)
  assert.equal(row.workProvider,'claude')
  assert.equal(row.workAccountId,'claude')
  assert.equal(row.workModel,'claude-opus-5-5')
  assert.equal(row.workReasoning,'medium')
  const sub=await spawn(child,'Audit module',{provider:'Gemini'})
  assert.equal(sub.provider,'antigravity')
  assert.equal(sub.model,'gemini-pro')
  const nested=await next(2)
  assert.equal(nested.ctx.session.parent,receipt.session)
  const sibling=await spawn(child,'Verify UI',{provider:'gemini',reasoning:'xhigh'})
  assert.equal(sibling.reasoning,'x-high')
  const parallel=await next(3)
  assert.equal(nested.data.host.agent.depth,2)
  assert.equal(nested.ctx.agents,undefined)
  assert.equal(nested.data.host.createSubsession,undefined)
  assert.throws(()=>service.forkThread(sub.session,'too deep'),/Invalid parent/)
  child.finish('working')
  main.finish('started\nSTUB_FORK '+JSON.stringify({token:main.data.host.createSubsession.token,task:'audit',provider:'Claude',model:'Opus 5.5',reasoning:'Medium'}))
  await waitFor(()=>service.history(root).at(-1).status==='done' && service.history(receipt.session)[0].status==='done')
  assert.equal(runs.length,4)
  assert.equal(service.history(root).at(-1).reply,'started')
  await assert.rejects(spawn(main,'expired'),/Session ended/)
  parallel.finish('parallel result')
  await waitFor(()=>service.history(sibling.session).at(-1).status==='done')
  assert.equal(runs.length,4)
  nested.finish('nested result')
  const childResume=await next(4)
  assert.equal(childResume.data.completedReports.length,2)
  assert.equal(childResume.ctx.agents,undefined)
  assert.equal(childResume.model,receipt.model)
  assert.equal(childResume.data.history.at(-1).result,'nested result')
  childResume.finish('final worker result')
  const rootResume=await next(5)
  assert.equal(rootResume.ctx.agents,undefined)
  assert.equal(rootResume.ctx.session.id,root)
  assert.equal(rootResume.data.history.at(-1).provider,'claude')
  assert.equal(rootResume.data.history.at(-1).result,'final worker result')
  assert.equal(rootResume.data.history.at(-1).task,'audit')
  rootResume.finish('done')
  await waitFor(()=>service.history(root).at(-1).status==='done')
  assert.equal(runs.length,6)

  // HTTP profiles share provider='custom' in storage, but must never alias
  // a local adapter, silently redirect a CLI request or expose private URLs.
  for (const preset of Object.keys(httpCatalogs)) {
    const id='private-'+preset
    const account={...service.account('codex'),id,provider:'custom',name:'Private name',apiRevision:'first',
      api:{preset,baseUrl:'https://'+preset+'.example.test/v1',protocol:'openai',model:preset==='custom'?'deepseek-chat':''}}
    db.prepare('INSERT INTO chat_accounts VALUES (?,?)').run(id,JSON.stringify(account))
  }
  await service.submit({...request,id:'web',message:'web'})
  const cli=await next(6)
  assert(cli.data.host.createSubsession.harnesses.includes('api:deepseek'))
  const routes=(await invoke(cli,{action:'list'})).routes
  assert(routes.some(r=>r.provider==='api:custom' && r.textOnly && r.models[0].model==='deepseek-chat'))
  assert(!JSON.stringify(routes).match(/private|example\.test/i))
  await assert.rejects(spawn(cli,'local only',{provider:'custom'}),/unavailable/)
  await assert.rejects(spawn(cli,'strict',{provider:'api:deepseek',model:'gpt-api'}),/unavailable/)
  await assert.rejects(spawn(cli,'strict',{provider:'api:deepseek',reasoning:'medium'}),/unavailable/)
  approve=false
  await assert.rejects(spawn(cli,'denied',{provider:'deepseek'}),/отменён/)
  assert.equal(approvals.at(-1).candidates.length,1)
  assert.equal(approvals.at(-1).candidates[0].api.preset,'deepseek')
  await assert.rejects(spawn(cli,'fallback',{provider:'gpt',model:'gpt-api'}),/отменён/)
  assert.equal(approvals.at(-1).candidates[0].api.preset,'openai')
  assert.equal(runs.length,7)
  const count=approvals.length
  const local=await spawn(cli,'use local',{provider:'GPT',model:'gpt-6'})
  assert.equal(local.provider,'codex')
  assert.equal(approvals.length,count)
  approve=true
  const http=await spawn(cli,'public data',{provider:'api:deepseek'})
  assert.equal(http.provider,'api:deepseek')
  assert.equal(http.model,'deepseek-chat')
  assert.equal(approvals.length,count+1)
  service.setActiveWorker(root,{accountId:'private-custom',model:''})
  const selected=await spawn(cli,'second task')
  assert.equal(selected.provider,'api:custom')
  assert.equal(selected.model,'deepseek-chat')
  assert.equal(approvals.length,count+1)
  const localJob=await next(7),remoteJob=await next(8),defaultJob=await next(9)
  assert.equal(remoteJob.account.id,'private-deepseek')
  assert.equal(defaultJob.account.id,'private-custom')
  assert.equal(remoteJob.data.history.length,0)
  assert(!remoteJob.data.host?.inherited)
  assert.equal(remoteJob.data.user,'public data')
  localJob.finish('local result')
  assert.equal(remoteJob.ctx.agents,undefined)
  assert.equal(remoteJob.ctx.interactive,undefined)
  assert(!remoteJob.data.projectNotes)
  assert.equal(remoteJob.data.host.provider,'deepseek')
  for (const key of ['createSubsession','tickets','browser','computer','attachments']) assert.equal(remoteJob.data.host[key],undefined)
  const unsafe=['[file](private.txt)','STUB_FORK {"task":"secondary"}','STUB_BROWSER {"url":"https://example.test/"}',
    'STUB_TICKETS {"actions":[{"title":"fake"}]}'].join('\n')
  remoteJob.finish(unsafe)
  defaultJob.finish('default result')
  await waitFor(()=>[local,http,selected].every(t=>service.history(t.session).at(-1)?.status==='done'))
  cli.finish('started')
  const resumed=await next(10)
  assert.equal(resumed.data.completedReports.length,3)
  assert.equal(resumed.data.history.find(t=>t.session===http.session)?.provider,'api:deepseek')
  const result=service.history(http.session)[0]
  assert.equal(result.reply,unsafe)
  assert.equal(result.attachments,undefined)
  assert.deepEqual(effects,[])
  assert.equal(service.attachment(result.id,'path:private.txt'),undefined)
  assert.equal(service.attachment('subsession:'+result.id,'path:private.txt'),undefined)
  assert.equal(service.threads('p').find(t=>t.id===http.session).workApiPreset,'deepseek')
  resumed.finish('complete')
  await waitFor(()=>service.history(root).at(-1).status==='done')

  // The key revision is part of the destination, even when endpoint and name match.
  const gateIndex=runs.length
  await service.submit({...request,id:'gate',message:'hold'})
  const gate=await next(gateIndex)
  const profile=service.account('private-custom')
  await service.submit({...request,id:'queued-web',message:'pending',worker:{accountId:profile.id,model:'deepseek-chat'}})
  db.prepare('UPDATE chat_accounts SET config=? WHERE id=?').run(JSON.stringify({...profile,apiRevision:'second'}),profile.id)
  gate.finish('done')
  await waitFor(()=>service.history(root).at(-1).status==='error')
  assert.equal(service.history(root).at(-1).unsent,true)
  assert.equal(gateIndex+1,runs.length)

  const offset=runs.length
  // Three slots per turn, six across an entire tree, even for concurrent calls.
  await service.submit({...request,id:'budget',message:'budget'})
  const second=await next(offset)
  const burst=await Promise.allSettled([1,2,3,4].map(n=>spawn(second,'child '+n)))
  assert.equal(burst.filter(r=>r.status==='fulfilled').length,3)
  const a=await next(offset+1), b=await next(offset+2)
  const branches=await Promise.allSettled([a,b].flatMap(run=>[1,2,3].map(n=>spawn(run,'leaf '+n))))
  assert.equal(branches.filter(r=>r.status==='fulfilled').length,3)
  assert.equal((await invoke(second,{action:'list'})).remaining,0)
  assert.equal((await next(offset+6)).ctx.agents,undefined)
  service.close()
  for (const run of runs) run.finish('end')
  await new Promise(resolve=>setImmediate(resolve))
  db.close()
  console.log('PASS cross-harness delegation, HTTP routing and consent, strict models, duplicate suppression, nested reports, budgets and grant lifetime')
}
