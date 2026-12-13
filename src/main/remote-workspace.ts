import { createHash, randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import type { DatabaseSync } from 'node:sqlite'
import type { BoardData } from '../shared/board-rebase'
import type { Ticket } from '../shared/contract'
import type { PhoneReply, PhoneRequest, PhoneTicket, PhoneTurn } from '../shared/remote'
import { actionLabel, chatProgress, recentProgress } from '../shared/chat-progress.ts'
import type { ChatStep, ChatTurn, QueueChange } from '../shared/chat'
import type { ChatService } from './chat-service'
import { ApiError, type TicketApi } from './ticket-api.ts'

type Workspace = {
  db: DatabaseSync
  readBoard(): BoardData
  chat: Pick<ChatService,'threads'|'thread'|'start'|'stop'|'account'|'queueChange'|'queueMode'|'queueControl'>
  tickets: Pick<TicketApi,'apply'>
  changed(): void
}

const isId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,80}$/.test(id)
const uuid = (id: unknown): id is string => isId(id) && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)
const ticketView = ({id,key,title,body,status,createdAt,updatedAt,dueAt}: Ticket): PhoneTicket =>
  ({id,key,title,body,status,createdAt,updatedAt,dueAt})

// Only fixed activity labels cross the phone bridge. Never send provider
// arguments, plans, reasoning or command output to the mobile cache.
function phoneProgress(raw:unknown):string[] | undefined {
  if (typeof raw!=='string') return
  const steps:unknown = JSON.parse(raw)
  if (!Array.isArray(steps)) return
  const tools=steps.filter((s):s is ChatStep=>s?.kind==='tool' && !s.commentary && typeof s.title==='string' &&
    (s.detail==null || typeof s.detail==='string'))
  const {entries}=chatProgress(tools)
  const labels=recentProgress(entries,4).flatMap(entry=>{
    if (entry.kind!=='action') return []
    const outcome=entry.status==='error' ? ' · С ошибкой' : entry.status==='unknown' ? ' · Нет результата' : ''
    return [actionLabel(entry)+outcome+(entry.count>1 ? ' ×'+entry.count : '')]
  })
  return labels.length ? labels : undefined
}

// Synchronous validation and mutations run in the desktop main process. No
// arbitrary IPC, executable, path, model arguments or file APIs cross the wire.
export function remoteWorkspace({db,readBoard,chat,tickets,changed}: Workspace) {
  const epoch = randomUUID()
  const changes = db.prepare('SELECT total_changes() AS n, data_version FROM pragma_data_version')
  // Never bring whole tool logs, files or prompt context into the phone response.
  const history = db.prepare(`SELECT id, state AS status, data ->> '$.created' AS created,
    data ->> '$.accountName' AS accountName, data ->> '$.model' AS model, data ->> '$.kind' AS kind,
    CASE WHEN state='running' THEN data -> '$.steps' END AS steps, data ->> '$.queuePaused' AS paused,
    CASE WHEN state='queued' THEN data END AS queuedData,
    substr(data ->> '$.message',1,24000) AS message, substr(data ->> '$.reply',-48000) AS reply,
    (length(data ->> '$.message') > 24000 OR length(data ->> '$.reply') > 48000) AS clipped
    FROM chat_turns WHERE rowid IN (
      SELECT rowid FROM chat_turns WHERE conversation=? ORDER BY rowid DESC LIMIT ?
    ) OR id=? ORDER BY rowid DESC`)
  const pending = db.prepare("SELECT COUNT(*) AS n FROM chat_turns WHERE conversation=? AND state='queued'")
  const active = db.prepare(`SELECT t.id,t.conversation,t.data ->> '$.accountId' AS account FROM chat_turns t
    JOIN chat_threads c ON t.conversation=c.id WHERE t.state='running' AND c.projectId=?`)
  const known = db.prepare('SELECT data,deleted_at FROM tickets WHERE id=?')
  const queuedTurn = db.prepare("SELECT data FROM chat_turns WHERE conversation=? AND id=? AND state='queued'")
  const differentAgent = db.prepare("SELECT 1 FROM chat_turns WHERE conversation=? AND state='running' AND (data ->> '$.accountId') IS NOT ?")
  // Only fully visible text tasks for the granted profile are editable. A
  // phone must never gain control of another worker, file or desktop draft.
  const controls = (t:ChatTurn, thread:string, child:boolean, account:string, access:string):PhoneTurn['queue']=>{
    if(!account || !access || t.accountId!==account || t.queueSending || t.kind || t.queuedWorker ||
      t.attachments?.length || t.message.length>16000 || (t.queueEditing && !t.queueEditing.startsWith('phone-'))) return
    // Agent progress and completion must not invalidate an open editor.
    const version=createHash('sha256').update(JSON.stringify([epoch,access,thread,t.id,t.message,t.model,
      t.reasoning,t.fast,t.afterSuccess,t.queueEditing])).digest('base64url')
    const now=chat.queueMode(thread,t)
    return {version,editing:!!t.queueEditing,now,fork:!!now && !child && !t.apiPreset}
  }
  return async (req: PhoneRequest, account: string, agentAccess: string): Promise<PhoneReply> => {
    if (!req || typeof req !== 'object') return {error:'invalid'}
    if (req.kind === 'sync') {
      if ([req.project,req.thread].some(id=>id !== undefined && id !== '' && !isId(id))) return {error:'invalid'}
      const limit = req.limit && Number.isInteger(req.limit) ? Math.min(120,Math.max(1,req.limit)) : 20
      // The live agent can start accepting clarifications or pause without a database write.
      const control = req.thread && account && agentAccess ? chat.queueControl(req.thread) : undefined
      const revision = createHash('sha256').update(JSON.stringify([epoch,changes.get(),agentAccess,req.project,req.thread,limit,control])).digest('base64url')
      if (revision === req.revision) return {unchanged:true}
      const board = readBoard()
      const projects = board.projects.map(({id,name}) => ({id,name}))
      const project = projects.find(p=>p.id === req.project)?.id ?? projects.find(p=>p.id === board.activeProjectId)?.id ?? projects[0]?.id ?? ''
      const running = new Map(active.all(project).map(row=>[String(row.conversation),
        {running:String(row.id),canStop:!!account && row.account===account}]))
      const threads = chat.threads(project).map(({id,title,ticketId,updated,pinned,parentId}) =>
        ({id,title,ticketId,updated,pinned,parentId,...running.get(id)}))
      const current = threads.find(t=>t.id === req.thread)
      const thread = current?.id ?? ''
      // The active turn can precede a full page of queued tasks. Keep it
      // visible even while reading only the most recent page of the queue.
      const rows = thread ? history.all(thread,limit+1,running.get(thread)?.running ?? null) : []
      const page = rows.filter((row,i)=>i<limit || row.status==='running')
      const queued = page.filter(row=>row.status==='queued').length
      return {board:{
        computer:hostname(), agent:account ? chat.account(account).name : '', agentAccess,
        projects, project, revision, threads, thread, earlier:rows.length > page.length,
        queued:queued && rows.length>limit ? Number(pending.get(thread)?.n) : queued,
        tickets:board.tickets.filter(t=>t.projectId === project).sort((a,b)=>a.order-b.order || a.createdAt-b.createdAt).map(ticketView),
        turns:page.reverse().map(row=>({
          id:String(row.id),created:Number(row.created),accountName:String(row.accountName ?? ''),model:String(row.model ?? ''),
          status:row.status as PhoneTurn['status'],kind:(row.kind ?? undefined) as PhoneTurn['kind'],
          message:String(row.message ?? ''),reply:String(row.reply ?? ''),clipped:!!row.clipped,
          progress:phoneProgress(row.steps),queuePaused:row.paused ? true : undefined,
          queue:row.queuedData && (!current?.running || current.canStop)
            ? controls(JSON.parse(String(row.queuedData)),thread,!!current?.parentId,account,agentAccess) : undefined
        }))
      }}
    }
    if (req.kind === 'hello' || !isId(req.project)) return {error:'invalid'}
    const project = req.project
    if (req.kind === 'ticket') {
      if (!uuid(req.id) || typeof req.title !== 'string' || typeof req.body !== 'string' ||
          !['todo','doing','done'].includes(req.status) ||
          (req.key !== undefined && (!isId(req.key) || !Number.isSafeInteger(req.ifUpdatedAt)))) return {error:'invalid'}
      const {title,body,status,key,ifUpdatedAt} = req
      const row = known.get(key ?? req.id)
      if (row) {
        const old: Ticket = JSON.parse(String(row.data))
        if (row.deleted_at !== null || old.projectId !== project) return {error:'missing'}
        // Lost acknowledgement. Do not duplicate creates or bump timestamps on retry.
        if (old.title === title.trim() && old.body === body && old.status === status) return {ok:true,ticket:ticketView(old)}
        if (!key || old.updatedAt !== ifUpdatedAt) return {error:'conflict'}
      } else if (key) return {error:'missing'}
      try {
        const [ticket] = tickets.apply(project,[{key,title,body,status,ifUpdatedAt}],key ? undefined : req.id)
        return {ok:true,ticket}
      } catch (e) {
        if (!(e instanceof ApiError)) return {error:'failed'}
        return {error:e.status === 404 ? 'missing' : e.status === 409 ? 'conflict' : 'invalid'}
      }
    }
    if (req.kind !== 'send' && req.kind !== 'stop' && req.kind !== 'queue') return {error:'invalid'}
    // Bind all agent actions to the profile permission the user saw on the
    // phone. A different selection on the desktop must never inherit a tap.
    if (!account || !agentAccess || req.agentAccess !== agentAccess) return {error:'denied'}
    if (!isId(req.thread)) return {error:'invalid'}
    const thread = chat.thread(req.thread)
    if (thread && thread.projectId !== project) return {error:'missing'}
    if (req.kind === 'stop') {
      if (!thread || !isId(req.turn)) return {error:'missing'}
      const owner = db.prepare("SELECT data ->> '$.accountId' AS account FROM chat_turns WHERE conversation=? AND id=? AND state='running'").get(req.thread,req.turn)
      if (owner && owner.account !== account) return {error:'denied'}
      if (owner) chat.stop(req.thread,req.turn)
      return {ok:true}
    }
    if (req.kind === 'queue') {
      if (!thread || !isId(req.turn)) return {error:'missing'}
      if (differentAgent.get(req.thread,account)) return {error:'denied'}
      const row=queuedTurn.get(req.thread,req.turn)
      if(!row) return {error:'queueChanged'}
      const t:ChatTurn=JSON.parse(String(row.data))
      const queue=controls(t,req.thread,!!thread.parentId,account,agentAccess)
      if(!queue) return {error:'denied'}
      if(req.version!==queue.version) return {error:'queueChanged'}
      const match={id:req.turn,expectedMessage:t.message,expectedEdit:t.queueEditing}
      let action:QueueChange
      if(req.action==='save' && queue.editing) {
        if(typeof req.message!=='string' || !req.message.trim() || req.message.length>16000) return {error:'invalid'}
        action={...match,message:req.message}
      } else if(req.action==='cancel' && queue.editing) action={...match,edit:'cancel'}
      else if(req.action==='edit' && !queue.editing) action={...match,edit:'phone'}
      else if(req.action==='remove' && !queue.editing) action={...match,remove:true}
      else if(queue.now && (req.action===queue.now || (queue.fork && req.action==='fork')) &&
        (req.action!=='interrupt' || req.confirmStop===true) && typeof req.activeId==='string')
        action={...match,now:req.action,expectedEffort:t.reasoning,activeId:req.activeId}
      else return {error:'queueChanged'}
      try {
        await chat.queueChange(req.thread,action)
        changed()
        return {ok:true}
      } catch(e) {
        const code=e instanceof Error ? e.message : ''
        if(code==='STUB_DELIVERY_UNKNOWN' || code==='STUB_STEER_SAVE_FAILED') return {error:'deliveryUnknown'}
        return {error:code==='Queue changed' ? 'queueChanged' : 'failed'}
      }
    }
    if (!uuid(req.id) || typeof req.message !== 'string' || !req.message.trim() ||
        req.message.length > 16000 || (req.ticket !== undefined && !isId(req.ticket)) ||
        (req.create !== undefined && typeof req.create !== 'boolean')) return {error:'invalid'}
    if (thread && req.ticket !== undefined && req.ticket !== thread.ticketId) return {error:'missing'}
    if (!thread && (req.create !== true || !uuid(req.thread))) return {error:'missing'}
    const ticketId = thread?.ticketId ?? req.ticket ?? ''
    const board = readBoard()
    if (!board.projects.some(p=>p.id === project) ||
        (ticketId && !board.tickets.some(t=>t.id === ticketId && t.projectId === project))) return {error:'missing'}
    // Recheck the running profile even if the mobile view is stale.
    if (thread && differentAgent.get(req.thread,account))
      return {error:'busy'}
    try {
      chat.start({id:req.id, threadId:req.thread, newThreadProject:project, ticketId, accountId:account, model:'', message:req.message, enqueue:true})
      changed()
      return {ok:true}
    } catch (e) {
      return {error:e instanceof Error && e.message.includes('active turn') ? 'busy' : 'failed'}
    }
  }
}
