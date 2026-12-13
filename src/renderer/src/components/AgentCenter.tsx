import { HarnessLogo } from './HarnessLogo'
import { ApiLogo } from './ApiLogo'
import { useEffect, useRef, useState } from 'react'
import { unread } from './history'
import { Activity, X } from 'lucide-react'
import type { AgentOverview, ChatSearchHit } from '@shared/chat'
import { activityLabel } from '@shared/chat-progress'
import { api } from '../api'
import { useEscLayer } from '../lib/layers'
import { tr } from '../lib/i18n'
import { Elapsed } from './ChatActivity'
import { useToast } from './Toasts'
import '../styles/agent-center.css'

const labels={running:'Выполняется',done:'Завершено',error:'Ошибка',interrupted:'Прервано',queued:'В очереди'}
const settings={done:'О завершении задачи',error:'О сбое или остановке',approval:'О подтверждении отправки в окно'}
type Alert = keyof typeof settings
const enabled=(key:Alert)=>localStorage.getItem('stub-alert-'+key)!=='off'

export function AlertSettings(){
  return <div className="project-options">{(Object.keys(settings) as Alert[]).map(key=><label key={key}>
          <input type="checkbox" defaultChecked={enabled(key)} onChange={e=>localStorage.setItem('stub-alert-'+key,e.target.checked?'on':'off')}/>{tr(settings[key])}</label>)}</div>
}

export function AgentCenter({projects,jump}:{projects:{id:string;name:string}[];jump:(project:string,hit:ChatSearchHit)=>void}) {
  const panel=useRef<HTMLDialogElement>(null)
  const [view,setView]=useState<'jobs'|'attention'|'usage'|'alerts'>('jobs')
  const [open,setOpen]=useState(false)
  const [error,setError]=useState(false)
  const [data,setData]=useState<AgentOverview>()
  const toast=useToast()
  const name=(id:string)=>projects.find(p=>p.id===id)?.name
  const close=()=>panel.current?.close()
  useEscLayer(open,close)
  useEffect(()=>{
    const latest=new Map<string,string>()
    return api.chat.onChange(turn=>{
      if(turn.kind==='subsession-result' || turn.savePending) return
      const previous=latest.get(turn.id)
      if(previous===turn.status) return
      if(latest.size>512) latest.delete(latest.keys().next().value!)
      latest.set(turn.id,turn.status)
      if(turn.status==='queued' || turn.status==='running') return
      const ok=turn.status==='done'
      if(enabled(ok?'done':'error')) toast({kind:ok?'ok':'err',label:turn.accountName+' · '+tr(labels[turn.status]),text:turn.model || tr('По умолчанию')})
    })
  },[toast])
  useEffect(()=>{
    if(!open) return
    let live=true, timer=0, seq=0
    const load=()=>{
      const n=++seq
      void api.chat.overview().then(rows=>{ if(live && n===seq){setData(rows);setError(false)} },()=>{ if(live && n===seq) setError(true) })
    }
    const schedule=()=>{timer ||= window.setTimeout(()=>{timer=0;load()},500)}
    load()
    const states=new Map<string,string>()
    const activities=new Map<string,string | undefined>()
    const off=api.chat.onChange(turn=>{
      // Reuse live events rather than querying usage totals for every tool.
      if (turn.status==='running') {
        const activity=activityLabel(turn.steps)
        const id=turn.threadId || turn.ticketId
        if (!activities.has(id) || activities.get(id)!==activity) {
          activities.set(id,activity)
          setData(prev=>prev && {...prev,jobs:prev.jobs.map(j=>j.threadId===id && j.status==='running' ? {...j,activity} : j)})
        }
      }
      const state=turn.liveControl || turn.status
      if(states.get(turn.id)===state) return
      states.set(turn.id,state)
      schedule()
    }), sync=api.chat.onSync(schedule)
    return ()=>{live=false;window.clearTimeout(timer);off();sync()}
  },[open])
  const jobs=data?.jobs.filter(j=>name(j.projectId)) || []
  const attention=jobs.filter(j=>j.paused || j.queuePaused || ['error','interrupted'].includes(j.status) || (j.status==='done' && unread(j.threadId,j.updated)))
  const usage=data?.usage.filter(u=>name(u.projectId)) || []
  return <>
    <button className="tb-btn" type="button" aria-label={tr('Центр агентов')} onClick={()=>{panel.current?.showModal();setOpen(true)}}><Activity size={17}/></button>
    <dialog className="agent-center" ref={panel} aria-label={tr('Центр агентов')} onClose={()=>setOpen(false)}>
      <header><strong>{tr('Центр агентов')}</strong><button className="tb-btn" aria-label={tr('Закрыть')} onClick={close}><X size={17}/></button></header>
      <nav>{(['jobs','attention','usage','alerts'] as const).map(key=><button key={key} aria-pressed={key===view} onClick={()=>setView(key)}>
        {key==='jobs'?tr('Активные и недавние')+' · '+jobs.filter(j=>j.status==='running').length : key==='attention'?tr('Требуют внимания')+' · '+attention.length:key==='usage'?tr('Расход по моделям'):tr('Уведомления')}</button>)}</nav>
      {open && <div>
        {error && <p role="alert">{tr('Не удалось получить сводку')}</p>}
        {(view==='jobs' || view==='attention') && <>
          {view==='attention' && !attention.length && data && <p>{tr('Нет ошибок и непрочитанных ответов')}</p>}
          {view==="jobs" && data && !jobs.length && <p>{tr('Здесь появятся запущенные задачи')}</p>}
          {(view==="jobs"?jobs:attention).map(j=><button className="agent-row" key={j.threadId} onClick={()=>{close();jump(j.projectId,{threadId:j.threadId,title:j.title})}}>
            <span><small>{!j.parentId && (j.apiPreset ? <ApiLogo preset={j.apiPreset}/> : j.provider && <HarnessLogo targetId={j.provider} name={j.agent}/>)}{name(j.projectId)} · {j.agent}{j.model && ' / '+j.model}{j.parentId && ' · '+tr('В фоне')}</small><b>{j.title || tr('Новый чат')}</b>
              {j.status==='running' && !j.paused && j.activity && <small>{tr(j.activity)}</small>}
            </span>
            <span data-state={j.status}>{j.paused?tr('На паузе'):tr(labels[j.status])}{j.queued>0 && !j.queuePaused && ' +'+j.queued}
              {j.queuePaused && <small>{tr('Очередь на паузе')} · {j.queued}</small>}
              {(j.status==='running' || j.elapsedMs!=null) && <Elapsed started={j.created} duration={j.elapsedMs??undefined}/>}</span>
          </button>)}
        </>}
        {view==='usage' && <>
          <p>{tr('Учтены только сохранённые ответы с данными от CLI. Стоимость указана для запросов с известной ценой.')}</p>
          {usage.map((u,i)=><div className="agent-row" key={i}>
            <span><small>{name(u.projectId)} · {u.agent}</small><b>{u.model || tr('По умолчанию')}</b></span>
            <span>{tr('Токены')} ↑ {u.input.toLocaleString()} ↓ {u.output.toLocaleString()}
              <small>{tr('Запросов')} · {u.calls}{u.priced>0 && ' · $'+u.usd?.toFixed(4)+' ('+u.priced+'/'+u.calls+')'}</small></span>
          </div>)}
        </>}
        {view==='alerts' && <AlertSettings/>}
      </div>}
    </dialog>
  </>
}
