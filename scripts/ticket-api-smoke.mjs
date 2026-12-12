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
