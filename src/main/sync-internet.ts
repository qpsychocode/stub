import { createHmac, timingSafeEqual } from 'node:crypto'
import { open } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { attachmentPath } from './attachment-path.ts'
import { pipeline } from 'node:stream/promises'
import type { Writable } from 'node:stream'
import { info } from './sync-folder.ts'
import type { Published } from './sync-peer.ts'
import type { InternetState } from '../shared/chat'

// Keep native UDX optional at runtime. Local sync must still work if loading it fails.
const load = createRequire(typeof __filename === 'string' ? __filename : import.meta.url)
type NodeAddress = {host:string; port:number}
interface Dht {
  online:boolean
  toArray(): NodeAddress[]
}
interface Noise {
  handshakeHash: Buffer
  publicKey: Buffer
  remotePublicKey: Buffer
  once(event:'error'|'close', cb:()=>void): void
  destroy(): void
}
interface Discovery {
  flushed(): Promise<boolean>
  refresh(): Promise<boolean>
}
interface Swarm {
  dht:Dht
  on(event:'connection', cb:(socket:Noise)=>void): void
  join(topic:Buffer): Discovery
  destroy(): Promise<void>
}
interface Rpc {
  once(event:'open'|'close', cb:(data:Buffer)=>void): void
  respond(name:string, cb:(data:Buffer)=>Promise<Buffer>): void
  request(name:string, data:Buffer, options:{timeout:number}): Promise<Buffer>
}
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const chunkSize = 256 * 1024
const windowSize = 4
const headerSize = 40
const timeout = 20000
const empty = Buffer.alloc(0)

export type InternetPeer = {
  device:string
  version?:string
  revision?:number
  rpc:Rpc
}

export class InternetSync {
  private swarm: Swarm
  private discovery: Discovery
  private sockets = new Set<Noise>()
  private stop = new AbortController()
  private ready = false
  private nextSearch = 0
  private started = Date.now()
  readonly peers = new Map<string,InternetPeer>()

  constructor(key:Buffer, device:string, files:string, publish:()=>Published, wake:()=>void, bootstrap?:NodeAddress[]) {
    const DHT = load('hyperdht')
    const Hyperswarm = load('hyperswarm')
    const RPC = load('protomux-rpc')
    // No persistent DHT storage, no account ID on the wire, fresh Noise keys per run.
    const dht = new DHT({ephemeral:true,bootstrap,host:bootstrap ? '127.0.0.1' : '0.0.0.0'})
    this.swarm = new Hyperswarm({dht,maxPeers:16,maxServerConnections:16})
    const topic = createHmac('sha256',key).update('STUB/internet/v1/discovery').digest()
    const signal = this.stop.signal
    this.swarm.on('connection', socket=>{
      socket.once('error',()=>socket.destroy())
      if (signal.aborted || this.sockets.size>=16 || !socket.handshakeHash) return socket.destroy()
      this.sockets.add(socket)
      const timer = setTimeout(()=>socket.destroy(),10000)
      let peer: InternetPeer | undefined
      socket.once('close',()=>{
        clearTimeout(timer)
        this.sockets.delete(socket)
        if (peer && this.peers.get(peer.device)===peer) {
          this.peers.delete(peer.device)
          if (!signal.aborted) wake()
        }
      })

      // A lookup result is untrusted. Bind the proof to both the Noise session and
      // its direction so a peer cannot replay a proof or reflect ours back to us.
      const proof = (sender:Buffer)=>createHmac('sha256',key).update('STUB/internet/v1/auth')
        .update(socket.handshakeHash).update(sender).digest()
      const rpc:Rpc = new RPC(socket,{protocol:'stub-chat/1',handshake:proof(socket.publicKey)})
      rpc.once('close',()=>socket.destroy())
      rpc.once('open',tag=>{
        if (signal.aborted || tag?.length!==32 || !timingSafeEqual(proof(socket.remotePublicKey),tag)) return socket.destroy()
        // Only authenticated devices can read the device ID and the exported snapshot.
        rpc.respond('device',async()=>Buffer.from(device))
        let requests = 0
        rpc.respond('read',async data=>{
          if (signal.aborted || !data || data.length>128 || requests>=windowSize) return empty
          requests++
          try { return await readChunk(data,publish(),files) }
          catch { return empty } // Never send filesystem errors or local paths to the peer.
          finally { requests-- }
        })
        void rpc.request('device',empty,{timeout:10000}).then(id=>{
          const remote = id.toString()
          if (signal.aborted || !this.sockets.has(socket) || !uuid.test(remote) || remote===device || this.peers.has(remote)) return socket.destroy()
          clearTimeout(timer)
          peer = {device:remote,rpc}
          this.peers.set(remote,peer)
          wake()
        }).catch(()=>socket.destroy())
      })
    })
    this.discovery = this.swarm.join(topic)
    this.nextSearch = Date.now()+30000
    void this.discovery.flushed().then(ok=>{ this.ready=ok }).catch(()=>{})
  }

  get state(): InternetState {
    if (this.peers.size) return 'connected'
    if (this.ready && this.swarm.dht.online && this.swarm.dht.toArray().length) return 'searching'
    return Date.now()-this.started>30000 ? 'unavailable' : 'connecting'
  }

  search(force:boolean): void {
    if (!force && Date.now()<this.nextSearch) return
    this.nextSearch = Date.now()+(this.peers.size ? 180000 : 60000)
    void this.discovery.refresh().then(ok=>{ this.ready=ok }).catch(()=>{ this.ready=false })
  }

  async pull(peer:InternetPeer,path:string,limit:number,output:()=>Writable) {
    const signal=this.stop.signal
    const history=path.startsWith('/history/')
    const id=history ? '' : path.slice(1)
    const request = async (version:string,offset:number)=>{
      signal.throwIfAborted()
      const block=await peer.rpc.request('read',Buffer.from([id,version,offset].join('/')),{timeout})
      signal.throwIfAborted()
      if (!block || block.length<headerSize || block.length>headerSize+chunkSize) throw Error('Transfer interrupted')
      return block
    }
    const known=history ? path.slice('/history/'.length) : ''
    const first=await request(known,0)
    const version=first.toString('utf8',0,36)
    const size=first.readUInt32BE(36)
    if (!uuid.test(version) || size>limit || (history ? !size && version!==known : size!==limit || version!==id)) {
      throw Error('Invalid transfer')
    }
    // Keep at most 1 MiB in flight per download and preserve order on slow links.
    async function* chunks() {
      let offset=0
      while (offset<size) {
        const batch:Promise<Buffer>[]=[]
        for (let pos=offset;pos<size && batch.length<windowSize;pos+=chunkSize) {
          batch.push(pos===0 ? Promise.resolve(first) : request(version,pos))
        }
        for (const part of await Promise.all(batch)) {
          if (!first.subarray(0,headerSize).equals(part.subarray(0,headerSize)) ||
              part.length!==headerSize+Math.min(chunkSize,size-offset)) throw Error('Changed during transfer')
          yield part.subarray(headerSize)
          offset+=chunkSize
        }
      }
    }
    await pipeline(chunks(),output(),{signal})
    return {device:peer.device,version,size}
  }

  async close(): Promise<void> {
    this.stop.abort()
    this.peers.clear()
    for (const socket of this.sockets) socket.destroy()
    await this.swarm.destroy()
  }
}

// Fixed response header: snapshot version (or immutable attachment UUID), byte count.
// File requests can only address IDs in the current export. No path is accepted.
async function readChunk(data:Buffer, snapshot:Published, files:string): Promise<Buffer> {
  if (data.length>84) return empty
  const parts = data.toString().split('/')
  const [id,version,position] = parts
  if (parts.length!==3 || (id && !uuid.test(id)) || (version && !uuid.test(version)) || !/^\d{1,10}$/.test(position)) return empty
  const offset = Number(position)
  if (!Number.isSafeInteger(offset) || offset<0 || offset%chunkSize!==0) return empty
  const header = Buffer.alloc(headerSize)
  header.write(id || snapshot.version)
  if (!id) {
    if (offset===0 && version===snapshot.version) return header
    if (offset>=snapshot.body.length || (offset>0 && version!==snapshot.version)) return empty
    header.writeUInt32BE(snapshot.body.length,36)
    return Buffer.concat([header,snapshot.body.subarray(offset,offset+chunkSize)])
  }
  const file=snapshot.files.get(id)
  const size = snapshot.pictures.get(id)
  if (size && !file && offset < size) {
    const bytes = snapshot.picture(id,offset,Math.min(chunkSize,size-offset))
    if (!bytes) return empty
    header.writeUInt32BE(size,36)
    return Buffer.concat([header,bytes])
  }
  if (!uuid.test(id) || !file || file.bytes===undefined || offset>file.bytes) return empty
  const path=await attachmentPath(files,id,file.name)
  if ((await info(path))?.size!==file.bytes) return empty
  header.writeUInt32BE(file.bytes,36)
  const buffer=Buffer.alloc(Math.min(chunkSize,file.bytes-offset))
  const handle=await open(path,'r')
  try {
    const {bytesRead}=await handle.read(buffer,0,buffer.length,offset)
    return bytesRead===buffer.length ? Buffer.concat([header,buffer]) : empty
  } finally { await handle.close() }
}
