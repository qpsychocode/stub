import { createCipheriv, createDecipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync,
  hkdfSync, randomBytes, randomUUID, type KeyObject } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { addresses, privateIP } from './local-addresses.ts'
import type { RemoteAction, RemoteStatus, PhoneReply, PhoneRequest } from '../shared/remote'

export type PhoneGrant = { id: string; key: string; since: number; address: string }
type Invitation = {
  id: string; qr: string; expires: number; privateKey: KeyObject
  pending?: { publicKey: string; key: Buffer; code: string }
}
interface Options {
  load(): PhoneGrant | undefined | Promise<PhoneGrant | undefined>
  save(grant?: PhoneGrant): void | Promise<void>
  profile(id: string): string | undefined
  handle(request: PhoneRequest, profile: string, agentAccess: string): PhoneReply | Promise<PhoneReply>
  changed(status: RemoteStatus): void
  port?: number
}

const isUuid = (v: string) => typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v)
const validKey = (v: string) => typeof v === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(v) && Buffer.from(v,'base64').toString('base64') === v
const localIPs = () => [...new Set([...addresses(),'127.0.0.1'])]

async function body(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw Error()
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 100 * 1024) throw Error()
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function derive(invite: Invitation, publicKey: string) {
  if (!validKey(publicKey)) throw Error()
  const key = createPublicKey({ format: 'jwk', key: { kty:'OKP', crv:'X25519', x:Buffer.from(publicKey,'base64').toString('base64url') } })
  const shared = diffieHellman({privateKey:invite.privateKey, publicKey:key})
  const secret = Buffer.from(hkdfSync('sha256',shared,invite.id,'STUB Remote v1',32))
  const digits = createHash('sha256').update(secret).digest().readUIntBE(0,3) % 1000000
  return { publicKey, key:secret, code:String(digits).padStart(6,'0') }
}

function decrypt(key: Buffer, context: string, box: Buffer): PhoneRequest {
  if (box.length < 29) throw Error()
  const decipher = createDecipheriv('aes-256-gcm',key,box.subarray(0,12))
  decipher.setAAD(Buffer.from('STUB1/request/' + context))
  decipher.setAuthTag(box.subarray(-16))
  const plain = Buffer.concat([decipher.update(box.subarray(12,-16)),decipher.final()])
  return JSON.parse(plain.toString('utf8'))
}

function encrypt(key: Buffer, context: string, result: PhoneReply) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm',key,nonce)
  cipher.setAAD(Buffer.from('STUB1/response/' + context))
  const json = JSON.stringify(result)
  const data = Buffer.byteLength(json) <= 8 * 1024 * 1024 ? json : '{"error":"large"}'
  return {box:Buffer.concat([nonce,cipher.update(data,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64')}
}

// One paired phone. No discovery, forwarding, public bind or bearer token.
// A fresh challenge is consumed synchronously, before any command can run.
export class RemoteHost {
  private options: Options
  private server?: Server
  private endpoint?: { address: string; port: number }
  private grant?: PhoneGrant
  private invite?: Invitation
  private agent?: { id: string; config: string; access: string }
  private lastSeen?: number
  private challenges = new Map<string,{expires:number; paired?:string}>()
  private timer?: ReturnType<typeof setTimeout>
  private storageError = false
  private disposed = false
  private queue: Promise<unknown>

  constructor(options: Options) {
    this.options = options
    this.queue = this.restore()
  }

  private async restore() {
    try {
      const grant = await this.options.load()
      if (grant && (!isUuid(grant.id) || !validKey(grant.key) || !privateIP(grant.address))) throw Error()
      this.grant = grant
    } catch { this.storageError = true }
  }

  private account() {
    if (this.agent && this.options.profile(this.agent.id) !== this.agent.config) this.agent = undefined
    return this.agent?.id || ''
  }

  status(): RemoteStatus {
    const { grant, invite, lastSeen } = this
    const ips = localIPs()
    const saved = grant?.address
    if (saved && ips.includes(saved)) ips.unshift(...ips.splice(ips.indexOf(saved),1))
    return {
      addresses:ips, ...this.endpoint, agent:this.account(),
      paired: grant && { id:grant.id, since:grant.since, lastSeen, addressChanged:!!this.endpoint && this.endpoint.address !== grant.address },
      invitation:invite && { id:invite.id, qr:invite.qr, expires:invite.expires, code:invite.pending?.code },
      unavailable:this.storageError ? 'storage' : undefined
    }
  }

  private cancel() {
    this.invite = undefined
    clearTimeout(this.timer)
  }

  close() {
    this.disposed = true
    this.stopListening()
  }

  private stopListening() {
    this.cancel()
    this.agent = this.endpoint = this.lastSeen = undefined
    this.challenges.clear()
    const server = this.server
    this.server = undefined
    server?.close()
    server?.closeAllConnections()
  }

  // Serialize changes to the OS-protected key. An approval must never finish
  // after a subsequent revoke or race with restoring a previous pairing.
  action(op: RemoteAction): Promise<RemoteStatus> {
    const result = this.queue.then(()=>this.perform(op))
    this.queue = result.catch(()=>{})
    return result
  }

  private async perform(op: RemoteAction): Promise<RemoteStatus> {
    if (this.disposed || op.kind === 'status') return this.status()
    if (op.kind === 'off') this.stopListening()
    if (op.kind === 'on' && !this.server) {
      if (this.storageError) return this.status()
      if (!localIPs().includes(op.address)) return {...this.status(),unavailable:'listen'}
      try { await this.listen(op.address) }
      catch { return {...this.status(),unavailable:'listen'} }
      if (this.endpoint && this.grant?.address !== op.address) this.issue()
    }
    if (op.kind === 'invite' && this.endpoint) this.issue()
    if (op.kind === 'cancel') this.cancel()
    if (op.kind === 'revoke' || op.kind === 'approve') {
      let grant: PhoneGrant | undefined
      if (op.kind === 'approve') {
        const i = this.invite
        if (!this.endpoint || !i?.pending || i.expires <= Date.now() || i.id !== op.id || i.pending.code !== op.code)
          return {...this.status(),unavailable:'expired'}
        grant = {id:i.id, key:i.pending.key.toString('base64'), since:Date.now(), address:this.endpoint.address}
      }
      // Stop accepting commands from the previous phone before awaiting the
      // OS key store. A replacement phone may still poll its pending hello.
      this.grant = this.agent = this.lastSeen = undefined
      if (!grant) this.stopListening()
      try { await this.options.save(grant) }
      catch {
        this.storageError = true
        this.stopListening()
        this.options.changed(this.status())
        return this.status()
      }
      this.storageError = false
      this.grant = grant
      this.cancel()
    }
    if (op.kind === 'agent') {
      this.agent = undefined
      if (op.account && this.grant && this.endpoint) {
        const config = this.options.profile(op.account)
        if (!config) return {...this.status(),unavailable:'profile'}
        this.agent = {id:op.account,config,access:randomUUID()}
      }
    }
    const state = this.status()
    this.options.changed(state)
    return state
  }

  private issue() {
    this.cancel()
    const {address,port} = this.endpoint!
    const { publicKey, privateKey } = generateKeyPairSync('x25519')
    const raw = Buffer.from(publicKey.export({format:'jwk'}).x!,'base64url').toString('base64')
    const id = randomUUID()
    const qr = ['stub1',address,port,id,raw].join('|')
    this.invite = {id,qr,expires:Date.now()+120000,privateKey}
    this.timer = setTimeout(() => { this.cancel(); this.options.changed(this.status()) },120000)
    this.timer.unref()
  }

  private listen(address: string) {
    const server = createServer({ headersTimeout:5000, requestTimeout:10000, maxHeaderSize:4096 }, async (req,res) => {
      res.setHeader('Cache-Control','no-store')
      res.setHeader('Content-Type','application/json')
      res.setHeader('X-Content-Type-Options','nosniff')
      try {
        if (this.server !== server || !this.endpoint || req.headers.host !== address+':'+this.endpoint.port ||
          !privateIP(req.socket.remoteAddress || '') || req.headers.origin !== undefined || req.headers['sec-fetch-site']) throw Error()
        if (req.method === 'GET' && req.url === '/v1/challenge') {
          const challenge = randomBytes(24).toString('base64')
          if (this.challenges.size >= 128) this.challenges.delete(this.challenges.keys().next().value!)
          this.challenges.set(challenge,{expires:Date.now()+15000,paired:this.grant?.id})
          res.end(JSON.stringify({challenge}))
          return
        }
        if (req.method !== 'POST' || req.url !== '/v1/request') throw Error()
        const data = await body(req)
        if (this.server !== server || res.destroyed) throw Error()
        res.end(JSON.stringify(await this.request(data)))
      } catch {
        res.statusCode = 403
        res.end('{}')
      }
    })
    server.maxConnections = 32
    server.setTimeout(12000,socket=>socket.destroy())
    this.server = server
    return new Promise<void>((resolve,reject) => {
      server.on('error',() => {
        if (this.server === server) {
          this.stopListening()
          this.options.changed({...this.status(),unavailable:'listen'})
        }
        reject(Error('listen'))
      })
      server.once('close',()=>reject(Error('closed')))
      server.listen(this.options.port ?? 49372,address,() => {
        const bound = server.address()
        if (this.server !== server || !bound || typeof bound === 'string') { server.close(); reject(Error()); return }
        this.endpoint = {address,port:bound.port}
        resolve()
      })
    })
  }

  private async request({id,challenge,box,publicKey}: Record<string,string>) {
    const issued = this.challenges.get(challenge)
    if (!isUuid(id) || typeof box !== 'string' || !issued || issued.expires <= Date.now()) throw Error()
    const context = id + '/' + challenge
    const data = Buffer.from(box,'base64')
    const responseContext = context + '/' + data.subarray(0,12).toString('base64')
    const grant = this.grant
    if (id !== grant?.id) {
      const i = this.invite
      if (!i || i.id !== id || i.expires <= Date.now() || (i.pending && i.pending.publicKey !== publicKey)) throw Error()
      const pending = i.pending ?? derive(i,publicKey)
      if (decrypt(pending.key,context,data)?.kind !== 'hello') throw Error()
      this.challenges.delete(challenge)
      if (!i.pending) {
        i.pending = pending
        this.options.changed(this.status())
      }
      return encrypt(pending.key,responseContext,{pending:true})
    }
    const key = Buffer.from(grant.key,'base64')
    const request = decrypt(key,context,data)
    this.challenges.delete(challenge)
    if (request.kind !== 'hello' && issued.paired !== id) throw Error()
    const previous = this.lastSeen
    this.lastSeen = Date.now()
    if (!previous || this.lastSeen - previous > 10000) this.options.changed(this.status())
    let result: PhoneReply
    try { result = request.kind === 'hello' ? {ok:true} : await this.options.handle(request,this.account(),this.agent?.access || '') }
    catch { result = {error:'failed'} }
    return encrypt(key,responseContext,result)
  }
}
