import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { realpath, stat } from 'node:fs/promises'
import { safeName } from './attachment-path.ts'

// Files mentioned by an agent are captured automatically, including for device sync.
// Keep credential files and administrative directories out of these implicit copies.
export const sensitive = /(?:^|[\\/])(?:\.(?:ssh|aws|gnupg|git|codex|claude|kube|azure|stub-input-[a-f0-9-]{36})(?:[\\/]|$)|\.env(?:\..*)?$|(?:\.npmrc|\.netrc|\.pypirc|\.git-credentials|auth\.json|credentials(?:\.json)?|id_(?:rsa|dsa|ecdsa|ed25519)|[^\\/]+\.(?:pem|key|pfx|p12|kdbx))$)/i

// No implicit access to files outside the project, even through links.
export async function localReplyFile(folder:string, source:string, expectedName?:string):Promise<string> {
  const fail=()=>Error('Файл недоступен в этом проекте')
  if (!folder || !source || source.length>4096) throw fail()
  let path=source
  if (/^file:/i.test(path)) {
    if (!/^file:\/\/\/(?![\\/])/i.test(path)) throw fail()
    const url=new URL(path)
    if(url.hostname || url.search) throw fail()
    path=url.pathname.replace(/^\/([a-z]:\/)/i,'$1')
  }
  path=path.replace(/(?:#L\d+(?:C\d+)?(?:-L?\d+)?|:\d+(?::\d+)?)$/i,'')
  try { path=decodeURIComponent(path) } catch { /* literal percent */ }
  if (/^(?:[/\\]{2}|[a-z]:(?![\\/]))/i.test(path) || /[\x00-\x1f]/.test(path) ||
      /:/.test(path.replace(/^[a-z]:[\\/]/i,'')) || sensitive.test(path) || !safeName(basename(path))) throw fail()
  const base=await realpath(folder)
  const inside=(file:string)=>{
    const rel=relative(base,file)
    if(!rel || rel==='..' || rel.startsWith('..'+sep) || isAbsolute(rel) || sensitive.test(rel)) throw fail()
  }
  // The project may be opened via /var or a Windows short name. Map only
  // descendants of that spelling, then check both sides of any inner symlink.
  const rel=relative(resolve(folder),resolve(folder,path))
  const candidate=rel && rel!=='..' && !rel.startsWith('..'+sep) && !isAbsolute(rel)
    ?resolve(base,rel):resolve(base,path)
  inside(candidate)
  const actual=await realpath(candidate)
  inside(actual)
  if (basename(actual)!==basename(candidate) || (expectedName && basename(actual)!==expectedName)) throw fail()
  const info=await stat(actual)
  if (!info.isFile() || info.nlink!==1) throw fail()
  return actual
}
