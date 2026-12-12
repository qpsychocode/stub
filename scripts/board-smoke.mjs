import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { liveTickets, writeTickets } from '../src/main/board-tickets.ts'
import { sameBoardValue, reuseBoardRows, rebaseBoard } from '../src/shared/board-rebase.ts'

const dir = mkdtempSync(join(tmpdir(),'stub-board-'))
const db = new DatabaseSync(join(dir,'test.db'))
const other = new DatabaseSync(join(dir,'test.db'))
try {
  db.exec(`PRAGMA trusted_schema = OFF;
    CREATE TABLE tickets (id TEXT PRIMARY KEY, data TEXT NOT NULL, deleted_at INTEGER);
    CREATE TABLE ticket_history (ticket_id TEXT, at INTEGER, action TEXT, data TEXT);`)
  function save(tickets, rollback = false) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const publish = writeTickets(db,tickets,'create')
      db.exec(rollback ? 'ROLLBACK' : 'COMMIT')
      if (!rollback) publish()
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  const changes = () => db.prepare('SELECT total_changes() AS n').get().n
  const actions = () => db.prepare('SELECT action FROM ticket_history WHERE ticket_id=? ORDER BY rowid').all('42').map(r=>r.action)
  const tickets = Array.from({length:1000},(_,i)=>({id:String(i),key:'T-'+i,projectId:'p',title:'Карточка '+i,body:'текст '.repeat(300),order:i,status:'todo',images:[{id:'sample',name:'1.png'}]}))
  save(tickets)
  const initial = changes()
  const copy = structuredClone(tickets)
  copy[2].images = [{name:'1.png',id:'sample'}]
  copy[3].optional = undefined
  assert(sameBoardValue(tickets,copy))
  assert(!sameBoardValue([1,2],[2,1]))
  assert(!sameBoardValue({a:null},{}))
  assert.equal(reuseBoardRows(tickets,copy),tickets)
  const reversed = reuseBoardRows(tickets,[...copy].reverse())
  assert.equal(reversed[0],tickets.at(-1))
  assert.equal(reversed.at(-1),tickets[0])
  save(copy)
  assert.equal(changes(),initial)
  copy[42].title = 'Изменено'
  const updated = reuseBoardRows(tickets,copy)
  assert.equal(updated[41],tickets[41])
  assert.notEqual(updated[42],tickets[42])
  save(copy)
  assert.equal(changes()-initial,2) // one card and one history row
  copy[42].order = 24
  save(copy)
  assert.equal(changes()-initial,3)
  assert.deepEqual(actions(),['create','update'])
  copy[42].images[0].name='changed.png'
  save(copy,true)
  assert.equal(liveTickets(db).get('42').images[0].name,'1.png')
  save(copy)
  assert.equal(liveTickets(db).get('42').images[0].name,'changed.png')
  save(copy.filter(t=>t.id!=='42'))
  assert(!liveTickets(db).has('42'))
  save(copy)
  assert.deepEqual(actions(),['create','update','update','delete','restore'])
  assert.throws(()=>save([...copy,copy[0]]),/Duplicate ticket/)
  const setTitle = "UPDATE tickets SET data=json_set(data,'$.title',?) WHERE id='42'"
  other.prepare(setTitle).run('peer')
  assert.equal(liveTickets(db).get('42').title,'peer')
  save(copy)
  db.prepare(setTitle).run('API')
  const board = {seq:1000,projects:[{id:'p',name:'Project'}],activeProjectId:'p',tickets:copy}
  const draft = structuredClone(board)
  draft.tickets[42].body = 'local'
  const incoming = {...board,tickets:[...liveTickets(db).values()]}
  const merged = rebaseBoard(board,draft,incoming)
  assert.equal(merged.tickets[42].title,'API')
  assert.equal(merged.tickets[42].body,'local')
  assert.equal(merged.tickets[43],incoming.tickets[43])
  save(merged.tickets)
  assert.equal(liveTickets(db).get('42').title,'API')
  console.log('Board OK: 1000 cards, single edit, order, rollback, restore, API and external writes')
} finally {
  other.close()
  db.close()
  rmSync(dir,{recursive:true,force:true})
}
