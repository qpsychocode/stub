import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {API_PRESETS,type ApiEndpoint} from '../shared/api-endpoints.ts'
import type {ChatAccount} from '../shared/chat.ts'

type Vault=Pick<Electron.SafeStorage,'encryptStringAsync'|'decryptStringAsync'|'isAsyncEncryptionAvailable'|'getSelectedStorageBackend'>

function endpoint(api:ApiEndpoint|undefined):ApiEndpoint {
  if (!api || typeof api.preset!=='string' || !Object.hasOwn(API_PRESETS,api.preset) ||
      !['openai','anthropic'].includes(api.protocol) || typeof api.baseUrl!=='string' ||
      typeof api.model!=='string' || (api.model && !/^[a-zA-Z0-9][a-zA-Z0-9._:/#+@-]{0,179}$/.test(api.model))) throw Error('Invalid API settings')
  const {preset,protocol,model}=api
  const fixed=API_PRESETS[preset]
  const err='Use HTTPS or HTTP on localhost. No credentials, query or fragment in the URL.'
  const input=api.baseUrl.trim()
  if (input.length>1024 || !/^https?:\/\//i.test(input) || /[\\\s?#@]/.test(input)) throw Error(err)
  let url:URL
  try {url=new URL(input)} catch {throw Error(err)}
  if (url.username || url.password || (url.protocol!=='https:' &&
      (url.protocol!=='http:' || !['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) throw Error(err)
  let baseUrl=url.href.replace(/\/+$/,'')
  const suffix=protocol==='openai'?'/chat/completions':'/messages'
  if (baseUrl.endsWith(suffix)) baseUrl=baseUrl.slice(0,-suffix.length)
  if (preset!=='custom' && (baseUrl!==fixed.baseUrl || protocol!==fixed.protocol)) throw Error('Select Custom API to use another address')
  return {preset,baseUrl,protocol,model}
}

const identity=(a:ChatAccount)=>JSON.stringify([a.id,a.api?.preset,a.api?.protocol,a.api?.baseUrl,a.apiRevision])
const disabled='Secure storage unavailable. Unlock your system keychain.'
const missing='Enter an API key for this endpoint.'

// Never return decrypted keys to a renderer, CLI, project export or sync record.
export class ApiAccounts {
  private db:DatabaseSync
  private vault:Vault
  constructor(db:DatabaseSync,vault:Vault) {
    this.db=db
    this.vault=vault
    db.exec('CREATE TABLE IF NOT EXISTS chat_api_keys (id TEXT PRIMARY KEY REFERENCES chat_accounts(id) ON DELETE CASCADE, encrypted BLOB NOT NULL)')
  }
  private profile(id:string) {
    return this.db.prepare('SELECT config FROM chat_accounts WHERE id=?').get(id)?.config
  }
  private async check() {
    if (!await this.vault.isAsyncEncryptionAvailable() || (process.platform==='linux' && this.vault.getSelectedStorageBackend()==='basic_text')) throw Error(disabled)
  }
  async key(a:ChatAccount):Promise<string> {
    await this.check()
    const bytes=this.db.prepare('SELECT encrypted FROM chat_api_keys WHERE id=?').get(a.id)?.encrypted
    if (!a.api || !(bytes instanceof Uint8Array)) throw Error(missing)
    try {
      const sealed=JSON.parse((await this.vault.decryptStringAsync(Buffer.from(bytes))).result)
      const canonical=endpoint(a.api)
      if (canonical.baseUrl!==a.api.baseUrl || sealed.identity!==identity(a) || !sealed.key ||
          this.profile(a.id)!==JSON.stringify(a)) throw Error(missing)
      return sealed.key
    } catch {throw Error(missing)}
  }
  async save(a:ChatAccount,value:string):Promise<void> {
    if (!a || a.provider!=='custom' || typeof a.id!=='string' || !/^[\w-]{1,80}$/.test(a.id) ||
        typeof a.name!=='string' || !a.name.trim() || a.name.length>80 || /[\x00-\x1f]/.test(a.name) ||
        typeof value!=='string' || value.length>8192) throw Error('Invalid API connection')
    const api=endpoint(a.api)
    const previous=this.profile(a.id)
    const old:ChatAccount|undefined=previous ? JSON.parse(String(previous)) : undefined
    if (old && !old.api) throw Error('Choose a new API profile')
    const key=value.trim()
    const profile:ChatAccount={id:a.id,name:a.name.trim(),provider:'custom',host:'',profile:'',executable:'',remoteFolder:'',
      api,apiRevision:key ? randomUUID() : old?.apiRevision}
    if (!key && (!old || identity(old)!==identity(profile))) throw Error(missing)
    let encrypted:Buffer | undefined
    if (key) {
      if (!/^[\x21-\x7e]+$/.test(key) || (key.length>=8 && JSON.stringify(profile).includes(key))) throw Error('Enter the key only in the API key field')
      await this.check()
      try {encrypted=await this.vault.encryptStringAsync(JSON.stringify({identity:identity(profile),key}))}
      catch {throw Error(disabled)}
    } else await this.key(old!)
    // Re-check after potentially asynchronous OS keychain access.
    if (this.profile(a.id)!==previous) throw Error('Connection changed. Reopen settings.')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT INTO chat_accounts(id,config) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config').run(a.id,JSON.stringify(profile))
      if (encrypted) this.db.prepare('INSERT OR REPLACE INTO chat_api_keys(id,encrypted) VALUES (?,?)').run(a.id,encrypted)
      this.db.exec('COMMIT')
    } catch(e) {this.db.exec('ROLLBACK');throw e}
  }
}
