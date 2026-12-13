// Test-only adapter for Electron's main process. No window and no IPC test
// switches in the shipped app. Only the disposable profile can run the fixture.
import { app } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'
import { join, basename } from 'node:path'
import { existsSync,readFileSync,unlinkSync } from 'node:fs'
import { ChatService } from '../../src/main/chat-service'
import { TicketApi } from '../../src/main/ticket-api'
import { desktopRemote } from '../../src/main/remote'
import { launchSpec, runChat } from '../../src/main/chat-runner'
import { trackAgent } from '../../src/main/native-core'
import { closeStore, loadData, open, readBoard, saveData, editBoard } from '../../src/main/store'

async function main() {
  const profile = app.getPath('userData')
  if (!basename(profile).startsWith('stub-remote-') || !existsSync(join(profile,'test.cjs'))) throw Error('Expected local test fixture')
  await app.whenReady()
  await loadData()
  const db = open()
  let board = 0, remote = 0
  const sync = () => board++
  const tickets = new TicketApi({readBoard,editBoard},sync,async()=>false)
  const chat = new ChatService(db, id=>({folder:profile,text:readBoard().tickets.find(t=>t.id===id)?.title || ''}),
    async (account,model,context,prompt,signal,update)=>{
      if (account.provider!=='custom' || account.executable!==join(profile,'agent.cmd') || account.host || account.container)
        throw Error('Test agent only')
      const spec = launchSpec(account,model,profile,()=>null)
      await runChat(spec,account.provider,prompt,signal,update,trackAgent)
    },sync,async()=>[],()=>{},async()=>undefined,async()=>'',sync)
  const host = desktopRemote(db,chat,tickets,sync,()=>remote++)
  function write(value) { process.stdout.write(JSON.stringify(value)+'\n') }
  const calls = {
    load:()=>loadData(), save:d=>saveData(d), saveAccount:a=>chat.saveAccount(a), accounts:()=>chat.accounts(),
    action:a=>{if(a.kind==='on'&&a.address!=='127.0.0.1')throw Error('Loopback only');return host.action(a)},
    poll:()=>({board,remote})
  }
  write({ready:true})
  const command=join(profile,'test-request.json')
  for (;;) {
    if (!existsSync(command)) {await delay(12); continue}
    const line=readFileSync(command,'utf8')
    unlinkSync(command)
    const {method,arg} = JSON.parse(line)
    if (method==='exit') break
    if (!Object.hasOwn(calls,method)) throw Error('Unsupported test command')
    try { write({ok:true,value:await calls[method](arg)}) }
    catch(e){ write({error:e.message}) }
  }
  host.close()
  chat.close()
  tickets.close()
  closeStore()
  app.exit(0)
}
main().catch(e=>{console.error(e);app.exit(1)})
