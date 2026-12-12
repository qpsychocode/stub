import { app, clipboard, ClipboardItem, BrowserWindow, dialog, protocol, shell } from 'electron'
import { attachmentDirectory, attachmentPath } from './attachment-path.ts'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { copyFile, rm, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ChatAccount } from '../shared/chat'
import { mediaType, type ChatFile } from '../shared/chat-files'
import { attachmentTargets } from '../shared/markdown'
import { posixQuote, sshTarget } from './chat-runner'

import { localReplyFile, sensitive } from './reply-file.ts'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { core } from './native-core'

const budget = 512 * 1024 * 1024
const root = (): string => join(app.getPath('userData'),'chat-attachments')
export async function removeChatFile(id: string): Promise<void> {
  const path = await attachmentDirectory(root(),id).catch(()=>undefined)
  if (path) await rm(path,{recursive:true,force:true})
}

async function remoteCopy(account: ChatAccount, source: string, dest: string, remaining: number, signal: AbortSignal, docker: () => string | null) {
  const script = 'set -eu; cd "$1"; root=$(pwd -P); case "$2" in /*) src=$2;; *) src=$root/$2;; esac; file=$(realpath "$src"); case "$file" in "${root%/}"/*) ;; *) exit 1;; esac; test -f "$file"; test "$(wc -c < "$file")" -le "$3"; exec cat "$file"'
  const words = ['sh','-c',script,'stub',account.remoteFolder,source,String(remaining)]
  const ssh = account.host ? sshTarget(account.host,account.sshPort) : undefined
  const command = ssh?.file || docker()
  if (!command) throw Error('Missing connection')
  const args = ssh ? [...ssh.args,words.map(posixQuote).join(' ')] : ['exec',account.container!,...words]
  const child = spawn(command,args,{stdio:['ignore','pipe','ignore'],windowsHide:true,signal})
  const done = new Promise<void>((ok,fail) => {
    child.once('error',fail)
    child.once('close',code => code === 0 ? ok() : fail(Error('Transfer failed')))
  })
  let bytes = 0
  const bound = new Transform({ transform(chunk,_,next) {
    bytes += chunk.length
    if (bytes > remaining) next(Error('Attachment too large'))
    else next(null,chunk)
  } })
  try {
    await Promise.all([done,pipeline(child.stdout,bound,createWriteStream(dest,{flags:'wx',mode:0o600}),{signal})])
  } finally { child.kill() }
}

export async function captureChatFiles(reply: string, account: ChatAccount, folder: string, signal: AbortSignal, docker: () => string | null, inputs:ChatFile[] = []): Promise<ChatFile[]> {
  const sources = attachmentTargets(reply,24-inputs.length)
  const files: ChatFile[] = []
  let remaining = budget - inputs.reduce((sum,file)=>sum+(file.bytes || 0),0)
  const deadline = AbortSignal.any([signal,AbortSignal.timeout(120000)])
  for (const source of sources) {
    signal.throwIfAborted()
    let path = source
    try { path = decodeURIComponent(source) } catch { /* Literal percent sign in a filename. */ }
    const name = basename(path.replace(/\\/g,'/')).replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/[. ]+$/,'').slice(-200)
    const item: ChatFile = {source,name:name || 'file'}
    files.push(item)
    const id = randomUUID()
    try {
      deadline.throwIfAborted()
      if (/^(?:[/\\]{2}|[a-z]:(?![\\/]))/i.test(path) || /[\x00-\x1f]/.test(path) || /:/.test(path.replace(/^[a-z]:[\\/]/i,'')) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) continue
      if (sensitive.test(path)) continue
      const dest = await attachmentPath(root(),id,name,true)
      if (account.host || account.container) await remoteCopy(account,path,dest,remaining,deadline,docker)
      else {
        const local = await localReplyFile(folder,source)
        if ((await stat(local)).size > remaining) throw Error('Attachment too large')
        await copyFile(local,dest)
      }
      const bytes = (await stat(dest)).size
      if (bytes > remaining) throw Error('Attachment too large')
      remaining -= bytes
      Object.assign(item,{id,bytes})
    } catch { await removeChatFile(id) }
  }
  return files
}

// The folder comes from local project settings, never from an attachment.
export type ReplyFile = {file:ChatFile; folder?:string}
export async function previewPath({file,folder}:ReplyFile, preferOriginal=false):Promise<string> {
  if(folder && (preferOriginal || !file.id)) {
    try { return await localReplyFile(folder,file.source,file.name) }
    catch { /* Moved projects and deleted originals can still use the snapshot. */ }
  }
  if(!file.id) throw Error('Файл недоступен в этом проекте')
  const path=await attachmentPath(root(),file.id,file.name)
  await stat(path)
  return path
}

async function copyToClipboard(win:BrowserWindow,path:string) {
  if(process.platform==='win32') {
    for(let i=0;i<5;i++) {
      if(core().copyFileDrop(win.getNativeWindowHandle(),path)) return
      await delay(35)
    }
    throw Error('Буфер обмена занят')
  }
  const url=pathToFileURL(path).href
  const format=process.platform==='darwin'?'public.file-url':'text/uri-list'
  const value=process.platform==='darwin'?url:url+'\r\n'
  await clipboard.write([new ClipboardItem({['electron application/osclipboard;format="'+format+'"']:new Blob([value])})])
}

export function registerChatMedia(): void {
  protocol.handle('stub-media',async request => {
    try {
      const url = new URL(request.url)
      const name = decodeURIComponent(url.pathname.slice(1))
      const path = await attachmentPath(root(),url.hostname,name)
      const type = mediaType(name)
      if (!type || !['HEAD','GET'].includes(request.method)) return new Response(null,{status:403})
      const {size} = await stat(path)
      const headers = new Headers({'Content-Type':type,'Accept-Ranges':'bytes','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"sandbox; default-src 'none'; style-src 'unsafe-inline'"})
      const range = request.headers.get('range')
      let start = 0, end = size - 1
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range)
        if (!match || !(match[1] || match[2])) return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}})
        start = match[1] ? Number(match[1]) : Math.max(0,size-Number(match[2]))
        end = match[1] && match[2] ? Math.min(Number(match[2]),end) : end
        if (start > end || start >= size) return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}})
        headers.set('Content-Range','bytes '+start+'-'+end+'/'+size)
      }
      headers.set('Content-Length',String(end-start+1))
      const body = request.method === 'HEAD' || !size ? null : Readable.toWeb(createReadStream(path,{start,end,signal:request.signal}))
      return new Response(body as ConstructorParameters<typeof Response>[0],{status:range ? 206 : 200,headers})
    } catch { return new Response(null,{status:404}) }
  })
}

export async function fileAction(win: BrowserWindow, resource: ReplyFile | undefined, action: string) {
  if (!resource) throw Error('Вложение недоступно')
  const {file:item}=resource
  const path = await previewPath(resource,action==='reveal' || action==='copyPath')
  if(action==='copyPath') return clipboard.writeText(path)
  if(action==='copyFile') return copyToClipboard(win,path)
  if (action === 'save') {
    const {filePath,canceled} = await dialog.showSaveDialog(win,{defaultPath:item.name})
    if (!canceled && filePath && resolve(filePath) !== path) await copyFile(path,filePath)
  } else if (action === 'reveal') shell.showItemInFolder(path)
  else if (action === 'open') {
    // Unknown formats (including executables and shortcuts) open selected in their folder.
    if (item.name.toLowerCase().endsWith('.svg') || !mediaType(item.name) && !/\.(?:pdf|txt|md|json|csv|log|docx|xlsx|pptx)$/i.test(item.name)) { shell.showItemInFolder(path); return }
    const error = await shell.openPath(path)
    if (error) throw Error(error)
  } else throw Error('Unknown file action')
}

