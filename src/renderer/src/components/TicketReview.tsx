import { useState,useEffect } from 'react'
import { Star } from 'lucide-react'
import type { ChatThread } from '@shared/chat'
import type { Ticket } from '@shared/contract'
import { api } from '../api'
import { tr } from '../lib/i18n'

export const priority = (id:string)=>localStorage.getItem('stub-star-'+id)==='1'
export function Priority({id}:{id:string}){
  const [star,set]=useState(()=>priority(id))
  const label=tr(star?'Снять приоритет':'В приоритет')
  return <button type="button" className="priority" aria-pressed={star} title={label} aria-label={label}
    onPointerDown={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()}
    onClick={e=>{ e.stopPropagation()
      if(star) localStorage.removeItem('stub-star-'+id)
      else localStorage.setItem('stub-star-'+id,'1')
      set(!star)
      window.dispatchEvent(new Event('stub-priority'))
    }}><Star size={15} fill={star?'currentColor':'none'}/></button>
}

export function TicketReview({ticket,open,restore}:{ticket:Ticket;open:(id?:string)=>void;restore:(title:string,body:string)=>void}){
  const [threads,set]=useState<ChatThread[]>([])
  const [versions,list]=useState<Awaited<ReturnType<typeof api.chat.revisions>>>([])
  const [error,fail]=useState(false)
  useEffect(()=>{
    let live=true,seq=0
    const load=()=>{
      const i=++seq
      void Promise.all([api.chat.threads(ticket.projectId),api.chat.revisions(ticket.id)])
        .then(([rows,items])=>{if(live && i===seq){set(rows.filter(t=>t.ticketId===ticket.id));list(items);fail(false)}})
        .catch(()=>{if(live)fail(true)})
    }
    load()
    const off=api.chat.onChange(t=>{if(t.ticketId===ticket.id && t.status!=='running')load()})
    return ()=>{live=false;off()}
  },[ticket.id,ticket.projectId])
  return <div className="ticket-review field">
    {threads.length>0 && <div className="field-label">{tr('Чаты по тикету')} · {threads.length}</div>}
    {threads.map(t=><button type="button" className="review-row" key={t.id} onClick={()=>open(t.id)}>
      <span>{t.title || tr('Новый чат')}</span><small>{tr(t.workStatus==='done'?(ticket.status==='done'?'Принято':'На проверке'):t.workStatus==='running'?'В работе':t.workStatus?'Прервано':'Открыть')} ↗</small></button>)}
    <button type="button" className="btn is-ghost" onClick={()=>open()}>＋ {tr('Добавить в чат')}</button>
    {error && <small role="alert">{tr('Не удалось загрузить историю')}</small>}
    {!!versions.length && <details><summary>{tr('История изменений')} · {versions.length}</summary>
      {versions.map((v,i)=><details key={i}><summary>{new Date(v.at).toLocaleString()} · {tr(v.action==='api'?'API агента':v.action==='sync'?'Синхронизация':'Доска')} · {v.status}</summary>
        <b>{v.title}</b><p>{v.body}</p>
        <button type="button" className="btn is-ghost" onClick={()=>restore(v.title,v.body)}>{tr('Вернуть текст')}</button>
      </details>)}</details>}
  </div>
}
