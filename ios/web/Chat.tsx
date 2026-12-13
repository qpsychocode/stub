import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MarkdownBody, type LinkRenderer } from '../../src/ui/MarkdownBody'
import { ArrowLeft, ArrowUp, CircleStop, GitBranchPlus, MessageSquareText, Pencil, RotateCw, SendHorizontal, Ticket, Trash2 } from 'lucide-react'
import type { PhoneQueueRequest, PhoneTurn } from '@shared/remote'
import { date } from './components'
import { message, uuid, type Workspace } from './connection'

export type ChatTarget = { id:string; create?:boolean; ticket?:string }

function Code({text,lang}:{text:string;lang?:string}) {
  const label = lang?.trim().split(/\s+/)[0]?.slice(0,40)
  return <div className="code-sample">
    {label && <div>{label}</div>}
    <pre tabIndex={0}><code>{text}</code></pre>
  </div>
}

// Keep links selectable and show their destination. Do not fetch a remote
// image, navigate the native bridge or expose desktop file operations.
const reference: LinkRenderer = ({text,href}) => <span className="reference">
  {text || href}{text && text!==href && /^https?:\/\//i.test(href) && <> ({href})</>}
</span>

const Answer = memo(function Answer({text}:{text:string}) {
  return <div className="answer"><MarkdownBody text={text} code={Code} link={reference}/></div>
})

function QueueRow({app,turn,activeId,fail,notice}:{
  app:Workspace;turn:PhoneTurn;activeId:string;fail:(text:string)=>void;notice:(text:string)=>void
}) {
  const {board}=app
  const {queue}=turn
  const [draft,setDraft]=useState(turn.message)
  const [confirm,ask]=useState<{action:'remove'|'interrupt'|'steer';activeId:string}>()
  const disabled=app.saving || app.link!=='online'
  const text=<div className="queue-message">{turn.message}</div>
  if(!queue || !board) return <li>{text}<small>Управление на компьютере</small></li>
  const pending=confirm && (confirm.action==='remove' || (confirm.activeId===activeId && confirm.action===queue.now))
    ? confirm.action : undefined
  const run=async (action:PhoneQueueRequest['action'])=>{
    if(disabled) return
    fail('')
    notice('')
    try {
      await app.write({kind:'queue',agentAccess:board.agentAccess,project:board.project,thread:board.thread,
        turn:turn.id,version:queue.version,action,activeId,confirmStop:action==='interrupt',message:action==='save'?draft:undefined})
      ask(undefined)
      if(action==='steer') notice('Агент принял уточнение')
      if(action==='fork') notice('Сообщение отправлено в новую подсессию')
      if(action==='interrupt') notice('Задача остановлена. Сообщение отправлено в этот чат.')
      if(action==='start') notice('Задача запущена вне очереди')
      if(action==='remove') notice('Задача удалена из очереди')
    } catch(e) {fail(message(e))}
  }
  if(queue.editing) return <li>
    <textarea autoFocus aria-label="Текст задачи" rows={2} maxLength={16000} readOnly={app.saving}
      value={draft} onChange={e=>setDraft(e.target.value)}
      onKeyDown={e=>{
        if(e.nativeEvent.isComposing || (e.key!=='Escape' && !(e.key==='Enter' && (e.ctrlKey || e.metaKey)))) return
        e.preventDefault()
        if(e.key==='Escape' || draft.trim()) void run(e.key==='Escape'?'cancel':'save')
      }}/>
    <div className="queue-actions">
      <button className="action" disabled={disabled} onClick={()=>void run('cancel')}>Отмена</button>
      <button className="action" disabled={disabled || !draft.trim()} onClick={()=>void run('save')}>Сохранить</button>
    </div>
  </li>
  return <li>{text}
    {pending ? <>
      <p>{pending==='remove'?'Удалить задачу из очереди?':pending==='interrupt'
        ?'Агент не принимает уточнения. Остановить текущую задачу и отправить сообщение в этот чат? Частичный ответ сохранится.'
        :'Передать текст работающему агенту как уточнение с настройками текущей задачи?'}</p>
      <div className="queue-actions">
        <button className="action" onClick={()=>ask(undefined)}>Отмена</button>
        <button className="action danger" disabled={disabled} onClick={()=>void run(pending)}>
          {pending==='remove'?'Удалить':pending==='interrupt'?'Остановить и отправить':'Уточнить сейчас'}
        </button>
      </div>
    </> : <div className="queue-actions">
      <button className="icon" title="Отправить сейчас" aria-label="Отправить сейчас" disabled={disabled || !queue.now} onClick={()=>{
        if(queue.now==='start') void run('start')
        else if(queue.now) ask({action:queue.now,activeId})
      }}><SendHorizontal size={17}/></button>
      {queue.fork && <button className="icon" disabled={disabled} title="В новую подсессию" aria-label="В новую подсессию" onClick={()=>void run('fork')}><GitBranchPlus size={17}/></button>}
      <button className="icon" disabled={disabled} title="Редактировать" aria-label="Редактировать задачу" onClick={()=>void run('edit')}><Pencil size={17}/></button>
      <button className="icon" disabled={disabled} title="Удалить" aria-label="Удалить из очереди" onClick={()=>ask({action:'remove',activeId})}><Trash2 size={18}/></button>
    </div>}
  </li>
}

export function Conversation({app,target,close,connection,sent}:{
  app:Workspace;target:ChatTarget;close:()=>void;connection:()=>void;sent:()=>void
}) {
  const {board,link,selection,saving} = app
  const thread = board?.threads.find(t=>t.id===target.id)
  const ticket = board?.tickets.find(t=>t.id===(thread?.ticketId || target.ticket))
  const turns = board?.thread === target.id ? board.turns : []
  const active = thread?.running
  const queue = turns.filter(turn=>turn.status==='queued')
  const queueSize = board?.thread===target.id ? board.queued ?? queue.length : 0
  const queueing = !!active || queue.length>0
  const restricted = !!active && !thread?.canStop
  const online = link === 'online'
  const [text,setText] = useState('')
  const [error,setError] = useState('')
  const [notice,setNotice] = useState('')
  useEffect(()=>{
    if(!notice) return
    const timer=window.setTimeout(()=>setNotice(''),4000)
    return ()=>window.clearTimeout(timer)
  },[notice])
  const pending = useRef<{id:string; text:string}>()
  const draftAccess = useRef('')
  const [confirm,setConfirm] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const bottom = useRef(true)
  const priorHeight = useRef(0)
  const input = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(()=>{
    const el = scroll.current
    if (!el) return
    if (priorHeight.current) {
      el.scrollTop += el.scrollHeight - priorHeight.current
      priorHeight.current = 0
    } else if (bottom.current) el.scrollTop = el.scrollHeight
  },[board])
  useLayoutEffect(()=>{
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(140,el.scrollHeight)+'px'
  },[text])
  useEffect(()=>{
    const resize = () => { if (bottom.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight }
    window.visualViewport?.addEventListener('resize',resize)
    return ()=>window.visualViewport?.removeEventListener('resize',resize)
  },[])
  useEffect(()=>{
    // A lost response can be followed by a sync containing the accepted
    // turn. Acknowledge it without submitting it again or clearing newer text.
    const attempt = pending.current
    if (!saving && attempt && turns.some(t=>t.id===attempt.id)) {
      pending.current = undefined
      setText(current=>current===attempt.text?'':current)
      setError('')
      setConfirm(false)
      bottom.current = true
      sent()
    }
  },[saving,turns,sent])
  async function send() {
    if (!text.trim() || !board?.agentAccess || saving || !online || restricted) return
    if (draftAccess.current && draftAccess.current !== board.agentAccess) {
      draftAccess.current = board.agentAccess
      setError('Профиль изменился. Нажмите ещё раз, чтобы отправить сообщение агенту «'+board.agent+'».')
      return
    }
    if (pending.current?.text !== text) pending.current = {id:uuid(),text}
    setError('')
    try {
      await app.write({kind:'send',id:pending.current.id,agentAccess:board.agentAccess,project:board.project,
        thread:target.id,create:target.create,ticket:target.ticket,message:text})
      pending.current = undefined
      setText('')
      setConfirm(false)
      bottom.current = true
      sent()
    } catch (e) { setError(message(e)) }
  }
  async function stop() {
    if (!board || !active) return
    setError('')
    try { await app.write({kind:'stop',agentAccess:board.agentAccess,project:board.project,thread:target.id,turn:active}) }
    catch (e) { setError(message(e)) }
  }
  return <main className="conversation">
    <header className="top">
      <button className="icon" onClick={()=>text.trim()?setConfirm(true):close()} disabled={saving} aria-label="К чатам"><ArrowLeft/></button>
      <div className="chat-name"><h2>{thread?.title || ticket?.key || 'Новый чат'}</h2>
        <span>{active?'Агент работает':board?.agent||'Только чтение'}</span>
      </div>
      <button className="icon" aria-label="Подключение" onClick={connection}><span className={'dot '+link}/></button>
    </header>
    {ticket && <div className="linked"><Ticket size={16}/><span>{ticket.key} · {ticket.title}</span></div>}
    {!online && <button className="warning" onClick={app.refresh}><RotateCw size={15}/>{link==='large'?'Объём данных слишком большой':'Нет связи · повторить'}</button>}
    <div className="history" ref={scroll} onScroll={e=>{
      const el = e.currentTarget
      bottom.current = el.scrollHeight-el.scrollTop-el.clientHeight < 60
    }}>
      {board?.earlier && board.thread===target.id && (selection.limit<120 ?
        <button className="action more" onClick={()=>{
          priorHeight.current = scroll.current?.scrollHeight || 0
          app.select({...selection,limit:selection.limit+20})
        }}>Показать предыдущие сообщения</button> : <p>Вся история доступна на компьютере</p>)}
      {!turns.length && <div className="empty">
        <MessageSquareText size={36}/>
        <h2>{target.create?'Новое сообщение':!thread?'Чат недоступен':board?.thread===target.id?'Здесь пока пусто':online?'Загрузка…':'История не загружена'}</h2>
        {!online && !target.create && board?.thread!==target.id && <p>Подключитесь к компьютеру, чтобы прочитать этот чат.</p>}
        {target.create && <p>{ticket?'Агент получит данные этого тикета.':'Агент выполнит задачу на компьютере в выбранном проекте.'}</p>}
      </div>}
      {turns.filter(turn=>turn.status!=='queued').map(turn=><article key={turn.id} className="turn">
        {turn.message && turn.kind!=='continuation' && <div className="sent">{turn.message}</div>}
        <div className="turn-meta"><b>{turn.accountName}</b><span>{date(turn.created)}</span></div>
        {turn.model && <small className="model">{turn.model}</small>}
        {turn.clipped && <p>Длинное сообщение сокращено. Полный текст на ПК.</p>}
        {!!turn.progress?.length && <ul className="phone-progress" aria-label="Ход работы" aria-live="polite">
          {turn.progress.map((line,i)=><li key={i}>{line}</li>)}
        </ul>}
        {turn.reply && <Answer text={turn.reply}/>}
        {turn.status==='running' && !turn.progress?.length && <span className="waiting"><i/>
          {turn.reply?'Пишет ответ…':'Ожидание ответа агента…'}</span>}
        {turn.status==='interrupted' && <p className="notice">Остановлено</p>}
        {turn.status==='error' && <p className="error">Агент завершился с ошибкой. Подробности в STUB на ПК.</p>}
      </article>)}
    </div>
    <div className="composer">
      {error && <div role="alert" className="error">{error}</div>}
      {notice && <small role="status">{notice}</small>}
      {!!queue.length && <details className="phone-queue">
        <summary>В очереди · {queueSize}{queue[0].queuePaused && ' · Пауза на ПК'}{queue.some(t=>t.queue?.editing) && ' · Идёт правка'}</summary>
        <ol start={queueSize-queue.length+1}>{queue.map(turn=><QueueRow key={turn.id+':'+turn.queue?.version}
          app={app} turn={turn} activeId={active || ''} fail={setError} notice={setNotice}/>)}</ol>
      </details>}
      {active && thread?.canStop && <button className="action stop" disabled={!online||saving} onClick={()=>void stop()}>
        <CircleStop size={17}/>Остановить агента</button>}
      {!board?.agent ? <button className="secondary" onClick={connection}>Как включить управление агентом?</button> :
        restricted ? <p className="notice">В этом чате работает другой профиль. Остановить его можно на компьютере.</p> :
        !target.create && !thread ? <button className="secondary" onClick={close}>Вернуться к чатам</button> :
        <form onSubmit={e=>{e.preventDefault();void send()}}>
          <textarea ref={input} aria-label="Сообщение" rows={1} placeholder={queueing?'Следующая задача':'Сообщение агенту'} maxLength={16000}
            value={text} readOnly={saving} onChange={e=>{
              if (!text.trim()) draftAccess.current = board.agentAccess
              setText(e.target.value)
              setError('')
            }}
            onKeyDown={e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();void send()}}}/>
          <button type="submit" className={queueing?'plus queue-submit':'plus'} aria-label={queueing?'В очередь':'Отправить'}
            disabled={!online||saving||!text.trim()}>{queueing?'В очередь':<ArrowUp size={22}/>}</button>
        </form>}
      {confirm && <div className="discard"><button className="action" onClick={()=>setConfirm(false)}>Продолжить</button>
        <button className="action danger" onClick={close}>Удалить черновик</button></div>}
    </div>
  </main>
}
