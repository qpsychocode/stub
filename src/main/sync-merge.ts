import type { DatabaseSync } from 'node:sqlite'
import { safeName, validId } from './attachment-path.ts'
import { PROVIDERS } from '../shared/chat.ts'
import type { ChatTurn } from '../shared/chat'

import { mergeBoard, validateBoard, type BoardSnapshot } from './sync-board.ts'

type Register = { value: number | null; clock: number; device: string }
type Entry = { seq: number; turn: ChatTurn }
type Thread = {
  id: string; projectId: string; projectName: string; ticketId: string; title: string; updated: number
  brief: string; forkContext: string; parentId: string
  pinned: Register; position: Register; contextLimit: Register; entries: Entry[]
}
export type Snapshot = { version: 1; board?: BoardSnapshot; threads: Thread[]; deleted: string[]; removed: string[] }

export function initMerge(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_order(id TEXT PRIMARY KEY, seq INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sync_fields(id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sync_projects(id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sync_deleted(id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS sync_removed(id TEXT PRIMARY KEY);
    CREATE TEMP TABLE sync_revision(n INTEGER);
    INSERT INTO sync_revision VALUES(0);
    CREATE TEMP TRIGGER sync_delete BEFORE DELETE ON chat_threads
      WHEN EXISTS (SELECT 1 FROM meta WHERE key='syncDevice') BEGIN
      INSERT OR IGNORE INTO sync_deleted VALUES(old.id);
    END;
    CREATE TEMP TRIGGER sync_remove BEFORE DELETE ON chat_turns
      WHEN (SELECT merging FROM sync_mode)=0 AND EXISTS (SELECT 1 FROM meta WHERE key='syncDevice') BEGIN
      INSERT OR IGNORE INTO sync_removed VALUES(old.id);
    END;
    CREATE TEMP TABLE sync_mode(merging INTEGER);
    INSERT INTO sync_mode VALUES(0);`)
  for (const table of ['chat_turns','chat_threads','projects','tickets']) {
    for (const event of ['INSERT','UPDATE','DELETE']) {
      const completed = event === 'UPDATE' && table === 'chat_turns' ? "WHEN new.state<>'running'" : ''
      db.exec(`CREATE TEMP TRIGGER change_${table}_${event} AFTER ${event} ON ${table} ${completed}
        BEGIN UPDATE sync_revision SET n=n+1; END;`)
    }
  }
}

const compare = (a: string,b: string): number => a === b ? 0 : a < b ? -1 : 1
function newest(a: Register,b: Register): Register {
  return (a.clock-b.clock || compare(a.device,b.device)) >= 0 ? a : b
}

function readLocal(db: DatabaseSync, device: string): Snapshot {
  const lookup = db.prepare('SELECT data FROM sync_fields WHERE id=?')
  const rows = db.prepare(`SELECT t.data, o.seq FROM chat_turns t LEFT JOIN sync_order o ON o.id=t.id
    WHERE conversation=? AND state NOT IN ('running','queued') ORDER BY t.rowid`)
  const threads = db.prepare(`SELECT c.*, coalesce(p.name,s.name,'STUB') projectName FROM chat_threads c
    LEFT JOIN projects p ON p.id=c.projectId LEFT JOIN sync_projects s ON s.id=c.projectId ORDER BY c.id`).all().map(row => {
    const meta = JSON.parse(String(lookup.get(row.id)?.data || '{}'))
    function field(key: string): Register {
      const previous: Register | undefined = meta[key]
      const value = row[key] as number | null
      return previous?.value === value ? previous : { value, device, clock: (previous?.clock || 0)+1 }
    }
    let seq = 0
    const entries = rows.all(row.id).map(r => {
      seq = Number(r.seq ?? seq+1)
      const turn: ChatTurn = JSON.parse(String(r.data))
      // Keep the display name but never import a remote connection or launch configuration.
      turn.host = ''
      delete turn.executableName
      return {seq,turn}
    })
    return { ...row, pinned:field('pinned'),position:field('position'),contextLimit:field('contextLimit'),entries } as unknown as Thread
  })
  const deleted = db.prepare('SELECT id FROM sync_deleted ORDER BY id').all().map(r => String(r.id))
  const removed = db.prepare('SELECT id FROM sync_removed ORDER BY id').all().map(r => String(r.id))
  return {version:1, threads, deleted, removed}
}

const identifier = (v: unknown) => typeof v==='string' && /^[\w-]{1,100}$/.test(v) && !Object.hasOwn(Object.prototype,v)
const turnId = (v: unknown) => typeof v==='string' && /^(?:subsession:)?[\w-]{1,100}$/.test(v)
export function validate(snapshot: Snapshot): void {
  const fail = (): never => { throw Error('Неверный формат истории. Обновите STUB на всех устройствах.') }
  if (snapshot.version !== 1 || !Array.isArray(snapshot.threads) || !Array.isArray(snapshot.removed) ||
      !Array.isArray(snapshot.deleted) || snapshot.deleted.some(id=>!identifier(id)) || snapshot.removed.some(id=>!turnId(id))) fail()
  if (snapshot.board !== undefined) validateBoard(snapshot.board)
  const seen = new Set<string>()
  const parents = new Map<string,string>()
  const files = new Map<string,{name:string; bytes:number}>()
  for (const t of snapshot.threads) {
    if (parents.has(t.id) || !identifier(t.id) || (t.ticketId && !identifier(t.ticketId)) || !identifier(t.projectId) || Object.hasOwn(Object.prototype,t.projectId) ||
        (t.parentId && !identifier(t.parentId)) || !Number.isSafeInteger(t.updated) || !Array.isArray(t.entries) ||
        ![t.title,t.brief,t.forkContext,t.ticketId,t.parentId,t.projectName].every(v=>typeof v==='string')) fail()
    parents.set(t.id,t.parentId)
    for (const f of [t.position,t.pinned,t.contextLimit]) {
      if (!Number.isSafeInteger(f.clock) || f.clock < 1 || f.clock >= 2**48 || !identifier(f.device) || (f.value!==null && !Number.isSafeInteger(f.value))) fail()
    }
    if (![0,1].includes(t.pinned.value!) || !t.contextLimit.value || t.contextLimit.value<4096 || t.contextLimit.value>2000000) fail()
    for (const {turn,seq} of t.entries) {
      if (!Number.isSafeInteger(seq) || seq<1 || seq>=2**48 || !turnId(turn.id) || seen.has(turn.id) ||
        (turn.threadId || turn.ticketId)!==t.id || !['done','error','interrupted'].includes(turn.status) ||
        !Number.isSafeInteger(turn.created) || ![turn.message,turn.reply,turn.model,turn.accountName,turn.accountId,turn.ticketContext,turn.error].every(v=>typeof v==='string')) fail()
      if (typeof turn.provider!=='string' || !Object.hasOwn(PROVIDERS,turn.provider) ||
          typeof turn.ticketId!=='string' || (turn.threadId!==undefined && turn.threadId!==t.id) ||
          (turn.childId!==undefined && !identifier(turn.childId)) ||
          (turn.childIds!==undefined && (!Array.isArray(turn.childIds) || turn.childIds.length>3 || !turn.childIds.every(identifier) || new Set(turn.childIds).size!==turn.childIds.length)) ||
          (turn.reasoning!==undefined && typeof turn.reasoning!=='string') ||
          (turn.elapsedMs!==undefined && (!Number.isSafeInteger(turn.elapsedMs) || turn.elapsedMs<0)) ||
          (turn.fast!==undefined && typeof turn.fast!=='boolean') ||
          (turn.moved!==undefined && typeof turn.moved!=='boolean') ||
          (turn.unsent!==undefined && typeof turn.unsent!=='boolean') ||
          (turn.workStarted!==undefined && typeof turn.workStarted!=='boolean') ||
          (turn.kind!==undefined && !['continuation','subsession-result'].includes(turn.kind)) ||
          (turn.reportIds!==undefined && (!Array.isArray(turn.reportIds) || !turn.reportIds.every(turnId))) ||
          (turn.clarifications!==undefined && (!Array.isArray(turn.clarifications) || !turn.clarifications.every(text=>typeof text==='string' && text.length<=20000))) ||
          (turn.steps!==undefined && (!Array.isArray(turn.steps) || turn.steps.length>80 || !turn.steps.every(s=>s && (s.commentary===undefined || typeof s.commentary==='boolean') && typeof s.id==='string' && s.id.length<=120 && ['thinking','tool','status'].includes(s.kind) && typeof s.title==='string' && s.title.length<=120 && (s.detail===undefined || (typeof s.detail==='string' && s.detail.length<=5000)) && (s.output===undefined || (typeof s.output==='string' && s.output.length<=2000)) && (s.status===undefined || ['running','done','error'].includes(s.status))))) ||
          (turn.attachments!==undefined && (!Array.isArray(turn.attachments) || turn.attachments.length>24))) fail()
      turn.host = ''
      delete turn.savePending
      delete turn.queueSending
      delete turn.queueEditing
      delete turn.queuedTarget
      delete turn.queuedWorker
      delete turn.executableName
      seen.add(turn.id)
      let total = 0
      for (const file of turn.attachments || []) {
        if (typeof file.name!=='string' || typeof file.source!=='string' ||
          (file.clarification!==undefined && (!file.origin || !Number.isSafeInteger(file.clarification) || file.clarification<0 || file.clarification>=(turn.clarifications?.length || 0))) ||
          (file.sha256!==undefined && (typeof file.sha256!=='string' || !/^[0-9a-f]{64}$/.test(file.sha256))) ||
          (file.origin!==undefined && (!['user','ticket'].includes(file.origin) || !file.id))) fail()
        if (file.id===undefined) continue
        if (!validId(file.id) || !safeName(file.name) || !Number.isSafeInteger(file.bytes) || file.bytes!<0) fail()
        total += file.bytes!
        const other = files.get(file.id)
        if (total>512*1024*1024 || (other && (other.name!==file.name || other.bytes!==file.bytes))) fail()
        files.set(file.id,{name:file.name,bytes:file.bytes!})
      }
    }
  }
  // Iterative to keep even long, imported chains off the call stack.
  for (const id of parents.keys()) {
    const chain = new Set<string>()
    let next = id
    while (parents.has(next)) {
      if (chain.has(next)) fail()
      chain.add(next)
      next = parents.get(next)!
    }
    for (const checked of chain) parents.delete(checked)
  }
}

// Observed-remove set: a deletion only retires the messages known on the deleting device.
// The logical sequence preserves causality even when two system clocks disagree.
function combine(local: Snapshot, peers: Snapshot[], busy: Set<string>): Snapshot {
  const deleted = new Set(local.deleted), removed = new Set(local.removed)
  const map = new Map(local.threads.map(t=>[t.id,{...t}]))
  for (const peer of peers) {
    peer.deleted.forEach(id=>deleted.add(id))
    peer.removed.forEach(id=>removed.add(id))
    for (const remote of peer.threads) {
      if (busy.has(remote.id)) continue
      const t = map.get(remote.id)
      if (!t) { map.set(remote.id,{...remote}); continue }
      if (t.projectId!==remote.projectId) throw Error('Конфликт идентификаторов проекта')
      t.updated = Math.max(t.updated,remote.updated)
      if (remote.title && (!t.title || remote.title<t.title)) t.title = remote.title
      t.pinned = newest(t.pinned,remote.pinned)
      t.contextLimit = newest(t.contextLimit,remote.contextLimit)
      t.position = newest(t.position,remote.position)
      const entries = new Map(t.entries.map(e=>[e.turn.id,e]))
      for (const e of remote.entries) if (!entries.has(e.turn.id)) entries.set(e.turn.id,e)
      t.entries = [...entries.values()]
    }
  }
  for (const t of map.values()) {
    if (busy.has(t.id)) continue
    t.entries = t.entries.filter(e=>!removed.has(e.turn.id)).sort((a,b)=>
      a.seq-b.seq || a.turn.created-b.turn.created || compare(a.turn.id,b.turn.id))
    if (deleted.has(t.id) && !t.entries.length) map.delete(t.id)
    if (deleted.has(t.parentId)) t.parentId = ''
  }
  return {version:1,threads:[...map.values()].sort((a,b)=>compare(a.id,b.id)),deleted:[...deleted].sort(),removed:[...removed].sort()}
}

export function merge(db: DatabaseSync, device: string, peers: Snapshot[]): { snapshot: Snapshot; changed: boolean } {
  peers.forEach(validate)
  const local = readLocal(db,device)
  const byId = new Map(local.threads.map(t=>[t.id,t]))
  const busy = new Set<string>()
  for (const row of db.prepare(`SELECT c.id,c.parentId FROM chat_threads c JOIN chat_turns t
    ON t.conversation=c.id WHERE t.state IN ('running','queued') OR c.id IN (SELECT parent FROM chat_wakeups)`).all()) {
    busy.add(String(row.id))
    let parent=String(row.parentId || '')
    while (parent && !busy.has(parent)) {
      busy.add(parent)
      parent=byId.get(parent)?.parentId || ''
    }
  }
  const snapshot = combine(local,peers,busy)
  validate(snapshot)
  let changed = false
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec('UPDATE sync_mode SET merging=1')
    const removeTurns = db.prepare('DELETE FROM chat_turns WHERE conversation=?')
    const reset = db.prepare('DELETE FROM chat_memory WHERE conversation=?')
    const put = db.prepare(`INSERT INTO chat_threads(id,projectId,ticketId,title,updated,brief,parentId,forkContext,pinned,position,contextLimit)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,title=excluded.title,parentId=excluded.parentId,
      pinned=excluded.pinned,position=excluded.position,contextLimit=excluded.contextLimit`)
    const insert = db.prepare('INSERT INTO chat_turns(id,conversation,state,data) VALUES(?,?,?,?)')
    const order = db.prepare('INSERT OR IGNORE INTO sync_order VALUES(?,?)')
    const fields = db.prepare('INSERT OR REPLACE INTO sync_fields VALUES(?,?)')
    const project = db.prepare('INSERT OR IGNORE INTO sync_projects VALUES(?,?)')
    for (const t of snapshot.threads) {
      const old = byId.get(t.id)
      byId.delete(t.id)
      if (!old || old.updated!==t.updated || old.title!==t.title || old.parentId!==t.parentId || old.pinned.value!==t.pinned.value ||
          old.position.value!==t.position.value || old.contextLimit.value!==t.contextLimit.value) {
        put.run(t.id,t.projectId,t.ticketId,t.title,t.updated,t.brief,t.parentId,t.forkContext,t.pinned.value,t.position.value,t.contextLimit.value)
        if (!old) project.run(t.projectId,t.projectName)
        changed = true
      }
      fields.run(t.id,JSON.stringify({pinned:t.pinned,position:t.position,contextLimit:t.contextLimit}))
      const rewrite = !old || old.entries.length!==t.entries.length || old.entries.some((e,i)=>e.turn.id!==t.entries[i].turn.id)
      if (rewrite) {
        changed = true
        reset.run(t.id)
        // Keep local-only provider metadata on rows we already own.
        const existing = new Map(db.prepare('SELECT id,data FROM chat_turns WHERE conversation=?').all(t.id).map(r=>[r.id,r.data]))
        removeTurns.run(t.id)
        for (const {turn} of t.entries) insert.run(turn.id,t.id,turn.status,existing.get(turn.id) ?? JSON.stringify(turn))
      }
      for (const e of t.entries) order.run(e.turn.id,e.seq)
    }
    for (const id of byId.keys()) {
      reset.run(id)
      removeTurns.run(id)
      db.prepare('DELETE FROM chat_threads WHERE id=?').run(id)
      changed = true
    }
    const del = db.prepare('INSERT OR IGNORE INTO sync_deleted VALUES(?)')
    const rem = db.prepare('INSERT OR IGNORE INTO sync_removed VALUES(?)')
    let retired = false
    for (const id of snapshot.deleted) if (del.run(id).changes) retired=true
    for (const id of snapshot.removed) if (rem.run(id).changes) retired=true
    const result = mergeBoard(db,device,peers.flatMap(p=>p.board ? [p.board] : []),snapshot.threads)
    snapshot.board = result.board
    changed ||= result.changed
    if (retired) db.exec('UPDATE sync_revision SET n=n+1')
    db.exec('UPDATE sync_mode SET merging=0; COMMIT')
  } catch (e) { db.exec('ROLLBACK'); throw e }
  // An active reply is never exported as a completed one, or overwritten by another device.
  snapshot.threads = snapshot.threads.filter(t=>!busy.has(t.id) || t.entries.length)
  return {snapshot,changed}
}
