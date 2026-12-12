import { lstat, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

export const validId = (id: unknown): id is string =>
  typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)

export const safeName = (name: unknown): name is string =>
  typeof name === 'string' && name.length > 0 && name.length <= 255 &&
  !/[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|[. ]$|^(con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³]) *(?:\.|$)/i.test(name)

// All callers use a private, flat UUID directory, including incoming and outgoing sync.
export async function attachmentDirectory(root: string, id: string, create = false): Promise<string> {
  if (!validId(id)) throw Error('Invalid attachment')
  const dir = join(root,id)
  for (const folder of [root,dir]) {
    if (create) await mkdir(folder,{recursive:true,mode:0o700})
    const s = await lstat(folder)
    if (!s.isDirectory() || s.isSymbolicLink()) throw Error('Unsafe attachment directory')
  }
  return dir
}

export async function attachmentPath(root: string, id: string, name: string, create = false): Promise<string> {
  if (!safeName(name)) throw Error('Invalid attachment name')
  const dir = await attachmentDirectory(root,id,create)
  const path = join(dir,name)
  const file = await lstat(path).catch(e=>{
    if (e.code !== 'ENOENT') throw e
    return undefined
  })
  if (file && (!file.isFile() || file.nlink !== 1)) throw Error('Unsafe attachment file')
  return path
}
