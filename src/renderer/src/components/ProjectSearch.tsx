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
  projects: {id:string;name:string}[]
  commands: {title:string;run:()=>void}[]
  project: string
  tickets: Ticket[]
  close: () => void
  openChat: (hit: ChatSearchHit,project:string) => void
  openTicket: (id: string,project:string) => void
}

function Highlight({text,needle}:{text:string;needle:string}) {
  const match = needle ? text.toLowerCase().indexOf(needle) : -1
  if (match < 0) return <>{text}</>
  return <>{text.slice(0,match)}<mark>{text.slice(match,match+needle.length)}</mark>{text.slice(match+needle.length)}</>
}

export function ProjectSearch({project,projects,commands,tickets,close,openChat,openTicket}:Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query,setQuery] = useState('')
  const [index,setIndex] = useState(0)
  const [everywhere,scope] = useState(false)
  const commandMode=query.trimStart().startsWith('>')
  const [result,setResult] = useState<{needle:string;everywhere:boolean;hits:(ChatSearchHit & {project:string})[];failed?:boolean}>()
  const needle = searchQuery(commandMode ? query.trimStart().slice(1) : query)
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
      if(commandMode)return
      const ids=everywhere?projects.map(p=>p.id):[project]
      void Promise.all(ids.map(async id=>(await api.chat.search(id,needle)).map(hit=>({...hit,project:id}))))
        .then(rows=>{if(active)setResult({needle,everywhere,hits:rows.flat().slice(0,100)})})
        .catch(()=>{if(active)setResult({needle,everywhere,hits:[],failed:true})})
    },needle ? 120 : 0)
    return ()=>{ active = false; window.clearTimeout(handle) }
  },[project,needle,projects,everywhere,commandMode])
  const ticketsFound = useMemo(()=>tickets.flatMap(ticket=>{
    if(!everywhere && project!==ticket.projectId)return []
    const title = ticket.key+' · '+ticket.title
    const summary = !needle || title.toLowerCase().includes(needle) ? '' : searchExcerpt(ticket.body,needle)
    return summary === undefined ? [] : [{project:ticket.projectId,ticketId:ticket.id,title,snippet:summary,time:ticket.updatedAt}]
  }).sort((a,b)=>b.time-a.time).slice(0,needle ? 24 : 5),[tickets,needle,everywhere,project])
  const ready = commandMode || (result?.needle===needle && result.everywhere===everywhere)
  const rows = commandMode?commands.filter(c=>c.title.toLowerCase().includes(needle)):[...ticketsFound,...(ready && result ? result.hits : [])]
  const current = Math.max(0,Math.min(index,rows.length-1))
  const choose = (i:number) => {
    const row = rows[i]
    if (!row) return
    close()
    if ('run' in row)row.run()
    else if ('ticketId' in row) openTicket(row.ticketId,row.project)
    else openChat(row,row.project)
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
      <button className="scope" type="button" aria-pressed={commandMode} onClick={()=>{setQuery(commandMode?'':'> ');setIndex(0);dialog.current?.querySelector('input')?.focus()}}>{tr('Команды')}</button>
      {!commandMode && <button className="scope" type="button" aria-pressed={everywhere} onClick={()=>{scope(!everywhere);setIndex(0)}}>{tr('Все проекты')}</button>}
      <button type="button" onClick={close} aria-label={tr('Закрыть')}><X size={17}/></button>
    </header>
    <div role="listbox" aria-label={label} aria-busy={!ready} id="project-results">
      {rows.map((row,i)=>{
        if('run' in row)return <button id={'project-result-'+i} type="button" role="option" key={row.title} aria-selected={current===i} onClick={()=>choose(i)}><span>›</span><strong>{row.title}</strong><kbd>↵</kbd></button>
        const ticket = 'ticketId' in row
        const Icon = ticket ? TicketIcon : MessageSquare
        return <button id={'project-result-'+i} type="button" role="option" tabIndex={-1}
          key={ticket ? 't-'+row.ticketId : 'c-'+row.threadId+'-'+(row.turnId || '')}
          aria-selected={current===i} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(i)}>
          <Icon size={16} aria-hidden="true"/>
          <span><strong><Highlight text={row.title || tr('Новый чат')} needle={needle}/></strong>
            {row.snippet && <small><Highlight text={row.snippet} needle={needle}/></small>}</span>
          <em>{everywhere && projects.find(p=>p.id===row.project)?.name+' · '}{tr(ticket ? 'Тикет' : row.turnId ? 'Сообщение' : 'Чат')}</em>
        </button>
      })}
    </div>
    {!ready || result?.failed || !rows.length ? <p role="status">{tr(!ready ? 'Поиск…' : result?.failed ? 'Не удалось загрузить чаты' : 'Ничего не найдено')}</p> : null}
    <footer><span>{tr(needle ? 'Результаты поиска' : 'Недавние')}</span><kbd>↑ ↓</kbd><kbd>Enter</kbd><kbd>Esc</kbd></footer>
  </dialog>
}
