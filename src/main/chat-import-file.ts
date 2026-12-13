import type {FileHandle} from 'node:fs/promises'
import {open} from 'node:fs/promises'
import {crc32,inflateRaw} from 'node:zlib'
import {promisify} from 'node:util'
import {setImmediate as yieldLoop} from 'node:timers/promises'
import type {ImportSource,ImportedChat} from '../shared/chat-import.ts'
import {parseChats} from './chat-import-parse.ts'
import {importQuery} from './chat-import-web.ts'

const limit=64*1024*1024
const inflate=promisify(inflateRaw)

async function bytes(file:FileHandle,offset:number,length:number) {
  const b=Buffer.alloc(length)
  let pos=0
  while (pos<length) {
    const {bytesRead}=await file.read(b,pos,length-pos,offset+pos)
    if (!bytesRead) throw Error('IMPORT_FILE')
    pos+=bytesRead
  }
  return b
}

// Read only JSON members of a known export, never extract or follow member
// paths. Bound both compressed reads and the total size after inflation.
async function* archive(file:FileHandle,size:number) {
  if (size>2**31) throw Error('IMPORT_LIMIT')
  const tail=await bytes(file,Math.max(0,size-65557),Math.min(size,65557))
  let end=tail.length-22
  while (end>=0 && !(tail.readUInt32LE(end)===0x06054b50 && end+22+tail.readUInt16LE(end+20)===tail.length)) end--
  if (end<0 || tail.readUInt32LE(end+4)!==0) throw Error('IMPORT_FILE')
  const total=tail.readUInt16LE(end+10), length=tail.readUInt32LE(end+12), start=tail.readUInt32LE(end+16)
  if (total===65535 || length>16*1024*1024) throw Error('IMPORT_LIMIT')
  if (start+length>size-tail.length+end) throw Error('IMPORT_FILE')
  const dir=await bytes(file,start,length)
  let offset=0, remaining=limit, compressed=limit, count=0
  for (let i=0;i<total;i++) {
    if (offset+46>length || dir.readUInt32LE(offset)!==0x02014b50) throw Error('IMPORT_FILE')
    const nameSize=dir.readUInt16LE(offset+28), next=offset+46+nameSize+dir.readUInt16LE(offset+30)+dir.readUInt16LE(offset+32)
    if (next>length) throw Error('IMPORT_FILE')
    const name=dir.toString('utf8',offset+46,offset+46+nameSize)
    const p=offset
    offset=next
    if (!/(?:^|\/)(?:conversations?(?:[-_]\d+)?|chats?|MyActivity|session-[\w.T:-]+|rollout-[\w.T:-]+|[0-9a-f-]{36})\.jsonl?$/i.test(name)) continue
    if (name.includes('\\') || name.split('/').some(v=>!v || v==='..' || v==='.')) continue
    const flags=dir.readUInt16LE(p+8),method=dir.readUInt16LE(p+10),digest=dir.readUInt32LE(p+16)
    const packed=dir.readUInt32LE(p+20),raw=dir.readUInt32LE(p+24),header=dir.readUInt32LE(p+42)
    if (++count>1024 || (remaining-=raw)<0 || (compressed-=packed)<0) throw Error('IMPORT_LIMIT')
    if (flags&1 || (method!==0 && method!==8) || header+30>start) throw Error('IMPORT_FILE')
    const local=await bytes(file,header,30)
    const dataStart=header+30+local.readUInt16LE(26)+local.readUInt16LE(28)
    if (dataStart+packed>start || local.readUInt32LE(0)!==0x04034b50 || local.readUInt16LE(8)!==method ||
        local.readUInt16LE(26)!==nameSize || (await bytes(file,header+30,nameSize)).toString('utf8')!==name)
      throw Error('IMPORT_FILE')
    const input=await bytes(file,dataStart,packed)
    const data=method===0 ? input : await inflate(input,{maxOutputLength:Math.max(raw,1)})
    if (data.length!==raw || crc32(data)!==digest) throw Error('IMPORT_FILE')
    yield data
  }
}

function parseBytes(data:Buffer):unknown {
  const text=new TextDecoder('utf-8',{fatal:true}).decode(data).trim()
  if (!text) return []
  try {return JSON.parse(text)} catch {
    const lines:unknown[]=[]
    for (const [line] of text.matchAll(/[^\r\n]+/g)) {
      if (!line.trim()) continue
      if (lines.length>=200000) throw Error('IMPORT_LIMIT')
      lines.push(JSON.parse(line))
    }
    return lines
  }
}

// The IPC caller supplies a path from the native picker, never from chat text.
export async function importFile(path:string,query='',source:ImportSource='auto'):Promise<ImportedChat[]> {
  const target=importQuery(query,source)
  try {
    const file=await open(path,'r')
    try {
      const info=await file.stat()
      if (!info.isFile() || !info.size) throw Error('IMPORT_FILE')
      const zip=info.size>=4 && (await bytes(file,0,4)).readUInt32LE(0)===0x04034b50
      if (!zip && info.size>limit) throw Error('IMPORT_LIMIT')
      const chats:ImportedChat[]=[]
      for await (const data of zip ? archive(file,info.size) : [await bytes(file,0,info.size)]) {
        const list=parseChats(parseBytes(data),target.source,target.id)
        if (chats.length+list.length>10000) throw Error('IMPORT_LIMIT')
        chats.push(...list)
        await yieldLoop()
      }
      return chats
    } finally {await file.close()}
  } catch (e) {
    if (e instanceof Error && e.message==='IMPORT_LIMIT') throw e
    throw Error('IMPORT_FILE')
  }
}
