import {DatabaseSync} from 'node:sqlite'
import {homedir} from 'node:os'
import {isAbsolute,join} from 'node:path'
import {opendir,lstat} from 'node:fs/promises'
import type {ChatAccount} from '../shared/chat.ts'
import type {ImportedChat,ImportSource} from '../shared/chat-import.ts'
import {importQuery} from './chat-import-web.ts'
import {parseChats} from './chat-import-parse.ts'
import {importFile} from './chat-import-file.ts'

export {importFile}
export {readWebChat,importWebAddress} from './chat-import-web.ts'

type Local='claude'|'codex'|'opencode'|'gemini'
const env=process.env
function roots(provider:Local,accounts:ChatAccount[]):string[] {
  const home=homedir()
  const defaults={
    codex:[env.CODEX_HOME,join(home,'.codex')],
    claude:[env.CLAUDE_CONFIG_DIR,join(home,'.claude')],
    gemini:[join(home,'.gemini')],
    opencode:[env.XDG_DATA_HOME,join(home,'.local','share')]
  }
  const profiles=accounts.filter(a=>a.provider===provider && !a.host && !a.container).map(a=>a.profile)
  const paths=[...profiles,...defaults[provider]].filter((s):s is string=>!!s && isAbsolute(s) && !/^[\\/]{2}/.test(s))
  return [...new Set(paths)]
}

async function directory(path:string) {
  return lstat(path).then(s=>s.isDirectory(),()=>false)
}

// Walk only provider-specific directories. No symlinks, no search through
// workspace files or other users' histories. Open only matching file names.
async function* findSessions(folder:string,provider:Local,id:string,budget:{left:number},depth=0):AsyncGenerator<string> {
  const entries=await opendir(folder).catch(()=>undefined)
  if (!entries) return
  const key=id.toLowerCase()
  for await (const entry of entries) {
    if (--budget.left<0) throw Error('IMPORT_LIMIT')
    const name=entry.name.toLowerCase()
    const path=join(folder,entry.name)
    if (entry.isDirectory()) {
      if ((provider==='claude' || provider==='gemini') && depth===0 ||
          provider==='gemini' && depth===1 && name==='chats' ||
          provider==='codex' && depth<3 && (depth===0 ? /^\d{4}$/ : /^\d{2}$/).test(name))
        yield* findSessions(path,provider,id,budget,depth+1)
    } else if (entry.isFile()) {
      if (provider==='claude' && name===key+'.jsonl' ||
          provider==='codex' && name.startsWith('rollout-') && name.endsWith('-'+key+'.jsonl') ||
          provider==='gemini' && depth===2 && name.startsWith('session-') && /\.jsonl?$/.test(name) &&
            (name.includes('-'+key.slice(0,8)+'.') || name.includes('-'+key+'.'))) yield path
    }
  }
}

async function openCode(root:string,id:string):Promise<ImportedChat[]> {
  const file=join(root,'opencode.db')
  const s=await lstat(file).catch(()=>null)
  if (!s?.isFile() || !s.size) return []
  let db:DatabaseSync|undefined
  try {
    db=new DatabaseSync(file,{readOnly:true,enableDoubleQuotedStringLiterals:false,timeout:500})
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
    const info=db.prepare('SELECT id,title FROM session WHERE id=?').get(id)
    if (!info) return []
    const messages:Row[]=[]
    const stmt=db.prepare("SELECT m.id,m.time_created AS created,json_extract(m.data,'$.role') AS role,"+
      "json_extract(m.data,'$.modelID') AS model,json_extract(p.data,'$.text') AS text "+
      "FROM message m JOIN part p ON p.message_id=m.id AND p.session_id=m.session_id "+
      "WHERE m.session_id=? AND json_extract(p.data,'$.type')='text' "+
      "AND NOT COALESCE(json_extract(p.data,'$.synthetic'),0) AND NOT COALESCE(json_extract(p.data,'$.ignored'),0) "+
      'ORDER BY m.time_created,m.id,p.time_created,p.id')
    let length=0
    for (const row of stmt.iterate(id)) {
      if (typeof row.text!=='string') continue
      length+=row.text.length
      if (length>4000000 || messages.length>=20000) throw Error('IMPORT_LIMIT')
      const last=messages.at(-1)
      if (last && row.id===last.id) last.content.push(row.text)
      else messages.push({id:row.id,role:row.role,model:row.model,created:row.created,content:[row.text]})
    }
    return parseChats({id,title:info.title,messages},'opencode',id)
  } catch(e) {
    if (e instanceof Error && e.message==='IMPORT_LIMIT') throw e
    // Older layouts and locked databases can still be imported via JSON.
    return []
  } finally {db?.close()}
}
type Row={id:unknown; role:unknown; model:unknown; created:unknown; content:string[]}

export async function importLocal(query:string,source:ImportSource='auto',accounts:ChatAccount[]=[]):Promise<ImportedChat[]> {
  const target=importQuery(query,source)
  if (target.url || !target.id) return []
  const budget={left:60000},results:ImportedChat[]=[]
  for (const provider of ['codex','claude','gemini','opencode'] as const) {
    if (target.source!=='auto' && target.source!==provider) continue
    if (provider==='opencode' ? !/^ses_[\w-]+$/.test(target.id) : target.id.length<8) continue
    for (const root of roots(provider,accounts)) {
      const paths=provider==='codex' ? ['sessions','archived_sessions'] :
        [provider==='claude'?'projects':provider==='gemini'?'tmp':'opencode']
      for (const name of paths) {
        const path=join(root,name)
        if (!await directory(path)) continue
        if (provider==='opencode') results.push(...await openCode(path,target.id))
        else for await (const file of findSessions(path,provider,target.id,budget)) {
          results.push(...await importFile(file,target.id,provider))
          if (results.length>32) throw Error('IMPORT_LIMIT')
        }
      }
    }
  }
  return results
}
