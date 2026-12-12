import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { appendFile, lstat, mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { DatabaseSync } from 'node:sqlite'
import type { ChatFile } from '../shared/chat-files'
import { attachmentPath } from './attachment-path.ts'
import { readPicture, storePicture } from './sync-board.ts'
import { merge, validate, type Snapshot } from './sync-merge.ts'

const digest = (data: Buffer): string => createHash('sha256').update(data).digest('hex')
export function accountKey(secret = randomBytes(32)): string {
  return 'stub1.' + secret.toString('base64url') + '.' + digest(secret).slice(0,8)
}
export function parseAccount(code: string): {id: string; key: Buffer} {
  if (typeof code!=='string' || code.length!==58) throw Error('Проверьте ключ аккаунта STUB.')
  const key = Buffer.from(code.split('.')[1] || '', 'base64url')
  if (key.length!==32 || code!==accountKey(key)) throw Error('Проверьте ключ аккаунта STUB.')
  return {id:digest(key).slice(8,32),key}
}

export const maxSize = 256*1024*1024
const deviceFile = /^[a-f0-9-]{36}\.stub$/
export async function info(path: string) {
  try {
    const s = await lstat(path)
    if (!s.isFile() || s.nlink!==1) throw Error('Неверный тип файла STUB')
    return s
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code!=='ENOENT') throw e
    return undefined
  }
}

// Size-check the opened handle and read exactly that amount, even if a shared file grows.
async function readObject(path: string, size: number, signal: AbortSignal): Promise<Buffer> {
  const file = await open(path,'r')
  try {
    const s = await file.stat()
    if (!s.isFile() || s.nlink!==1 || s.size!==size || size<28 || size>maxSize+28) throw Error('Invalid sync file')
    const data = Buffer.alloc(size)
    for (let offset=0;offset<size;) {
      signal.throwIfAborted()
      const {bytesRead} = await file.read(data,offset,Math.min(1024*1024,size-offset),offset)
      if (!bytesRead) throw Error('Incomplete sync file')
      offset += bytesRead
    }
    return data
  } finally { await file.close() }
}

// Nonce | ciphertext | authentication tag. Bind every object to its name and format.
function cipher(key: Buffer, name: string) {
  const nonce = randomBytes(12)
  const stream = createCipheriv('aes-256-gcm',key,nonce)
  stream.setAAD(Buffer.from('STUB/1/'+name))
  return {nonce,stream}
}
function decipher(key: Buffer, name: string, nonce: Buffer, tag: Buffer) {
  const stream = createDecipheriv('aes-256-gcm',key,nonce,{authTagLength:16})
  stream.setAAD(Buffer.from('STUB/1/'+name))
  stream.setAuthTag(tag)
  return stream
}

export async function atomic(path: string, write: (tmp: string)=>Promise<void>, signal: AbortSignal) {
  const tmp = join(dirname(path),randomUUID()+'.partial')
  try {
    await write(tmp)
    signal.throwIfAborted()
    await rename(tmp,path)
  } finally { await rm(tmp,{force:true}).catch(()=>{}) }
}

async function exchangeFile(file: ChatFile, local: string, folder: string, key: Buffer, signal: AbortSignal): Promise<boolean> {
  const name = file.id+'.blob'
  const source = await attachmentPath(local,file.id!,file.name,true)
  const shared = join(folder,name)
  const [a,b] = await Promise.all([info(source),info(shared)])
  if ((a && a.size!==file.bytes) || (b && b.size!==file.bytes!+28)) throw Error('Размер вложения не совпадает')
  if (a && b) return false
  if (a) {
    await atomic(shared,async tmp=>{
      const {stream,nonce} = cipher(key,name)
      await writeFile(tmp,nonce,{flag:'wx',mode:0o600})
      await pipeline(createReadStream(source),stream,createWriteStream(tmp,{flags:'a'}),{signal})
      await appendFile(tmp,stream.getAuthTag())
    },signal)
    return false
  }
  if (!b) throw Error('Ожидание вложений')
  const handle = await open(shared,'r')
  const nonce = Buffer.alloc(12), tag = Buffer.alloc(16)
  try {
    await handle.read(nonce,0,12,0)
    await handle.read(tag,0,16,b.size-16)
  } finally { await handle.close() }
  await atomic(source,async tmp=>{
    const stream = decipher(key,name,nonce,tag)
    const input = b.size===28 ? [] : createReadStream(shared,{start:12,end:b.size-17})
    await pipeline(input,stream,createWriteStream(tmp,{flags:'wx',mode:0o600}),{signal})
  },signal)
  return true
}

export type Connection = { code: string; device: string; folder: string; address?: string; internet?:boolean }
export async function connect(folder: string, invite?: string): Promise<Connection> {
  const code = invite===undefined ? accountKey() : invite.trim()
  const {id} = parseAccount(code)
  if (!folder) return {code,device:randomUUID(),folder:''}
  const path = join(folder,'STUB-'+id)
  if (invite===undefined) await mkdir(path,{mode:0o700})
  else if (!(await lstat(path).catch(()=>null))?.isDirectory()) throw Error('Выберите ту же общую папку, что и на первом устройстве.')
  return {code,device:randomUUID(),folder}
}

export class FolderSync {
  private signature = ''
  private lastHash = ''
  private lastFile = ''
  private readonly stop = new AbortController()
  private db: DatabaseSync
  private files: string
  private config: Connection
  private notify: ()=>void
  constructor(db: DatabaseSync, files: string, config: Connection, notify: ()=>void) {
    this.db=db
    this.files=files
    this.config=config
    this.notify=notify
  }

  close(): void { this.stop.abort() }

  async sync(force=false): Promise<{devices: number; missing: number}> {
    const {db,config} = this
    const {signal} = this.stop
    const {key,id} = parseAccount(config.code)
    const path = join(config.folder,'STUB-'+id)
    const own = config.device+'.stub'
    if (!(await lstat(path)).isDirectory() || !deviceFile.test(own)) throw Error('Неверная папка синхронизации.')
    const names = (await readdir(path)).filter(n=>deviceFile.test(n)).sort()
    if (names.length>64) throw Error('Слишком много устройств в общей папке.')
    const files = await Promise.all(names.map(async name=>{
      const s = await info(join(path,name))
      if (!s || s.size>maxSize+28 || s.size<28) throw Error('Файл истории недоступен или повреждён.')
      return {name,size:s.size,stamp:[s.size,s.mtimeMs,s.ctimeMs].join('/')}
    }))
    signal.throwIfAborted()
    const revision = () => db.prepare('SELECT n FROM sync_revision').get()!.n
    const signature = JSON.stringify([files,revision()])
    const devices = new Set([...names,own]).size
    if (!force && signature===this.signature) return {devices,missing:0}
    const peers: Snapshot[] = []
    const current = files.find(f=>f.name===own)
    let budget = 2*maxSize
    for (const {name,stamp,size} of files) {
      // Read our own snapshot on cold start as well (restored local database).
      if (!force && name===own && this.lastFile===stamp) continue
      budget -= size-28
      if (budget<0) throw Error('Слишком большой объём истории для одной синхронизации.')
      const data = await readObject(join(path,name),size,signal)
      const stream = decipher(key,name,data.subarray(0,12),data.subarray(-16))
      const plain = Buffer.concat([stream.update(data.subarray(12,-16)),stream.final()])
      const peer: Snapshot = JSON.parse(plain.toString())
      validate(peer)
      peers.push(peer)
      if (name===own) this.lastHash = digest(plain)
    }
    signal.throwIfAborted()
    const {snapshot,changed} = merge(db,config.device,peers)
    const rev = revision()
    if (changed) this.notify()
    const plain = Buffer.from(JSON.stringify(snapshot))
    if (plain.length>maxSize) throw Error('История превышает 256 МБ без вложений.')
    const hash = digest(plain)
    if (!current || hash!==this.lastHash) {
      const {stream,nonce} = cipher(key,own)
      const data = Buffer.concat([nonce,stream.update(plain),stream.final(),stream.getAuthTag()])
      await atomic(join(path,own),tmp=>writeFile(tmp,data,{flag:'wx',mode:0o600}),signal)
      this.lastHash = hash
      this.lastFile = ''
    } else this.lastFile = current.stamp
    let missing = 0, downloaded = false
    for (const [id,size] of Object.entries(snapshot.board?.pictures || {})) {
      signal.throwIfAborted()
      const name = id+'.picture'
      const shared = join(path,name)
      try {
        const file = await info(shared)
        signal.throwIfAborted()
        if (file && file.size !== size+28) throw Error('Размер изображения не совпадает')
        if (db.prepare('SELECT 1 FROM images WHERE id=?').get(id)) {
          if (file) continue
          const bytes = readPicture(db,id,0,size)
          if (!bytes) throw Error('Изображение недоступно')
          const {stream,nonce} = cipher(key,name)
          const data = Buffer.concat([nonce,stream.update(bytes),stream.final(),stream.getAuthTag()])
          await atomic(shared,tmp=>writeFile(tmp,data,{flag:'wx',mode:0o600}),signal)
        } else if (file) {
          const data = await readObject(shared,size+28,signal)
          signal.throwIfAborted()
          const stream = decipher(key,name,data.subarray(0,12),data.subarray(-16))
          storePicture(db,id,size,Buffer.concat([stream.update(data.subarray(12,-16)),stream.final()]))
          downloaded = true
        } else missing++
      } catch { missing++ }
    }
    const seen = new Set<string>()
    for (const t of snapshot.threads) for (const {turn} of t.entries) for (const file of turn.attachments || []) {
      if (!file.id || seen.has(file.id)) continue
      seen.add(file.id)
      signal.throwIfAborted()
      try {
        if (await exchangeFile(file,this.files,path,key,signal)) downloaded = true
      } catch { missing++ }
    }
    signal.throwIfAborted()
    if (downloaded) this.notify()
    this.signature = missing ? '' : JSON.stringify([files,rev])
    return {devices,missing}
  }
}
