// Offline only. Exercise the real HTTP adapter against a temporary loopback
// listener with synthetic credentials and fixtures, including split UTF-8.
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {apiCatalog,apiChat} from '../src/main/api-chat.ts'

const key='stub-synthetic-secret',requests=[]
const event=(value,type='')=>(type?'event: '+type+'\r\n':'')+'data: '+JSON.stringify(value)+'\r\n\r\n'
const delta=(content,finish_reason=null)=>({choices:[{delta:{content},finish_reason}]})
const response=content=>({choices:[{message:{content},finish_reason:'stop'}]})

const server=createServer(async(req,res)=>{
  let data=''
  for await (const chunk of req) data+=chunk
  const body=data?JSON.parse(data):null
  requests.push({url:req.url,headers:req.headers,method:req.method,body})
  if (req.url==='/v1/gemini/models') return res.end(JSON.stringify({data:[
    {id:'models/gemini-test'},{id:'models/gemini-embedding-001'},{id:'models/imagen-test'},{id:'models/gemini-live-test'}
  ]}))
  if (req.url.endsWith('models?after_id=claude-one')) return res.end(JSON.stringify({data:[{id:'claude-two'}]}))
  if (req.url.endsWith('/models')) {
    if (req.headers['x-api-key']) return res.end(JSON.stringify({
      data:[{id:'claude-one',display_name:'Claude One'}],has_more:true,last_id:'claude-one'
    }))
    return res.end(JSON.stringify({data:[
      {id:'open/one',name:'Open One'},{id:'bad id'},null,{id:'open/one'},{id:'two'},{id:key},
      {id:'unsafe',name:'secret '+key},{id:'whisper-1'},{id:'text-embedding-test'},{id:'gpt-image-1'}
    ]}))
  }
  const prompt=body.messages[0].content
  if (prompt==='ignore-stream') return res.end(JSON.stringify(response('Single JSON')))
  if (prompt==='json-secret') return res.end(JSON.stringify(response('A '+key+' B')))
  if (prompt==='claude-json') return res.end(JSON.stringify({type:'message',content:[
    {type:'thinking',text:'private'},{type:'text',text:'Hello'},{type:'tool_use',text:'private'}
  ]}))
  if (prompt==='redirect') return res.writeHead(307,{location:'/forwarded'}).end()
  if (prompt==='denied') return res.writeHead(401,key).end(JSON.stringify({error:{message:key}}))
  if (prompt==='context') return res.writeHead(400).end(JSON.stringify({error:{code:'context_length_exceeded',message:key}}))
  if (prompt==='malformed') return res.end('{'+key)
  if (prompt==='oversize') return res.end('{'+'x'.repeat(16*1024*1024))
  res.writeHead(200,{'content-type':'text/event-stream'})
  if (prompt==='silent') return res.flushHeaders()
  if (prompt==='stream-secret') return res.end(event(delta('A '+key.slice(0,8)))+
    event(delta(key.slice(8,16)))+event(delta(key.slice(16)+' B '+key+' s'))+'data: [DONE]\n\n')
  if (prompt==='cancel') return void res.write(event(delta('first '+key.slice(0,8))))
  if (prompt==='cut') return res.end(event(delta('partial')))
  if (prompt==='interrupted') return res.end(event(delta('part'))+event({error:{message:key}},'error'))
  if (prompt==='no-text') return res.end('data: [DONE]\n\n')
  if (prompt==='claude') return res.end([
    {type:'message_start',message:{id:'m'}},
    {type:'content_block_start',content_block:{type:'text',text:'A'}},
    {type:'content_block_delta',delta:{type:'thinking_delta',thinking:'private'}},
    {type:'content_block_delta',delta:{type:'input_json_delta',partial_json:'private'}},
    {type:'content_block_delta',delta:{type:'text_delta',text:'B'}},
    {type:'message_delta',delta:{stop_reason:'end_turn'}},
    {type:'message_stop'}
  ].map(item=>event(item,item.type)).join(''))
  if (prompt==='done') return res.end(event(delta('OK','stop')))
  const first=Buffer.from(': ping\r\n\r\n'+event({choices:[{delta:{reasoning_content:'private'}}]})+event(delta('Да')))
  const n=first.indexOf('Д')+1
  res.write(first.subarray(0,n))
  await delay(8)
  res.write(first.subarray(n,first.length-1))
  await delay(8)
  res.end('\n'+event(delta('!'))+'data: [DONE]')
})

server.listen(0,'127.0.0.1')
await once(server,'listening')
const baseUrl='http://127.0.0.1:'+server.address().port+'/v1'
const open={preset:'openai',protocol:'openai',baseUrl,model:''}
const claude={preset:'anthropic',protocol:'anthropic',baseUrl,model:''}
const run=async(prompt,endpoint=open,model='test',token=key)=>{
  const frames=[]
  await apiChat(endpoint,token,model,prompt,new AbortController().signal,s=>frames.push(s))
  return frames
}
async function failure(promise,pattern) {
  await assert.rejects(promise,error=>{
    assert.match(error.message,pattern)
    assert(!error.stack.includes(key))
    assert.equal(error.cause,undefined)
    return true
  })
}

try {
  assert.deepEqual((await apiCatalog({...open,model:'manual'},key)).map(m=>m.id),['manual'])
  await failure(run('nothing',open,''),/Выбери модель/)
  await failure(run('nothing',open,'test',key+'\nextra'),/API-ключ/)
  await failure(run('nothing',open,'test',''),/API-ключ/)
  await failure(apiCatalog({...open,model:key},key),/Выбери модель/)
  const before=new AbortController()
  before.abort(new Error(key))
  await failure(apiChat(open,key,'test','nothing',before.signal,assert.fail),/Stopped/)
  assert.equal(requests.length,0)

  const catalog=await apiCatalog(open,key)
  assert.deepEqual(catalog,[{id:'open/one',label:'Open One',levels:[]},{id:'two',label:'two',levels:[]}])
  assert.equal(requests[0].method,'GET')
  assert.equal(requests[0].url,'/v1/models')
  assert.equal(requests[0].headers.authorization,'Bearer '+key)
  const anthropic=await apiCatalog(claude,key)
  assert.deepEqual(anthropic.map(m=>m.label),['Claude One','claude-two'])
  assert.equal(requests[1].headers['x-api-key'],key)
  const gemini=await apiCatalog({...open,preset:'gemini',baseUrl:baseUrl+'/gemini'},key)
  assert.deepEqual(gemini.map(m=>m.id),['gemini-test'])
  const custom={...open,preset:'custom'}
  assert.deepEqual((await apiCatalog(custom,key)).map(m=>m.id),
    ['open/one','two','whisper-1','text-embedding-test','gpt-image-1'])
  assert.deepEqual(await run('json-secret',custom),['A ••• B'])
  assert.deepEqual(await run('stream-secret',custom),['A ','A ••• B ••• ','A ••• B ••• s'])

  assert.deepEqual(await run('hello',{...open,preset:'deepseek',model:'default'},'deepseek-test'),['Да','Да!'])
  const chat=requests.at(-1)
  assert.equal(chat.method,'POST')
  assert.equal(chat.url,'/v1/chat/completions')
  assert.deepEqual(chat.body,{model:'deepseek-test',messages:[{role:'user',content:'hello'}],stream:true})
  assert.equal(chat.headers.authorization,'Bearer '+key)
  assert.equal(chat.headers['x-api-key'],undefined)
  assert.deepEqual(await run('done'),['OK'])
  const count=requests.length
  assert.deepEqual(await run('ignore-stream',{...open,preset:'custom',model:'local'},'',''),['Single JSON'])
  assert.equal(requests.length,count+1)
  assert.equal(requests.at(-1).body.model,'local')
  assert.equal(requests.at(-1).headers.authorization,undefined)

  assert.deepEqual(await run('claude',claude),['A','AB'])
  const request=requests.at(-1)
  assert.equal(request.url,'/v1/messages')
  assert.equal(request.headers.authorization,undefined)
  assert.equal(request.headers['x-api-key'],key)
  assert.equal(request.headers['anthropic-version'],'2023-06-01')
  assert(request.body.max_tokens>0)
  assert.deepEqual(await run('claude-json',claude),['Hello'])

  await failure(run('redirect'),/API/)
  assert(!requests.some(r=>r.url==='/forwarded'))
  await failure(run('denied'),/401/)
  await failure(run('malformed'),/формат/)
  await failure(run('context'),/context_length_exceeded/)
  await failure(run('cut'),/оборвался/)
  await failure(run('interrupted'),/прервал/)
  await failure(run('no-text'),/текст/)
  await failure(run('oversize'),/слишком большой/)
  const cancel=new AbortController(),frames=[]
  await failure(apiChat(open,key,'test','cancel',cancel.signal,text=>{
    frames.push(text)
    cancel.abort(new Error(key))
  }),/Stopped/)
  assert.deepEqual(frames,['first '])
  const schedule=globalThis.setTimeout
  try {
    globalThis.setTimeout=(fn,ms,...args)=>schedule(fn,ms===120000?75:ms,...args)
    await failure(run('silent'),/истекло/)
  } finally {globalThis.setTimeout=schedule}
  assert(!requests.some(r=>r.url.includes(key) || JSON.stringify(r.body).includes(key)))
  console.log('PASS API catalog, chat, UTF-8 SSE, JSON, safe errors, redirects, limits, timeout and cancellation')
} finally {
  server.close()
  server.closeAllConnections()
}
