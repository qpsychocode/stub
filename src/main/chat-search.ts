import type { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import type { ChatSearchHit } from '../shared/chat'
import { searchExcerpt, searchQuery } from '../shared/search'

// Return short excerpts only. Page by rowid to avoid accumulating history,
// holding a read transaction open, or blocking the next keystroke on a long chat.
export class ChatSearch {
  private generation = 0

  constructor(private db: DatabaseSync) {}

  async find(project: string, query: string): Promise<ChatSearchHit[]> {
    const current = ++this.generation
    const hits: ChatSearchHit[] = []
    if (typeof project !== 'string' || typeof query !== 'string') return hits
    const needle = searchQuery(query)
    const threads = this.db.prepare('SELECT id,title FROM chat_threads WHERE projectId=? ORDER BY updated DESC')
    const titles = new Map<string,string>()
    for (const row of threads.iterate(project)) {
      const title = String(row.title), threadId = String(row.id)
      titles.set(threadId,title)
      if (hits.length < 10 && title.toLowerCase().includes(needle)) hits.push({threadId,title})
    }
    if (!titles.size || !needle) return hits
    const messages = this.db.prepare(`SELECT rowid AS pos, conversation, id,
      data ->> '$.message' AS message, data ->> '$.reply' AS reply,
      (SELECT group_concat(value,char(10)) FROM json_each(chat_turns.data,'$.clarifications')) AS clarifications
      FROM chat_turns WHERE rowid < ? AND state<>'queued' AND conversation IN (SELECT id FROM chat_threads WHERE projectId=?)
      ORDER BY rowid DESC LIMIT 48`)
    let before = Number.MAX_SAFE_INTEGER
    while (current === this.generation) {
      let count = 0, bytes = 0
      for (const row of messages.iterate(before,project)) {
        const threadId = String(row.conversation)
        before = Number(row.pos)
        count++
        const request = String(row.message || ''), reply = String(row.reply || ''), clarifications=String(row.clarifications || '')
        const snippet = searchExcerpt(request,needle) ?? searchExcerpt(clarifications,needle) ?? searchExcerpt(reply,needle)
        if (snippet && titles.has(threadId)) {
          hits.push({threadId,turnId:String(row.id),title:titles.get(threadId)!,snippet})
          if (hits.length >= 40) return hits
        }
        bytes += request.length + reply.length + clarifications.length
        if (bytes >= 512*1024) break
      }
      if (!count) return hits
      await setImmediate()
    }
    return []
  }
}
