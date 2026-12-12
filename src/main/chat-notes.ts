import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import type { ProjectNotes, NoteChange } from '../shared/chat'

// Do not copy entire user messages or model output to other profiles. Even
// with suggestions enabled, only reviewed notes can leave this project.
function safe(text:string) {
  return typeof text==='string' && text.trim().length>0 && text.length<=500 &&
    !/secret|password|passphrase|api[ _-]?key|ключ|токен|парол|token|cookie|authorization|bearer|private key|:\/\/|@|[a-z0-9_+-]{24,}|\d{9}|[\r\n\x00-\x1f]|[=]/i.test(text)
}

export class ChatNotes {
  constructor(private db:DatabaseSync) {
    db.exec('CREATE TABLE IF NOT EXISTS project_chat_notes(project TEXT PRIMARY KEY, data TEXT NOT NULL)')
  }
  access(project:string,change?:NoteChange):ProjectNotes {
    const row=this.db.prepare('SELECT data FROM project_chat_notes WHERE project=?').get(project)
    const notes:ProjectNotes=row?JSON.parse(String(row.data)):{auto:false,items:[]}
    if(!change) return notes
    if('auto' in change) notes.auto=change.auto===true
    else if('remove' in change) notes.items=notes.items.filter(n=>n.id!==change.remove)
    else {
      if(!safe(change.text)) throw Error('Invalid note')
      const id=change.id || randomUUID()
      if(change.id && !notes.items.some(n=>n.id===id)) throw Error('Missing note')
      notes.items=[{id,text:change.text.trim(),pinned:change.pinned===true},...notes.items.filter(n=>n.id!==id)]
    }
    this.save(project,notes)
    return notes
  }
  private save(project:string,notes:ProjectNotes) {
    if(notes.items.length>50) throw Error('Too many notes')
    notes.items.sort((a,b)=>Number(b.pinned)-Number(a.pinned))
    this.db.prepare('INSERT OR REPLACE INTO project_chat_notes VALUES(?,?)').run(project,JSON.stringify(notes))
  }
  collect(project:string,message:string) {
    const notes=this.access(project)
    if(!notes.auto) return
    for(const line of message.split(/\r?\n/)) {
      if(notes.items.length>=50) break
      const text=/^(?:запомни|решение|правило|предпочтение|архитектура|известная проблема|remember|decision|rule|architecture|known issue)[: ,]+(.+)$/i.exec(line.trim())?.[1]?.trim()
      if(text && safe(text) && !notes.items.some(n=>n.text===text))
        notes.items.push({id:randomUUID(),text,pinned:false,suggestion:true})
    }
    this.save(project,notes)
  }
  forPrompt(project:string) {
    return this.access(project).items.filter(n=>!n.suggestion && safe(n.text)).slice(0,20).map(n=>n.text)
  }
}
