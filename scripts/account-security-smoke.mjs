// No real clipboard, credential store, user profile or network sockets.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import vm from 'node:vm'
import { accountKey, connect, parseAccount } from '../src/main/sync-folder.ts'

const db = new DatabaseSync(':memory:')
db.exec('CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)')
for (const name of ['removed','deleted','fields','order']) db.exec('CREATE TABLE sync_'+name+'(id TEXT)')
let contents = '', timer, available = false, prompts = 0, accept = false
const electron = {
  app: { getPath:()=>'/tmp' },
  clipboard: {
    readText: async ()=>contents,
    writeText: async value=>{ contents=value },
    clear: async ()=>{ contents='' }
  },
  safeStorage: {
    isEncryptionAvailable: ()=>available,
    encryptString: ()=>Buffer.from('protected test value')
  },
  dialog: { showMessageBox: async (_win,opts)=>{
    assert.equal(opts.defaultId,0)
    assert.equal(opts.cancelId,0)
    prompts++
    return {response:accept?1:0}
  }}
}
class PeerSync {
  deviceList = []
  async sync() { return {devices:1,missing:0} }
  close() {}
}
const modules = {
  electron, 'node:path':{join}, './sync-merge':{initMerge(){}},
  './sync-folder':{connect,parseAccount,FolderSync:class{}},
  './sync-peer':{PeerSync,addresses:()=>[],privateIP:()=>false}
}
const context = vm.createContext({
  Buffer, process:{platform:'win32'}, setInterval(){}, clearInterval(){},
  setTimeout(fn,ms){ assert.equal(ms,60000); return timer=fn },
  clearTimeout(fn){ if (fn===timer) timer=undefined }
})
const file = new URL('../src/main/sync-account.ts',import.meta.url)
const mod = new vm.SourceTextModule(stripTypeScriptTypes(await readFile(file,'utf8'),{mode:'transform'}),{context})
await mod.link(name=>{
  const values = modules[name]
  return new vm.SyntheticModule(Object.keys(values),function(){
    for (const [k,v] of Object.entries(values)) this.setExport(k,v)
  },{context})
})
await mod.evaluate()
const sync = new mod.namespace.SyncAccount(db,()=>{})
const act = (action,code)=>sync.action({},action,code)
const tick = ()=>new Promise(resolve=>setImmediate(resolve))
try {
  await assert.rejects(act('create'))
  available = true
  await assert.rejects(act('join'))
  const status = await act('create')
  assert(status.id)
  await act('copy')
  const original = contents
  assert.equal(parseAccount(original).id,status.id)
  assert(!JSON.stringify(status).includes(original))
  assert(!JSON.stringify(db.prepare('SELECT * FROM meta').all()).includes(original))
  timer()
  await tick()
  assert.equal(contents,'')
  await act('copy')
  contents = 'unrelated clipboard text'
  timer()
  await tick()
  assert.equal(contents,'unrelated clipboard text')
  await act('copy')
  await act('leave')
  await tick()
  assert.equal(contents,'')
  const saved = ()=>db.prepare("SELECT value FROM meta WHERE key='syncAccount'").get()
  assert(!saved())
  assert.equal((await act('join',original)).id,status.id)
  assert.equal(prompts,0)
  await act('leave')
  const next = accountKey()
  await act('join',next)
  assert.equal(prompts,1)
  assert(!saved())
  accept = true
  assert.equal((await act('join',next)).id,parseAccount(next).id)
  assert.equal(prompts,2)
  console.log('PASS key store failure, clipboard expiry, leave, rejoin and account change confirmation')
} finally { sync.close(); db.close() }
