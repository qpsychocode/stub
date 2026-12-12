import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Review,ReviewAction } from '../shared/chat'

function git(cwd:string,args:string[],input='',allowed=[0]):Promise<string>{
  return new Promise((ok,fail)=>{
    const child=execFile('git',['--literal-pathspecs','-c','core.quotePath=false',...args],{
      cwd,windowsHide:true,timeout:30000,maxBuffer:2*1024*1024,encoding:'utf8',env:{...process.env,GIT_TERMINAL_PROMPT:'0'}
    },(err,out)=>err && !allowed.includes(Number(err.code))?fail(Error('Git operation failed')):ok(out))
    child.stdin?.on('error',()=>{})
    child.stdin?.end(input)
  })
}
const safe=(path:string)=>!!path && !/(^|\/)(?:\.{1,2}|\.git|\.stub-input-[^/]+|\.env[^/]*|[^/]*(?:secret|credential|private.key|\.p12|\.pem|\.key|\.pfx))($|\/)|^[/-]|[:\\\x00-\x1f\uFFFD]/i.test(path)
const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
const split=(s:string)=>s.split('\0').filter(Boolean)
async function dirty(cwd:string,base:string){
  const tracked=await git(cwd,['diff','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z',base,'--'])
  return new Set([...split(tracked),...split(await git(cwd,['ls-files','--others','--exclude-standard','-z']))])
}
async function diff(cwd:string,base:string,path:string){
  if(!safe(path)) throw Error('Invalid path')
  let parent=dirname(join(cwd,path))
  while(parent!==cwd){
    const info=await lstat(parent).catch((e:NodeJS.ErrnoException)=>{if(e.code!=='ENOENT') throw e})
    if(info){
      if(!info.isDirectory() || await realpath(parent)!==parent) throw Error('Invalid path')
      break
    }
    if(parent===dirname(parent)) throw Error('Invalid path')
    parent=dirname(parent)
  }
  const info=await lstat(join(cwd,path)).catch((e:NodeJS.ErrnoException)=>{if(e.code!=='ENOENT') throw e})
  if(info && (!info.isFile() || info.nlink>1 || info.size>1024*1024)) throw Error('Unsupported file')
  const options=['diff','--no-ext-diff','--no-textconv','--no-color','--no-renames','--src-prefix=a/','--dst-prefix=b/']
  const tracked=await git(cwd,['ls-tree','-z',base,'--',path])
  const patch=tracked?await git(cwd,[...options,base,'--',path]):
    info?await git(cwd,[...options,'--no-index','--','/dev/null',path],'',[0,1]):''
  if(patch.length>256000 || /Binary files|GIT binary patch|^.*mode (120000|160000)|\uFFFD/m.test(patch)) throw Error('Unsupported patch')
  return patch
}

type Entry={path:string;hash:string;state:Review['files'][number]['state']}
type RecordData={root:string;cwd:string;base:string;partial:boolean;entries:Entry[]}
export class Reviews {
  private busy=false
  constructor(private db:DatabaseSync,private storage:string,private open:(path:string)=>Promise<void>){
    db.exec('CREATE TABLE IF NOT EXISTS chat_reviews(id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  }
  async begin(folder:string,isolate:boolean){
    const root=await realpath(folder)
    if(await realpath((await git(root,['rev-parse','--show-toplevel'])).trim())!==root) throw Error('Choose a Git repository root')
    const base=(await git(root,['rev-parse','--verify','HEAD'])).trim()
    if(isolate) await mkdir(this.storage,{recursive:true})
    const cwd=isolate?join(await realpath(this.storage),randomUUID()):root
    if(isolate){
      await git(root,['worktree','add','--detach',cwd,base])
    }
    const before=isolate?new Set<string>():await dirty(root,base)
    return {cwd,finish:async(id:string)=>{
      const entries:Entry[]=[]
      let partial=false, size=0
      for(const path of await dirty(cwd,base)){
        if(before.has(path) || !safe(path)){partial=true;continue}
        if(entries.length>=60 || size>1000000){partial=true;break}
        try{
          const patch=await diff(cwd,base,path)
          if(!patch) continue
          entries.push({path,hash:digest(patch),state:'pending'})
          size+=patch.length
        } catch {partial=true}
      }
      if(!entries.length && !isolate && !partial) return false
      this.db.prepare('INSERT OR REPLACE INTO chat_reviews VALUES(?,?)').run(id,JSON.stringify({root,cwd,base,entries,partial}))
      return true
    }}
  }
  async read(id:string,folder:string,action?:ReviewAction):Promise<Review>{
    if(this.busy) throw Error('Busy')
    this.busy=true
    try {
      const row=this.db.prepare('SELECT data FROM chat_reviews WHERE id=?').get(id)
      if(!row) throw Error('No local review')
      const data:RecordData=JSON.parse(String(row.data))
      const {root,cwd,base,entries}=data
      if(await realpath(folder)!==root || await realpath(cwd)!==cwd) throw Error('Workspace changed')
      const result:Review={files:[],isolated:cwd!==root,partial:data.partial,folder:cwd}
      if(action && !entries.some(e=>e.path===action.path)) throw Error('Missing file')
      for(const entry of entries){
        const {path,hash}=entry
        const src=entry.state==='applied'?root:cwd
        let patch='',conflict=false
        if(entry.state==='pending'||entry.state==='applied') {
          try {
            patch=await diff(src,base,path)
            if(!patch || digest(patch)!==hash){patch='';conflict=true}
            if(src!==root && (await diff(root,base,path))) conflict=true
            if(await git(root,['diff','--cached','--name-only','-z','--',path])) conflict=true
            if((await git(root,['rev-parse','HEAD'])).trim()!==base && await git(root,['diff','--name-only',base,'HEAD','--',path])) conflict=true
          } catch {conflict=true}
        }
        if(action?.path===path){
          if(!patch) throw Error('File changed')
          if(action.action==='open') await this.open(join(src,path))
          else {
            if(conflict) throw Error('Conflict')
            if(action.action==='apply' && src!==root){
              await git(root,['apply','--check','-'],patch)
              await git(root,['apply','-'],patch)
              entry.state='applied'
            } else if(action.action==='revert' && src===root){
              await git(root,['apply','--check','--reverse','-'],patch)
              await git(root,['apply','--reverse','-'],patch)
              entry.state='reverted'
              patch=''
            } else if(action.action==='commit' && src===root && action.message?.trim()){
              // Commit only this reviewed file. Never include unrelated staged work.
              if(patch.includes('\nnew file mode ')) await git(root,['add','--intent-to-add','--',path])
              if(digest(await diff(root,base,path))!==hash) throw Error('File changed')
              await git(root,['commit','--only','-m',action.message.trim().slice(0,500),'--',path])
              entry.state='committed'
              patch=''
            } else throw Error('Invalid operation')
            this.db.prepare('UPDATE chat_reviews SET data=? WHERE id=?').run(JSON.stringify(data),id)
          }
        }
        result.files.push({path,patch,conflict,state:entry.state})
      }
      return result
    } finally { this.busy=false }
  }
}
