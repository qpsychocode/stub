import type { DatabaseSync } from 'node:sqlite'
import type { Ticket } from '../shared/contract'
import { sameBoardValue } from '../shared/board-rebase.ts'

type Rows = ReadonlyMap<string,Ticket>
const cache = new WeakMap<DatabaseSync,{ revision:string; rows:Rows }>()

// Only consult or populate this snapshot inside BEGIN IMMEDIATE. total_changes
// covers local API/sync writes, data_version covers other SQLite connections.
function revision(d:DatabaseSync):string {
  const row = d.prepare('SELECT total_changes() AS changes, data_version FROM pragma_data_version').get()!
  return String(row.changes)+'/'+String(row.data_version)
}

export function liveTickets(d:DatabaseSync):Rows {
  const saved = cache.get(d)
  if (saved && saved.revision === revision(d)) return saved.rows
  const rows = new Map<string,Ticket>()
  for (const row of d.prepare('SELECT id,data FROM tickets WHERE deleted_at IS NULL').iterate()) {
    rows.set(String(row.id),JSON.parse(String(row.data)))
  }
  return rows
}

// Keep the cached data private, independent of mutable API and renderer inputs.
// Publish it only after COMMIT, so even a failed save cannot mask a later edit.
export function writeTickets(d:DatabaseSync, tickets:Ticket[], createAction:string, prior = liveTickets(d)):()=>void {
  const now = Date.now()
  const next = new Map<string,Ticket>()
  const upsert = d.prepare('INSERT INTO tickets (id,data,deleted_at) VALUES (?,?,NULL) ON CONFLICT(id) DO UPDATE SET data=excluded.data, deleted_at=NULL')
  const deleted = d.prepare('SELECT 1 FROM tickets WHERE id=? AND deleted_at IS NOT NULL')
  const log = d.prepare('INSERT INTO ticket_history (ticket_id,at,action,data) VALUES (?,?,?,?)')
  for (const t of tickets) {
    if (next.has(t.id)) throw Error('Duplicate ticket id')
    const old = prior.get(t.id)
    if (old && sameBoardValue(old,t)) {
      next.set(t.id,old)
      continue
    }
    const action = createAction==='api' ? 'api' : old ? 'update' : deleted.get(t.id) ? 'restore' : createAction
    const json = JSON.stringify(t)
    upsert.run(t.id,json)
    next.set(t.id,JSON.parse(json))
    // Dragging a card also renumbers its neighbours. Only log meaningful edits.
    if (!old || !sameBoardValue({...old,order:t.order},t)) log.run(t.id,now,action,json)
  }
  const remove = d.prepare('UPDATE tickets SET deleted_at=? WHERE id=? AND deleted_at IS NULL RETURNING data')
  for (const id of prior.keys()) {
    if (next.has(id)) continue
    const removed = remove.get(now,id)
    if (removed) log.run(id,now,'delete',removed.data)
  }
  const saved = {revision:revision(d),rows:next}
  return () => { cache.set(d,saved) }
}
