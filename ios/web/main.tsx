import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Check, ChevronDown, ChevronRight, CircleCheck, CircleDashed, Clock3, Inbox, Laptop, MessageSquare, MessagesSquare, Pin, Plus, RefreshCw, Search, Ticket, WifiOff, X } from 'lucide-react'
import type { PhoneTicket } from '@shared/remote'
import { emptySelection, message, native, useWorkspace, uuid, type Session } from './connection'
import { Brand, PairScreen } from './PairScreen'
import { ConnectionPanel, date, labels, lanes, Sheet, TicketEditor } from './components'
import { Conversation, type ChatTarget } from './Chat'
import './style.css'

type Modal = 'connection'|'projects'|'new'|PhoneTicket
type Filter = 'all'|PhoneTicket['status']
const order = ['doing','todo','done'] as const

function Home({session,disconnect,replace}:{session:Session;disconnect:()=>void;replace:()=>void}) {
  const app = useWorkspace(session)
  const {board,link,selection,select,refresh,saving} = app
  const [tab,setTab] = useState<'tickets'|'chats'>('tickets')
  const [filter,setFilter] = useState<Filter>('all')
  const [modal,open] = useState<Modal>()
  const [search,setSearch] = useState(false)
  const [query,setQuery] = useState('')
  const [target,setTarget] = useState<ChatTarget>()
  const [error,setError] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const project = board?.projects.find(p=>p.id===board.project)
  const online = link === 'online'
  const tickets = tab==='tickets'
  const needle = query.trim().toLocaleLowerCase()
  const matches = (s:string)=>!needle || s.toLocaleLowerCase().includes(needle)
  const cards = board?.tickets.filter(t=>(filter==='all'||filter===t.status) && matches(t.key+' '+t.title+' '+t.body)) || []
  const threads = board?.threads.filter(t=>matches(t.title)) || []
  const count = board?.threads.filter(t=>t.running).length || 0
  useEffect(()=>{
    list.current?.scrollTo(0,0)
  },[project?.id,tab,filter,query])
  useEffect(()=>{
    if (target && (target.id!==selection.thread || link==='unauthorized')) setTarget(undefined)
    if (link==='unauthorized') open(current=>current==='connection'?current:undefined)
  },[target,selection.thread,link])
  const close = () => open(undefined)
  function showChat(chat:ChatTarget) {
    close()
    setTab('chats')
    setTarget(chat)
    select({...emptySelection(board?.project),thread:chat.id})
  }
  function changeTab(next:typeof tab) {
    setTab(next)
    setQuery('')
    setSearch(false)
    setError('')
  }
  function create() {
    if (tickets) open('new')
    else if (!board?.agent) open('connection')
    else showChat({id:uuid(),create:true})
  }
  async function toggle(ticket:PhoneTicket) {
    if (!board || saving || !online) return
    setError('')
    try {
      await app.write({kind:'ticket',project:board.project,id:uuid(),key:ticket.id,ifUpdatedAt:ticket.updatedAt,
        title:ticket.title,body:ticket.body,status:ticket.status==='done'?'todo':'done'})
    } catch (e) { setError(message(e)) }
  }
  const linkLabel = online ? board?.computer : link === 'checking' ? 'Подключение' : link === 'unauthorized' ? 'Нет доступа' : 'Нет связи'
  const showData = board && link!=='unauthorized' && (!selection.project || board.project===selection.project)
  const modals = modal==='connection' ? <ConnectionPanel app={app} address={session.address||''} close={close} disconnect={disconnect} replace={replace}/> :
    modal==='projects' && board ? <Sheet title="Проекты" close={close}>
      {board.projects.map(p=><button key={p.id} className="row" disabled={!online && p.id!==project?.id} onClick={()=>{
        select(emptySelection(p.id))
        setFilter('all')
        changeTab(tab)
        close()
      }}>{p.name}{p.id===project?.id && <Check size={18}/>}</button>)}
    </Sheet> :
    (modal==='new'||typeof modal==='object') && board ? <TicketEditor app={app} ticket={modal==='new'?undefined:modal} close={close} chat={t=>{
      const existing = board.threads.find(item=>item.ticketId===t.id&&!item.parentId)
      showChat({id:existing?.id || uuid(),ticket:t.id,create:!existing})
    }}/> : null

  if (target && board && link!=='unauthorized') return <>
    <Conversation app={app} target={target} key={target.id} connection={()=>open('connection')}
      sent={()=>setTarget({...target,create:false})} close={()=>{setTarget(undefined);select(emptySelection(board.project))}}/>
    {modals}
  </>
  return <main className="home">
    <header className="top"><Brand/>
      <button className="link" aria-label="Подключение" onClick={()=>open('connection')}>
        <span className={'dot '+link}/><span>{linkLabel}</span><Laptop size={16}/>
      </button>
    </header>
    {showData ? <>
      <div className="heading">
        <button className="project" aria-label="Выбрать проект" onClick={()=>open('projects')}>
          <h1>{project?.name||'Проекты'}</h1><ChevronDown size={20}/>
        </button>
        <button className="icon" aria-label={search?'Закрыть поиск':'Поиск'} onClick={()=>{setSearch(!search);setQuery('')}}>{search?<X/>:<Search size={20}/>}</button>
      </div>
      {search && <input className="field search" autoFocus aria-label="Поиск" type="search" placeholder={tickets?'Ключ или текст тикета':'Название чата'} value={query} onChange={e=>setQuery(e.target.value)}/>}
      {tickets && <div className="segments filter" aria-label="Фильтр тикетов" role="group">
        <button aria-pressed={filter==='all'} onClick={()=>setFilter('all')}>Все</button>
        {lanes.map(l=><button key={l} aria-pressed={filter===l} onClick={()=>setFilter(l)}>{labels[l]}</button>)}
      </div>}
      {!online && <button className="warning" onClick={refresh}><WifiOff size={16}/>{link==='checking'?'Подключение…':link==='large'?'Объём данных слишком большой':'Офлайн · '+date(app.time)}<RefreshCw size={15}/></button>}
      {error && <button role="alert" className="warning" onClick={()=>setError('')}>{error}<X size={14}/></button>}
      <div className="scroll" ref={list}>
        {tickets ? order.map(l=>{
          const group = cards.filter(t=>t.status===l)
          return !group.length ? null : <section key={l} data-lane={l}>
            <div className="group-name"><i/>{labels[l]}<span>{group.length}</span></div>
            {group.map(t=><div key={t.id} className="card">
              <button className="card-main" onClick={()=>open(t)}>
                <span className="card-meta">{t.key}{t.dueAt && <span data-late={t.dueAt<Date.now() && l!=='done'}><Clock3 size={12}/>{date(t.dueAt)}</span>}</span>
                <strong>{t.title}</strong>
                {t.body && <span className="summary">{t.body}</span>}
              </button>
              <button className="mark" aria-label={(l==='done'?'Вернуть в новые ':'Завершить ')+t.key}
                disabled={!online||saving} onClick={()=>void toggle(t)}>
                {l==='done'?<CircleCheck size={24}/>:l==='doing'?<CircleDashed size={23}/>:<span/>}
              </button>
            </div>)}
          </section>
        }) : <>
          <div className="group-name"><MessagesSquare size={16}/>Чаты<span>{threads.length}</span></div>
          {threads.map(thread=>{
            const ticket = board.tickets.find(t=>t.id===thread.ticketId)
            return <button key={thread.id} className="thread" onClick={()=>showChat({id:thread.id})}>
              {thread.pinned ? <Pin size={19}/> : <MessageSquare size={19}/>}
              <div><strong>{thread.title||ticket?.title||'Новый чат'}</strong>
                <span>{thread.running && <b>Работает · </b>}{ticket && ticket.key+' · '}{date(thread.updated)}</span>
              </div><ChevronRight size={17}/>
            </button>
          })}
          {!board.agent && <button className="agent-note" onClick={()=>open('connection')}>Чаты только для чтения. Как включить агента?<ChevronRight size={17}/></button>}
        </>}
        {!(tickets?cards.length:threads.length) && <div className="empty">
          <Inbox size={38} strokeWidth={1.5}/><h2>{needle?'Ничего не найдено':tickets?'Здесь пока нет тикетов':'Здесь пока нет чатов'}</h2>
          {needle?<button className="action" onClick={()=>setQuery('')}>Очистить поиск</button>:
            tickets&&filter!=='all'?<button className="action" onClick={()=>setFilter('all')}>Показать все тикеты</button>:
            online&&project&&(tickets||board.agent)?<button className="action" onClick={create}>{tickets?'Создать тикет':'Начать чат'}</button>:null}
        </div>}
      </div>
      <nav aria-label="Разделы">
        <button aria-pressed={tickets} onClick={()=>changeTab('tickets')}><Ticket size={21}/>Тикеты</button>
        <button className="plus" aria-label={tickets?'Новый тикет':'Новый чат'} onClick={create} disabled={!project||saving||!online}><Plus size={25}/></button>
        <button aria-pressed={!tickets} onClick={()=>changeTab('chats')}><MessagesSquare size={21}/>Чаты{count>0 && <span>{count}</span>}</button>
      </nav>
    </> : <div className="empty">
      {link==='checking'||link==='online' ? <div className="waiting"><i/>Синхронизация…</div> : <>
        <WifiOff size={36}/>
        <h2>{linkLabel}</h2><p>{message(link)}</p>
        <button className="primary" onClick={refresh}>Повторить</button>
        <button className="action" onClick={()=>open('connection')}>Настройки подключения</button>
      </>}
    </div>}
    {modals}
  </main>
}

function App() {
  const [session,setSession] = useState<Session>()
  const [replace,setReplace] = useState(false)
  const [error,setError] = useState('')
  const load = useCallback(async()=>{
    setError('')
    try { setSession(await native<Session>({action:'bootstrap'})) }
    catch (e) { setError(message(e)) }
  },[])
  const connected = useCallback((next:Session)=>{setReplace(false);setSession(next)},[])
  function cancelReplacement() {
    // The original boot snapshot might already have been invalidated by a revocation.
    setSession(undefined)
    setReplace(false)
    void load()
  }
  useEffect(()=>{void load()},[load])
  if (error) return <main className="empty"><Brand/><p>{error}</p><button className="action" onClick={()=>void load()}>Повторить</button></main>
  if (!session) return <main className="empty"><Brand/></main>
  if (replace||!session.paired) return <PairScreen connected={connected} back={replace?cancelReplacement:undefined}/>
  return <Home session={session} disconnect={()=>setSession({paired:false})} replace={()=>setReplace(true)}/>
}

function resize() {
  const screen = window.visualViewport
  if (!screen) return
  const style = document.documentElement.style
  style.setProperty('--height',Math.round(screen.height)+'px')
  style.setProperty('--top',Math.round(screen.offsetTop)+'px')
  document.documentElement.classList.toggle('keyboard',window.innerHeight-screen.height>100)
}
window.visualViewport?.addEventListener('resize',resize)
window.visualViewport?.addEventListener('scroll',resize)
resize()
createRoot(document.getElementById('root')!).render(<App/>)
