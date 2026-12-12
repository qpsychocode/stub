import { createSocket } from 'node:dgram'
import { Agent, createServer, get, type ClientRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { isIPv4, Socket } from 'node:net'
import { hostname, networkInterfaces } from 'node:os'
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { Readable, Writable } from 'node:stream'
import { createReadStream, createWriteStream } from 'node:fs'
import { attachmentPath } from './attachment-path.ts'
import type { DatabaseSync } from 'node:sqlite'
import type { ChatFile } from '../shared/chat-files'
import { atomic, info, maxSize, parseAccount, type Connection } from './sync-folder.ts'
import { readPicture, storePicture } from './sync-board.ts'
import { merge, type Snapshot } from './sync-merge.ts'
import { InternetSync, type InternetPeer } from './sync-internet.ts'
import type { InternetState, SyncDevice } from '../shared/chat'

const port = 49371
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
export const privateIP = (ip:string): boolean => isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|127\.)/.test(ip)
const interfaces = () => Object.values(networkInterfaces()).flat().filter(a=>a && !a.internal && privateIP(a.address))
export const addresses = () => interfaces().map(a=>a!.address)
type Peer = { ip:string; port:number; seen:number; version?:string; revision?:number; device?:string; agent?:Agent }
type Identity = Pick<SyncDevice,'name'|'system'>
function identity(raw?: Partial<Identity>): Identity {
  const name=typeof raw?.name==='string' ? raw.name.replace(/[\p{Cc}\p{Cf}]/gu,'').trim().slice(0,64) : ''
  const system=raw?.system
  return {name,system:system==='Windows' || system==='macOS' || system==='Linux' ? system : ''}
}
// The HTTP idle timeout starts only once TCP connects. Don't let a filtered
// LAN address hold up an available Internet or reverse route for an OS timeout.
function limitConnect(req:ClientRequest): void {
  req.once('socket',socket=>{
    if (!socket.connecting) return
    const timer=setTimeout(()=>req.destroy(Error('Peer unavailable')),4000)
    socket.once('connect',()=>clearTimeout(timer))
    socket.once('close',()=>clearTimeout(timer))
  })
}
const reverseProtocol='stub-reverse/1'
export type Published = { revision:number; version:string; body:Buffer; files:Map<string,ChatFile>
  pictures:Map<string,number>; picture:(id:string,offset:number,length:number)=>Buffer|undefined }

// Discovery sends a fresh nonce and its MAC, without a persistent account or device ID.
export class PeerSync {
  private db: DatabaseSync
  private files: string
  private config: Connection
  private notify: ()=>void
  private wake: ()=>void
  private key: Buffer
  private peers = new Map<string,Peer>()
  private local=identity({name:hostname().replace(/\.local$/i,''),system:process.platform==='darwin' ? 'macOS' : process.platform==='win32' ? 'Windows' : 'Linux'})
  private active = new Map<string,SyncDevice>()
  private challenges = new Map<string,{device:string;ip:string;expires:number}>()
  private reverse = new Map<string,Peer>()
  private tunnels = new Set<Socket>()
  // Handles authenticated reverse sockets only. Never binds another port.
  private responder = createServer((req,res)=>{ void this.serve(req,res,true).catch(()=>res.destroy()) })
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
    this.responder.keepAliveTimeout=45000
    this.responder.setTimeout(45000,s=>s.destroy())
    this.server.on('upgrade',(req,socket,head)=>{
      if (!(socket instanceof Socket) || head.length) { socket.destroy(); return }
      this.acceptReverse(req,socket)
    })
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
  private readonly received = new Set<string>()
  private valid(value:string,tag?:string): boolean {
    if (!tag || !/^[\w-]{43}$/.test(tag)) return false
    const bytes=Buffer.from(tag,'base64url')
    return bytes.length===32 && timingSafeEqual(bytes,this.mac(value))
  }
  get deviceList(): SyncDevice[] {
    if (this.stop.signal.aborted) return []
    return [{id:this.config.device,...this.local,via:'self'}, ...Array.from(this.active.values())
      .filter(d=>d.via!=='internet' || this.internet?.peers.has(d.id))]
  }

  private remember(ip:string,remotePort:number,device?:string): void {
    if (!privateIP(ip) || !Number.isInteger(remotePort) || remotePort<1 || remotePort>65535 || this.stop.signal.aborted) return
    const name=ip+':'+remotePort
    const known=this.peers.get(name)
    if (known) { known.seen=Date.now(); if (device) known.device=device }
    else if (this.peers.size<32) {
      this.peers.set(name,{ip,port:remotePort,seen:Date.now(),device})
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
      for (const [id,d] of this.active) if (d.via==='internet') this.active.delete(id)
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
    // Names travel only inside the encrypted response, never in LAN discovery.
    const body=Buffer.from(JSON.stringify({...snapshot,sender:this.local}))
    if (body.length>maxSize) throw Error('История превышает 256 МБ без вложений.')
    const files=new Map<string,ChatFile>()
    for (const t of snapshot.threads) for (const {turn} of t.entries) {
      for (const f of turn.attachments || []) if (f.id) files.set(f.id,f)
    }
    const pictures = new Map(Object.entries(snapshot.board?.pictures || {}))
    const picture = (id:string,offset:number,length:number)=>pictures.has(id) && !files.has(id)
      ? readPicture(this.db,id,offset,length) : undefined
    return this.published={revision:this.revision(),version:randomUUID(),body,files,pictures,picture}
  }

  // An authenticated GET has no side effects on the remote conversation. The response
  // is bound to this request, version and sender, with a new AES-GCM nonce every time.
  private async serve(req:IncomingMessage,res:ServerResponse,reversed=false): Promise<void> {
    const ip=req.socket.remoteAddress || ''
    const path=req.url || ''
    const token=String(req.headers['x-stub'] || '')
    const parts=token.split('/')
    const [device,listen,nonce,tag]=parts
    const request=[device,listen,nonce,path].join('/')
    if (this.stop.signal.aborted || !privateIP(ip) || req.method!=='GET' || device===this.config.device || !uuid.test(device) || !uuid.test(nonce) ||
        parts.length!==4 || !/^\d{1,5}$/.test(listen) || Number(listen)>65535 || !Number(listen) || this.received.has(nonce) ||
        !(path==='/history/' || (path.startsWith('/history/') && uuid.test(path.slice(9))) || (path.startsWith('/') && uuid.test(path.slice(1)))) ||
        (this.listenPort===port && listen!==String(port)) || !this.valid('pull/'+request,tag)) {
      res.writeHead(403).end()
      return
    }
    // Bound the replay cache. Only authenticated requests may consume slots.
    if (this.received.size>=4096) this.received.delete(this.received.values().next().value!)
    this.received.add(nonce)
    if (!reversed) this.remember(ip,Number(listen),device)
    const {version,body,files,pictures,picture}=this.publish()
    let input:Readable
    if (path.startsWith('/history/')) {
      input=Readable.from(path==='/history/'+version ? [] : [body])
    } else if (pictures.has(path.slice(1)) && !files.has(path.slice(1))) {
      const id = path.slice(1)
      const png = picture(id,0,pictures.get(id)!)
      if (!png) { res.writeHead(404).end(); return }
      input = Readable.from([png])
    } else {
      const file=files.get(path.slice(1))
      if (!file || !file.id) { res.writeHead(404).end(); return }
      const source=await attachmentPath(this.files,file.id,file.name)
      if ((await info(source))?.size!==file.bytes) { res.writeHead(404).end(); return }
      input=createReadStream(source)
    }
    const iv=randomBytes(12)
    if (!reversed && path.startsWith('/history/') && !this.reverse.has(device)) {
      for (const [id,c] of this.challenges) if (c.expires<Date.now() || c.device===device) this.challenges.delete(id)
      if (this.challenges.size<32) {
        const challenge=randomUUID()
        this.challenges.set(challenge,{device,ip,expires:Date.now()+60000})
        res.setHeader('X-Stub-Reverse',challenge)
      }
    }
    const header=[this.config.device,version,iv.toString('hex')].join('/')
    const stream=createCipheriv('aes-256-gcm',this.mac('answer/'+request),iv)
    stream.setAAD(Buffer.from(header))
    res.writeHead(200,{'Cache-Control':'no-store','X-Stub':header,'Trailer':'X-Stub-Tag','Transfer-Encoding':'chunked'})
    await pipeline(input,stream,res,{end:false,signal:this.stop.signal})
    res.addTrailers({'X-Stub-Tag':stream.getAuthTag().toString('hex')})
    res.end()
  }

  // A device able to dial out may not accept inbound TCP. Let its peer pull
  // over a second outbound socket, using the same signed GETs and encrypted
  // streams. Both sides prove the account key before reversing HTTP roles.
  private track(socket:Socket): void {
    this.tunnels.add(socket)
    // HTTP server sockets can be half-open after a peer signs out.
    socket.once('end',()=>socket.destroy())
    socket.on('error',()=>socket.destroy())
    socket.once('close',()=>this.tunnels.delete(socket))
    socket.setTimeout(45000,()=>socket.destroy())
  }

  private acceptReverse(req:IncomingMessage,socket:Socket): void {
    const parts=String(req.headers['x-stub'] || '').split('/')
    const [challenge,nonce,tag]=parts
    const c=this.challenges.get(challenge)
    const ip=socket.remoteAddress
    if (parts.length!==3 || this.stop.signal.aborted || this.tunnels.size>=32 || req.method!=='GET' || req.url!=='/reverse' ||
        req.headers.upgrade!==reverseProtocol || !c || c.ip!==ip || c.expires<Date.now() ||
        this.reverse.has(c.device) || !uuid.test(nonce)) { socket.destroy(); return }
    const token=[c.device,this.config.device,challenge,nonce].join('/')
    if (!this.valid('reverse/'+token,tag)) { socket.destroy(); return }
    this.challenges.delete(challenge)
    this.track(socket)
    const proof=this.mac('accept/'+token).toString('base64url')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: '+reverseProtocol+'\r\nX-Stub: '+proof+'\r\n\r\n')
    const agent=new Agent({keepAlive:true,maxSockets:1,timeout:45000})
    // Never initiate a new connection through this agent if the socket drops.
    let used=false
    agent.createConnection=()=>{
      if (used || socket.destroyed) throw Error('Reverse connection closed')
      used=true
      return socket
    }
    const peer={ip,port:socket.remotePort!,seen:Date.now(),device:c.device,agent}
    this.reverse.set(c.device,peer)
    socket.once('close',()=>{
      agent.destroy()
      if (this.reverse.get(c.device)===peer) {
        this.reverse.delete(c.device)
        if (!this.stop.signal.aborted) this.wake()
      }
    })
    this.wake()
  }

  private async offerReverse(peer:Peer,id:string,challenge:string): Promise<void> {
    const signal=this.stop.signal
    if (signal.aborted || this.tunnels.size>=32) return
    const nonce=randomUUID()
    const token=[this.config.device,id,challenge,nonce].join('/')
    const tag=this.mac('reverse/'+token).toString('base64url')
    await new Promise<void>(resolve=>{
      const req=get({host:peer.ip,port:peer.port,path:'/reverse',agent:false,signal,timeout:5000,
        headers:{Connection:'Upgrade',Upgrade:reverseProtocol,'X-Stub':[challenge,nonce,tag].join('/')}})
      limitConnect(req)
      req.once('response',res=>{ res.destroy(); resolve() })
      req.once('timeout',()=>req.destroy())
      req.once('error',()=>resolve())
      req.once('upgrade',(res,socket,head)=>{
        if (signal.aborted || !(socket instanceof Socket) || res.statusCode!==101 ||
            res.headers.upgrade!==reverseProtocol || !this.valid('accept/'+token,String(res.headers['x-stub'] || ''))) {
          socket.destroy()
        } else {
          this.track(socket)
          socket.pause()
          if (head.length) socket.unshift(head)
          this.responder.emit('connection',socket)
          socket.resume()
        }
        resolve()
      })
    })
  }

  private async pull(peer:Peer|InternetPeer,path:string,limit:number,output:()=>Writable): Promise<{version:string; device:string; size:number; challenge?:string}> {
    if ('rpc' in peer) {
      if (!this.internet || this.internet.peers.get(peer.device)!==peer) throw Error('Disconnected')
      return this.internet.pull(peer,path,limit,output)
    }
    const token=[this.config.device,this.listenPort,randomUUID()].join('/')
    const request=token+'/'+path
    const signal=this.stop.signal
    const res=await new Promise<IncomingMessage>((resolve,reject)=>{
      const req=get({host:peer.ip,port:peer.port,path,agent:peer.agent ?? false,signal,timeout:10000,
        headers:{'X-Stub':token+'/'+this.mac('pull/'+request).toString('base64url')}},resolve)
      limitConnect(req)
      req.on('timeout',()=>req.destroy(Error('Peer timed out')))
      req.on('error',reject)
    })
    const header=String(res.headers['x-stub'] || '')
    const parts=header.split('/')
    const [device,version,iv]=parts
    if (parts.length!==3 || res.statusCode!==200 || device===this.config.device || (peer.agent && peer.device!==device) || !uuid.test(device) || !uuid.test(version) || !/^[a-f0-9]{24}$/.test(iv)) {
      res.destroy()
      throw Error('Peer unavailable')
    }
    const stream=createDecipheriv('aes-256-gcm',this.mac('answer/'+request),Buffer.from(iv,'hex'),{authTagLength:16})
    stream.setAAD(Buffer.from(header))
    let size=0
    res.on('data',chunk=>{ size+=chunk.length; if (size>limit) res.destroy(Error('Exceeded transfer limit')) })
    res.once('end',()=>{
      const tag=String(res.trailers['x-stub-tag'] || '')
      if (/^[a-f0-9]{32}$/.test(tag)) stream.setAuthTag(Buffer.from(tag,'hex'))
    })
    await pipeline(res,stream,output(),{signal})
    return {device,version,size,challenge:String(res.headers['x-stub-reverse'] || '')}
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
    const devices=new Map<string,SyncDevice>()
    const online:(Peer|InternetPeer)[]=[]
    const candidates:(Peer|InternetPeer)[]=[...this.reverse.values()]
    for (const [name,p] of this.peers) {
      if (Date.now()-p.seen>60000 && p.ip!==this.config.address) { this.peers.delete(name); continue }
      candidates.push(p)
    }
    if (this.internet) candidates.push(...this.internet.peers.values())
    let remote=0, rejected=false
    for (const p of candidates) {
      if (p.device && devices.has(p.device)) continue
      const before=this.revision()
      const version=!force && p.device && this.active.has(p.device) && p.revision===before ? p.version : undefined
      const chunks:Buffer[]=[]
      let response
      try {
        response=await this.pull(p,'/history/'+(version || ''),maxSize,()=>new Writable({write(chunk,_encoding,done){chunks.push(chunk);done()}}))
      } catch { signal.throwIfAborted(); continue }
      signal.throwIfAborted()
      if ('rpc' in p && this.internet?.peers.get(p.device)!==p) continue
      const id=response.device
      if (devices.has(id)) continue
      let sender:Identity=identity(this.active.get(id))
      if (response.size) {
        try {
          const snapshot:Snapshot & {sender?:Identity}=JSON.parse(Buffer.concat(chunks).toString())
          sender=identity(snapshot.sender)
          const {changed}=merge(this.db,this.config.device,[snapshot])
          if (changed) this.notify()
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code) throw error
          rejected=true
          continue
        }
      }
      online.push(p)
      p.revision=!response.size && this.revision()!==before ? undefined : this.revision()
      p.version=response.version
      devices.set(id,{id,...sender,via:'rpc' in p ? 'internet' : 'lan'})
      if ('rpc' in p) remote++
      else {
        p.seen=Date.now()
        p.device=id
        if (!p.agent && response.challenge && uuid.test(response.challenge)) await this.offerReverse(p,id,response.challenge)
      }
    }
    signal.throwIfAborted()
    this.active=devices
    let missing=0, downloaded=false
    if (online.length) for (const [id,size] of this.publish().pictures) {
      signal.throwIfAborted()
      if (this.db.prepare('SELECT 1 FROM images WHERE id=?').get(id)) continue
      let found = false
      for (const p of online) {
        try {
          const chunks:Buffer[] = []
          await this.pull(p,'/'+id,size,()=>new Writable({write(chunk,_encoding,done){chunks.push(chunk);done()}}))
          signal.throwIfAborted()
          storePicture(this.db,id,size,Buffer.concat(chunks))
          downloaded=found=true
          break
        } catch { signal.throwIfAborted() }
      }
      if (!found) missing++
    }
    if (online.length) for (const [id,file] of this.publish().files) {
      const path=await attachmentPath(this.files,id,file.name,true)
      if (await info(path)) continue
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
    if (rejected) throw Error('Данные одного из устройств не прошли проверку. Остальные устройства обработаны.')
    return {devices:devices.size+1,missing,remote,lanFailed:this.failed,
      incomingOnly:!devices.size && !this.reverse.size && Array.from(this.challenges.values()).some(c=>c.expires>Date.now())}
  }

  close(): void {
    this.stop.abort()
    void this.internet?.close().catch(()=>{})
    this.internet=undefined
    this.server.close()
    this.server.closeAllConnections()
    for (const socket of this.tunnels) socket.destroy()
    this.reverse.clear()
    this.challenges.clear()
    this.active.clear()
    try { this.udp.close() } catch { /* No discovery socket. */ }
    this.published=undefined
  }
}
