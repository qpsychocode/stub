import type { AppData } from './contract'

export type BoardData = Pick<AppData,'projects'|'tickets'|'seq'|'activeProjectId'>
const same = (a: unknown,b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

// Apply only the unsaved edits over a newer database. In particular a card missing
// from both renderer snapshots was created by a peer, not deleted by the user.
function overlay<T extends { id:string }>(base:T[], draft:T[], incoming:T[]): T[] {
  const before = new Map(base.map(t=>[t.id,t]))
  const result = new Map(incoming.map(t=>[t.id,t]))
  for (const t of draft) {
    const old = before.get(t.id)
    before.delete(t.id)
    if (!old) { result.set(t.id,t); continue }
    const current = result.get(t.id)
    if (!current || same(old,t)) continue
    const next = {...current}
    for (const k of Object.keys({...old,...t}) as (keyof T)[]) {
      if (same(old[k],t[k])) continue
      if (t[k] === undefined) delete next[k]
      else next[k] = t[k]
    }
    result.set(t.id,next)
  }
  for (const key of before.keys()) result.delete(key)
  return [...result.values()]
}

export function rebaseBoard(base:BoardData, draft:BoardData, incoming:BoardData): BoardData {
  const tickets = overlay(base.tickets,draft.tickets,incoming.tickets)
  // A local draft and an API request can allocate the same key before either
  // sees the other. Keep published keys stable and renumber only new drafts.
  let seq = Math.max(draft.seq,incoming.seq)
  const known = new Set([...base.tickets,...incoming.tickets].map(t=>t.id))
  const used = new Set(incoming.tickets.map(t=>t.key))
  tickets.forEach((t,i) => {
    if (known.has(t.id)) return
    let key = t.key
    while (used.has(key)) key = 'T-' + String(++seq).padStart(3,'0')
    if (key !== t.key) tickets[i] = {...t,key}
    used.add(key)
  })
  const projects = overlay(base.projects,draft.projects,incoming.projects)
  const byId = new Map([...incoming.projects,...draft.projects].map(p=>[p.id,p]))
  const present = new Set(projects.map(p=>p.id))
  for (const t of tickets) {
    if (present.has(t.projectId)) continue
    const p = byId.get(t.projectId)
    if (p) { projects.push(p); present.add(p.id) }
  }
  if (!projects.length) projects.push(incoming.projects[0])
  const order = new Map(draft.projects.map((p,i)=>[p.id,i]))
  if (!same(base.projects.map(p=>p.id),[...order.keys()])) {
    projects.sort((a,b)=>(order.get(a.id) ?? Infinity)-(order.get(b.id) ?? Infinity))
  }
  const active = draft.activeProjectId
  return {tickets,projects,seq,
    activeProjectId:projects.some(p=>p.id===active) ? active : projects[0].id}
}
