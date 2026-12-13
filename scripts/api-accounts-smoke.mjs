import {DatabaseSync} from 'node:sqlite'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {ApiAccounts} from '../src/main/api-accounts.ts'
import {API_PRESETS} from '../src/shared/api-endpoints.ts'

const db=new DatabaseSync(':memory:')
db.exec('CREATE TABLE chat_accounts(id TEXT PRIMARY KEY, config TEXT NOT NULL)')
const secrets=new Map()
const mock={
  isAsyncEncryptionAvailable:async()=>true,
  getSelectedStorageBackend:()=> 'mock',
  async encryptStringAsync(s) { const id=randomUUID();secrets.set(id,s);return Buffer.from(id) },
  async decryptStringAsync(bytes) { return {result:secrets.get(bytes.toString())} }
}
const manager=new ApiAccounts(db,mock)
const config=id=>JSON.parse(db.prepare('SELECT config FROM chat_accounts WHERE id=?').get(id).config)
const profile={id:'a',name:'Test',provider:'custom',api:{preset:'custom',baseUrl:'http://127.0.0.1:8000/v1/chat/completions/',protocol:'openai',model:'test'}}
const key='stub-dummy-private'
for (const url of ['http://example.test','https://user:pass@example.test','https://example.test/?api_key=123','https://example.test/#api','file:///usr','http://localhost.example.com','not-an-address']) {
  await assert.rejects(manager.save({...profile,api:{...profile.api,baseUrl:url}},key))
}
await assert.rejects(manager.save({...profile,api:{...profile.api,preset:'openai'}},key))
await assert.rejects(manager.save(profile,''))
await assert.rejects(manager.save(profile,'a\nb'))
await assert.rejects(manager.save({...profile,name:key},key))
await manager.save({...profile,extra:key},key)
const first=config('a')
assert.equal(first.api.baseUrl,'http://127.0.0.1:8000/v1')
assert.equal(JSON.stringify(first).includes(key),false)
assert.equal(Buffer.from(db.prepare('SELECT encrypted FROM chat_api_keys').get().encrypted).toString().includes(key),false)
assert.equal(await new ApiAccounts(db,mock).key(first),key)
await manager.save({...profile,name:'Renamed'},'')
assert.equal(await manager.key(config('a')),key)
const changed={...profile,api:{...profile.api,baseUrl:'https://example.test/v1'}}
await assert.rejects(manager.save(changed,''))
await assert.rejects(manager.save({...profile,api:{...profile.api,protocol:'anthropic'}},''))
await assert.rejects(manager.key(changed))
const failing=new ApiAccounts(db,{...mock,isAsyncEncryptionAvailable:async()=>false})
await assert.rejects(failing.save(changed,key))
await assert.rejects(failing.key(config('a')))
assert.equal(await manager.key(config('a')),key)
await manager.save(changed,'replacement')
assert.notEqual(first.apiRevision,config('a').apiRevision)
await assert.rejects(manager.key(first))
assert.equal(await manager.key(config('a')),'replacement')
for (const [preset,entry] of Object.entries(API_PRESETS)) {
  if (preset==='custom') continue
  await manager.save({...profile,id:preset,api:{preset,baseUrl:entry.baseUrl,protocol:entry.protocol,model:''}},key)
  assert.equal(await manager.key(config(preset)),key)
}
db.exec("UPDATE chat_api_keys SET encrypted=(SELECT encrypted FROM chat_api_keys WHERE id='openai') WHERE id='a'")
await assert.rejects(manager.key(config('a')))
db.exec("DELETE FROM chat_accounts WHERE id='a'")
assert.equal(db.prepare("SELECT 1 FROM chat_api_keys WHERE id='a'").get(),undefined)
db.close()
console.log('PASS API key isolation, URL checks, endpoint binding, replacement and deletion')
