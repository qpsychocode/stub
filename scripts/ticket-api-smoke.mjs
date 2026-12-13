// Run with Node 24. Use stubbed native consent and in-memory project data.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TicketApi } from '../src/main/ticket-api.ts'

const dir = mkdtempSync(join(tmpdir(),'stub-ticket-api-'))
const descriptor = join(dir,'ticket-api.json')
const board = {activeProjectId:'p',projects:[{id:'p',name:'Board',folder:'private'},{id:'q',name:'Separate'}],tickets:[],seq:0}
let approvals = 0, events = 0
const store = {readBoard:()=>board,editBoard:fn=>fn(board)}
const api = new TicketApi(store,()=>events++,async (name,project)=>{
  approvals++
  assert.equal(name,'Test agent')
  assert.equal(project,'Board')
  board.activeProjectId = 'q'
  return true
})
try {
  await api.listen(descriptor)
  const {url,connect} = JSON.parse(readFileSync(descriptor,'utf8'))
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/v1$/)
  const ask = headers=>fetch(connect.url,{method:connect.method,headers,body:JSON.stringify({name:'Test agent'})})
  assert.equal((await ask({})).status,403)
  assert.equal(approvals,0)
  const result = await ask(connect.headers)
  assert.equal(result.status,200)
  const {token,project,expiresAt} = await result.json()
  assert.equal(approvals,1)
  assert.deepEqual(project,{id:'p',name:'Board'})
  assert(expiresAt > Date.now() && expiresAt <= Date.now()+900000)
  assert(!readFileSync(descriptor,'utf8').includes(token))
  assert.equal((await ask(connect.headers)).status,429)
  const headers = {authorization:'Bearer '+token,'content-type':'application/json'}
  assert.equal((await (await fetch(url,{headers})).json()).project.id,'p')
  const control = auth=>fetch(url+'/computer',{method:'POST',headers:{...headers,authorization:auth},body:JSON.stringify({action:'read'})})
  assert.equal((await control(headers.authorization)).status,404)
  assert.equal((await (await fetch(url,{headers})).json()).computer,undefined)
  let closed=false
  const local=api.grant('p',{run:(data,live)=>({ok:live(),action:data.action}),close:()=>{closed=true}})
  const localAuth='Bearer '+local.env.STUB_API_TOKEN
  assert((await (await fetch(url,{headers:{authorization:localAuth}})).json()).computer.actions.includes('read'))
  assert.deepEqual(await (await control(localAuth)).json(),{ok:true,action:'read'})
  const rpc=async(method,params={},id=1,auth=localAuth)=>fetch(url+'/mcp',{method:'POST',
    headers:{...headers,authorization:auth},body:JSON.stringify({jsonrpc:'2.0',method,params,...(id===null?{}:{id})})})
  assert.equal((await rpc('tools/list',{},1,headers.authorization)).status,404)
  assert.equal((await (await rpc('initialize',{protocolVersion:'2025-06-18'})).json()).result.protocolVersion,'2025-06-18')
  assert.equal((await rpc('notifications/initialized',{},null)).status,202)
  assert.equal((await (await rpc('tools/list')).json()).result.tools[0].name,'computer')
  const call=await (await rpc('tools/call',{name:'computer',arguments:{action:'read'}})).json()
  assert.deepEqual(JSON.parse(call.result.content[0].text),{ok:true,action:'read'})
  assert((await (await rpc('tools/call',{name:'eval'})).json()).error)
  assert.equal((await fetch(url+'/agents',{headers})).status,404)
  assert.equal((await fetch(url+'/agents',{headers:{authorization:localAuth}})).status,404)
  assert((await (await rpc('tools/call',{name:'agents',arguments:{action:'list'}})).json()).error)
  const chat=api.grant('p',undefined,async (input,live)=>({ok:live(),...input}))
  const chatAuth='Bearer '+chat.env.STUB_API_TOKEN
  const authHeaders={...headers,authorization:chatAuth}
  const agents=body=>fetch(url+'/agents',{headers:authHeaders,...(body && {method:'POST',body:JSON.stringify(body)})})
  assert.equal((await (await fetch(url,{headers:authHeaders})).json()).agents.list,'GET /agents')
  assert.deepEqual(await (await agents()).json(),{ok:true,action:'list'})
  assert.deepEqual(await (await agents({task:'audit',provider:'gemini'})).json(),{ok:true,action:'spawn',task:'audit',provider:'gemini'})
  assert.equal((await agents({action:'list'})).status,400)
  assert.equal((await agents({task:'read '+chat.env.STUB_API_TOKEN})).status,400)
  const menu=(await (await rpc('tools/list',{},1,chatAuth)).json()).result.tools
  assert.deepEqual(menu.map(tool=>tool.name),['agents'])
  const args={action:'spawn',task:'audit',model:'opus',reasoning:'medium'}
  const launched=await (await rpc('tools/call',{name:'agents',arguments:args},2,chatAuth)).json()
  assert.deepEqual(JSON.parse(launched.result.content[0].text),{ok:true,...args})
  chat.revoke()
  assert.equal((await agents()).status,401)
  local.revoke()
  assert.equal((await rpc('tools/list')).status,401)
  assert(closed)
  assert.equal((await control(localAuth)).status,401)
  const create = title=>fetch(url+'/tickets',{method:'POST',headers,body:JSON.stringify({title})})
  const cards = await Promise.all(['One','Two'].map(title=>create(title).then(res=>res.json())))
  assert.equal(new Set(cards.map(t=>t.key)).size,2)
  assert.equal(events,2)
  assert.equal((await create('x'.repeat(70000))).status,413)
  assert.equal((await fetch(url+'/tickets/'+cards[0].id,{method:'DELETE',headers})).status,405)
  const grant = api.grant('q')
  const other = {authorization:'Bearer '+grant.env.STUB_API_TOKEN}
  assert.deepEqual(await (await fetch(url+'/tickets',{headers:other})).json(),{tickets:[]})
  grant.revoke()
  assert.equal((await fetch(url,{headers:other})).status,401)
  console.log('PASS ticket API discovery, consent, fixed project, concurrent writes, input limits and revocation')
} finally {
  api.close()
  assert(!existsSync(descriptor))
  rmSync(dir,{recursive:true,force:true})
}
