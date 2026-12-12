import type { DatabaseSync } from 'node:sqlite'
import type { Ticket, TicketImage } from '../shared/contract'

type Cell = { value: unknown; clock: number; device: string }
type Row = { id: string; fields: Record<string, Cell> }
type Board = { seq: number; projects: Row[]; tickets: Row[] }
export type BoardSnapshot = Board & { pictures: Record<string,number> }

const id = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,100}$/.test(v) && !Object.hasOwn(Object.prototype,v)
const pictureId = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v)
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v < 2 ** 48
const str = (v: unknown) => typeof v === 'string'
const bool = (v: unknown) => typeof v === 'boolean'
const optionalTime = (v: unknown) => v === null || count(v)
const projectFields = { name: str, position: count, deleted: bool }
const ticketFields = {
  projectId: id, title: str, body: str, deleted: bool, order: Number.isFinite,
  key: (v: unknown) => typeof v === 'string' && /^T-\d{1,14}$/.test(v),
  status: (v: unknown) => v === 'todo' || v === 'doing' || v === 'done',
  source: (v: unknown) => v === 'manual' || v === 'voice',
  createdAt: count, updatedAt: count, dueAt: optionalTime, remindBefore: optionalTime, startedAt: optionalTime,
  agentOff: (v: unknown) => v === null || bool(v),
  images: (v: unknown) => v === null || (Array.isArray(v) && v.every(i => i && pictureId(i.id) &&
    count(i.width) && count(i.height) && typeof i.thumb === 'string' && i.thumb.length <= 1024*1024 && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(i.thumb) &&
    Object.keys(i).every(k => ['id','width','height','thumb'].includes(k))))
}
const invalid = (): never => { throw Error('Неверные данные проектов или тикетов в синхронизации.') }

export function validateBoard(board: BoardSnapshot): void {
  if (!board || !count(board.seq) || !board.pictures || typeof board.pictures !== 'object' || Array.isArray(board.pictures)) invalid()
  function check(rows: Row[], rules: Record<string,(value: unknown)=>boolean>): Set<string> {
    const seen = new Set<string>()
    if (!Array.isArray(rows)) invalid()
    for (const row of rows) {
      if (!id(row?.id) || seen.has(row.id) || !row.fields) invalid()
      seen.add(row.id)
      const required = rules === ticketFields && row.fields.deleted?.value === true ? { deleted: bool } : rules
      if (Object.keys(row.fields).length !== Object.keys(required).length) invalid()
      for (const [key, valid] of Object.entries(required)) {
        const c = row.fields[key]
        if (!c || Object.keys(c).length!==3 || !count(c.clock) || !c.clock || !id(c.device) || !valid(c.value)) invalid()
      }
    }
    return seen
  }
  const projects = check(board.projects, projectFields)
  check(board.tickets, ticketFields)
  const referenced = new Set<string>()
  for (const {fields:f} of board.tickets) {
    if (f.deleted.value) continue
    if (!projects.has(String(f.projectId.value))) invalid()
    for (const pic of (f.images.value || []) as TicketImage[]) referenced.add(pic.id)
  }
  for (const [key,data] of Object.entries(board.pictures)) {
    if (!referenced.has(key) || !pictureId(key) || !count(data) || data < 8 || data > 32*1024*1024) invalid()
  }
}

const compare = (a: string,b: string) => a === b ? 0 : a < b ? -1 : 1
const byId = (a: Row,b: Row) => compare(a.id,b.id)
const asMap = (rows: Row[]) => new Map(rows.map(r => [r.id,r]))
const equal = (a: unknown,b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

// Only fields changed since the previous local snapshot advance their logical clocks.
// A status change on one machine does not overwrite a title edited on another.
export function mergeBoard(db: DatabaseSync, device: string, peers: BoardSnapshot[],
  threads: { projectId: string; projectName: string }[]): { board: BoardSnapshot; changed: boolean } {
  const meta = db.prepare('SELECT value FROM meta WHERE key=?')
  const save = db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)')
  const stored = String(meta.get('syncBoard')?.value || '')
  const last: BoardSnapshot = stored ? JSON.parse(stored) : {projects:[],tickets:[],seq:0,pictures:{}}
  const projects = asMap(last.projects), tickets = asMap(last.tickets)
  const initialSeq = Number(meta.get('seq')?.value || 0)
  let seq = Math.max(initialSeq,last.seq)
  let changed = false
  function edit(row: Row, key: string, value: unknown): void {
    const prev = row.fields[key]
    if (!prev || !equal(prev.value,value)) {
      row.fields[key] = {value,clock:Math.max(prev?.clock || 0,row.fields.deleted?.clock || 0)+1,device}
    }
  }
  function record(map: Map<string,Row>, key: string, data: Record<string,unknown>, fields: object): void {
    const row = map.get(key) || {id:key,fields:{}}
    for (const k of Object.keys(fields)) edit(row,k,data[k] ?? null)
    map.set(key,row)
  }
  const localProjects = db.prepare('SELECT * FROM projects ORDER BY position,id').all()
  const present = new Set(localProjects.map(p => p.id))
  for (const p of localProjects) record(projects,String(p.id),{...p,deleted:false},projectFields)
  for (const p of projects.values()) if (!present.has(p.id)) edit(p,'deleted',true)
  const local = new Map<string,{ticket:Ticket; deleted:boolean}>()
  for (const r of db.prepare('SELECT * FROM tickets').all()) {
    const key = String(r.id)
    if (r.deleted_at !== null && !tickets.has(key)) continue
    const ticket: Ticket = JSON.parse(String(r.data))
    local.set(key,{ticket,deleted:r.deleted_at !== null})
    if (r.deleted_at === null) record(tickets,key,{...ticket,deleted:false},ticketFields)
    else edit(tickets.get(key)!,'deleted',true)
  }
  function combine(map: Map<string,Row>, rows: Row[]): void {
    for (const r of rows) {
      const row = map.get(r.id) || {id:r.id,fields:{} as Row['fields']}
      // A restore begins a new lifetime. An old peer may still have very high
      // field counters from before the deletion, but it cannot edit the restored card.
      if (map === tickets && row.fields.deleted) {
        const generation = r.fields.deleted.clock - row.fields.deleted.clock
        if (generation < 0) continue
        if (generation > 0) row.fields = {}
      }
      for (const [key,cell] of Object.entries(r.fields)) {
        const old = row.fields[key]
        const rank = (v: unknown) => key === 'name' && r.id === 'default' && v === 'Общий' ? 0 : 1
        if (!old || (cell.clock-old.clock || rank(cell.value)-rank(old.value) || compare(cell.device,old.device)) > 0) {
          row.fields[key] = {value:cell.value,clock:cell.clock,device:cell.device}
        }
      }
      map.set(row.id,row)
    }
  }
  for (const peer of peers) {
    seq = Math.max(seq,peer.seq)
    combine(projects,peer.projects)
    combine(tickets,peer.tickets)
  }
  // Old clients provide only the name in the chat. Never revive a retired project for a stale chat.
  for (const t of threads) if (!projects.has(t.projectId)) {
    record(projects,t.projectId,{name:t.projectName,position:projects.size,deleted:false},projectFields)
  }
  const sorted = [...tickets.values()].sort(byId)
  for (const row of sorted) {
    const f = row.fields
    if (f.deleted.value) { row.fields = {deleted:f.deleted}; continue }
    const p = projects.get(String(f.projectId.value))
    if (!p) throw Error('Не найден проект тикета.')
    edit(p,'deleted',false)
    seq = Math.max(seq,Number(String(f.key.value).slice(2)))
  }
  const ordered = [...projects.values()].sort((a,b)=>Number(a.fields.position.value)-Number(b.fields.position.value) || byId(a,b))
  if (ordered.length && ordered.every(p=>p.fields.deleted.value)) edit(ordered[0],'deleted',false)
  const live = ordered.filter(p=>!p.fields.deleted.value)
  live.forEach((p,i)=>edit(p,'position',i))
  if (!equal(localProjects,live.map(p=>({id:p.id,name:p.fields.name.value,position:p.fields.position.value})))) {
    db.exec('DELETE FROM projects')
    const put = db.prepare('INSERT INTO projects(id,name,position) VALUES(?,?,?)')
    live.forEach((p,i)=>put.run(p.id,String(p.fields.name.value),i))
    if (live.length && !live.some(p=>p.id === meta.get('activeProjectId')?.value)) save.run('activeProjectId',live[0].id)
    changed = true
  }
  const keys = new Set<string>()
  const put = db.prepare('INSERT OR REPLACE INTO tickets(id,data,deleted_at) VALUES(?,?,?)')
  const history = db.prepare('INSERT INTO ticket_history(ticket_id,at,action,data) VALUES(?,?,?,?)')
  const pictures: Record<string,number> = Object.create(null)
  const image = db.prepare('SELECT length(png) AS size FROM images WHERE id=?')
  const now = Date.now()
  for (const row of sorted) {
    const old = local.get(row.id)
    const f = row.fields
    const deleted = !!f.deleted.value
    if (deleted && (!old || old.deleted)) continue
    const data: Record<string,unknown> = {...(old?.ticket || {id:row.id,sentTo:[]})}
    if (!deleted) {
      // Concurrent offline creates may use the same human-readable number. IDs never change.
      if (keys.has(String(f.key.value))) edit(row,'key','T-'+String(++seq).padStart(3,'0'))
      keys.add(String(f.key.value))
      for (const key of Object.keys(ticketFields)) {
        if (key === 'deleted') continue
        if (f[key].value === null) delete data[key]
        else data[key] = f[key].value
      }
      for (const pic of (data.images as TicketImage[] || [])) {
        if (pictures[pic.id]) continue
        const size = Number(image.get(pic.id)?.size || last.pictures[pic.id] ||
          peers.find(p=>Object.hasOwn(p.pictures,pic.id))?.pictures[pic.id])
        if (size) pictures[pic.id] = size
      }
    }
    if (old && old.deleted === deleted && equal(old.ticket,data)) continue
    const json = JSON.stringify(data)
    put.run(row.id,json,deleted ? now : null)
    history.run(row.id,now,deleted ? 'delete' : !old ? 'create' : old.deleted ? 'restore' : 'update',json)
    changed = true
  }
  if (seq !== initialSeq) { save.run('seq',String(seq)); changed = true }
  const state = {seq,projects:ordered.sort(byId),tickets:sorted}
  const board = {...state,pictures}
  validateBoard(board)
  const json = JSON.stringify(board)
  if (stored !== json) {
    save.run('syncBoard',json)
    db.exec('UPDATE sync_revision SET n=n+1')
  }
  return {board,changed}
}

// Keep full PNGs out of the frequently exchanged history. Only IDs referenced by
// live tickets are eligible for the authenticated attachment transport.
export function readPicture(db: DatabaseSync, id: string, offset:number, length:number): Buffer | undefined {
  const part = db.prepare('SELECT substr(png,?,?) AS bytes FROM images WHERE id=?').get(offset+1,length,id)?.bytes
  if (part instanceof Uint8Array && part.length === length) return Buffer.from(part)
}

export function storePicture(db:DatabaseSync, id:string, size:number, png:Buffer):void {
  if (!pictureId(id) || png.length !== size || png.subarray(0,8).toString('hex') !== '89504e470d0a1a0a') invalid()
  db.prepare('INSERT OR IGNORE INTO images(id,png,created_at) VALUES(?,?,?)').run(id,png,Date.now())
}
