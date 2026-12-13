// Run with node --experimental-vm-modules. Verifies streaming agent steps, AI titles, and editable dictation.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises'
import { readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stripTypeScriptTypes } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import vm from 'node:vm'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as shared from '../src/shared/chat.ts'
import { ChatStreamParser } from '../src/main/chat-stream.ts'
import { chatProgress, recentProgress } from '../src/shared/chat-progress.ts'
import { verifyDelegation } from './chat-delegation.mjs'
import { verifyQueueNow } from './chat-queue-now.mjs'

// 1. Antigravity stream-json parsing (thinking + tool + response + result)
{
  const p = new ChatStreamParser('antigravity')
  p.feedLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'thinking', state: 'ACTIVE', text_delta: 'Inspecting files' } }))
  p.feedLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'thinking', state: 'DONE', text_delta: ' now.' } }))
  p.feedLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 2, step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command', tool_info: { call_id: 'c1', command: 'npm test' } } }))
  p.feedLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 2, step_type: 'tool', state: 'DONE', tool_name: 'run_command', tool_info: { call_id: 'c1', output: 'All tests passed' } } }))
  p.feedLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 3, step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Done!' } }))
  p.feedLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Done!' } }))
  const snap = p.snapshot()
  assert.equal(snap.reply, 'Done!')
  assert.equal(snap.steps.length, 2)
  assert.equal(snap.steps[0].kind, 'thinking')
  assert.equal(snap.steps[0].detail, 'Inspecting files now.')
  assert.equal(snap.steps[0].status, 'done')
  assert.equal(snap.steps[1].kind, 'tool')
  assert.equal(snap.steps[1].title, 'Shell')
  assert.equal(snap.steps[1].detail, 'npm test')
  assert.equal(snap.steps[1].output, 'All tests passed')
  assert.equal(snap.steps[1].status, 'done')
}

{
  const p = new ChatStreamParser('antigravity')
  const feed = step_update => p.feedLine(JSON.stringify({event:'step_update',step_update}))
  feed({step_index:1,step_type:'agent_response',text_delta:'Проверяю ',thought_delta:'Private thoughts'})
  feed({step_index:1,step_type:'agent_response',text_delta:'тесты.'})
  assert.equal(p.snapshot().reply,'Проверяю тесты.')
  feed({step_index:2,step_type:'tool',tool_name:'shell',tool_info:{command:'npm test'}})
  assert.equal(p.snapshot().reply,'')
  feed({step_index:3,step_type:'agent_response',text_delta:'Тесты прошли.'})
  feed({step_index:4,step_type:'agent_response',text_delta:'Готово.'})
  const {reply,steps} = p.snapshot()
  assert.equal(reply,'Готово.')
  assert.deepEqual(steps.filter(s=>s.commentary).map(s=>s.detail),['Проверяю тесты.','Тесты прошли.'])
}

// 2. Codex --json parsing + plain fallback
{
  const p = new ChatStreamParser('codex')
  p.feedLine(JSON.stringify({ type: 'thread.started', thread_id: 't1' }))
  p.feedLine(JSON.stringify({ type: 'item.completed', item: { id: 'r1', type: 'reasoning', text: 'Checking config' } }))
  p.feedLine(JSON.stringify({ type: 'item.started', item: { id: 'cmd1', type: 'command_execution', command: 'git status', status: 'in_progress' } }))
  p.feedLine(JSON.stringify({ type: 'item.completed', item: { id: 'cmd1', type: 'command_execution', command: 'git status', exit_code: 0, aggregated_output: 'clean', status: 'completed' } }))
  p.feedLine(JSON.stringify({ type: 'item.completed', item: { id: 'f1', type: 'file_change', changes: [{ kind: 'update', path: 'src/app.ts' }], status: 'completed' } }))
  p.feedLine(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Updated.' } }))
  const snap = p.snapshot()
  assert.equal(snap.reply, 'Updated.')
  assert.equal(snap.steps.length, 3)
  assert.equal(snap.steps[0].kind, 'thinking')
  assert.equal(snap.steps[1].title, 'Shell')
  assert.equal(snap.steps[1].output, 'clean')
  assert.equal(snap.steps[2].title, 'Edit')
  assert(snap.steps[2].detail.includes('src/app.ts'))

  p.feedLine(JSON.stringify({type:'item.completed',item:{id:'note',type:'agent_message',phase:'commentary',text:'Tests passed'}}))
  assert.equal(p.snapshot().steps.at(-1).commentary,true)
  assert(!p.snapshot().steps[0].commentary)
  p.feedLine(JSON.stringify({type:'error',message:'Reconnecting'}))
  assert.equal(p.failure,'Reconnecting')
  p.feedLine(JSON.stringify({type:'turn.completed'}))
  assert.equal(p.failure,'')
  p.feedLine(JSON.stringify({type:'turn.failed',error:{message:'Access denied'}}))
  p.feedLine(JSON.stringify({type:'turn.completed'}))
  assert.equal(p.failure,'Access denied')
  const unexpected = new ChatStreamParser('codex')
  unexpected.feedLine(JSON.stringify({type:'turn.failed',error:{message:{message:'Access denied',toString:null}}}))
  assert.equal(unexpected.failure,'Access denied')
  // Fallback for non-JSONL fixture output
  const plain = new ChatStreamParser('codex')
  plain.feedLine(JSON.stringify({ name: 'test', args: ['--json'] }))
  assert.equal(JSON.parse(plain.snapshot().reply).name, 'test')
}

// Unphased exec messages become updates as soon as the next action starts.
{
  const p = new ChatStreamParser('codex')
  const emit = (item,type='item.completed')=>p.feedLine(JSON.stringify({type,item}))
  emit({id:'m',type:'agent_message',text:'Проверяю очередь.'})
  assert.equal(p.snapshot().reply,'Проверяю очередь.')
  emit({id:'cmd',type:'command_execution',command:'git diff -- private.ts'},'item.started')
  assert.equal(p.snapshot().reply,'')
  assert.deepEqual(p.snapshot().steps.map(s=>s.id),['codex-note-m','cmd'])
  for(let i=0;i<103;i++) emit({id:'r'+i,type:'command_execution',command:'Get-Content private.ts',exit_code:0})
  emit({id:'edit',type:'file_change',changes:[{path:'secret.txt'}]})
  emit({id:'test',type:'command_execution',command:'npm.cmd test',exit_code:1})
  assert.equal(p.snapshot().steps.length,80)
  const {entries}=chatProgress(p.snapshot().steps)
  assert.deepEqual(entries.map(row=>row.kind==='note'?row.text:row.action),['Проверяю очередь.','diff','read','edit','test'])
  assert.equal(entries[1].status,'running')
  assert.equal(entries[2].count,76)
  assert.equal(entries.at(-1).status,'error')
  assert(!JSON.stringify(entries).includes('private'))
  assert.equal(recentProgress(entries,1).length,3)
  emit({id:'final',type:'agent_message',phase:'final_answer',text:'Готово.'})
  p.finishSteps()
  assert.equal(p.snapshot().steps[1].status,'unknown')
  assert.equal(p.snapshot().reply,'Готово.')
  const classify=detail=>chatProgress([{kind:'tool',title:'Shell',detail}]).entries[0].action
  for (const [command,action] of [
    ['"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $PSDefaultParameterValues[\'Get-Content:Encoding\']=\'UTF8\'; rg -n secret"','search'],
    ['/bin/bash -lc "npm run build"','build'],['npm.cmd run typecheck','check'],['git status','git'],
    ['echo "npm test"','shell'],['python -m pytest','test'],['node scripts/chat-ux-smoke.mjs','test'],
    ['Test-Path script.ps1','checkEnv'],['test -f file','shell'],['node build.mjs','build'],
    ['node scripts/custom.mjs','script'],['Get-Command node','checkEnv'],
    ['powershell.exe -Command \'[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $PSDefaultParameterValues[\'"\'Get-Content:Encoding\']=\'UTF8\'; Get-Content foo\'','read'],
    ['pwsh -Command "[Console]::OutputEncoding = $OutputEncoding = [System.Text.UTF8Encoding]::new($false)\nnpm.cmd run build"','build']
  ]) assert.equal(classify(command),action,command)
  for(let i=0;i<100;i++) emit({id:'m'+i,type:'agent_message',phase:'commentary',text:'Progress '+i})
  for(let i=0;i<100;i++) emit({id:'c'+i,type:'command_execution',command:'git diff'})
  const kept=p.snapshot().steps
  assert.equal(kept.length,80)
  assert(kept.some(s=>s.detail==='Progress 99') && kept.filter(s=>s.kind==='tool').length>=60)
  assert.deepEqual(recentProgress(chatProgress(kept).entries,1).filter(e=>e.kind==='note').map(e=>e.text),['Progress 98','Progress 99'])
}

{
  const p=new ChatStreamParser('droid')
  const feed=e=>p.feedLine(JSON.stringify(e))
  feed({type:'system',tools:['PRIVATE']})
  feed({type:'message',role:'user',text:'PRIVATE'})
  feed({type:'message',role:'assistant',text:'Начал проверку.'})
  feed({type:'tool_call',id:'a',toolName:'Execute',parameters:{description:'PRIVATE',command:'npm run build'}})
  feed({type:'tool_result',id:'a',isError:true,error:{message:'PRIVATE'}})
  feed({type:'message',role:'assistant',text:'Исправляю.'})
  feed({type:'tool_call',id:'b',toolName:'ApplyPatch',parameters:{file_path:'PRIVATE'}})
  feed({type:'tool_result',id:'b',isError:false,value:'PRIVATE'})
  feed({type:'completion',finalText:'Готово.',usage:{input_tokens:2,output_tokens:1}})
  assert.equal(p.snapshot().reply,'Готово.')
  const feedEntries=chatProgress(p.snapshot().steps).entries
  assert.deepEqual(feedEntries.map(e=>e.kind==='note'?e.text:e.action+'-'+e.status),
    ['Начал проверку.','build-error','Исправляю.','edit-done'])
  assert(!JSON.stringify(feedEntries).includes('PRIVATE'))
  assert.deepEqual(p.usage,{input:2,output:1})
  const failed=new ChatStreamParser('droid')
  failed.feedLine(JSON.stringify({type:'error',message:'Agent failed'}))
  assert.equal(failed.failure,'Agent failed')
}

for (const provider of ['claude','opencode']) {
  const p = new ChatStreamParser(provider)
  const feed = e=>p.feedLine(JSON.stringify(e))
  const text = text=>feed(provider==='claude'?{type:'assistant',message:{content:[{type:'text',text}]}}:{type:'text',part:{text}})
  text('Перед правкой.')
  feed(provider==='claude'?{type:'assistant',message:{content:[{type:'tool_use',id:'a',name:'Edit'}]}}:
    {type:'tool_use',part:{callID:'a',tool:'edit',state:{status:'completed'}}})
  assert.equal(p.snapshot().reply,'')
  text('Ответ.')
  assert.equal(p.snapshot().reply,'Ответ.')
  assert.deepEqual(p.snapshot().steps.map(s=>s.commentary?s.detail:s.title),['Перед правкой.','Edit'])
}

// 3. Claude stream-json parsing (thinking + tool_use + commentary archiving + tool_result + result)
{
  const p = new ChatStreamParser('claude')
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'message_start' } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me check' } } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Reading the file now.' } } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu1', name: 'Read', input: {} } } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"file_path":"README.md"}' } } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_stop', index: 2 } }))
  p.feedLine(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'STUB docs', is_error: false }] } }))
  p.feedLine(JSON.stringify({ type: 'result', is_error: false, result: 'All set.' }))
  const snap = p.snapshot()
  assert.equal(snap.reply, 'All set.')
  assert(snap.steps.some(s => s.kind === 'thinking' && s.detail === 'Let me check'))
  assert(snap.steps.some(s => s.kind === 'thinking' && s.detail === 'Reading the file now.'))
  const tool = snap.steps.find(s => s.id === 'tu1')
  assert.equal(tool?.title, 'Read')
  assert.equal(tool?.detail, 'README.md')
  assert.equal(tool?.output, 'STUB docs')
  assert.equal(tool?.status, 'done')
  for (const packet of [
    { type:'error', error:{message:'Access denied'} },
    { type:'stream_event', event:{type:'error',error:{message:'Access denied'}} },
    { type:'result', subtype:'error_during_execution', errors:[{message:'Access denied'}] },
    { type:'result', is_error:true, errors:'Access denied' }
  ]) {
    const failed = new ChatStreamParser('claude')
    failed.feedLine(JSON.stringify(packet))
    assert.equal(failed.failure,'Access denied')
    assert.equal(failed.snapshot().reply,'')
  }
}

// 4. Concurrent titles, conservative retries and recovery.
{
  const context = vm.createContext({ Buffer, Uint8Array, structuredClone, process, console, setTimeout, clearTimeout, queueMicrotask, AbortController, AbortSignal, Error, Date, JSON, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp, Promise })
  const cache = new Map()
  async function loadTs(fileUrl, overrides = {}) {
    if (cache.has(fileUrl)) return cache.get(fileUrl)
    const source = stripTypeScriptTypes(await readFile(new URL(fileUrl), 'utf8'), { mode: 'transform' })
    const mod = new vm.SourceTextModule(source, { context, identifier: fileUrl })
    await mod.link(async spec => {
      if (overrides[spec]) {
        const exp = overrides[spec]
        return new vm.SyntheticModule(Object.keys(exp), function () { for (const [k, v] of Object.entries(exp)) this.setExport(k, v) }, { context })
      }
      if (spec.startsWith('node:')) {
        const exp = await import(spec)
        return new vm.SyntheticModule(Object.keys(exp), function () { for (const [k, v] of Object.entries(exp)) this.setExport(k, v) }, { context })
      }
      const resolved = new URL(spec.endsWith('.ts') ? spec : spec + '.ts', fileUrl).href
      return loadTs(resolved, overrides)
    })
    await mod.evaluate()
    cache.set(fileUrl, mod)
    return mod
  }
  const chatServiceMod = await loadTs(new URL('../src/main/chat-service.ts', import.meta.url).href, {
    './chat-files': { removeChatFile: async () => {} },
    './chat-memory': { contextRejected: () => false, prepareContext: async (_p, _m, _i, _b, render) => render('', _p.map(row=>row.entry), _i), tokens: async () => 100 }
  })
  const { ChatService, cleanTitle, fallbackTitle } = chatServiceMod.namespace

  assert.equal(cleanTitle('"Фикс диктовки и чата."\nextra line'), 'Фикс диктовки и чата')
  assert.equal(fallbackTitle('Short'), 'Short')
  assert(fallbackTitle('A '.repeat(40)).length <= 49)

  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT, position INTEGER); CREATE TABLE tickets(id TEXT PRIMARY KEY, data TEXT, deleted_at INTEGER)')
  db.prepare('INSERT INTO projects VALUES (?,?,?)').run('p1', 'Proj', 0)
  const scratch = await mkdtemp(join(tmpdir(),'stub-chat-inputs-'))
  const folder = join(scratch,'workspace')
  const root = join(scratch,'attachments')
  await mkdir(folder)
  const { ChatInputs } = (await loadTs(new URL('../src/main/chat-inputs.ts', import.meta.url).href)).namespace
  const { launchSpec, runChat } = (await loadTs(new URL('../src/main/chat-runner.ts', import.meta.url).href)).namespace
  const inputs = new ChatInputs(db,root,async id=>{
    assert.match(id,/^[a-f0-9-]{36}$/)
    await rm(join(root,id),{recursive:true,force:true})
  })
  let threadRefresh = 0
  let mode = 'title'
  const order = []
  const eof = 'Eligibility check failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": EOF'
  const { eligibilityDisconnect, agentDiagnostic } = await import('../src/shared/chat-errors.ts')
  assert.equal(eligibilityDisconnect('antigravity',eof),true)
  assert.equal(eligibilityDisconnect('antigravity',JSON.stringify({error:eof})),true)
  assert(eligibilityDisconnect('antigravity',eof.replaceAll('/','\\/').replace('EOF','\x1b[31mEOF\x1b[0m')))
  assert.equal(eligibilityDisconnect('codex',eof),false)
  for (const bad of ['EOF',eof.replace('EOF','403 Forbidden'),eof.replace('googleapis.com','googleapis.com.example')]) {
    assert.equal(eligibilityDisconnect('antigravity',bad),false)
  }
  for (const line of [eof, JSON.stringify({error:{message:eof}}), JSON.stringify({status:'FAILED',message:eof}),
    JSON.stringify({event:'error',error:{message:eof}}), JSON.stringify({event:'result',result:{status:'FAILURE',error:eof}}),
    JSON.stringify({event:'result',result:{status:'FAILURE',response:eof}})]) {
    const parser = new ChatStreamParser('antigravity')
    parser.feedLine(line)
    assert(eligibilityDisconnect('antigravity',parser.failure))
    assert(!parser.started)
  }
  assert(!agentDiagnostic('Authorization: Bearer abc123 STUB_API_TOKEN=abc123').includes('abc123'))
  assert.equal(agentDiagnostic({toString:null}),'Unknown agent error')
  assert.equal(agentDiagnostic({message:'token=abc123'}),'token=[redacted]')
  // Exercise actual subprocess boundaries without launching any installed CLI.
  for (const [out,err,started] of [
    ['',eof,false],
    [eof,'',false],
    ['CLI starting\n'+JSON.stringify({error:{message:eof}}),'',false],
    [JSON.stringify({event:'result',result:{status:'FAILURE',error:eof}}),'',false],
    [JSON.stringify({event:'step_update',step_update:{step_type:'user_input',step_index:0}}),eof,false],
    [JSON.stringify({event:'step_update',step_update:{step_type:'tool',step_index:1,tool_name:'write_file'}}),eof,true]
  ]) {
    const script = 'process.stdin.resume(); process.stdin.on("end",()=>{process.stdout.write('+JSON.stringify(out)+');process.stderr.write('+JSON.stringify(err)+');process.exitCode=1})'
    await assert.rejects(runChat({file:process.execPath,args:['-e',script],cwd:folder},'antigravity','hello',new AbortController().signal,()=>{}),
      e=>eligibilityDisconnect('antigravity',e.message) && e.started === started)
  }
  // Withhold the final reply until a real process boundary delivered the
  // public note AND a running operation to the consumer.
  const liveScript=[
    "const send=e=>console.log(JSON.stringify(e))",
    "send({type:'message',role:'assistant',text:'Проверяю очередь.'})",
    "send({type:'tool_call',id:'1',toolName:'Execute',parameters:{command:'npm test'}})",
    "const timer=setInterval(()=>{if(!require('node:fs').existsSync('observed'))return",
    "clearInterval(timer);send({type:'tool_result',id:'1',isError:false});send({type:'completion',finalText:'Готово.'})},30)"
  ].join(';')
  let observed=false, droidResult=''
  await runChat({file:process.execPath,args:['-e',liveScript],cwd:scratch},'droid','test',new AbortController().signal,(reply,steps)=>{
    const entries=chatProgress(steps).entries
    if(!observed && !reply && entries[0]?.text==='Проверяю очередь.' && entries[1]?.action==='test' && entries[1]?.status==='running') {
      writeFileSync(join(scratch,'observed'),'ok')
      observed=true
    }
    droidResult=reply
  },undefined,6000)
  assert(observed)
  assert.equal(droidResult,'Готово.')
  // Give cold process startup on Windows headroom. Both streams still
  // outlive the idle timeout, and the silent process must still time out.
  const subprocess = (script,update=()=>{},idle=2100) => runChat({
    file:process.execPath,args:['-e','process.stdin.resume();'+script],cwd:folder
  },'custom','hello',new AbortController().signal,update,undefined,idle)
  let latest = ''
  await subprocess("let n=0;const t=setInterval(()=>{process.stdout.write('x');if(++n===5)clearInterval(t)},480)",s=>{latest=s})
  assert.equal(latest,'xxxxx')
  // Some CLIs reserve stdout for the final answer and stream progress on stderr.
  await subprocess("let n=0;const t=setInterval(()=>{console.error('step '+n);if(++n===5){clearInterval(t);console.log('finished')}},480)",s=>{latest=s})
  assert.equal(latest,'finished')
  await assert.rejects(subprocess("console.log('partial');setInterval(()=>{},1000)",s=>{latest=s}),
    e=>e.message==='Agent timed out' && e.started)
  assert.equal(latest,'partial')
  await assert.rejects(subprocess("console.log('x')",()=>{throw Error('callback')}),/Unexpected CLI output format/)
  await assert.rejects(subprocess('process.exitCode=9'),e=>/exited with code 9/.test(e.message) && e.started)
  await assert.rejects(subprocess("console.error('unhandled exception');process.exitCode=9"),e=>e.message==='unhandled exception' && e.started)
  await assert.rejects(subprocess("console.error('context_length_exceeded');process.exitCode=1"),e=>e.message==='context_length_exceeded' && !e.started)
  await assert.rejects(subprocess("console.log('part one');process.exitCode=9",s=>{latest=s}),/exited with code 9/)
  assert.equal(latest,'part one')
  // An inherited pipe can stay open after the CLI has delivered its answer.
  await subprocess(`require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},3000)'],
    {stdio:['ignore','inherit','inherit'],windowsHide:true}).unref();console.log('complete')`,s=>{latest=s})
  assert.equal(latest,'complete')
  await assert.rejects(runChat({file:join(folder,'missing-agent-executable'),args:[],cwd:folder},
    'custom','hello',new AbortController().signal,()=>{}),e=>/ENOENT/.test(e.message) && !e.started)
  const calls = []
  let release
  let runs = 0
  let staged
  const turns = []
  const service = new ChatService(
    db,
    () => ({ text: '', folder }),
    async (_acc, _model, ctx, prompt, _sig, update) => {
      if (ctx.summarize) {
        order.push('naming')
        if (mode === 'queue' && prompt.includes('move-before-start')) await new Promise(resolve=>{release=resolve})
        if (mode === 'fallback') throw Error('Title unavailable')
        if (mode === 'cancel-title') return new Promise((_,reject) => _sig.addEventListener('abort',()=>reject(Error('Stopped')),{once:true}))
        update('Исправление диктовки')
        return
      }
      const payload = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1))
      assert.equal(payload.host.title,undefined)
      order.push(service.thread(ctx.session.id).title)
      runs++
      if (mode==='queue') {
        calls.push({payload,fast:ctx.fast,session:ctx.session})
        if (payload.user==='move-with-delegation') {
          await new Promise(resolve=>{release=resolve})
          update('План готов.\nSTUB_FORK '+JSON.stringify({token:payload.host.createSubsession.token,task:'nested'}))
          return
        }
        if (payload.user==='timeout') {
          update('partial')
          throw Error('Agent timed out')
        }
        if (payload.user==='hold' && !payload.host.parent) {
          update('',[{id:'testing',kind:'tool',title:'Shell',detail:'npm test -- PRIVATE_ARGS',status:'running'}])
          await new Promise(resolve=>{release=resolve})
        }
      }
      if (mode.startsWith('input')) {
        const files = payload.attachments
        assert.equal(files.length,2)
        assert.deepEqual(files.map(f=>f.origin),['user','ticket'])
        assert.deepEqual(files,JSON.parse(JSON.stringify(ctx.inputs)))
        assert.match(files[0].path,/^\.stub-input-[a-f0-9-]{36}\/1.txt$/)
        assert.equal(await readFile(join(folder,files[0].path,'..','.gitignore'),'utf8'), '*\n')
        assert.equal(await readFile(join(folder,files[0].path),'utf8'),'notes')
        assert.equal(await readFile(join(folder,files[1].path),'utf8'),'png')
        const spec = launchSpec(_acc,'',folder,()=>process.execPath,'chat','',undefined,false,files)
        assert.deepEqual([...spec.args].filter(arg=>arg.startsWith('--image=')),['--image='+files[1].path])
        assert(!spec.args.join(' ').includes(files[0].name))
        staged = files
        if (mode === 'input-cancel') return new Promise((_,reject)=>_sig.addEventListener('abort',()=>reject(Error('Stopped')),{once:true}))
      }
      if (mode === 'transient' || mode === 'started') {
        // Drive the service and real runner together, including the JSON envelope
        // on stdin and a child that reports an EOF only on stderr.
        const first = mode === 'started' ? JSON.stringify({event:'step_update',step_update:{step_type:'tool',step_index:1,tool_name:'write_file'}}) : ''
        const script = `
          let stdin = ''
          process.stdin.setEncoding('utf8').on('data', chunk => { stdin += chunk })
          process.stdin.on('end', () => {
            const prompt = JSON.parse(stdin).message.content
            const request = JSON.parse(prompt.slice(prompt.indexOf('\\n')+1))
            if (${runs} === 1) {
              process.stdout.write(${JSON.stringify(first)})
              process.stderr.write(${JSON.stringify(eof)})
              process.exitCode = 1
              return
            }
            console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'Готово: '+request.user}}))
          })
        `
        return runChat({file:process.execPath,args:['-e',script],cwd:ctx.folder},_acc.provider,prompt,_sig,update)
      }
      if (mode === 'denied') throw Error(eof.replace('EOF','403 Forbidden'))
      if (mode === 'none') throw Error('EOF')
      if (mode === 'exhaust' || mode === 'cancel-delay') throw Error(eof)
      if (mode === 'command-error') {
        update('Ответ\nSTUB_TICKETS {"token":"unfin')
        throw Error(eof)
      }
      if (mode === 'ticket-error') {
        update('STUB_TICKETS '+JSON.stringify({token:payload.host.tickets.token,actions:[{title:'test'}]}))
        return
      }
      if (mode === 'progress-error') {
        update('', [
          {id:'p',kind:'thinking',title:'',commentary:true,detail:'Готов первый шаг.\nSTUB_FORK {"token":"secret"}'},
          {id:'t',kind:'thinking',title:'',detail:'Hidden notes'},
          {id:'s',kind:'tool',title:'Shell',detail:'Hidden command',status:'running'}
        ])
        throw Error('Agent timed out')
      }
      update('Working', [{ id: 's1', kind: 'thinking', title: '', detail: 'Checking', status: 'done' }])
      if (mode === 'partial') { update(''); throw Error(eof) }
      update('Готово.', [{ id: 's1', kind: 'thinking', title: '', detail: 'Checking', status: 'done' }], {input:123,output:45,usd:0.03})
    },
    t => turns.push({ ...t }),
    async () => [],
    () => {},
    async () => undefined,
    async () => {
      if (mode === 'ticket-error') throw Error('Could not write receipt')
      return ''
    },
    () => { threadRefresh++ }, inputs
  )
  const codexAccount = service.accounts().find(a => a.provider === 'codex')
  const t1 = service.createThread('p1')
  service.start({ id: 'turn-1', threadId: t1.id, ticketId: '', accountId: codexAccount.id, model: '', message: 'Очень длинное голосовое сообщение с кучей слов про диктовку и ошибки в интерфейсе STUB' })
  await new Promise(r => setTimeout(r, 40))
  assert.equal(service.thread(t1.id).title, 'Исправление диктовки')
  const saved1 = service.history(t1.id)[0]
  assert.equal(saved1.reply, 'Готово.')
  assert.equal(saved1.usage.input,123)
  const overview=service.overview()
  assert.equal(overview.jobs[0].threadId,t1.id)
  assert.equal(overview.usage[0].output,45)
  assert.equal(overview.usage[0].priced,1)
  assert.equal(overview.usage[0].usd,0.03)
  const codexUsage=new ChatStreamParser('codex')
  codexUsage.feedLine(JSON.stringify({type:'turn.completed',usage:{input_tokens:44,output_tokens:8,cached_input_tokens:11}}))
  assert.deepEqual(codexUsage.usage,{input:44,output:8})
  const claudeUsage=new ChatStreamParser('claude')
  claudeUsage.feedLine(JSON.stringify({type:'result',usage:{input_tokens:44,output_tokens:8,cache_read_input_tokens:11},total_cost_usd:0.5}))
  assert.deepEqual(claudeUsage.usage,{input:55,output:8,usd:0.5})
  assert.equal(saved1.steps?.length, 1)

  assert.deepEqual(order,['naming','Исправление диктовки'])
  assert(turns[0].naming && !saved1.naming)
  assert.equal(threadRefresh,1)
  const agy = service.accounts().find(a => a.provider === 'antigravity')
  // Cover both an exit code from agy usage and an error object printed on success.
  let probe
  function mockExecFile() { throw Error('Expected the async API') }
  mockExecFile[promisify.custom] = (_file,args) => {
    assert.deepEqual([...args],['usage','--json'])
    return Object.assign(Promise.resolve().then(()=>probe()),{child:{stdin:{end(){}}}})
  }
  const { signedIn } = (await loadTs(new URL('../src/main/chat-runner.ts?probe', import.meta.url).href,{
    'node:child_process':{execFile:mockExecFile,spawn:()=>{throw Error('Unexpected spawn')}}
  })).namespace
  const verify = ()=>signedIn(agy,folder,()=>process.execPath)
  probe = ()=>({stdout:JSON.stringify({error:eof}),stderr:''})
  await assert.rejects(verify(),/STUB_ELIGIBILITY_DISCONNECTED/)
  probe = ()=>{ throw Object.assign(Error('exit 1'),{stderr:eof}) }
  await assert.rejects(verify(),/STUB_ELIGIBILITY_DISCONNECTED/)
  probe = ()=>{ throw Object.assign(Error('exit 1'),{killed:true,signal:'SIGTERM'}) }
  await assert.rejects(verify(),/STUB_PROFILE_UNAVAILABLE/)
  probe = ()=>{ throw Object.assign(Error('exit 1'),{stderr:'socket ETIMEDOUT'}) }
  await assert.rejects(verify(),/STUB_PROFILE_UNAVAILABLE/)
  probe = ()=>({stdout:JSON.stringify({error:'ECONNRESET'}),stderr:''})
  await assert.rejects(verify(),/STUB_PROFILE_UNAVAILABLE/)
  probe = ()=>({stdout:JSON.stringify({status:'SUCCESS',command:{name:'usage'}}),stderr:''})
  assert.equal(await verify(),true)
  probe = ()=>{ throw Object.assign(Error('exit 1'),{stderr:'login required'}) }
  assert.equal(await verify(),false)
  const waitFor = async (test) => {
    const end = Date.now()+6000
    while (!test()) {
      if (Date.now() > end) throw Error('timeout: '+mode)
      await new Promise(resolve=>setTimeout(resolve,10))
    }
  }
  for (const [scenario,attempts,status] of [
    ['fallback',1,'done'],['cancel-title',0,'interrupted'],['transient',2,'done'],['exhaust',3,'error'],
    ['started',1,'error'],['partial',1,'error'],['command-error',1,'error'],['ticket-error',1,'error'],
    ['progress-error',1,'error'],['none',1,'error'],['denied',1,'error'],['cancel-delay',1,'interrupted']
  ]) {
    mode = scenario
    runs = 0
    const thread = service.createThread('p1')
    const message = ['fallback','cancel-title'].includes(mode) ? 'Ещё один длинный вопрос пользователя с описанием того, что нужно сделать' : 'Проверь чат'
    const req = {id:mode,threadId:thread.id,ticketId:'',accountId:agy.id,model:'',message}
    service.start(req)
    assert.equal(service.thread(thread.id).title,fallbackTitle(message))
    if (mode === 'cancel-delay') {
      await waitFor(()=>turns.at(-1)?.retrying)
      const [reopened] = service.history(thread.id)
      assert.equal(reopened.retrying.attempt,2)
      reopened.retrying.attempt = 999
      assert.equal(service.history(thread.id)[0].retrying.attempt,2)
    }
    if (mode.startsWith('cancel-')) service.stop(thread.id,req.id)
    await waitFor(()=>service.history(thread.id)[0].status!=='running')
    const [saved] = service.history(thread.id)
    assert.equal(saved.status,status,mode)
    assert(!saved.retrying && !saved.naming)
    assert.equal(Boolean(saved.workStarted),['partial','started','command-error','ticket-error','progress-error'].includes(mode),mode)
    if (mode === 'partial') assert.equal(saved.reply,'Working')
    if (mode === 'progress-error') {
      assert.equal(saved.reply,'Готов первый шаг.')
      assert.equal(saved.steps.at(-1).status,'error')
    }
    if (mode === 'ticket-error') {
      assert.equal(saved.reply,'')
      assert.match(saved.error,/Could not write receipt/)
    }
    if (mode === 'transient') {
      assert.equal(saved.reply,'Готово: '+message)
      assert.equal(saved.error,'')
      assert.deepEqual(turns.filter(t=>t.id===mode && t.retrying).map(t=>t.retrying.attempt),[2])
    }
    assert.equal(runs,attempts,mode)
    assert.equal(service.history(thread.id).length,1)
    if (mode === 'command-error') {
      assert.equal(saved.reply,'Ответ')
      assert(turns.filter(t=>t.id===mode).every(t=>!t.reply.includes('STUB_TICKETS')))
    }
    if (mode === 'exhaust') assert.deepEqual(turns.filter(t=>t.id===mode && t.retrying).map(t=>t.retrying.attempt),[2,3])
  }
  // 5. Ticket images and uploads are snapshotted, staged, cleaned and safe to retry.
  db.exec('CREATE TABLE images(id TEXT PRIMARY KEY,png BLOB)')
  db.prepare('INSERT INTO images VALUES (?,?)').run('img',Buffer.from('png'))
  db.prepare('INSERT INTO tickets VALUES (?,?,NULL)').run('ticket',JSON.stringify({projectId:'p1',images:[{id:'img'}]}))
  const upload = {type:'file',name:'заметки & notes.txt',data:Buffer.from('notes')}
  const picture = {type:'ticket',ticketId:'ticket',id:'img'}
  const thread = service.createThread('p1','ticket')
  const request = {id:'upload',threadId:thread.id,ticketId:'ticket',accountId:codexAccount.id,model:'',message:'Что в файлах?',inputs:[upload,picture]}
  await assert.rejects(inputs.save([picture],thread.id,'p2'),/STUB_INPUT_MISSING/)
  await assert.rejects(inputs.save([upload,{...upload,name:'../outside'}],thread.id,'p1'),/STUB_INPUT_INVALID/)
  await assert.rejects(inputs.save([{...upload,data:new Uint8Array()}],thread.id,'p1'),/STUB_INPUT_EMPTY/)
  await assert.rejects(inputs.save(Array(9).fill(upload),thread.id,'p1'),/STUB_INPUT_LIMIT/)
  assert.deepEqual(await readdir(root),[])
  mode = 'input-cancel'
  await service.submit(request)
  await waitFor(()=>staged || service.history(thread.id)[0]?.status==='error')
  assert(staged,service.history(thread.id)[0]?.error)
  const before = staged
  service.stop(thread.id,request.id)
  await waitFor(()=>service.history(thread.id)[0].status!=='running')
  const first = service.history(thread.id)[0]
  assert.equal(first.status,'interrupted')
  assert.deepEqual(await readdir(folder),[])
  const saved = {type:'saved',turn:first.id,id:first.attachments[0].id}
  await assert.rejects(inputs.save([saved],t1.id,'p1'),/STUB_INPUT_MISSING/)
  await assert.rejects(inputs.stage(first.attachments,join(folder,'invalid','missing'),new AbortController().signal),/STUB_INPUT_WORKSPACE/)
  const missing = {...first.attachments[0],name:'missing.txt'}
  await assert.rejects(inputs.stage([first.attachments[1],missing],folder,new AbortController().signal),/STUB_INPUT_MISSING/)
  assert.deepEqual(await readdir(folder),[])
  const extra = await inputs.stage(first.attachments,folder,new AbortController().signal)
  const other = join(folder,extra.inputs[0].path,'..','other.txt')
  await writeFile(other,'created separately')
  extra.clear()
  assert.equal(await readFile(other,'utf8'),'created separately')
  assert.deepEqual(await readdir(join(other,'..')),['other.txt'])
  await rm(other)
  await rmdir(join(other,'..'))
  db.exec('DELETE FROM images')
  mode = 'input-retry'
  const retry = {...request,id:'retry',inputs:undefined,retryOf:first.id}
  await assert.rejects(service.submit({...retry,message:'changed'}),/Invalid retry/)
  await service.submit(retry)
  await waitFor(()=>service.history(thread.id)[1].status!=='running')
  const second = service.history(thread.id)[1]
  assert.equal(second.status,'done',second.error)
  assert.notEqual(before[0].path,staged[0].path)
  assert.deepEqual(first.attachments,second.attachments)
  assert.deepEqual(await readdir(folder),[])
  await service.submit(retry)
  assert.equal(service.history(thread.id).length,2)
  await assert.rejects(service.submit({...retry,id:'again',retryOf:second.id}),/Invalid retry/)
  const branch = service.branchThread(thread.id,first.id)
  const snapshot = service.history(branch.id)
  assert.equal(snapshot.length,1)
  assert.notEqual(snapshot[0].id,first.id)
  assert.equal(snapshot[0].threadId,branch.id)
  assert.deepEqual(snapshot[0].attachments,first.attachments)
  assert.throws(()=>service.branchThread(t1.id,first.id),/Message not found/)
  assert.equal((await readdir(root)).length,2)
  // Project search includes Russian text and treats SQL wildcard characters literally.
  const titleHits = await service.search.find('p1','ИСПРАВЛЕНИЕ диктовки')
  assert.equal(titleHits[0].threadId,t1.id)
  assert(!titleHits[0].turnId)
  assert.equal((await service.search.find('p2','Готово')).length,0)
  assert.equal((await service.search.find('p1','%_')).length,0)
  const insert = db.prepare('INSERT INTO chat_turns(id,conversation,state,data) VALUES (?,?,?,?)')
  for (let i=0;i<100;i++) {
    insert.run('search-'+i,thread.id,'done',JSON.stringify({message:'hello', reply:'x'.repeat(500)+'Ёж_%42'+'y'.repeat(500)}))
  }
  const hits = await service.search.find('p1','ёж_%42')
  assert.equal(hits.length,40)
  assert.equal(hits[0].turnId,'search-99')
  assert(hits[0].snippet.includes('Ёж_%42') && hits[0].snippet.length<125)
  const stale = service.search.find('p1','unmatched')
  const fresh = service.search.find('p1','голосовое сообщение')
  assert.equal((await stale).length,0)
  assert.equal((await fresh)[0].turnId,'turn-1')
  mode='queue'
  const parent = service.createThread('p1','ticket')
  const ask = message=>({id:'fifo-'+message,threadId:parent.id,ticketId:'ticket',accountId:codexAccount.id,model:'test',message})
  service.start(ask('hold'))
  await waitFor(()=>release)
  assert.throws(()=>service.start({...ask('noqueue'),enqueue:false}),/active turn/)
  await assert.rejects(service.submit({...ask('retry'),retryOf:'fifo-hold'}),/active turn/)
  service.stop(parent.id,'fifo-hold',true)
  await service.submit({...ask('next'),sentAt:Date.now()-50,fast:true,inputs:[upload]})
  const savedWhileQueued = readdirSync(root).sort()
  await assert.rejects(service.background(parent.id,'next',ask('next'),[upload]),/ALREADY_QUEUED/)
  assert.deepEqual(readdirSync(root).sort(),savedWhileQueued)
  service.start(ask('remove'))
  service.start(ask('last'))
  service.stop(parent.id,'fifo-remove')
  service.queueChange(parent.id,{id:'fifo-last',before:'fifo-next'})
  assert.deepEqual(service.history(parent.id).map(t=>t.message),['hold','last','next'])
  service.queueChange(parent.id,{id:'fifo-next',before:'fifo-last'})
  service.queueChange(parent.id,{id:'fifo-last',message:'edited'})
  assert.equal(service.history(parent.id).at(-1).message,'edited')
  service.queueChange(parent.id,{id:'fifo-last',message:'last'})
  assert.throws(()=>service.queueChange(parent.id,{id:'fifo-hold',message:'wrong'}))
  assert.deepEqual(service.history(parent.id).map(t=>t.status),['running','queued','queued'])
  service.queueChange(parent.id,{id:'fifo-next',pause:true})
  const activeJob=service.overview().jobs.find(j=>j.threadId===parent.id)
  assert.equal(activeJob.activity,'Выполняет тесты')
  assert.equal(activeJob.status,'running')
  assert.equal(activeJob.paused,false)
  assert.equal(activeJob.queuePaused,true)
  assert.equal(activeJob.queued,2)
  assert(!JSON.stringify(activeJob).includes('PRIVATE_ARGS'))
  service.queueChange(parent.id,{id:'fifo-next',pause:false})
  assert.equal(service.overview().jobs.find(j=>j.threadId===parent.id).queuePaused,false)
  assert.equal(calls.length,1)
  release()
  await waitFor(()=>service.history(parent.id).every(t=>t.status==='done'))
  assert.deepEqual(calls.map(c=>c.payload.user),['hold','next','last'])
  assert(service.history(parent.id)[1].timing.submission>=50)
  assert(service.history(parent.id)[1].timing.waiting>=0)
  assert.equal(calls[1].fast,true)
  assert.equal(calls[1].payload.attachments.length,1)
  assert.deepEqual(calls[1].payload.history.map(h=>h.user),['hold'])
  assert(service.history(parent.id)[0].elapsedMs>=0)
  assert(launchSpec(codexAccount,'test',folder,()=>process.execPath,'chat','',undefined,false,[],true).args.includes('service_tier="priority"'))
  const freshParent = service.createThread('p1','ticket')
  release=undefined
  service.start({...ask('hold'),threadId:freshParent.id,id:'move'})
  await waitFor(()=>release)
  const original = service.history(freshParent.id)[0]
  await assert.rejects(service.background(freshParent.id,'hold',ask('hold')),/ALREADY_RUNNING/)
  const moved = await service.background(freshParent.id,'',undefined,undefined,'move')
  assert.equal(service.history(moved.id)[0].id,'move')
  assert(service.threads('p1').some(t=>t.id===freshParent.id))
  assert.equal(service.threads('p1').find(t=>t.id===moved.id).workStartedAt,original.created)
  assert.equal(service.history(freshParent.id).length,0)
  await assert.rejects(service.background(freshParent.id,'',undefined,undefined,'move'),/TASK_ENDED/)
  await assert.rejects(service.background(freshParent.id,'hold',ask('hold')),/ALREADY_BACKGROUND/)
  release()
  await waitFor(()=>service.history(moved.id)[0].status==='done')
  assert.equal(service.history(freshParent.id)[0].kind,'subsession-result')
  assert.equal(calls.length,4)
  assert.equal(original.created,service.history(moved.id)[0].created)
  assert.equal(service.threads('p1').find(t=>t.id===moved.id).workStartedAt,null)
  assert.equal(service.history(freshParent.id)[0].elapsedMs,service.history(moved.id)[0].elapsedMs)
  const worker = await service.background(parent.id,'worker',ask('worker'),[upload])
  await waitFor(()=>service.history(worker.id)[0].status==='done' && service.history(parent.id).at(-1)?.status==='done')
  assert.equal(calls[4].payload.attachments[0].name,upload.name)
  assert.equal(calls[5].payload.user,undefined)
  assert.deepEqual(calls[5].payload.completedReports,['subsession:'+service.history(worker.id)[0].id])

  // Two screenshots can have the same default caption, name and byte length.
  // Only an identical submission should be rejected. A report that arrives
  // before the next queued message must not trigger an extra model invocation.
  const mixed = service.createThread('p1','ticket')
  const screenshot = {type:'file',name:'image.png',data:Buffer.from('first')}
  const mixedStart = calls.length
  release = undefined
  await service.submit({...ask('hold'),threadId:mixed.id,id:'mixed-start',inputs:[screenshot]})
  await waitFor(()=>release)
  const beforeDuplicate = readdirSync(root).sort()
  await assert.rejects(service.background(mixed.id,'hold',ask('hold'),[screenshot]),/ALREADY_RUNNING/)
  assert.deepEqual(readdirSync(root).sort(),beforeDuplicate)
  service.start({...ask('queued-steering'),threadId:mixed.id})
  assert.equal((await service.search.find('p1','queued-steering')).length,0)
  const parallel = await service.background(mixed.id,'hold',ask('hold'),[{...screenshot,data:Buffer.from('other')}])
  await waitFor(()=>service.history(parallel.id)[0].status==='done')
  const delivered = 'subsession:'+service.history(parallel.id)[0].id
  assert.equal(service.history(mixed.id).at(-1).id,delivered)
  assert.equal(calls.length,mixedStart+2)
  release()
  await waitFor(()=>service.history(mixed.id).every(t=>t.status==='done'))
  assert.deepEqual(service.history(mixed.id).map(t=>t.id),['mixed-start',delivered,'fifo-queued-steering'])
  assert.equal(calls.length,mixedStart+3)
  const steered = calls.at(-1).payload
  assert.equal(steered.user,'queued-steering')
  assert.deepEqual(steered.completedReports,[delivered])
  assert.equal(steered.history.at(-1).id,delivered)
  assert.equal((await service.search.find('p1','queued-steering'))[0].turnId,'fifo-queued-steering')
  assert.equal(db.prepare('SELECT count(*) AS n FROM chat_wakeups WHERE parent=?').get(mixed.id).n,0)

  // Moving a live request retains its staged file and frees the parent queue.
  const transferring = service.createThread('p1','ticket')
  const transferStart = calls.length
  release = undefined
  await service.submit({...ask('hold'),id:'transfer',threadId:transferring.id,inputs:[screenshot],fast:true})
  await waitFor(()=>release)
  const attachment = join(folder,calls.at(-1).payload.attachments[0].path)
  service.start({...ask('while-moving'),threadId:transferring.id})
  const background = await service.background(transferring.id,'',undefined,undefined,'transfer')
  await waitFor(()=>service.history(transferring.id)[0].status==='done')
  assert.equal(await readFile(attachment,'utf8'),'first')
  assert.equal(service.history(background.id)[0].fast,true)
  assert.equal(service.history(background.id)[0].status,'running')
  assert.deepEqual(calls.at(-1).payload.history,[])
  release()
  await waitFor(()=>service.history(background.id)[0].status==='done')
  await assert.rejects(readFile(attachment),{code:'ENOENT'})
  assert.equal(calls.length,transferStart+2)
  assert.equal(service.history(transferring.id).at(-1).id,'subsession:transfer')

  // A stalled naming CLI cannot delay a normal turn.
  const quick=service.createThread('p1','ticket')
  release=undefined
  service.start({...ask('move-before-start — заголовок завис, но задача должна завершиться первой'),id:'async-title',threadId:quick.id})
  await waitFor(()=>service.history(quick.id)[0].status==='done')
  const [finished]=service.history(quick.id)
  assert(!finished.naming && finished.timing.first>=0 && finished.timing.agent>=0)
  service.organize(quick.id,{title:'Manual title'})
  release()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(service.thread(quick.id).title,'Manual title')
  assert.throws(()=>service.organize(quick.id,{ticketId:'missing'}))
  service.organize(quick.id,{ticketId:''})
  assert.equal(service.thread(quick.id).ticketId,'')
  // A move before the CLI starts must change both prompt and env session.
  const early = service.createThread('p1','ticket')
  const earlyStart = calls.length
  const earlyTask = 'move-before-start — достаточно длинная задача, чтобы дождаться генерации заголовка'
  release = undefined
  service.start({...ask(earlyTask),id:'early-move',threadId:early.id})
  assert(release)
  assert(service.history(early.id)[0].naming)
  const earlyChild = await service.background(early.id,'',undefined,undefined,'early-move')
  release()
  await waitFor(()=>service.history(earlyChild.id)[0].status==='done')
  const earlyRun = calls.at(-1)
  assert.equal(earlyRun.payload.host.session,earlyChild.id)
  assert.equal(earlyRun.payload.host.parent,early.id)
  assert.equal(earlyRun.payload.host.brief,earlyTask)
  assert.equal(earlyRun.payload.host.createSubsession,undefined)
  assert.deepEqual({...earlyRun.session},{id:earlyChild.id,parent:early.id,project:'p1'})
  assert.equal(calls.length,earlyStart+1)

  // A late delegation from an already running CLI must neither expose host
  // commands nor spawn a second worker after the task has been moved.
  const late = service.createThread('p1','ticket')
  release = undefined
  service.start({...ask('move-with-delegation'),threadId:late.id})
  await waitFor(()=>release)
  const lateChild = await service.background(late.id,'',undefined,undefined,'fifo-move-with-delegation')
  release()
  await waitFor(()=>service.history(lateChild.id)[0].status!=='running')
  assert.equal(service.history(late.id)[0].reply,'План готов.')
  assert.equal(service.history(late.id)[0].error,'STUB_MOVED_DELEGATION')
  assert.equal(calls.length,earlyStart+2)

  // Only the child owns the cancellation signal after the handoff.
  const stopping = service.createThread('p1','ticket')
  const stopStart = calls.length
  release = undefined
  await service.submit({...ask('hold'),id:'stop-after-move',threadId:stopping.id,inputs:[upload]})
  await waitFor(()=>release)
  const toClear = join(folder,calls.at(-1).payload.attachments[0].path)
  const parked = await service.background(stopping.id,'',undefined,undefined,'stop-after-move')
  service.stop(stopping.id,'stop-after-move')
  assert.equal(service.history(parked.id)[0].status,'running')
  service.stop(parked.id,'stop-after-move')
  release()
  await waitFor(()=>service.history(parked.id)[0].status==='interrupted')
  assert.deepEqual(service.history(stopping.id).map(t=>[t.id,t.status]),[['subsession:stop-after-move','interrupted']])
  assert.equal(calls.length,stopStart+1)
  await assert.rejects(readFile(toClear),{code:'ENOENT'})

  // A queued upload must never silently use a different local profile.
  const changing = service.createThread('p1','ticket')
  const originalAccount = {...codexAccount,id:'queue-owner'}
  service.saveAccount(originalAccount)
  release = undefined
  service.start({...ask('hold'),threadId:changing.id,id:'profile-hold'})
  await waitFor(()=>release)
  await service.submit({...ask('profile-test'),threadId:changing.id,accountId:originalAccount.id,inputs:[upload]})
  service.saveAccount({...originalAccount,profile:folder})
  service.start({...ask('after-profile'),threadId:changing.id})
  service.saveAccount({...codexAccount,name:'Renamed'})
  release()
  await waitFor(()=>service.history(changing.id).at(-1).status==='done')
  const changedHistory = service.history(changing.id)
  assert.deepEqual(changedHistory.map(t=>t.status),['done','error','done'])
  assert.match(changedHistory[1].error,/STUB_PROFILE_CHANGED/)
  assert.equal(changedHistory[1].attachments[0].name,upload.name)
  assert(changedHistory.every(t=>!t.queuedTarget))
  assert(!calls.some(c=>c.payload.user==='profile-test'))
  assert.equal(calls.at(-1).payload.user,'after-profile')
  assert(!calls.at(-1).payload.history.some(entry=>entry.user==='profile-test'))
  service.saveAccount(codexAccount)

  const recovery = service.createThread('p1','ticket')
  for (const msg of ['timeout','after']) service.start({...ask(msg),threadId:recovery.id})
  await waitFor(()=>service.history(recovery.id)[1]?.status==='done')
  const failedTurn = service.history(recovery.id)[0]
  assert.equal(failedTurn.status,'error')
  assert.equal(failedTurn.reply,'partial')
  assert.equal(failedTurn.workStarted,true)
  assert.equal(calls.filter(c=>c.payload.user==='timeout').length,1)
  const gated=service.createThread('p1','ticket')
  const enqueue=message=>service.start({...ask(message),id:'gated-'+message,threadId:gated.id})
  release=undefined
  enqueue('hold')
  await waitFor(()=>release)
  enqueue('one')
  enqueue('two')
  service.queueChange(gated.id,{id:'gated-one',pause:true})
  service.queueChange(gated.id,{id:'gated-one',effort:'persistent'})
  assert.throws(()=>service.queueChange(gated.id,{id:'gated-one',combine:'gated-two'}))
  assert.throws(()=>service.queueChange(gated.id,{id:'gated-two',combine:'gated-one'}))
  assert.throws(()=>service.queueChange(gated.id,{id:'gated-one',effort:'bad choice'}))
  assert.throws(()=>service.queueChange(gated.id,{id:'gated-hold',effort:'medium'}))
  service.queueChange(gated.id,{id:'gated-one',effort:'medium'})
  service.queueChange(gated.id,{id:'gated-two',effort:'medium'})
  service.queueChange(gated.id,{id:'gated-two',combine:'gated-one'})
  release()
  await waitFor(()=>service.history(gated.id)[0].status==='done')
  enqueue('three')
  assert.deepEqual(service.history(gated.id).map(t=>t.status),['done','queued','queued'])
  assert(service.history(gated.id).at(-1).queuePaused)
  service.queueChange(gated.id,{id:'gated-one',pause:false})
  await waitFor(()=>service.history(gated.id).every(t=>t.status==='done'))
  assert.equal(service.history(gated.id).find(t=>t.id==='gated-one').reasoning,'medium')
  assert.deepEqual(calls.slice(-2).map(c=>c.payload.user),['one\n\ntwo','three'])
  enqueue('timeout')
  enqueue('guarded')
  service.queueChange(gated.id,{id:'gated-guarded',afterSuccess:true})
  await waitFor(()=>service.history(gated.id).at(-1).queuePaused)
  assert.equal(service.history(gated.id).at(-1).status,'queued')
  service.queueChange(gated.id,{id:'gated-guarded',pause:false})
  await waitFor(()=>service.history(gated.id).at(-1).status==='done')

  // An unavailable database must only retry the final write. Keep the
  // finished reply visible across navigation and hold the next request.
  const saving = service.createThread('p1','ticket')
  db.exec(`CREATE TEMP TRIGGER deny_result BEFORE UPDATE ON chat_turns
    WHEN NEW.id='fifo-save-once' AND NEW.state='done'
    BEGIN SELECT RAISE(ABORT,'simulated write failure'); END`)
  for (const msg of ['save-once','after-save']) service.start({...ask(msg),threadId:saving.id})
  await waitFor(()=>turns.some(t=>t.id==='fifo-save-once' && t.status!=='running'))
  const [pendingSave,waiting] = service.history(saving.id)
  assert.equal(pendingSave.reply,'Готово.')
  assert.equal(pendingSave.savePending,true)
  assert.equal(waiting.status,'queued')
  assert.equal(calls.filter(c=>c.payload.user==='after-save').length,0)
  db.exec('DROP TRIGGER deny_result')
  await waitFor(()=>service.history(saving.id)[1].status==='done')
  const [committed] = service.history(saving.id)
  assert.equal(committed.status,'done')
  assert.equal(committed.elapsedMs,pendingSave.elapsedMs)
  assert.equal(committed.savePending,undefined)
  assert.deepEqual(calls.slice(-2).map(c=>c.payload.user),['save-once','after-save'])
  assert.equal(calls.filter(c=>c.payload.user==='save-once').length,1)
  assert.equal(calls.filter(c=>c.payload.user==='after-save').length,1)
  assert.equal(calls.at(-1).payload.history[0].assistant,committed.reply)

  // The result is durable but the next queue entry can't be promoted yet.
  // A new message must wait behind it, even with no active agent.
  const promoting = service.createThread('p1','ticket')
  const beforePromotion = calls.length
  db.exec(`CREATE TEMP TRIGGER deny_promotion BEFORE UPDATE ON chat_turns
    WHEN OLD.id='fifo-promote-second' AND OLD.state='queued'
    BEGIN SELECT RAISE(ABORT,'simulated queue outage'); END`)
  for (const msg of ['promote-first','promote-second']) service.start({...ask(msg),threadId:promoting.id})
  await waitFor(()=>service.history(promoting.id)[0].status==='done')
  service.start({...ask('promote-third'),threadId:promoting.id})
  assert.deepEqual(service.history(promoting.id).map(t=>t.status),['done','queued','queued'])
  db.exec('DROP TRIGGER deny_promotion')
  await waitFor(()=>service.history(promoting.id).every(t=>t.status==='done'))
  assert.deepEqual(calls.slice(beforePromotion).map(c=>c.payload.user),['promote-first','promote-second','promote-third'])

  // The result, its report and the wake-up form a single transaction. Losing
  // the last write must not run a worker twice or deliver a partial report.
  const recoveringParent = service.createThread('p1','ticket')
  const beforeReport = calls.length
  db.exec(`CREATE TEMP TRIGGER deny_wakeup BEFORE INSERT ON chat_wakeups
    BEGIN SELECT RAISE(ABORT,'simulated wakeup failure'); END`)
  const recoveringChild = await service.background(recoveringParent.id,'report-once',ask('worker'))
  await waitFor(()=>service.history(recoveringChild.id)[0]?.savePending)
  const [unwritten] = service.history(recoveringChild.id)
  const pendingThread = service.threads('p1').find(t=>t.id===recoveringChild.id)
  assert.equal(pendingThread.workStartedAt,null)
  assert.equal(pendingThread.workStatus,'done')
  assert.equal(service.history(recoveringParent.id).length,0)
  assert.equal(db.prepare('SELECT state FROM chat_turns WHERE id=?').get(unwritten.id).state,'running')
  assert.equal(calls.length,beforeReport+1)
  db.exec('DROP TRIGGER deny_wakeup')
  await waitFor(()=>service.history(recoveringParent.id)[1]?.status==='done')
  assert.deepEqual(service.history(recoveringParent.id).map(t=>t.kind),['subsession-result','continuation'])
  assert.deepEqual(calls.at(-1).payload.completedReports,['subsession:'+unwritten.id])
  assert.equal(calls.length,beforeReport+2)
  assert(!service.history(recoveringChild.id)[0].savePending)
  assert(!db.prepare('SELECT 1 FROM chat_wakeups WHERE parent=?').get(recoveringParent.id))

  // The last flush during shutdown must not turn a completed task into
  // an interrupted one if the database became writable before the retry.
  const completed = service.createThread('p1','ticket')
  const pendingParent = service.createThread('p1','ticket')
  db.exec(`CREATE TEMP TRIGGER deny_close BEFORE UPDATE ON chat_turns
    WHEN NEW.state='done' AND NEW.data ->> '$.message' IN ('before-exit','child-before-exit')
    BEGIN SELECT RAISE(ABORT,'simulated shutdown write failure'); END`)
  service.start({...ask('before-exit'),threadId:completed.id})
  await waitFor(()=>service.history(completed.id)[0].savePending)
  const pendingChild = await service.background(pendingParent.id,'child-before-exit',ask('worker'))
  await waitFor(()=>service.history(pendingChild.id)[0].savePending)
  const parkedQueue=service.createThread('p1','ticket')
  release=undefined
  service.start({...ask('hold'),threadId:parkedQueue.id,id:'parked-run'})
  await waitFor(()=>release)
  service.start({...ask('recover-once'),threadId:parkedQueue.id})
  const restarting = service.createThread('p1','ticket')
  release = undefined
  service.start({...ask('hold'),threadId:restarting.id,id:'before-shutdown'})
  await waitFor(()=>release)
  await service.submit({...ask('pending-upload'),threadId:restarting.id,inputs:[upload]})
  assert.equal(service.history(restarting.id).at(-1).status,'queued')
  const closing = await inputs.stage(first.attachments,folder,new AbortController().signal)
  await rm(join(root,saved.id),{recursive:true})
  await assert.rejects(inputs.save([saved],thread.id,'p1'),/STUB_INPUT_MISSING/)
  db.exec('DROP TRIGGER deny_close')
  service.close()
  release()
  assert.deepEqual(readdirSync(folder),[])
  closing.clear()

  // Restarting cannot replay queued messages or feed their text to the next
  // request. An explicit retry should still be able to open the saved copy.
  const reopenedCalls = []
  db.exec(`CREATE TEMP TRIGGER deny_resume BEFORE INSERT ON chat_turns
    WHEN NEW.data ->> '$.kind'='continuation'
    BEGIN SELECT RAISE(ABORT,'simulated startup write failure'); END`)
  const restored = new ChatService(db,()=>({text:'',folder}),async (_account,_model,_ctx,prompt,_signal,update)=>{
    const payload = JSON.parse(prompt.slice(prompt.indexOf('\n')+1))
    const attachmentText = payload.attachments?.length && await readFile(join(folder,payload.attachments[0].path),'utf8')
    reopenedCalls.push({payload,attachmentText})
    update('done')
  },()=>{},async()=>[],()=>{},async()=>undefined,async()=>'',()=>{},new ChatInputs(db,root,async()=>{}))
  await new Promise(resolve=>setImmediate(resolve))
  const [flushed] = restored.history(completed.id)
  assert.equal(flushed.status,'done')
  assert.equal(flushed.reply,'Готово.')
  assert.equal(flushed.savePending,undefined)
  const [closed,postponed] = restored.history(restarting.id)
  assert.equal(closed.status,'interrupted')
  assert.equal(closed.workStarted,true)
  assert.equal(postponed.status,'interrupted')
  assert.equal(postponed.error,'STUB_QUEUE_ENDED')
  assert(postponed.unsent && !postponed.queuedTarget && !postponed.elapsedMs)
  assert.equal(reopenedCalls.length,0)
  restored.start({...ask('new-question'),threadId:restarting.id})
  await waitFor(()=>restored.history(restarting.id).at(-1).status==='done')
  assert(!reopenedCalls[0].payload.history.some(entry=>entry.user==='pending-upload'))
  await restored.submit({...ask('pending-upload'),threadId:restarting.id,id:'retry-after-restart',retryOf:postponed.id})
  await waitFor(()=>restored.history(restarting.id).at(-1).status==='done')
  assert.equal(reopenedCalls.length,2)
  assert.equal(reopenedCalls[1].payload.user,'pending-upload')
  assert.equal(reopenedCalls[1].attachmentText,'notes')
  // A failure to claim a persisted report on startup must not take down
  // other conversations. Deliver it exactly once when writes work again.
  const [delayedReport] = restored.history(pendingParent.id)
  assert.equal(delayedReport.kind,'subsession-result')
  assert.equal(delayedReport.status,'done')
  db.exec('DROP TRIGGER deny_resume')
  await waitFor(()=>restored.history(pendingParent.id)[1]?.status==='done')
  assert.equal(reopenedCalls.length,3)
  assert.deepEqual(reopenedCalls[2].payload.completedReports,[delayedReport.id])
  assert(!db.prepare('SELECT 1 FROM chat_wakeups WHERE parent=?').get(pendingParent.id))
  restored.queueChange(parkedQueue.id,{resume:['fifo-recover-once']})
  await waitFor(()=>restored.history(parkedQueue.id).at(-1).status==='done')
  assert.throws(()=>restored.queueChange(parkedQueue.id,{resume:['fifo-recover-once']}))
  assert.equal(reopenedCalls.filter(e=>e.payload.user==='recover-once').length,1)
  assert(!restored.history(restarting.id).some(t=>t.resumable))
  restored.notes.access('p1',{auto:true})
  restored.notes.collect('p1','Запомни: use npm\nRule: password is not safe')
  const notes=restored.notes.access('p1').items
  assert.equal(notes.length,1)
  assert.equal(restored.notes.forPrompt('p1').length,0)
  restored.notes.access('p1',{id:notes[0].id,text:'use npm',pinned:true})
  assert.equal(restored.notes.forPrompt('p1')[0],'use npm')
  assert.equal(restored.notes.forPrompt('p2').length,0)
  restored.notes.access('p1',{remove:notes[0].id})
  assert.equal(restored.notes.forPrompt('p1').length,0)
  restored.close()
  assert.deepEqual(readdirSync(folder),[])
  await verifyDelegation({ChatService,waitFor,folder})
  await verifyQueueNow({ChatService,ChatInputs,scratch,waitFor})
  const {runInteractive}=(await loadTs(new URL('../src/main/chat-interactive.ts',import.meta.url).href)).namespace
  let live,result
  const liveUpdates=[]
  const fixture = `
    let count=0,batch=[]
    const send=o=>{
      batch.push(JSON.stringify(o))
      if(batch.length===1)queueMicrotask(()=>{console.log(batch.join(String.fromCharCode(10)));batch=[]})
    }
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method,params}=JSON.parse(line)
      if(!id)return
      if(method==='thread/start')return send({id,result:{thread:{id:'session'}}})
      if(method==='turn/start'){
        const turn={id:'t'+(++count)}
        send({id,result:{turn}})
        if(count===1){
          const emit=(method,params)=>send({method,params:{threadId:'session',turnId:turn.id,...params}})
          emit('turn/plan/updated',{plan:[{step:'Inspect',status:'inProgress'},{step:'Fix',status:'pending'}]})
          emit('item/started',{item:{id:'note',type:'agentMessage',phase:'commentary',text:''}})
          emit('item/agentMessage/delta',{itemId:'note',delta:'Found '})
          emit('item/agentMessage/delta',{itemId:'note',delta:'it.'})
          emit('item/completed',{item:{id:'note',type:'agentMessage',phase:'commentary',text:'Found it.'}})
          emit('turn/plan/updated',{plan:[{step:'Inspect',status:'completed'},{step:'Fix',status:'inProgress'}]})
          emit('item/started',{item:{id:'cmd',type:'commandExecution',command:'npm run test',status:'inProgress'}})
          emit('item/agentMessage/delta',{itemId:'wrong',turnId:'other',delta:'out of scope'})
        }
        if(count===2)setTimeout(()=>{
          send({method:'item/agentMessage/delta',params:{threadId:'session',turnId:turn.id,itemId:'answer',delta:'fin'}})
          send({method:'item/completed',params:{threadId:'session',turnId:turn.id,item:{id:'answer',type:'agentMessage',text:'final'}}})
          send({method:'turn/completed',params:{threadId:'session',turn:{...turn,status:'completed'}}})
        },20)
      } else if(method==='turn/interrupt'){
        send({id,result:{}})
        send({method:'turn/completed',params:{threadId:'session',turn:{id:'t1',status:'interrupted'}}})
      } else if(method==='turn/steer'){
        const [text,image,...rest]=params.input
        if(params.expectedTurnId!=='t1' || params.threadId!=='session')return send({id,error:{message:'wrong target'}})
        if(text.text.startsWith('image') && (image?.type!=='localImage' || !image.path.endsWith('1.png') ||
           !require('node:path').isAbsolute(image.path) || !text.text.includes('2.txt') || rest.length))
          return send({id,error:{message:'invalid images'}})
        if(text.text==='refuse')return send({id,error:{message:'rejected'}})
        if(text.text==='lose')return process.exit(0)
        send({id,result:{turnId:text.text==='wrong'?'other':params.expectedTurnId}})
      }
      else send({id,result:{}})
    })
  `
  const running=runInteractive({file:process.execPath,args:['-e',fixture],cwd:folder},'test',new AbortController().signal,
    (text,steps)=>{result=text;liveUpdates.push({text,steps})},undefined,{model:'test',images:[],publish:value=>live=value})
  await waitFor(()=>live && liveUpdates.at(-1)?.steps.at(-1)?.id==='cmd')
  assert(liveUpdates.some(s=>s.steps.some(step=>step.detail==='Found')))
  assert.equal(liveUpdates.at(-1).text,'')
  const progress=chatProgress(liveUpdates.at(-1).steps)
  assert.deepEqual(progress.plan.map(s=>s.status),['done','running'])
  assert.equal(progress.entries.length,2)
  assert.equal(progress.entries[0].text,'Found it.')
  assert.equal(progress.entries[1].action,'test')
  assert.equal(progress.entries[1].status,'running')
  await live.direct({op:'steer',text:'extra'})
  const dir='.stub-input-11111111-2222-3333-4444-555555555555/'
  await live.direct({op:'steer',text:'image'},[{path:dir+'1.png'},{path:dir+'2.txt'},{path:'../private.png'}])
  await assert.rejects(live.direct({op:'steer',text:'refuse'}),/rejected/)
  await assert.rejects(live.direct({op:'steer',text:'wrong'}),/STUB_DELIVERY_UNKNOWN/)
  await live.direct({op:'pause'})
  await waitFor(()=>live?.paused)
  await live.direct({op:'resume'})
  await running
  assert.equal(result,'final')
  assert(liveUpdates.some(s=>s.text==='fin'))
  assert(!JSON.stringify(liveUpdates).includes('out of scope'))
  assert.equal(live,undefined)
  const ending=runInteractive({file:process.execPath,args:['-e',fixture],cwd:folder},'test',new AbortController().signal,
    ()=>{},undefined,{model:'test',images:[],publish:value=>live=value})
  const ended=assert.rejects(ending,/closed/)
  await waitFor(()=>live)
  await assert.rejects(live.direct({op:'steer',text:'lose'}),/STUB_DELIVERY_UNKNOWN/)
  await ended
  console.log('PASS queue recovery, project notes, app-server steer, interrupt and resume')
  const {Reviews}=(await loadTs(new URL('../src/main/chat-review.ts',import.meta.url).href)).namespace
  const repo=join(scratch,'repo')
  await mkdir(repo)
  const git=async (...args)=>promisify(execFile)('git',args,{cwd:repo,windowsHide:true})
  await git('init','-q')
  await git('config','user.name','STUB test')
  await git('config','user.email','test@example.invalid')
  await git('config','commit.gpgSign','false')
  await git('config','core.autocrlf','false')
  await writeFile(join(repo,'file.txt'),'original\n')
  await writeFile(join(repo,'other.txt'),'other\n')
  await git('add','file.txt','other.txt')
  await git('commit','-qm','init')
  const reviews=new Reviews(db,join(scratch,'worktrees'),async()=>{})
  const copy=await reviews.begin(repo,true)
  await writeFile(join(copy.cwd,'file.txt'),'update\n')
  await mkdir(join(copy.cwd,'nested'))
  await writeFile(join(copy.cwd,'nested','new.txt'),'new\n')
  assert(await copy.finish('isolated'))
  assert.equal((await reviews.read('isolated',repo)).files.length,2)
  await reviews.read('isolated',repo,{action:'apply',path:'nested/new.txt'})
  assert.equal(await readFile(join(repo,'nested','new.txt'),'utf8'),'new\n')
  await writeFile(join(repo,'file.txt'),'mine\n')
  await assert.rejects(reviews.read('isolated',repo,{action:'apply',path:'file.txt'}))
  assert.equal(await readFile(join(repo,'file.txt'),'utf8'),'mine\n')
  await writeFile(join(repo,'file.txt'),'original\n')
  await reviews.read('isolated',repo,{action:'apply',path:'file.txt'})
  assert.equal(await readFile(join(repo,'file.txt'),'utf8'),'update\n')
  await reviews.read('isolated',repo,{action:'revert',path:'file.txt'})
  assert.equal(await readFile(join(repo,'file.txt'),'utf8'),'original\n')
  await writeFile(join(repo,'other.txt'),'staged\n')
  await git('add','other.txt')
  const local=await reviews.begin(repo,false)
  await writeFile(join(repo,'file.txt'),'local\n')
  assert(await local.finish('local'))
  const check=await reviews.read('local',repo,{action:'commit',path:'file.txt',message:'sample'})
  assert.equal(check.files.length,1)
  assert.equal((await git('diff','--cached','--name-only')).stdout.trim(),'other.txt')
  console.log('PASS isolated Git acceptance, conflict protection, revert and scoped commit')
  db.close()
  await rm(scratch,{recursive:true,force:true})
}

// 6. Editable chat dictation preserves existing text and mid-recording user edits
{
  const window = Object.assign(new EventTarget(), { setTimeout, clearTimeout })
  const storage = new Map([['stub-chat-asr', 'profile:voice-profile']])
  const localStorage = {
    get length() { return storage.size },
    key: i => [...storage.keys()][i],
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key)
  }
  const context = vm.createContext({ window, localStorage, CustomEvent, Float32Array, Error, Buffer, process, setTimeout, clearTimeout })
  async function load(path, imports = {}) {
    const file = new URL('../src/' + path + '.ts', import.meta.url)
    const source = stripTypeScriptTypes(await readFile(file, 'utf8'), { mode: 'transform' })
    const module = new vm.SourceTextModule(source, { context, identifier: file.href })
    await module.link(async name => {
      const exports = imports[name] ?? await import(name)
      return new vm.SyntheticModule(Object.keys(exports), function () {
        for (const [key, value] of Object.entries(exports)) this.setExport(key, value)
      }, { context })
    })
    await module.evaluate()
    return module.namespace
  }
  const account = { ...shared.defaultAccounts()[0], id: 'voice-profile' }
  const api = {
    chat: {
      accounts: async () => [account],
      transcribe: async () => 'вторая фраза'
    },
    asr: { onPartial: () => () => {} }
  }
  const { PhraseTranscription } = await load('renderer/src/audio/phrase-transcription')
  const slots = []
  let index = 0
  const react = {
    useState(initial) {
      const slot = index++
      if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial
      return [slots[slot], value => { slots[slot] = value }]
    },
    useRef(value) { return slots[index++] ??= { current: value } },
    useCallback: fn => fn,
    useEffect(effect) {
      const slot = index++
      if (!(slot in slots)) { slots[slot] = true; effect() }
    }
  }
  const { useDictation } = await load('renderer/src/store/useDictation', {
    react, '../api': { api }, '../audio/phrase-transcription': { PhraseTranscription },
    '../audio/recorder': {
      startRecorder: async ({ onBatch }) => {
        onBatch(Float32Array.of(0.3, 0.5))
        return { stop: async () => {} }
      }
    },
    '../components/ImageStrip': { uploadImages() {} }, '../lib/format': { deriveTitle: text => text },
    '../lib/replacements': { applyReplacements: text => text }, '../lib/layers': { useEscLayer() {} },
    '../lib/i18n': { tr: text => text }
  })
  const opts = { settings: { taskProcessor: 'off' }, asr: { state: 'no-model' }, toast: () => {} }
  const tick = () => new Promise(resolve => setImmediate(resolve))
  const render = () => { index = 0; return useDictation(opts) }
  render()
  await tick()
  let finalDraft = ''
  await render().startChat(async text => { finalDraft = text }, 'Начало')
  assert.equal(render().transcript, 'Начало')
  render().editTranscript('Исправленное начало')
  assert.equal(render().transcript, 'Исправленное начало')
  await render().stop()
  assert.equal(finalDraft, 'Исправленное начало вторая фраза')
}

console.log('PASS chat-ux-smoke: streaming, concurrent titles, CLI disconnects, retries, attachments, branches and dictation')
