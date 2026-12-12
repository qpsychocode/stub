import { randomBytes, randomUUID } from 'node:crypto'
import { writeFileSync, unlinkSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import type { BoardData } from '../shared/board-rebase'
import type { Ticket, TicketStatus } from '../shared/contract'
type Store = {
  readBoard():BoardData
  editBoard<T>(edit:(board:BoardData)=>T):T
}

const statuses = ['todo','doing','done'] as const
const limit = 64 * 1024
const discovery = {
  name:'STUB Ticket API', version:1, statuses,
  routes:{
    'GET /tickets':'List this project. Optional ?status=todo|doing|done',
    'GET /tickets/:key':'Look up by T-001 or id',
    'POST /tickets':{title:'New task', body:'Details', status:'todo'},
    'PATCH /tickets/:key':{status:'doing', position:0}
  },
  fields:'title (required on create), body, status, position (zero-based in target column, default append on move). PATCH accepts ifUpdatedAt from GET for conflict detection.'
}

class ApiError extends Error {
  readonly status:number
  constructor(status:number, message:string) { super(message); this.status = status }
}

function project(board:BoardData, id:string) {
  const p = board.projects.find(item=>item.id === id)
  if (!p) throw new ApiError(404,'Project not found')
  return {id:p.id,name:p.name}
}

function find(tickets:Ticket[], key:unknown) {
  if (typeof key !== 'string' || !key) throw new ApiError(400,'Expected ticket key or id')
  const matches = tickets.filter(t=>t.id === key || t.key === key)
  if (!matches.length) throw new ApiError(404,'Ticket not found')
  if (matches.length > 1) throw new ApiError(409,'Ambiguous ticket key. Use id')
  return matches[0]
}

function view({id,key,title,body,status,createdAt,updatedAt}: Ticket) {
  return {id,key,title,body,status,createdAt,updatedAt}
}

function column(value:unknown):TicketStatus {
  const status = statuses.find(s=>s === value)
  if (!status) throw new ApiError(400,'Expected status todo, doing or done')
  return status
}

function ordered(a:Ticket,b:Ticket) {
  return a.order-b.order || a.createdAt-b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

function fields(data:unknown) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError(400,'Expected a JSON object')
  return data as Record<string,unknown>
}

function nextKey(board:BoardData) {
  // Imported boards can have a sequence lower than an existing card number.
  for (const ticket of board.tickets) {
    if (/^T-\d{1,14}$/.test(ticket.key)) board.seq = Math.max(board.seq,Number(ticket.key.slice(2)))
  }
  if (!Number.isSafeInteger(board.seq) || board.seq >= 99999999999999) throw new ApiError(409,'Invalid ticket sequence')
  return 'T-' + String(++board.seq).padStart(3,'0')
}

// The chat command and REST endpoints share field validation and atomic edits.
function change(board:BoardData, projectId:string, data:unknown) {
  const edit = fields(data)
  if (Object.keys(edit).some(k=>!['key','title','body','status','position','ifUpdatedAt'].includes(k)))
    throw new ApiError(400,'Unknown field. See GET /v1')
  const {key,title,body,position,ifUpdatedAt} = edit
  const tickets = board.tickets.filter(t=>t.projectId === projectId)
  const old = key === undefined ? undefined : find(tickets,key)
  if ((!old || title !== undefined) && (typeof title !== 'string' || !title.trim() || title.length > 500))
    throw new ApiError(400,'Expected nonempty title up to 500 characters')
  if (body !== undefined && typeof body !== 'string') throw new ApiError(400,'Expected body as text')
  if (ifUpdatedAt !== undefined) {
    if (!old || !Number.isSafeInteger(ifUpdatedAt)) throw new ApiError(400,'Expected ifUpdatedAt on an existing ticket')
    if (ifUpdatedAt !== old.updatedAt) throw new ApiError(409,'Ticket changed. Read it again')
  }
  if ([title,body,position,edit.status].every(v=>v === undefined)) throw new ApiError(400,'No changes supplied')
  const status = edit.status === undefined ? old?.status ?? 'todo' : column(edit.status)
  const now = Date.now()
  const t:Ticket = old ?? {
    id:randomUUID(), projectId, key:nextKey(board), title:'', body:'',
    status, order:0, source:'manual', createdAt:now, updatedAt:now, sentTo:[]
  }
  if (!old || t.status !== status || position !== undefined) {
    const lane = tickets.filter(other=>other.id !== t.id && other.status === status).sort(ordered)
    const index = position === undefined ? lane.length : position
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > lane.length)
      throw new ApiError(400,'Position outside target column')
    lane.splice(index,0,t)
    lane.forEach((card,i)=>{ card.order = i })
  }
  if (status === 'doing' && old?.status !== status) { t.agentOff = true; t.startedAt = now }
  t.status = status
  if (typeof title === 'string') t.title = title.trim()
  if (typeof body === 'string') t.body = body
  if (old) t.updatedAt = Math.max(now,t.updatedAt+1)
  else board.tickets.push(t)
  return view(t)
}

async function parseBody(req:IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new ApiError(415,'Use application/json')
  const chunks:Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new ApiError(413,'Request exceeds 64 KiB')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw new ApiError(400,'Invalid JSON') }
}

export class TicketApi {
  private grants = new Map<string,string>()
  private url = ''
  private descriptor = ''
  private discoveryKey = randomBytes(24).toString('hex')
  private connecting = false
  private nextConnect = 0
  private server = createServer({requestTimeout:10000,headersTimeout:5000}, async (req,res)=>{
    res.setHeader('Content-Type','application/json; charset=utf-8')
    res.setHeader('Cache-Control','no-store')
    try {
      if (!this.url || req.headers.host !== new URL(this.url).host || req.headers.origin !== undefined ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'none'))
        throw new ApiError(403,'Local clients only')
      if (req.method === 'POST' && req.url === '/v1/connect') {
        if (req.headers['x-stub-discovery'] !== this.discoveryKey) throw new ApiError(403,'Read ticket-api.json first')
        const {name} = fields(await parseBody(req))
        if (typeof name !== 'string' || !/^[\p{L}\p{N} ._()-]{1,60}$/u.test(name) || !name.trim())
          throw new ApiError(400,'Use a short client name')
        if (this.connecting || Date.now() < this.nextConnect) throw new ApiError(429,'Try later')
        this.connecting = true
        try {
          const board = this.store.readBoard()
          const target = project(board,board.activeProjectId)
          if (!await this.approve(name,target.name) || res.destroyed || !this.url) throw new ApiError(403,'Connection declined')
          const grant = this.grant(target.id)
          const ttl = 15*60*1000
          const timer = setTimeout(grant.revoke,ttl)
          timer.unref()
          res.end(JSON.stringify({token:grant.env.STUB_API_TOKEN,expiresAt:Date.now()+ttl,project:target}))
        } finally {
          this.connecting = false
          this.nextConnect = Date.now()+10000
        }
        return
      }
      const auth = req.headers.authorization || ''
      const id = this.grants.get(auth)
      if (!id) throw new ApiError(401,'Use Authorization: Bearer $STUB_API_TOKEN')
      const path = req.url || ''
      const match = /^\/v1\/tickets(?:\/([\w-]{1,100}))?\/?(?:\?.*)?$/.exec(path)
      const key = match?.[1]
      if (req.method === 'GET') {
        const board = this.store.readBoard()
        const info = project(board,id)
        if (/^\/v1\/?$/.test(path)) return void res.end(JSON.stringify({...discovery,project:info}))
        if (!match) throw new ApiError(404,'See GET /v1')
        const tickets = board.tickets.filter(t=>t.projectId === id)
        if (key) return void res.end(JSON.stringify(view(find(tickets,key))))
        const query = new URL(path,this.url).searchParams
        const status = query.has('status') ? column(query.get('status')) : undefined
        const list = tickets.filter(t=>!status || t.status === status)
          .sort((a,b)=>statuses.indexOf(a.status)-statuses.indexOf(b.status) || ordered(a,b))
        return void res.end(JSON.stringify({tickets:list.map(view)}))
      }
      if (!match || path.includes('?')) throw new ApiError(404,'See GET /v1')
      if (req.method !== (key ? 'PATCH' : 'POST')) throw new ApiError(405,'See GET /v1')
      const body = fields(await parseBody(req))
      // A process may have exited or its grant expired while the body was streaming.
      if (this.grants.get(auth) !== id) throw new ApiError(401,'Session ended')
      if ('key' in body) throw new ApiError(400,'Use the URL to specify the ticket')
      const [ticket] = this.apply(id,[{...body,key}])
      res.statusCode = key ? 200 : 201
      res.end(JSON.stringify(ticket))
    } catch (e) {
      res.statusCode = e instanceof ApiError ? e.status : 500
      res.end(JSON.stringify({error:e instanceof ApiError ? e.message : 'Ticket API unavailable'}))
    }
  })

  private readonly store:Store
  private readonly changed:()=>void
  private readonly approve:(name:string,projectName:string)=>Promise<boolean>

  constructor(store:Store, changed:()=>void, approve:(name:string,projectName:string)=>Promise<boolean>) {
    this.store = store
    this.changed = changed
    this.approve = approve
  }

  listen(descriptor:string):Promise<void> {
    return new Promise((resolve,reject)=>{
      this.server.once('error',reject)
      this.server.listen(0,'127.0.0.1',()=>{
        const address = this.server.address()
        if (!address || typeof address === 'string') return reject(Error('Invalid API address'))
        this.url = 'http://127.0.0.1:' + address.port + '/v1'
        // Discovery only grants permission to ask the user. Never persist a bearer.
        try {
          writeFileSync(descriptor,JSON.stringify({
            ...discovery,url:this.url,
            connect:{method:'POST',url:this.url+'/connect',headers:{'X-STUB-Discovery':this.discoveryKey,'Content-Type':'application/json'},
              body:{name:'Your agent name'},usage:'Ask the user to select a project in STUB. After approval, use the returned token as Authorization: Bearer <token> for 15 minutes. Never print it.'}
          },null,2),{mode:0o600})
          this.descriptor = descriptor
        } catch { console.warn('Ticket API discovery file unavailable') }
        resolve()
      })
    })
  }

  grant(projectId?:string) {
    const env:Record<string,string> = {}
    if (!projectId || !this.url) return {env,revoke:()=>{}}
    const token = randomBytes(32).toString('hex')
    const auth = 'Bearer ' + token
    this.grants.set(auth,projectId)
    Object.assign(env,{STUB_API_URL:this.url,STUB_API_TOKEN:token,STUB_PROJECT_ID:projectId})
    return {env,revoke:()=>{ this.grants.delete(auth) }}
  }

  apply(projectId:string, actions:unknown) {
    if (!Array.isArray(actions) || !actions.length || actions.length > 20 || Buffer.byteLength(JSON.stringify(actions)) > limit)
      throw new ApiError(400,'Expected 1–20 ticket actions within 64 KiB')
    const result = this.store.editBoard(board=>{
      project(board,projectId)
      return actions.map(action=>change(board,projectId,action))
    })
    this.changed()
    return result
  }

  close() {
    this.url = ''
    this.grants.clear()
    if (this.descriptor) {
      try { unlinkSync(this.descriptor) } catch { /* Replaced on the next launch. */ }
      this.descriptor = ''
    }
    this.server.close()
    this.server.closeAllConnections()
  }
}
