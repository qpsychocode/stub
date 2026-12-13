import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronRight, Clock3, MessageSquare, RefreshCw, ShieldCheck, Unplug, X } from 'lucide-react'
import type { PhoneTicket } from '@shared/remote'
import { message, native, uuid, type Workspace } from './connection'

export const labels = {todo:'Новые',doing:'В работе',done:'Готово'} as const
export const lanes = ['todo','doing','done'] as const
export function date(value:number) {
  const d = new Date(value)
  return d.toLocaleDateString('ru-RU',{day:'numeric',month:'short'}) + ' · ' +
    d.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})
}

export function Sheet({title,children,close}:{title:string;children:ReactNode;close:()=>void}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const dialog = ref.current!
    dialog.showModal()
    return ()=>dialog.close()
  },[])
  return <dialog ref={ref} aria-label={title} onCancel={e=>{ e.preventDefault(); close() }}
    onClick={e=>{if(e.target === e.currentTarget) close()}}>
    <div className="sheet">
      <header><h2>{title}</h2><button aria-label="Закрыть" className="icon" onClick={close}><X size={21}/></button></header>
      {children}
    </div>
  </dialog>
}

export function ConnectionPanel({app,address,close,disconnect,replace}:{
  app:Workspace;address:string;close:()=>void;disconnect:()=>void;replace:()=>void
}) {
  const [confirm,setConfirm] = useState(false)
  const [error,setError] = useState('')
  const [checked,setChecked] = useState<number>()
  async function forget() {
    try { await native({action:'forget'}); disconnect() }
    catch (e) { setError(message(e)) }
  }
  return <Sheet title="Remote Control" close={close}>
    <div className="device">
      <ShieldCheck size={26}/>
      <div><b>{app.board?.computer || 'Компьютер'}</b><span>{address}</span></div>
      <span className={'dot '+app.link}/>
    </div>
    <dl>
      <div><dt>Синхронизация</dt><dd>{app.time ? date(app.time) : 'Нет данных'}</dd></div>
      <div><dt>Агент</dt><dd>{app.board?.agent || 'Только чтение чатов'}</dd></div>
    </dl>
    {confirm ? <>
      <p>Ключ и сохранённая копия доски будут удалены с iPhone. Для повторного подключения понадобится новый QR-код.</p>
      <button className="primary" onClick={()=>void forget()}>Удалить привязку</button>
      <button className="secondary" onClick={()=>setConfirm(false)}>Отмена</button>
    </> : <>
      <p>Для управления агентом выберите профиль в Remote Control на компьютере. Оставьте STUB запущенным.</p>
      {app.link==='offline' && <p>Если на компьютере изменился адрес, отсканируйте новый QR-код.</p>}
      <button className="secondary" disabled={app.saving} onClick={()=>{setChecked(app.time);app.refresh()}}><RefreshCw size={17}/>{checked!==undefined && app.time>checked && app.link==='online'?'На связи':'Обновить сейчас'}</button>
      <button className="row" disabled={app.saving} onClick={replace}>Новый QR-код<ChevronRight size={18}/></button>
      <button className="row danger" disabled={app.saving} onClick={()=>setConfirm(true)}>Отключить компьютер<Unplug size={18}/></button>
    </>}
    {error && <div role="alert" className="error">{error}</div>}
  </Sheet>
}

export function TicketEditor({app,ticket:initial,close,chat}:{
  app:Workspace;ticket?:PhoneTicket;close:()=>void;chat:(t:PhoneTicket)=>void
}) {
  const [ticket,setTicket] = useState(initial)
  const [title,setTitle] = useState(ticket?.title || '')
  const [body,setBody] = useState(ticket?.body || '')
  const [status,setStatus] = useState(ticket?.status || 'todo')
  const [error,setError] = useState('')
  const [id,setId] = useState(uuid)
  const [project] = useState(app.board!.project)
  const [discard,setDiscard] = useState(false)
  const attempt = useRef<Pick<PhoneTicket,'id'|'title'|'body'|'status'>>()
  const latest = ticket && app.board?.tickets.find(t=>t.id===ticket.id)
  const stale = ticket && ticket.updatedAt !== latest?.updatedAt
  const changed = title !== (ticket?.title || '') || body !== (ticket?.body || '') || status !== (ticket?.status || 'todo')
  const allowed = app.link==='online' && !app.saving && !!title.trim() && project === app.board?.project
  const canChat = ticket && (app.board?.agent || app.board?.threads.some(t=>t.ticketId===ticket.id))
  function loadLatest() {
    if (!latest || app.saving) return
    setTicket(latest)
    setTitle(latest.title)
    setBody(latest.body)
    setStatus(latest.status)
    setError('')
    attempt.current = undefined
  }
  useEffect(()=>{
    // Reconcile an edit that reached the desktop just before the connection
    // dropped. Never close the editor over a newer, unsent draft.
    const sent = attempt.current
    if (!sent || app.saving || app.link!=='online' || project!==app.board?.project) return
    const saved = app.board.tickets.find(t=>t.id===sent.id)
    if (!saved || saved.title!==sent.title || saved.body!==sent.body || saved.status!==sent.status) return
    if (title.trim()===sent.title && body===sent.body && status===sent.status) close()
    else {
      setTicket(saved)
      setId(uuid())
      setError('')
      attempt.current = undefined
    }
  },[app.board,app.link,app.saving,project,title,body,status,close])
  async function save(copy=false) {
    if (!allowed) return
    try {
      setError('')
      attempt.current = {id:copy||!ticket?id:ticket.id,title:title.trim(),body,status}
      await app.write({kind:'ticket',project,id,title,body,status,key:copy?undefined:ticket?.id,ifUpdatedAt:copy?undefined:ticket?.updatedAt})
      attempt.current = undefined
      close()
    } catch (e) { setError(message(e)) }
  }
  function exit() {
    if (app.saving) return
    if (changed) setDiscard(true)
    else close()
  }
  return <Sheet title={ticket?.key || 'Новый тикет'} close={exit}>
    {discard ? <>
      <p>Закрыть тикет и потерять несохранённые изменения?</p>
      <button className="primary" onClick={()=>setDiscard(false)}>Продолжить правку</button>
      <button className="secondary" onClick={close}>Не сохранять</button>
    </> : <>
      <label className="input-label">Заголовок
        <textarea rows={2} className="field title-input" maxLength={500} placeholder="Что нужно сделать?" readOnly={app.saving} value={title} onChange={e=>setTitle(e.target.value)}/>
      </label>
      <label className="input-label">Описание
        <textarea rows={5} className="field" placeholder="Детали задачи" readOnly={app.saving} value={body} onChange={e=>setBody(e.target.value)}/>
      </label>
      <div className="segments" aria-label="Статус" role="group">
        {lanes.map(l=><button key={l} disabled={app.saving} aria-pressed={status===l} onClick={()=>setStatus(l)}>{l==='todo'?'Новый':labels[l]}</button>)}
      </div>
      {ticket?.dueAt && <p className="due"><Clock3 size={15}/>{date(ticket.dueAt)}</p>}
      {app.link !== 'online' && <p role="status">Изменения можно отправить после восстановления связи.</p>}
      {stale && <div className="error" role="alert">
        {latest ? <><b>На компьютере уже другая версия</b><div>{latest.title} · {labels[latest.status]}</div><p>{latest.body}</p></> : 'Тикет удалён или перемещён.'}
        <div>Ваш текст остался в полях выше. Его можно сохранить отдельным тикетом.</div>
      </div>}
      {error && !stale && <div className="error" role="alert">{error}</div>}
      {stale && latest && <button className="secondary" disabled={app.saving} onClick={loadLatest}><RefreshCw size={17}/>Взять версию с ПК</button>}
      <button className="primary" disabled={!allowed || (!changed && !!ticket && !stale)} onClick={()=>void save(!!stale)}>
        <Check size={19}/>{app.saving ? 'Сохранение…' : stale ? 'Сохранить копию' : ticket ? 'Сохранить' : 'Создать тикет'}
      </button>
      {ticket && canChat && !changed && !stale &&
        <button className="secondary" onClick={()=>chat(ticket)}><MessageSquare size={18}/>Чат по тикету</button>}
    </>}
  </Sheet>
}
