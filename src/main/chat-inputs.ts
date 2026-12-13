import type { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { constants, lstatSync, rmdirSync, unlinkSync } from 'node:fs'
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { attachmentPath, safeName, validId } from './attachment-path.ts'
import type { ChatTurn } from '../shared/chat'
import { MAX_INPUT_BYTES, MAX_INPUTS, MAX_TURN_BYTES, type ChatFile, type ChatInput } from '../shared/chat-files'

export interface AgentInput { name:string; path:string; origin:'user'|'ticket' }

// Store snapshots, never renderer-provided paths. Only selected images from this
// project and previously submitted user files from this thread can be reused.
export class ChatInputs {
  private readonly pending = new Set<() => void>()

  constructor(private db: DatabaseSync, private root: string, private remove: (id:string)=>Promise<void>) {}

  close(): void {
    // Electron does not await asynchronous cleanup from will-quit.
    for (const clear of this.pending) clear()
  }

  async save(items: ChatInput[], thread: string, project: string) {
    if (!Array.isArray(items) || items.length > MAX_INPUTS) throw Error('STUB_INPUT_LIMIT')
    const created: string[] = []
    const discard = async () => { await Promise.all(created.map(id=>this.remove(id).catch(()=>{}))) }
    const files: ChatFile[] = []
    let total = 0
    const reserve = (bytes: number) => {
      if (!Number.isSafeInteger(bytes) || bytes <= 0) throw Error('STUB_INPUT_EMPTY')
      total += bytes
      if (bytes > MAX_INPUT_BYTES || total > MAX_TURN_BYTES) throw Error('STUB_INPUT_LIMIT')
    }
    try {
      for (const item of items) {
        if (item?.type === 'saved') {
          const row = this.db.prepare('SELECT data FROM chat_turns WHERE id=? AND conversation=?').get(item.turn,thread)
          const previous: ChatTurn | undefined = row && JSON.parse(String(row.data))
          const file = previous?.attachments?.find(f=>f.id === item.id && f.origin)
          if (!file?.id || !validId(file.id)) throw Error('STUB_INPUT_MISSING')
          reserve(file.bytes!)
          const info = await attachmentPath(this.root,file.id,file.name).then(path=>stat(path)).catch(()=>undefined)
          if (!info || info.size !== file.bytes) throw Error('STUB_INPUT_MISSING')
          // A reused upload belongs to the new prompt, even if it originally
          // arrived as part of a follow-up to a running agent.
          const {clarification,...original}=file
          files.push(original)
          continue
        }
        let name: string, data: Uint8Array
        if (item?.type === 'ticket') {
          const row = this.db.prepare("SELECT i.png FROM tickets t,json_each(t.data,'$.images') ref JOIN images i ON i.id=ref.value ->> '$.id' WHERE t.id=? AND t.deleted_at IS NULL AND t.data ->> '$.projectId'=? AND i.id=? AND length(i.png)<=?")
            .get(item.ticketId,project,item.id,MAX_INPUT_BYTES)
          if (!(row?.png instanceof Uint8Array)) throw Error('STUB_INPUT_MISSING')
          data = row.png
          name = 'ticket-'+(files.length+1)+'.png'
        } else if (item?.type === 'file' && item.data instanceof Uint8Array && safeName(item.name)) {
          name = item.name
          data = item.data
        } else throw Error('STUB_INPUT_INVALID')
        reserve(data.byteLength)
        const id = randomUUID()
        created.push(id)
        await writeFile(await attachmentPath(this.root,id,name,true),data,{flag:'wx',mode:0o600})
        const sha256 = createHash('sha256').update(data).digest('hex')
        files.push({id,source:'input/'+id,name,bytes:data.byteLength,sha256,origin:item.type === 'ticket' ? 'ticket' : 'user'})
      }
      return {files,discard}
    } catch (e) { await discard(); throw e }
  }

  // The agent sees a disposable copy with a generated, shell-safe relative
  // path. The original filename is only passed as JSON data, never a CLI word.
  async stage(files: ChatFile[], folder: string, signal: AbortSignal) {
    const dir = '.stub-input-'+randomUUID()
    const base = join(folder,dir)
    const inputs: AgentInput[] = []
    const paths: string[] = []
    signal.throwIfAborted()
    await mkdir(base,{mode:0o700}).catch(()=>{ throw Error('STUB_INPUT_WORKSPACE') })
    const identity = lstatSync(base)
    if (!identity.isDirectory() || identity.isSymbolicLink()) throw Error('STUB_INPUT_WORKSPACE')
    const clear = () => {
      this.pending.delete(clear)
      try {
        const current = lstatSync(base)
        if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== identity.dev || current.ino !== identity.ino) return
        // Only our own names, never recursively delete other files or follow a replaced directory.
        for (const path of paths) {
          try { unlinkSync(path) } catch { /* Missing or held by another process. */ }
        }
        rmdirSync(base)
      } catch { /* Missing, in use or not empty. */ }
    }
    this.pending.add(clear)
    try {
      const ignore = join(base,'.gitignore')
      await writeFile(ignore,'*\n',{flag:'wx',mode:0o600}).catch(()=>{ throw Error('STUB_INPUT_WORKSPACE') })
      paths.push(ignore)
      for (const file of files) {
        signal.throwIfAborted()
        const ext = /\.[a-z0-9]{1,12}$/i.exec(file.name)?.[0].toLowerCase() || ''
        const path = dir+'/'+(inputs.length+1)+ext
        const src = await attachmentPath(this.root,file.id!,file.name).catch(()=>{ throw Error('STUB_INPUT_MISSING') })
        const dest = join(folder,path)
        await copyFile(src,dest,constants.COPYFILE_EXCL).catch(e=>{
          throw Error(e.code === 'ENOENT' ? 'STUB_INPUT_MISSING' : 'STUB_INPUT_WORKSPACE')
        })
        paths.unshift(dest)
        inputs.push({name:file.name,path,origin:file.origin!})
      }
      signal.throwIfAborted()
      return {inputs,clear}
    } catch (e) { clear(); throw e }
  }
}
