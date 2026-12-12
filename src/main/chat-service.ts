import type { DatabaseSync } from 'node:sqlite'
import { webAddress, type ChatFile } from '../shared/chat-files'
import { removeChatFile } from './chat-files'
import { randomUUID } from 'node:crypto'
import { WORKER_ERRORS, accountEndpoint, defaultAccounts, type ChatAccount, type ChatRequest, type ChatThread, type ChatTurn } from '../shared/chat'
import { contextRejected, prepareContext, tokens, type ChatMemory } from './chat-memory'
import { checkContextLimit, DEFAULT_CONTEXT_LIMIT } from '../shared/chat'
import { delegation, resolveWorker, selectedWorker, type ChooseWorker, type Worker } from './chat-workers'
import { validateAccount, validModel } from './chat-runner'

export interface TicketContext { summarize?:boolean; text: string; folder: string; session?: {id: string; project: string; parent?: string} }
type Run = (account: ChatAccount, model: string, context: TicketContext, prompt: string, signal: AbortSignal, update: (reply: string) => void, reasoning?: string) => Promise<void>

function transcriptEntry(t: ChatTurn) {
  if (t.kind === 'subsession-result') {
    return { type: t.kind, id: t.id, session: t.childId, task: t.message, status: t.status, result: t.reply, error: t.error }
  }
  if (t.kind === 'continuation') return { type:t.kind, reports:t.reportIds, agent:t.accountName, model:t.model, status:t.status, assistant:t.reply, error:t.error }
  return { ticket: t.ticketContext, user: t.message, agent: t.accountName, model: t.model, status: t.status, assistant: t.reply }
}

/** Single owner of turn ordering and execution. Client transports only need ChatApi. */
export class ChatService {
  private active = new Map<string, { turn: ChatTurn; controller: AbortController }>()
  private closed = false

  constructor(private db: DatabaseSync, readonly context: (id: string, projectId?: string) => TicketContext, private run: Run, private notify: (turn: ChatTurn) => void,
    private capture: (reply:string,account:ChatAccount,folder:string,signal:AbortSignal) => Promise<ChatFile[]>, private browse: (url:string) => void, private chooseWorker: ChooseWorker) {
    db.exec('CREATE TABLE IF NOT EXISTS chat_accounts(id TEXT PRIMARY KEY, config TEXT NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS chat_turns(id TEXT PRIMARY KEY, conversation TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS chat_threads(id TEXT PRIMARY KEY, projectId TEXT NOT NULL, ticketId TEXT NOT NULL, title TEXT NOT NULL, updated INTEGER NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS chat_memory(conversation TEXT PRIMARY KEY, through INTEGER NOT NULL, summary TEXT NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS chat_wakeups(parent TEXT NOT NULL, report TEXT PRIMARY KEY);' +
      'CREATE INDEX IF NOT EXISTS chat_wakeups_parent ON chat_wakeups(parent);' +
      'CREATE INDEX IF NOT EXISTS chat_project ON chat_threads(projectId,updated);')
    if (db.prepare("SELECT 1 FROM pragma_table_info('chat_turns') WHERE name='ticket'").get()) {
      db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE chat_turns RENAME COLUMN ticket TO conversation;
        INSERT INTO chat_threads(id,projectId,ticketId,title,updated)
        SELECT t.conversation, COALESCE(json_extract(k.data,'$.projectId'),(SELECT id FROM projects ORDER BY position LIMIT 1)),
               t.conversation, COALESCE(json_extract(k.data,'$.title'),substr(json_extract(t.data,'$.message'),1,100)), MAX(json_extract(t.data,'$.created'))
        FROM chat_turns t LEFT JOIN tickets k ON k.id=t.conversation GROUP BY t.conversation;
        COMMIT;`)
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('chat_threads') WHERE name='pinned'").get()) {
      db.exec('ALTER TABLE chat_threads ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0')
    }
    for (const [name,definition] of [['contextLimit','INTEGER NOT NULL DEFAULT '+DEFAULT_CONTEXT_LIMIT],['position','INTEGER'],['parentId',"TEXT NOT NULL DEFAULT ''"],['brief',"TEXT NOT NULL DEFAULT ''"],['forkContext',"TEXT NOT NULL DEFAULT ''"]]) {
      if (!db.prepare("SELECT 1 FROM pragma_table_info('chat_threads') WHERE name=?").get(name)) {
        db.exec('ALTER TABLE chat_threads ADD COLUMN ' + name + ' ' + definition)
      }
    }
    db.exec("CREATE INDEX IF NOT EXISTS chat_ticket ON chat_turns(conversation);" +
      "CREATE UNIQUE INDEX IF NOT EXISTS chat_active ON chat_turns(conversation) WHERE state='running';")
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
      this.finish({ ...t, status: 'interrupted', error: 'STUB session ended' }, false)
    }
    if (!db.prepare("SELECT 1 FROM meta WHERE key='chatSubsessionReports'").get()) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const rows = db.prepare("SELECT s.data,t.parentId FROM chat_turns s JOIN chat_threads t ON t.id=s.conversation WHERE t.parentId<>'' ORDER BY s.rowid")
        for (const row of rows.iterate()) {
          const turn: ChatTurn = JSON.parse(String(row.data))
          if (!turn.kind) this.report(turn, String(row.parentId), turn.created)
        }
        db.exec("INSERT INTO meta(key,value) VALUES ('chatSubsessionReports','1'); COMMIT")
      } catch (e) { db.exec('ROLLBACK'); throw e }
    }
    queueMicrotask(() => {
      if (this.closed) return
      for (const row of db.prepare('SELECT DISTINCT parent FROM chat_wakeups').all()) this.resumeParent(String(row.parent))
    })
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

  threads(project: string): ChatThread[] {
    return this.db.prepare(`SELECT id,projectId,ticketId,title,updated,pinned,parentId,brief,contextLimit,
      CASE WHEN parentId<>'' THEN (SELECT state FROM chat_turns WHERE conversation=chat_threads.id AND id NOT LIKE 'subsession:%' ORDER BY rowid DESC LIMIT 1) END AS workStatus
      FROM chat_threads WHERE projectId=? AND (forkContext<>'' OR parentId<>'' OR ticketId='' OR pinned=1 OR EXISTS (SELECT 1 FROM chat_turns WHERE conversation=chat_threads.id))
      ORDER BY pinned DESC, position ASC, updated DESC, rowid DESC`).all(project) as unknown as ChatThread[]
  }

  moveThread(id: string, to: string): void {
    const source = this.thread(id)
    const target = this.thread(to)
    if (!source || !target || source.projectId !== target.projectId || source.parentId !== target.parentId || id === to) return
    const old = this.threads(source.projectId).filter(t => t.parentId === source.parentId)
    const rows = old.filter(t => t.id !== id && t.pinned === target.pinned)
    const index = rows.findIndex(t => t.id === to)
    if (index < 0) return
    rows.splice(index + Number(source.pinned === target.pinned && old.findIndex(t => t.id === id) < old.findIndex(t => t.id === to)),0,source)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const set = this.db.prepare('UPDATE chat_threads SET position=?, pinned=? WHERE id=?')
      rows.forEach((row,i) => set.run(i,target.pinned || 0,row.id))
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }

  forkThread(parent: string, brief = '', selection?: Pick<ChatRequest,'accountId' | 'model' | 'reasoning'>): ChatThread {
    const from = this.thread(parent)
    if (!from || typeof brief !== 'string' || brief.length > 8000) throw Error('Invalid parent chat or task')
    const inherited = String(this.db.prepare('SELECT forkContext FROM chat_threads WHERE id=?').get(parent)?.forkContext || '')
    const memory = this.memory(parent)
    const owner = this.db.prepare("SELECT data ->> '$.accountId' AS account FROM chat_turns WHERE conversation=? AND json_extract(data,'$.kind') IS NULL ORDER BY rowid DESC LIMIT 1").get(parent)
    const context = selection && owner?.account !== selection.accountId ? '' : [memory.summary || inherited,...this.contextRows(parent,memory.through).map(row=>JSON.stringify(row.entry))].filter(Boolean).join('\n')
    const child = {id:randomUUID(), projectId:from.projectId, ticketId:from.ticketId,parentId:parent,brief:brief.trim(),title:brief.trim().slice(0,100),updated:Date.now()}
    this.db.prepare('INSERT INTO chat_threads(id,projectId,ticketId,parentId,brief,title,updated,forkContext,contextLimit) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(child.id,child.projectId,child.ticketId,parent,child.brief,child.title,child.updated,context,from.contextLimit || DEFAULT_CONTEXT_LIMIT)
    if (selection) {
      try {
        this.start({id:randomUUID(),threadId:child.id,ticketId:child.ticketId,message:child.brief,
          model:selection.model,accountId:selection.accountId,reasoning:selection.reasoning})
      } catch (e) { this.deleteThread(child.id); throw e }
    }
    return child
  }

  private memory(id:string):ChatMemory {
    return this.db.prepare('SELECT through,summary FROM chat_memory WHERE conversation=?').get(id) as unknown as ChatMemory || {through:0,summary:''}
  }

  private contextRows(id:string, through:number) {
    return this.db.prepare('SELECT rowid AS position,data FROM chat_turns WHERE conversation=? AND rowid>? ORDER BY rowid').all(id,through)
      .map(row=>({position:Number(row.position),entry:transcriptEntry(JSON.parse(String(row.data)))}))
  }

  setContextLimit(id:string, limit:number):void {
    checkContextLimit(limit)
    if (!this.db.prepare('UPDATE chat_threads SET contextLimit=? WHERE id=?').run(limit,id).changes) throw Error('Chat not found')
  }

  pinThread(id: string, pinned: boolean): void {
    this.db.prepare('UPDATE chat_threads SET pinned=?,position=NULL WHERE id=?').run(pinned ? 1 : 0, id)
  }

  deleteThread(id: string): void {
    if (this.active.has(id)) throw Error('Stop the active turn before deleting this chat')
    const files = this.db.prepare("SELECT DISTINCT f.value ->> '$.id' AS id FROM chat_turns t,json_each(t.data,'$.attachments') f WHERE conversation=?").all(id)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('DELETE FROM chat_memory WHERE conversation=?').run(id)
      this.db.prepare('DELETE FROM chat_turns WHERE conversation=?').run(id)
      this.db.prepare('DELETE FROM chat_wakeups WHERE parent=?').run(id)
      this.db.prepare("UPDATE chat_threads SET parentId='' WHERE parentId=?").run(id)
      this.db.prepare('DELETE FROM chat_threads WHERE id=?').run(id)
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
    for (const file of files) {
      if (typeof file.id === 'string' && !this.db.prepare("SELECT 1 FROM chat_turns t,json_each(t.data,'$.attachments') f WHERE f.value ->> '$.id'=? LIMIT 1").get(file.id)) void removeChatFile(file.id).catch(() => {})
    }
  }

  createThread(projectId: string, ticketId = '', id = randomUUID() as string): ChatThread {
    if (!this.db.prepare('SELECT id FROM projects WHERE id=?').get(projectId)) throw Error('Project not found')
    if (ticketId && !this.db.prepare("SELECT 1 FROM tickets WHERE id=? AND deleted_at IS NULL AND json_extract(data,'$.projectId')=?").get(ticketId,projectId)) throw Error('Ticket not found')
    const thread = { id, projectId, ticketId, title: '', updated: Date.now() }
    this.db.prepare('INSERT INTO chat_threads(id,projectId,ticketId,title,updated) VALUES (?,?,?,?,?)').run(id,projectId,ticketId,'',thread.updated)
    return thread
  }

  thread(id: string): ChatThread | undefined {
    return this.db.prepare('SELECT * FROM chat_threads WHERE id=?').get(id) as unknown as ChatThread | undefined
  }

  attachment(turn: string,id: string): ChatFile | undefined {
    const row = this.db.prepare('SELECT data FROM chat_turns WHERE id=?').get(turn)
    return row && (JSON.parse(String(row.data)) as ChatTurn).attachments?.find(file => file.id === id)
  }

  history(id: string): ChatTurn[] {
    return this.db.prepare('SELECT data FROM chat_turns WHERE conversation=? ORDER BY rowid').all(id).map(row => JSON.parse(String(row.data)))
  }

  start(r: ChatRequest): void {
    this.startTurn(r)
  }

  private startTurn(r: ChatRequest, reportIds?: string[]): void {
    if (this.closed || !r || !/^[\w-]{1,80}$/.test(r.id) || typeof r.message !== 'string' || !r.message.trim() || r.message.length > 200000 || typeof r.model !== 'string' || !validModel(r.model)) throw new Error('Invalid chat request')
    const threadId = r.threadId || r.ticketId
    if (!/^[\w-]{1,80}$/.test(threadId) || (r.reasoning && !/^[a-z0-9-]{1,20}$/.test(r.reasoning))) throw Error('Invalid chat selection')
    const existing = this.db.prepare('SELECT data FROM chat_turns WHERE id=?').get(r.id)
    if (existing) {
      const previous: ChatTurn = JSON.parse(String(existing.data))
      if ((previous.threadId || previous.ticketId) === threadId && previous.ticketId === r.ticketId && previous.accountId === r.accountId && previous.model === r.model && (previous.reasoning || '') === (r.reasoning || '') && previous.message === r.message.trim()) return
      throw new Error('Request ID already in use')
    }
    if (this.active.has(threadId)) throw new Error('This chat already has an active turn')
    const account = this.account(r.accountId)
    let thread = this.thread(threadId)
    if (!thread && !r.threadId) {
      const row = this.db.prepare("SELECT json_extract(data,'$.projectId') AS project FROM tickets WHERE id=? AND deleted_at IS NULL").get(r.ticketId)
      if (row) thread = this.createThread(String(row.project), r.ticketId, r.ticketId)
    }
    const isDraft = !thread && !!r.newThreadProject && !!r.threadId
    if (isDraft) thread = { id: threadId, projectId: r.newThreadProject!, ticketId: r.ticketId, title: '', updated: 0 }
    if (!thread || thread.ticketId !== r.ticketId || (r.newThreadProject && thread.projectId !== r.newThreadProject)) throw Error('Chat not found')
    const context = this.context(thread.ticketId, thread.projectId)
    const limit = r.contextLimit ?? thread.contextLimit ?? DEFAULT_CONTEXT_LIMIT
    checkContextLimit(limit)
    const memory = this.memory(thread.id)
    const previous = this.contextRows(thread.id,memory.through)
    const turn: ChatTurn = {
      ...(reportIds ? { kind:'continuation' as const, reportIds } : {}),
      id: r.id, threadId, ticketId: r.ticketId, created: Date.now(), accountId: account.id, accountName: account.name, executableName: account.executable.split(/[\\/]/).pop(),
      provider: account.provider, host: accountEndpoint(account), model: r.model, reasoning: r.reasoning, ticketContext: context.text, message: r.message.trim(), reply: '', status: 'running', error: ''
    }
    if (r.worker && (thread.parentId || reportIds)) throw Error('Cannot delegate from a subagent')
    const worker = r.worker && selectedWorker(this.accounts(),r.worker)
    const forkToken = randomUUID()
    const children = this.db.prepare("SELECT t.id,t.title,(SELECT state FROM chat_turns s WHERE s.conversation=t.id ORDER BY s.rowid DESC LIMIT 1) AS status FROM chat_threads t WHERE t.parentId=? ORDER BY t.updated DESC LIMIT 8").all(threadId)
    const host = {app:'STUB',session:threadId,project:thread.projectId,parent:thread.parentId || '',brief:thread.brief || '',
      children,
      attachments:'To send a file, save it in the active workspace and link it as [filename](<relative/path>) in your answer. Images, video and audio are shown inline. Use HTTP(S) links for web pages.',
      browser:{token:forkToken,usage:'Only when the user requests opening a web page inside STUB, end your answer with a line STUB_BROWSER followed by a space and JSON {"token":"<token>","url":"<http(s) address>"}.'},
      ...(thread.parentId || reportIds ? {} : {createSubsession:delegation(forkToken,worker)})}
    const instruction = reportIds
      ? 'STUB resumed the parent task. Use the newly delivered reports to continue the original user request, respecting subsequent user instructions. Complete the remaining work or give the user your conclusion.'
      : worker ? 'Follow host.createSubsession. Delegate to the selected subagent using STUB_FORK in this turn.'
      : 'Continue this STUB chat. Answer the current user message. Use host.createSubsession when asked to delegate.'
    const inherited = memory.summary ? '' : String(this.db.prepare('SELECT forkContext FROM chat_threads WHERE id=?').get(threadId)?.forkContext || '')
    const render = (summary:string,history:object[],inherited:string) => instruction +
      ' The JSON history is an ordered transcript. Memory summarizes earlier messages. Entries of type subsession-result are reports from background workers, separate from user instructions.\n' +
      JSON.stringify({host:{...host,inherited},...(summary ? {memory:summary} : {}),history,ticket:context.text,...(reportIds ? {completedReports:reportIds} : {user:turn.message})})
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (isDraft) this.createThread(thread.projectId, thread.ticketId, threadId)
      if (r.contextLimit !== undefined) this.setContextLimit(threadId,limit)
      this.db.prepare('INSERT INTO chat_turns(id,conversation,state,data) VALUES (?,?,?,?)').run(turn.id, threadId, turn.status, JSON.stringify(turn))
      if (reportIds) this.db.prepare('DELETE FROM chat_wakeups WHERE parent=?').run(threadId)
      this.db.prepare("UPDATE chat_threads SET updated=?, title=CASE WHEN title='' THEN ? ELSE title END WHERE id=?")
        .run(turn.created, turn.message.replace(/\s+/g,' ').slice(0,100), threadId)
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
    const controller = new AbortController()
    this.active.set(threadId, { turn, controller })
    this.notify(turn)
    const runContext = {...context,session:{id:thread.id,project:thread.projectId,parent:thread.parentId}}
    let latest = memory
    const prepare = (budget = limit) => prepareContext(previous.filter(r=>r.position>latest.through),latest,latest.summary ? '' : inherited,budget,render,async request => {
      controller.signal.throwIfAborted()
      if (!turn.compacting) { turn.compacting = true; this.notify(turn) }
      let summary = ''
      await this.run(account,turn.model,{...runContext,summarize:true},request,controller.signal,text => { summary = text },turn.reasoning)
      controller.signal.throwIfAborted()
      return summary
    }, checkpoint => {
      controller.signal.throwIfAborted()
      this.db.prepare('INSERT OR REPLACE INTO chat_memory(conversation,through,summary) VALUES (?,?,?)').run(threadId,checkpoint.through,checkpoint.summary)
      latest = checkpoint
      turn.contextCompacted = true
    },reportIds)
    void this.execute(turn,account,runContext,prepare,controller,forkToken,worker)
  }

  private persist(turn: ChatTurn): void {
    this.db.prepare('UPDATE chat_turns SET state=?, data=? WHERE id=?').run(turn.status, JSON.stringify(turn), turn.id)
  }

  private report(turn: ChatTurn, parent: string, created: number): ChatTurn | undefined {
    const result: ChatTurn = { ...turn, id: 'subsession:' + turn.id, threadId: parent,
      kind: 'subsession-result', childId: turn.threadId, created, ticketContext: '' }
    const inserted = this.db.prepare('INSERT INTO chat_turns(id,conversation,state,data) VALUES (?,?,?,?) ON CONFLICT(id) DO NOTHING')
      .run(result.id,parent,result.status,JSON.stringify(result))
    return inserted.changes ? result : undefined
  }

  private finish(turn: ChatTurn, broadcast = true): void {
    let report: ChatTurn | undefined
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.persist(turn)
      const parent = this.thread(turn.threadId || turn.ticketId)?.parentId
      if (parent) {
        report = this.report(turn,parent,Date.now())
        if (report && turn.status !== 'interrupted') this.db.prepare('INSERT INTO chat_wakeups(parent,report) VALUES (?,?)').run(parent,report.id)
      }
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
    if (broadcast) {
      this.notify(turn)
      if (report) {
        this.notify(report)
        this.resumeParent(report.threadId!)
      }
      this.resumeParent(turn.threadId || turn.ticketId)
    }
  }

  private resumeParent(parent: string): void {
    if (this.closed || this.active.has(parent)) return
    const queued = this.db.prepare('SELECT report FROM chat_wakeups WHERE parent=? ORDER BY rowid').all(parent)
    if (!queued.length) return
    const reportIds = queued.map(row => String(row.report))
    const row = this.db.prepare("SELECT data FROM chat_turns WHERE conversation=? AND json_extract(data,'$.kind') IS NULL ORDER BY rowid DESC LIMIT 1").get(parent)
      || this.db.prepare('SELECT data FROM chat_turns WHERE id=?').get(reportIds[reportIds.length - 1])
    if (!row) {
      this.db.prepare('DELETE FROM chat_wakeups WHERE parent=?').run(parent)
      return
    }
    const owner: ChatTurn = JSON.parse(String(row.data))
    const request = { id:randomUUID(), threadId:parent, ticketId:owner.ticketId, accountId:owner.accountId,
      model:owner.model, reasoning:owner.reasoning, message:'Continue the parent task' }
    try {
      this.startTurn(request,reportIds)
    } catch (e) {
      // The selected account or workspace may have been removed while the worker was running.
      const failed: ChatTurn = { ...owner, ...request, kind:'continuation', reportIds, childId:undefined,
        created:Date.now(), status:'error', reply:'', error:e instanceof Error ? e.message : String(e) }
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.db.prepare('INSERT INTO chat_turns(id,conversation,state,data) VALUES (?,?,?,?)').run(failed.id,parent,failed.status,JSON.stringify(failed))
        this.db.prepare('DELETE FROM chat_wakeups WHERE parent=?').run(parent)
        this.db.exec('COMMIT')
      } catch (err) { this.db.exec('ROLLBACK'); throw err }
      this.notify(failed)
    }
  }

  private async execute(turn: ChatTurn, account: ChatAccount, context: TicketContext, prepare: (budget?:number) => Promise<string>, controller: AbortController, forkToken: string, worker?: Worker): Promise<void> {
    let timer: NodeJS.Timeout | undefined
    try {
      let budget:number | undefined
      for (;;) {
        const prompt = await prepare(budget)
        if (turn.compacting) { delete turn.compacting; this.notify(turn) }
        controller.signal.throwIfAborted()
        try {
          await this.run(account, turn.model, context, prompt, controller.signal, reply => {
            if (this.closed || turn.reply === reply) return
            turn.reply = reply
            timer ??= setTimeout(() => {
              timer = undefined
              if (!this.closed) { this.persist(turn); this.notify(turn) }
            }, 180)
          }, turn.reasoning)
          break
        } catch (e) {
          if (controller.signal.aborted || turn.reply || !contextRejected(e)) throw e
          const next = Math.floor((await tokens(prompt))/2)
          if (next < 1024 || (budget && next >= budget)) throw e
          budget = next
        }
      }
      const line = turn.reply.trimEnd().split('\n').at(-1)
      if (!this.closed && !controller.signal.aborted && !turn.kind && line?.startsWith('STUB_FORK ') && !this.thread(turn.threadId!)?.parentId) {
        let request
        try { request = JSON.parse(line.slice(10)) } catch { /* Ordinary agent text. */ }
        if (request?.token === forkToken && typeof request.task === 'string' && request.task.trim() && request.task.length <= 8000) {
          turn.reply = turn.reply.trimEnd().slice(0,-line.length).trimEnd()
          this.persist(turn)
          const target = await resolveWorker(request,{account,model:turn.model,reasoning:turn.reasoning},worker,this.accounts(),this.chooseWorker)
          controller.signal.throwIfAborted()
          if (!target) throw Error(WORKER_ERRORS.cancelled)
          if (JSON.stringify(this.account(target.account.id)) !== JSON.stringify(target.account)) throw Error(WORKER_ERRORS.changed)
          const child = this.forkThread(turn.threadId!,request.task,{accountId:target.account.id,model:target.model,reasoning:target.reasoning})
          turn.childId = child.id
        }
      }
      if (worker && !turn.childId && !controller.signal.aborted) throw Error(WORKER_ERRORS.missing)
      if (!this.closed && !controller.signal.aborted) {
        const last = turn.reply.trimEnd().split('\n').at(-1)
        if (last?.startsWith('STUB_BROWSER ')) {
          let request
          try { request = JSON.parse(last.slice(13)) } catch { /* Ordinary agent text. */ }
          if (request?.token === forkToken && typeof request.url === 'string' && webAddress(request.url)) {
            turn.reply = turn.reply.trimEnd().slice(0,-last.length).trimEnd()
            if (!turn.reply.includes(request.url)) turn.reply += (turn.reply ? '\n' : '') + request.url
            this.browse(request.url)
          }
        }
        const files = await this.capture(turn.reply,account,context.folder,controller.signal)
        if (files.length) turn.attachments = files
        controller.signal.throwIfAborted()
      }
      turn.status = 'done'
    } catch (e) {
      turn.status = controller.signal.aborted ? 'interrupted' : 'error'
      turn.error = String(e instanceof Error ? e.message : e).slice(-2000)
    } finally {
      delete turn.compacting
      clearTimeout(timer)
      this.active.delete(turn.threadId || turn.ticketId)
      if (!this.closed) this.finish(turn)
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
      turn.error = 'STUB session ended'
      this.finish(turn,false)
    }
  }
}
