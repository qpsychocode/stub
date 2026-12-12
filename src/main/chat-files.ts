import { app, BrowserWindow, dialog, protocol, shell } from 'electron'
import { attachmentDirectory, attachmentPath } from './attachment-path.ts'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { copyFile, realpath, rm, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ChatAccount } from '../shared/chat'
import { mediaType, replyParts, webAddress, type ChatFile } from '../shared/chat-files'
import { posixQuote, sshTarget } from './chat-runner'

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

// Files mentioned by an agent are captured automatically, including for device sync.
// Keep credential files and administrative directories out of these implicit copies.
const sensitive = /(?:^|[\\/])(?:\.(?:ssh|aws|gnupg|git|codex|claude|kube|azure)(?:[\\/]|$)|\.env(?:\..*)?$|(?:\.npmrc|\.netrc|\.pypirc|\.git-credentials|auth\.json|credentials(?:\.json)?|id_(?:rsa|dsa|ecdsa|ed25519)|[^\\/]+\.(?:pem|key|pfx|p12|kdbx))$)/i

export async function captureChatFiles(reply: string, account: ChatAccount, folder: string, signal: AbortSignal, docker: () => string | null): Promise<ChatFile[]> {
  const sources = new Set<string>()
  for (const part of replyParts(reply)) {
    if (typeof part !== 'string' && !webAddress(part.target)) sources.add(part.target)
    if (sources.size >= 24) break
  }
  const files: ChatFile[] = []
  let remaining = budget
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
        const base = await realpath(folder)
        const local = await realpath(resolve(base,path))
        const rel = relative(base,local)
        if (!rel || sensitive.test(rel) || rel === '..' || rel.startsWith('..'+sep) || isAbsolute(rel)) throw Error('Outside workspace')
        const info = await stat(local)
        if (!info.isFile() || info.nlink!==1 || info.size > remaining) throw Error('Unsupported file')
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

export async function fileAction(win: BrowserWindow, item: ChatFile | undefined, action: string) {
  if (!item?.id) throw Error('Вложение недоступно')
  const path = await attachmentPath(root(),item.id,item.name)
  await stat(path)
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

