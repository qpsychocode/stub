import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {ChatProvider,ChatThread,ChatTurn} from '../shared/chat.ts'
import type {ImportedChat} from '../shared/chat-import.ts'

const providers:Record<ImportedChat['source'],ChatProvider> = {
  claude:'claude',codex:'codex',opencode:'opencode',gemini:'custom',chatgpt:'custom',other:'custom'
}

export function storeImport(db:DatabaseSync,create:()=>ChatThread,item:ImportedChat):ChatThread {
  if (!item.turns.length) throw Error('IMPORT_FILE')
  db.exec('BEGIN IMMEDIATE')
  try {
    const thread = create()
    thread.title = item.title.trim().slice(0,120)
    db.prepare('UPDATE chat_threads SET title=? WHERE id=?').run(thread.title,thread.id)
    const add = db.prepare('INSERT INTO chat_turns(id,conversation,state,data) VALUES (?,?,?,?)')
    const names = {chatgpt:'ChatGPT',claude:'Claude',codex:'Codex',gemini:'Gemini',opencode:'OpenCode',other:'Import'}
    for (const pair of item.turns) {
      // Only accept plain transcript fields. Never replay a command, attachment or native session.
      const turn:ChatTurn = {
        id:randomUUID(),threadId:thread.id,ticketId:'',created:pair.created,
        accountId:'import',accountName:names[item.source],provider:providers[item.source],host:'',
        model:pair.model,ticketContext:'',message:pair.message,reply:pair.reply,status:'done',error:''
      }
      add.run(turn.id,thread.id,turn.status,JSON.stringify(turn))
    }
    db.exec('COMMIT')
    return thread
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
