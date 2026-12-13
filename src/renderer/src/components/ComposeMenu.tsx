import {useEffect,useRef,useState,type ReactNode} from 'react'
import { Plus } from 'lucide-react'
import type { ChatThread, ChatTurn } from '@shared/chat'
import { visibleReply } from '@shared/chat'
import type {Ticket} from '@shared/contract'
import {api} from '../api'
import {tr} from '../lib/i18n'

const key=(id:string)=>'stub-draft-history-'+id
function read(id:string):string[]{
  try{return JSON.parse(sessionStorage.getItem(key(id))||'[]')}catch{return []}
}
export function stash(id:string,text:string){
  if(!text.trim() || text.length>200000)return
  try{sessionStorage.setItem(key(id),JSON.stringify([text,...read(id).filter(v=>v!==text)].slice(0,5)))}catch{/* prioritize the current draft */}
}
export function ComposeMenu({thread,tickets,children,insert,disabled,worker}:{
  thread:ChatThread;tickets:Ticket[];children:ReactNode;insert:(s:string,replace?:boolean)=>void;disabled:boolean;worker?:()=>void
}){
  const root=useRef<HTMLDetailsElement>(null)
  const [view,set]=useState<''|'tickets'|'context'|'drafts'>('')
  const [threads,list]=useState<ChatThread[]>([])
  const [source,pick]=useState('')
  const [turns,load]=useState<ChatTurn[]>()
  const [failed,fail]=useState(false)
  const close=()=>{if(root.current)root.current.open=false}
  useEffect(()=>{
    let live=true
    load(undefined);fail(false)
    if(view!=='context')return
    const request=source?api.chat.history(source).then(rows=>{if(live)load(rows.filter(t=>t.status==='done').reverse())})
      :api.chat.threads(thread.projectId).then(rows=>{if(live)list(rows.filter(t=>t.id!==thread.id))})
    void request.catch(()=>{if(live)fail(true)})
    return ()=>{live=false}
  },[source,view,thread.id])
  useEffect(()=>{
    const outside=(e:Event)=>{if(!root.current?.contains(e.target as Node))close()}
    document.addEventListener('pointerdown',outside)
    return ()=>document.removeEventListener('pointerdown',outside)
  },[])
  const [drafts,setDrafts]=useState<string[]>([])
  return <details ref={root} className="compose-menu" onToggle={e=>{if(e.currentTarget.open)setDrafts(read(thread.id));else{set('');pick('')}}}
    onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();close();root.current?.querySelector('summary')?.focus()}}}>
    <summary className="chat-quiet" title={tr('Добавить')} aria-label={tr('Добавить')}><Plus size={18}/></summary>
    <div className="tool-list" onClick={e=>{if((e.target as Element).closest('.attach-button'))close()}}>
      {!view?<>{children}
        <button disabled={disabled} onClick={()=>set('tickets')}>{tr('Текст тикета')}</button>
        <button disabled={disabled} onClick={()=>set('context')}>{tr('Из другого чата')}</button>
        {!!drafts.length && <button disabled={disabled} onClick={()=>set('drafts')}>{tr('Версии черновика')}</button>}
        {worker && <button onClick={()=>{close();worker()}}>{tr('Выбрать субагента')}</button>}
      </>:<button onClick={()=>source?pick(''):set('')}>← {tr('Назад')}</button>}
      {view==='tickets' && <>
        {!tickets.length && <small>{tr('Нет тикетов')}</small>}
        {tickets.map(t=><button key={t.id} disabled={disabled} onClick={()=>{close();insert([t.key+' · '+t.title,t.body].filter(Boolean).join('\n'))}}>{t.key} · {t.title}</button>)}
      </>}
      {view==='drafts' && drafts.map((v,i)=><button key={i} title={v.slice(0,400)} disabled={disabled} onClick={()=>{close();insert(v,true)}}>{v.slice(0,120)}</button>)}
      {view==='context' && <>
        {failed && <small>{tr('Не удалось загрузить историю')}</small>}
        {!source && !threads.length && !failed && <small>{tr('Чатов пока нет')}</small>}
        {!source && threads.map(t=><button key={t.id} onClick={()=>pick(t.id)}>{t.title || tr('Чат')}</button>)}
        {source && !failed && !turns?.length && <small>{tr(turns?'Нет ответов':'Загрузка…')}</small>}
        {source && turns?.map(t=>{
          const text=visibleReply(t.reply)
          return <button key={t.id} disabled={disabled || !text} onClick={()=>{close();insert('> '+text.replaceAll('\n','\n> '))}}>
            <small>{t.accountName} · {t.message.slice(0,60)}</small>{text.slice(0,150)}</button>
        })}
      </>}
    </div>
  </details>
}
