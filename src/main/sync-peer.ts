import { createSocket } from 'node:dgram'
import { createServer, get, type IncomingMessage, type ServerResponse } from 'node:http'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { Readable, Writable } from 'node:stream'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { ChatFile } from '../shared/chat-files'
import { atomic, info, maxSize, parseAccount, type Connection } from './sync-folder.ts'
import { merge, validate, type Snapshot } from './sync-merge.ts'
import { InternetSync, type InternetPeer } from './sync-internet.ts'
import type { InternetState } from '../shared/chat'

const port = 49371
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
export const privateIP = (ip:string): boolean => isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|127\.)/.test(ip)
const interfaces = () => Object.values(networkInterfaces()).flat().filter(a=>a && !a.internal && privateIP(a.address))
export const addresses = () => interfaces().map(a=>a!.address)
type Peer = { ip:string; port:number; seen:number; version?:string; revision?:number }
export type Published = { revision:number; version:string; body:Buffer; files:Map<string,ChatFile> }

// Discovery sends a fresh nonce and its MAC, without a persistent account or device ID.
export class PeerSync {
  private db: DatabaseSync
  private files: string
  private config: Connection
  private notify: ()=>void
  private wake: ()=>void
  private key: Buffer
  private peers = new Map<string,Peer>()
  private stop = new AbortController()
  private server = createServer((req,res)=>{ void this.serve(req,res).catch(()=>res.destroy()) })
  private udp = createSocket('udp4')
  private published?: Published
  private listenPort: number
  private ready: Promise<void>
  private discovery = false
  private hello = ''
  private failed = false
  private internet?: InternetSync
  private nextRetry=0

  constructor(db: DatabaseSync, files:string, config:Connection, notify:()=>void, wake:()=>void, listenPort=port) {
    this.db=db
    this.files=files
    this.config=config
    this.notify=notify
    this.wake=wake
    this.listenPort=listenPort
    this.key=parseAccount(config.code).key
    this.server.maxConnections=16
    this.server.headersTimeout=5000
    this.server.setTimeout(30000,s=>s.destroy())
    this.ready = new Promise(resolve=>{
      this.server.on('error',()=>{ this.failed=true; resolve() })
      this.server.listen(listenPort,'0.0.0.0',()=>{
        const endpoint = this.server.address()
        if (endpoint && typeof endpoint!=='string') this.listenPort=endpoint.port
        resolve()
      })
    })
    this.udp.on('error',()=>{ this.discovery=false })
    this.udp.on('message',(bytes,remote)=>{
      if (!privateIP(remote.address) || bytes.length>200 || remote.port!==this.listenPort) return
      const [nonce,tag] = bytes.toString().split('/')
      if (nonce===this.hello || !uuid.test(nonce) || !this.valid('hello/'+nonce,tag)) return
      this.remember(remote.address,remote.port)
    })
    if (listenPort===port) this.udp.bind(port,'0.0.0.0',()=>{
      try { this.udp.setBroadcast(true); this.discovery=true; this.announce() } catch { this.discovery=false }
    })
  }

  private mac(value:string): Buffer { return createHmac('sha256',this.key).update('STUB-P2P-1/'+value).digest() }
  private valid(value:string,tag?:string): boolean {
    const bytes=Buffer.from(tag || '','base64url')
    return bytes.length===32 && timingSafeEqual(bytes,this.mac(value))
  }
  private remember(ip:string,remotePort:number): void {
    if (!privateIP(ip) || !Number.isInteger(remotePort) || remotePort<1 || remotePort>65535 || this.stop.signal.aborted) return
    const name=ip+':'+remotePort
    const known=this.peers.get(name)
    if (known) known.seen=Date.now()
    else if (this.peers.size<32) {
      this.peers.set(name,{ip,port:remotePort,seen:Date.now()})
      this.wake()
    }
  }

  private announce(): void {
    if (!this.discovery) return
    const text=this.hello=randomUUID()
    const message=Buffer.from(text+'/'+this.mac('hello/'+text).toString('base64url'))
    const targets=new Set(['255.255.255.255'])
    for (const a of interfaces()) {
      if (!a || a.netmask==='255.255.255.255') continue
      const mask=a.netmask.split('.').map(Number)
      targets.add(a.address.split('.').map((n,i)=>Number(n)|(255-mask[i])).join('.'))
    }
    for (const target of targets) this.udp.send(message,port,target,()=>{})
  }

  private revision(): number { return Number(this.db.prepare('SELECT n FROM sync_revision').get()!.n) }
  get internetState(): InternetState {
    return this.internet?.state ?? (this.config.internet ? 'unavailable' : 'off')
  }
  setInternet(enabled:boolean, bootstrap?:{host:string;port:number}[]): void {
    this.config.internet=enabled
    if (!enabled) {
      void this.internet?.close().catch(()=>{})
      this.internet=undefined
    } else if (!this.internet && !this.stop.signal.aborted) {
      try {
        this.internet=new InternetSync(this.key,this.config.device,this.files,()=>this.publish(),this.wake,bootstrap)
      } catch { this.nextRetry=Date.now()+60000 }
    }
  }
  private publish(): Published {
    if (this.published?.revision===this.revision()) return this.published
    const {snapshot,changed}=merge(this.db,this.config.device,[])
    if (changed) this.notify()
    const body=Buffer.from(JSON.stringify(snapshot))
    if (body.length>maxSize) throw Error('История превышает 256 МБ без вложений.')
    const files=new Map<string,ChatFile>()
    for (const t of snapshot.threads) for (const {turn} of t.entries) {
      for (const f of turn.attachments || []) if (f.id) files.set(f.id,f)
    }
    return this.published={revision:this.revision(),version:randomUUID(),body,files}
  }

  // An authenticated GET has no side effects on the remote conversation. The response
  // is bound to this request, version and sender, with a new AES-GCM nonce every time.
  private async serve(req:IncomingMessage,res:ServerResponse): Promise<void> {
    const ip=req.socket.remoteAddress || ''
    const path=req.url || ''
    const token=String(req.headers['x-stub'] || '')
    const [device,listen,nonce,tag]=token.split('/')
    const request=[device,listen,nonce,path].join('/')
    if (!privateIP(ip) || req.method!=='GET' || device===this.config.device || !uuid.test(device) || !uuid.test(nonce) ||
        (this.listenPort===port && listen!==String(port)) || !this.valid('pull/'+request,tag)) {
      res.writeHead(403).end()
      return
    }
    this.remember(ip,Number(listen))
    const {version,body,files}=this.publish()
    let input:Readable
    if (path.startsWith('/history/')) {
      input=Readable.from(path==='/history/'+version ? [] : [body])
    } else {
      const file=files.get(path.slice(1))
      if (!file || !file.id) { res.writeHead(404).end(); return }
      const source=join(this.files,file.id,file.name)
      if ((await info(source))?.size!==file.bytes) { res.writeHead(404).end(); return }
      input=createReadStream(source)
    }
    const iv=randomBytes(12)
    const header=[this.config.device,version,iv.toString('hex')].join('/')
    const stream=createCipheriv('aes-256-gcm',this.mac('answer/'+request),iv)
    stream.setAAD(Buffer.from(header))
    res.writeHead(200,{'Cache-Control':'no-store','X-Stub':header,'Trailer':'X-Stub-Tag','Transfer-Encoding':'chunked'})
    await pipeline(input,stream,res,{end:false,signal:this.stop.signal})
    res.addTrailers({'X-Stub-Tag':stream.getAuthTag().toString('hex')})
    res.end()
  }

  private async pull(peer:Peer|InternetPeer,path:string,limit:number,output:()=>Writable): Promise<{version:string; device:string; size:number}> {
    if ('rpc' in peer) {
      if (!this.internet || this.internet.peers.get(peer.device)!==peer) throw Error('Disconnected')
      return this.internet.pull(peer,path,limit,output)
    }
    const token=[this.config.device,this.listenPort,randomUUID()].join('/')
    const request=token+'/'+path
    const signal=this.stop.signal
    const res=await new Promise<IncomingMessage>((resolve,reject)=>{
      const req=get({host:peer.ip,port:peer.port,path,agent:false,signal,timeout:10000,
        headers:{'X-Stub':token+'/'+this.mac('pull/'+request).toString('base64url')}},resolve)
      req.on('timeout',()=>req.destroy(Error('Peer timed out')))
      req.on('error',reject)
    })
    const header=String(res.headers['x-stub'] || '')
    const [device,version,iv]=header.split('/')
    if (res.statusCode!==200 || !uuid.test(device) || !uuid.test(version) || !/^[a-f0-9]{24}$/.test(iv)) {
      res.destroy()
      throw Error('Peer unavailable')
    }
    const stream=createDecipheriv('aes-256-gcm',this.mac('answer/'+request),Buffer.from(iv,'hex'))
    stream.setAAD(Buffer.from(header))
    let size=0
    res.on('data',chunk=>{ size+=chunk.length; if (size>limit) res.destroy(Error('Exceeded transfer limit')) })
    res.once('end',()=>{
      const tag=String(res.trailers['x-stub-tag'] || '')
      if (/^[a-f0-9]{32}$/.test(tag)) stream.setAuthTag(Buffer.from(tag,'hex'))
    })
    await pipeline(res,stream,output(),{signal})
    return {device,version,size}
  }

  async endpoint(): Promise<{ip:string;port:number}> {
    await this.ready
    return {ip:'127.0.0.1',port:this.listenPort}
  }

  async sync(force=false, target?: {ip:string; port:number}) {
    await this.ready
    if (this.config.internet && !this.internet && (force || Date.now()>=this.nextRetry)) this.setInternet(true)
    this.internet?.search(force)
    const signal=this.stop.signal
    signal.throwIfAborted()
    this.announce()
    if (this.config.address) this.remember(this.config.address,port)
    if (target) this.remember(target.ip,target.port)
    const devices=new Set([this.config.device])
    const online:(Peer|InternetPeer)[]=[]
    const candidates:(Peer|InternetPeer)[]=[]
    for (const [name,p] of this.peers) {
      if (Date.now()-p.seen>60000 && p.ip!==this.config.address) { this.peers.delete(name); continue }
      candidates.push(p)
    }
    if (this.internet) candidates.push(...this.internet.peers.values())
    let remote=0
    for (const p of candidates) {
      if ('rpc' in p && devices.has(p.device)) continue
      const before=this.revision()
      const version=!force && p.revision===before ? p.version : undefined
      const chunks:Buffer[]=[]
      let response
      try {
        response=await this.pull(p,'/history/'+(version || ''),maxSize,()=>new Writable({write(chunk,_encoding,done){chunks.push(chunk);done()}}))
      } catch { signal.throwIfAborted(); continue }
      signal.throwIfAborted()
      if ('rpc' in p && this.internet?.peers.get(p.device)!==p) continue
      devices.add(response.device)
      online.push(p)
      if (response.size) {
        const snapshot:Snapshot=JSON.parse(Buffer.concat(chunks).toString())
        validate(snapshot)
        const {changed}=merge(this.db,this.config.device,[snapshot])
        if (changed) this.notify()
      }
      p.revision=!response.size && this.revision()!==before ? undefined : this.revision()
      p.version=response.version
      if ('rpc' in p) remote++
      else p.seen=Date.now()
    }
    let missing=0, downloaded=false
    if (online.length) for (const [id,file] of this.publish().files) {
      const path=join(this.files,id,file.name)
      if (await info(path)) continue
      await mkdir(dirname(path),{recursive:true})
      let found=false
      for (const p of online) {
        try {
          await atomic(path,async tmp=>{
            const {size}=await this.pull(p,'/'+id,file.bytes!,()=>createWriteStream(tmp,{flags:'wx',mode:0o600}))
            if (size!==file.bytes) throw Error('Incomplete file')
          },signal)
          downloaded=found=true
          break
        } catch { signal.throwIfAborted() }
      }
      if (!found) missing++
    }
    signal.throwIfAborted()
    if (downloaded) this.notify()
    return {devices:devices.size,missing,remote,lanFailed:this.failed}
  }

  close(): void {
    this.stop.abort()
    void this.internet?.close().catch(()=>{})
    this.internet=undefined
    this.server.close()
    this.server.closeAllConnections()
    try { this.udp.close() } catch { /* No discovery socket. */ }
    this.published=undefined
  }
}
