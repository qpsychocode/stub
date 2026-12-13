import type { AppData } from './contract'

export type BoardData = Pick<AppData,'projects'|'tickets'|'seq'|'activeProjectId'>

// Only JSON data is persisted. An optional field set to undefined is absent
// after a round trip through SQLite. Property order is immaterial.
export function sameBoardValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((v,i)=>sameBoardValue(v,b[i]))
  }
  if (Array.isArray(b)) return false
  const left = a as Record<string,unknown>, right = b as Record<string,unknown>
  for (const key of Object.keys(left)) {
    if (!sameBoardValue(left[key],Object.hasOwn(right,key) ? right[key] : undefined)) return false
  }
  for (const key of Object.keys(right)) {
    if (right[key] !== undefined && !Object.hasOwn(left,key)) return false
  }
  return true
}

// Keep references for memoized cards even when another device reordered a lane.
export function reuseBoardRows<T extends {id:string}>(previous:T[], next:T[]):T[] {
  let unchanged = previous.length === next.length
  let byId: Map<string,T> | undefined
  const rows = next.map((row,i)=>{
    const old = previous[i]?.id === row.id ? previous[i]
      : (byId ??= new Map(previous.map(item=>[item.id,item]))).get(row.id)
    if (old && sameBoardValue(old,row)) {
      if (old !== previous[i]) unchanged = false
      return old
    }
    unchanged = false
    return row
  })
  return unchanged ? previous : rows
}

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
    if (!current || sameBoardValue(old,t)) continue
    const next = {...current}
    for (const k of Object.keys({...old,...t}) as (keyof T)[]) {
      if (sameBoardValue(old[k],t[k])) continue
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
  if (!sameBoardValue(base.projects.map(p=>p.id),[...order.keys()])) {
    projects.sort((a,b)=>(order.get(a.id) ?? Infinity)-(order.get(b.id) ?? Infinity))
  }
  const active = draft.activeProjectId
  return {tickets,projects,seq,
    activeProjectId:projects.some(p=>p.id===active) ? active : projects[0].id}
}
