import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MessageSquare, Search, Ticket as TicketIcon, X } from 'lucide-react'
import type { Ticket } from '@shared/contract'
import type { ChatSearchHit } from '@shared/chat'
import { searchExcerpt, searchQuery } from '@shared/search'
import { api } from '../api'
import { tr } from '../lib/i18n'
import { useEscLayer } from '../lib/layers'
import '../styles/search.css'

type Props = {
  project: string
  tickets: Ticket[]
  close: () => void
  openChat: (hit: ChatSearchHit) => void
  openTicket: (id: string) => void
}

function Highlight({text,needle}:{text:string;needle:string}) {
  const match = needle ? text.toLowerCase().indexOf(needle) : -1
  if (match < 0) return <>{text}</>
  return <>{text.slice(0,match)}<mark>{text.slice(match,match+needle.length)}</mark>{text.slice(match+needle.length)}</>
}

export function ProjectSearch({project,tickets,close,openChat,openTicket}:Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query,setQuery] = useState('')
  const [index,setIndex] = useState(0)
  const [result,setResult] = useState<{needle:string;hits:ChatSearchHit[];failed?:boolean}>()
  const needle = searchQuery(query)
  useEscLayer(true,close)
  useLayoutEffect(()=>{
    const el = dialog.current!
    el.showModal()
    el.querySelector('input')?.focus()
    return ()=>el.close()
  },[])
  useEffect(()=>{
    let active = true
    const handle = window.setTimeout(()=>{
      void api.chat.search(project,needle)
        .then(hits=>{ if (active) setResult({needle,hits}) })
        .catch(()=>{ if (active) setResult({needle,hits:[],failed:true}) })
    },needle ? 120 : 0)
    return ()=>{ active = false; window.clearTimeout(handle) }
  },[project,needle])
  const ticketsFound = useMemo(()=>tickets.flatMap(ticket=>{
    const title = ticket.key+' · '+ticket.title
    const summary = !needle || title.toLowerCase().includes(needle) ? '' : searchExcerpt(ticket.body,needle)
    return summary === undefined ? [] : [{ticketId:ticket.id,title,snippet:summary,time:ticket.updatedAt}]
  }).sort((a,b)=>b.time-a.time).slice(0,needle ? 24 : 5),[tickets,needle])
  const ready = result?.needle===needle
  const rows = [...ticketsFound,...(ready ? result.hits : [])]
  const current = Math.max(0,Math.min(index,rows.length-1))
  const choose = (i:number) => {
    const row = rows[i]
    if (!row) return
    close()
    if ('ticketId' in row) openTicket(row.ticketId)
    else openChat(row)
  }
  useLayoutEffect(()=>{
    dialog.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'})
  },[current,needle])
  const label = tr('Поиск по тикетам и чатам')
  return <dialog className="project-search" ref={dialog} aria-label={label}
    onClick={e=>{ if (e.target===e.currentTarget) close() }}
    onCancel={e=>{ e.preventDefault(); close() }}
    onKeyDown={e=>{
      if (e.nativeEvent.isComposing) return
      if (e.key==='Escape') { e.preventDefault(); e.stopPropagation(); close() }
      if ((e.ctrlKey || e.metaKey) && e.code==='KeyK') { e.preventDefault(); e.stopPropagation(); close() }
    }}>
    <header>
      <Search size={18} aria-hidden="true"/>
      <input role="combobox" aria-label={label} aria-autocomplete="list" aria-expanded="true" aria-controls="project-results"
        aria-activedescendant={rows.length ? 'project-result-'+current : undefined} autoComplete="off"
        placeholder={label} value={query} maxLength={160} onChange={e=>{ setQuery(e.target.value); setIndex(0) }}
        onKeyDown={e=>{
          if (e.nativeEvent.isComposing) return
          if (e.key==='Enter') { e.preventDefault(); choose(current) }
          if (rows.length && (e.key==='ArrowDown' || e.key==='ArrowUp')) {
            e.preventDefault()
            setIndex((current+rows.length+(e.key==='ArrowDown' ? 1 : -1)) % rows.length)
          }
        }}/>
      <button type="button" onClick={close} aria-label={tr('Закрыть')}><X size={17}/></button>
    </header>
    <div role="listbox" aria-label={label} aria-busy={!ready} id="project-results">
      {rows.map((row,i)=>{
        const ticket = 'ticketId' in row
        const Icon = ticket ? TicketIcon : MessageSquare
        return <button id={'project-result-'+i} type="button" role="option" tabIndex={-1}
          key={ticket ? 't-'+row.ticketId : 'c-'+row.threadId+'-'+(row.turnId || '')}
          aria-selected={current===i} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(i)}>
          <Icon size={16} aria-hidden="true"/>
          <span><strong><Highlight text={row.title || tr('Новый чат')} needle={needle}/></strong>
            {row.snippet && <small><Highlight text={row.snippet} needle={needle}/></small>}</span>
          <em>{tr(ticket ? 'Тикет' : row.turnId ? 'Сообщение' : 'Чат')}</em>
        </button>
      })}
    </div>
    {!ready || result.failed || !rows.length ? <p role="status">{tr(!ready ? 'Поиск…' : result.failed ? 'Не удалось загрузить чаты' : 'Ничего не найдено')}</p> : null}
    <footer><span>{tr(needle ? 'Результаты поиска' : 'Недавние')}</span><kbd>↑ ↓</kbd><kbd>Enter</kbd><kbd>Esc</kbd></footer>
  </dialog>
}
