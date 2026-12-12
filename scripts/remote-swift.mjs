// Run on macOS with the compiled ProtocolCheck executable. The in-memory host
// uses the real desktop transport, an ephemeral port and no saved credentials.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { RemoteHost } from '../src/main/remote-host.ts'

const calls = []
const host = new RemoteHost({
  port:0, load(){}, save(){}, profile(){}, changed(){},
  handle(request) {
    calls.push(request)
    if (request.kind !== 'sync' || request.project !== 'test') return {error:'invalid'}
    if (request.revision === 'r1') return {unchanged:true}
    return {board:{
      computer:'Тест STUB', agent:'', agentAccess:'', project:'test', projects:[{id:'test',name:'Test'}],
      tickets:[], threads:[], turns:[], thread:'', earlier:false, revision:'r1'
    }}
  }
})
let client
try {
  const { invitation } = await host.action({kind:'on',address:'127.0.0.1'})
  client = spawn(process.argv[2],[...process.argv.slice(3),invitation.qr],{stdio:['pipe','pipe','inherit'],timeout:30000})
  const exit = once(client,'close')
  const output = createInterface({input:client.stdout})
  let approved = false
  for await (const line of output) {
    if (!line.startsWith('COMPARE ')) { console.log(line); continue }
    const code = line.slice(8)
    assert.match(code,/^\d{6}$/)
    assert.equal(host.status().invitation?.code,code)
    const state = await host.action({kind:'approve',id:invitation.id,code})
    assert.equal(state.paired?.id,invitation.id)
    approved = true
    client.stdin.end('approved\n')
  }
  assert.equal((await exit)[0],0,'Native client failed')
  assert(approved)
  assert.deepEqual(calls,[{kind:'sync',project:'test'},{kind:'sync',project:'test',revision:'r1'}])
  console.log('PASS native client paired and verified fresh + unchanged sync responses')
} finally {
  host.close()
  if (client && client.exitCode === null) client.kill()
}
