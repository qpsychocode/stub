import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { accountEndpoint, defaultAccounts, type ChatAccount, type ChatRequest, type ChatTurn } from '../shared/chat'
import { validateAccount, validModel } from './chat-runner'

export interface TicketContext { text: string; folder: string }
type Run = (account: ChatAccount, model: string, context: TicketContext, prompt: string, signal: AbortSignal, update: (reply: string) => void) => Promise<void>

/** Single owner of turn ordering and execution. Client transports only need ChatApi. */
export class ChatService {
  private active = new Map<string, { turn: ChatTurn; controller: AbortController }>()
  private closed = false

  constructor(private db: DatabaseSync, readonly context: (id: string) => TicketContext, private run: Run, private notify: (turn: ChatTurn) => void) {
    db.exec('CREATE TABLE IF NOT EXISTS chat_accounts(id TEXT PRIMARY KEY, config TEXT NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS chat_turns(id TEXT PRIMARY KEY, ticket TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL);' +
      'CREATE INDEX IF NOT EXISTS chat_ticket ON chat_turns(ticket);' +
      "CREATE UNIQUE INDEX IF NOT EXISTS chat_active ON chat_turns(ticket) WHERE state='running';")
    if (!db.prepare("SELECT 1 FROM meta WHERE key='chatSeeded'").get()) {
      db.exec('BEGIN IMMEDIATE')
      try {
        defaultAccounts().forEach(a => this.saveAccount(a))
        db.exec("INSERT INTO meta(key,value) VALUES ('chatSeeded','1'); COMMIT")
      } catch (e) { db.exec('ROLLBACK'); throw e }
    }
    // Existing installations may have deliberately removed one of the original providers.
    if (!db.prepare("SELECT 1 FROM meta WHERE key='chatSeededDroid'").get()) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const droid = defaultAccounts().find(a => a.provider === 'droid')!
        db.prepare('INSERT OR IGNORE INTO chat_accounts VALUES (?,?)').run(droid.id, JSON.stringify(droid))
        db.exec("INSERT INTO meta(key,value) VALUES ('chatSeededDroid','1'); COMMIT")
      } catch (e) { db.exec('ROLLBACK'); throw e }
    }
    for (const row of db.prepare("SELECT data FROM chat_turns WHERE state='running'").all()) {
      const t: ChatTurn = JSON.parse(String(row.data))
      this.persist({ ...t, status: 'interrupted', error: 'STUB session ended' })
    }
  }

  accounts(): ChatAccount[] {
    return this.db.prepare('SELECT config FROM chat_accounts ORDER BY rowid').all().map(row => JSON.parse(String(row.config)))
  }

  account(id: string): ChatAccount {
    const account = this.accounts().find(a => a.id === id)
    if (!account) throw new Error('Choose an existing connection')
    return account
  }

  saveAccount(a: ChatAccount): void {
    validateAccount(a)
    this.db.prepare('INSERT INTO chat_accounts VALUES (?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config').run(a.id, JSON.stringify(a))
  }

  removeAccount(id: string): void {
    this.db.prepare('DELETE FROM chat_accounts WHERE id=?').run(id)
  }

  importAccounts(candidates: ChatAccount[]): string[] {
    if (!Array.isArray(candidates) || candidates.length === 0 || candidates.length > 512) throw new Error('Choose discovered profiles')
    candidates.forEach(validateAccount)
    const accounts = this.accounts()
    const ids: string[] = []
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const candidate of candidates) {
        const pathKey = (s: string): string => !candidate.host && process.platform === 'win32' ? s.replaceAll('/', '\\').toLowerCase() : s
        const previous = accounts.find(a => a.provider === candidate.provider && a.host === candidate.host &&
          a.sshPort === candidate.sshPort && !a.container && !candidate.container && a.remoteFolder === candidate.remoteFolder &&
          pathKey(a.profile) === pathKey(candidate.profile) && (!a.executable || pathKey(a.executable) === pathKey(candidate.executable)))
        if (previous) {
          if (previous.host && !previous.executable) this.saveAccount({ ...previous, executable: candidate.executable })
          ids.push(previous.id)
        } else {
          const account = { ...candidate, id: randomUUID() }
          this.saveAccount(account)
          accounts.push(account)
          ids.push(account.id)
        }
      }
      this.db.exec('COMMIT')
      return ids
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }

  history(id: string): ChatTurn[] {
    return this.db.prepare('SELECT data FROM chat_turns WHERE ticket=? ORDER BY rowid').all(id).map(row => JSON.parse(String(row.data)))
  }

  start(r: ChatRequest): void {
    if (this.closed || !r || !/^[\w-]{1,80}$/.test(r.id) || typeof r.message !== 'string' || !r.message.trim() || r.message.length > 200000 || typeof r.model !== 'string' || !validModel(r.model)) throw new Error('Invalid chat request')
    const existing = this.db.prepare('SELECT data FROM chat_turns WHERE id=?').get(r.id)
    if (existing) {
      const previous: ChatTurn = JSON.parse(String(existing.data))
      if (previous.ticketId === r.ticketId && previous.accountId === r.accountId && previous.model === r.model && previous.message === r.message.trim()) return
      throw new Error('Request ID already in use')
    }
    if (this.active.has(r.ticketId)) throw new Error('This ticket already has an active turn')
    const account = this.account(r.accountId)
    const context = this.context(r.ticketId)
    const previous = this.history(r.ticketId)
    const turn: ChatTurn = {
      id: r.id, ticketId: r.ticketId, created: Date.now(), accountId: account.id, accountName: account.name,
      provider: account.provider, host: accountEndpoint(account), model: r.model, ticketContext: context.text, message: r.message.trim(), reply: '', status: 'running', error: ''
    }
    const prompt = 'Continue this STUB ticket. Answer the current user message. The JSON history is an ordered transcript, including incomplete turns when present.\n' +
      JSON.stringify({ history: previous.map(t => ({ ticket: t.ticketContext, user: t.message, agent: t.accountName, model: t.model, status: t.status, assistant: t.reply })), ticket: context.text, user: turn.message })
    this.db.prepare('INSERT INTO chat_turns(id,ticket,state,data) VALUES (?,?,?,?)').run(turn.id, turn.ticketId, turn.status, JSON.stringify(turn))
    const controller = new AbortController()
    this.active.set(turn.ticketId, { turn, controller })
    this.notify(turn)
    void this.execute(turn, account, context, prompt, controller)
  }

  private persist(turn: ChatTurn): void {
    this.db.prepare('UPDATE chat_turns SET state=?, data=? WHERE id=?').run(turn.status, JSON.stringify(turn), turn.id)
  }

  private async execute(turn: ChatTurn, account: ChatAccount, context: TicketContext, prompt: string, controller: AbortController): Promise<void> {
    let timer: NodeJS.Timeout | undefined
    try {
      await this.run(account, turn.model, context, prompt, controller.signal, reply => {
        if (this.closed || turn.reply === reply) return
        turn.reply = reply
        timer ??= setTimeout(() => {
          timer = undefined
          if (!this.closed) { this.persist(turn); this.notify(turn) }
        }, 180)
      })
      turn.status = 'done'
    } catch (e) {
      turn.status = controller.signal.aborted ? 'interrupted' : 'error'
      turn.error = String(e instanceof Error ? e.message : e).slice(-2000)
    } finally {
      clearTimeout(timer)
      this.active.delete(turn.ticketId)
      if (!this.closed) { this.persist(turn); this.notify(turn) }
    }
  }

  stop(ticketId: string, turnId: string): void {
    const active = this.active.get(ticketId)
    if (active?.turn.id === turnId) active.controller.abort()
  }

  close(): void {
    this.closed = true
    for (const { turn, controller } of this.active.values()) {
      controller.abort()
      turn.status = 'interrupted'
      this.persist(turn)
    }
  }
}
