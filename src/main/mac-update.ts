import { createHash, createPublicKey, verify } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createReadStream, createWriteStream, writeFileSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { tmpdir } from 'node:os'

const run = promisify(execFile)
const product = 'com.qpsycho.stub'
const invalid = 'Не удалось подтвердить подлинность обновления STUB.'
type Fetcher = (url:string,init:{signal:AbortSignal})=>Promise<Response>
export type Download = {dir:string; path:string; version:string; arch:string; sha256:string}

async function* receive(fetch:Fetcher, url:string, limit:number, progress?:(value:number)=>void) {
  const response = await fetch(url,{signal:AbortSignal.timeout(15*60_000)})
  if (!response.ok || !response.body) throw Error('HTTP '+response.status)
  const reader = response.body.getReader()
  let total = 0, last = 0
  try {
    for (;;) {
      const {done,value} = await reader.read()
      if (done) break
      total += value.length
      if (total > limit) throw Error(invalid)
      const percent = Math.floor(total*99/limit)
      if (percent > last) progress?.(last=percent)
      yield value
    }
    if (!total || (progress && total !== limit)) throw Error('Загрузка обновления прервалась.')
  } finally { await reader.cancel().catch(()=>{}) }
}

// The original manifest name stays stable for older macOS clients.
export async function signedAsset(base:string, version:string, arch:string, key:string,
  fetch:Fetcher):Promise<{size:number;sha256:string}> {
  if (!key) throw Error('В этой сборке нет ключа проверки обновлений.')
  if (!/^\d+\.\d+\.\d+$/.test(version) || !['x64','arm64','win32-x64'].includes(arch)) throw Error(invalid)
  const url = base+'/download/v'+version+'/'
  const chunks = []
  for await (const part of receive(fetch,url+'STUB-mac-update.json',16384)) chunks.push(part)
  const {payload,signature} = JSON.parse(Buffer.concat(chunks).toString())
  const pub = createPublicKey({key:Buffer.from(key,'base64'),type:'spki',format:'der'})
  if (typeof payload !== 'string' || typeof signature !== 'string' ||
      !verify(null,Buffer.from(payload),pub,Buffer.from(signature,'base64'))) throw Error(invalid)
  const info = JSON.parse(payload)
  const file = info.files?.[arch]
  if (info.product !== product || info.version !== version || !Number.isSafeInteger(file?.size) ||
      file.size <= 0 || file.size > 1024**3 || !/^[a-f0-9]{64}$/.test(file.sha256)) throw Error(invalid)
  return {size:file.size,sha256:file.sha256}
}

export async function downloadMac(base:string, version:string, arch:string, key:string,
  fetch:Fetcher, progress:(value:number)=>void):Promise<Download> {
  if (!['x64','arm64'].includes(arch)) throw Error(invalid)
  const file = await signedAsset(base,version,arch,key,fetch)
  const url = base+'/download/v'+version+'/'
  const dir = await mkdtemp(join(tmpdir(),'stub-update-'))
  const path = join(dir,'update.dmg')
  try {
    await pipeline(receive(fetch,url+'STUB-'+arch+'.dmg',file.size,progress),createWriteStream(path,{mode:0o600,flags:'wx'}))
    const result = {dir,path,version,arch,sha256:file.sha256}
    await verifyImage(result)
    progress(100)
    return result
  } catch (e) {
    await rm(dir,{recursive:true,force:true})
    throw e
  }
}

export async function verifyImage(download:{path:string;sha256:string;size?:number}) {
  const stat = await lstat(download.path)
  if (!stat.isFile() || stat.nlink!==1 || (download.size!==undefined && stat.size!==download.size)) throw Error(invalid)
  const hash = createHash('sha256')
  for await (const part of createReadStream(download.path)) hash.update(part)
  if (hash.digest('hex') !== download.sha256) throw Error(invalid)
}

export async function stageMac(download:Download,live:string):Promise<string> {
  const parent = dirname(live)
  if (!live.endsWith('.app') || live.startsWith('/Volumes/') || live.includes('/AppTranslocation/') ||
      !(await lstat(live)).isDirectory()) throw Error('Перенесите STUB в «Программы» и откройте его оттуда.')
  await verifyImage(download)
  const stage = await mkdtemp(join(parent,'.stub-update-')).catch(()=>{
    throw Error('Нет доступа для обновления. Перенесите STUB в папку «Программы» своего пользователя и откройте его оттуда.')
  })
  const next = join(stage,'STUB.app')
  const mount = join(download.dir,'image')
  try {
    await mkdir(mount,{recursive:true})
    await run('/usr/bin/hdiutil',['attach','-nobrowse','-readonly','-mountpoint',mount,download.path])
    try {
      const source = join(mount,'STUB.app')
      if (!(await lstat(source)).isDirectory()) throw Error(invalid)
      await run('/usr/bin/ditto',[source,next])
    } finally { await run('/usr/bin/hdiutil',['detach',mount]) }
    const plist = join(next,'Contents/Info.plist')
    const field = async (name:string) => (await run('/usr/bin/plutil',['-extract',name,'raw',plist])).stdout.trim()
    if (await field('CFBundleIdentifier') !== product || await field('CFBundleShortVersionString') !== download.version ||
        await field('CFBundleExecutable') !== 'STUB') throw Error(invalid)
    await run('/usr/bin/lipo',[join(next,'Contents/MacOS/STUB'),'-verify_arch',download.arch==='x64'?'x86_64':'arm64'])
    await run('/usr/bin/codesign',['--verify','--deep','--strict',next])
    const team = async (app:string) => (await run('/usr/bin/codesign',['-dv',app])).stderr.match(/^TeamIdentifier=([A-Z0-9]{10})$/m)?.[1]
    const currentTeam = await team(live)
    const nextTeam = await team(next)
    if (currentTeam && currentTeam !== nextTeam) throw Error(invalid)
    if (nextTeam) await run('/usr/sbin/spctl',['--assess','--type','execute',next])
    return stage
  } catch (e) {
    await rm(stage,{recursive:true,force:true})
    throw e
  }
}

export async function installMac(download:Download,userData:string):Promise<void> {
  const live = resolve(process.execPath,'../../..')
  const stage = await stageMac(download,live)
  try {
    await new Promise<void>((ok,fail)=>{
      const child = spawn(join(process.resourcesPath,'stub-install'),[String(process.pid),live,stage,userData],{
        detached:true,stdio:['ignore','pipe','ignore'],cwd:'/'
      })
      const failed = () => fail(Error('Не удалось запустить установщик STUB.'))
      const timer = setTimeout(()=>{ child.kill(); failed() },15000)
      child.once('error',()=>{ clearTimeout(timer); failed() })
      child.once('exit',()=>{ clearTimeout(timer); failed() })
      child.stdout.once('data',()=>{
        clearTimeout(timer)
        child.stdout.destroy()
        child.unref()
        ok()
      })
    })
  } catch (e) {
    await rm(stage,{recursive:true,force:true})
    throw e
  }
}

export function confirmMacLaunch(userData:string):void {
  if (process.platform !== 'darwin' || process.env.STUB_UPDATED !== '1') return
  delete process.env.STUB_UPDATED
  try { writeFileSync(join(userData,'updated-'+process.pid),'ok',{flag:'wx',mode:0o600}) }
  catch (e) { console.warn('Could not confirm startup',e) }
}
