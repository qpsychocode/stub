import { memo, useEffect, useRef, useState } from 'react'
import { AlertCircle, Check, ChevronDown, ChevronRight, Circle, Clock3, LoaderCircle, MessageSquareText, Pause, Terminal } from 'lucide-react'
import type { ChatStep, ChatTurn } from '@shared/chat'
import { actionLabel, chatProgress, recentProgress, type PlanStep, type ProgressEntry } from '@shared/chat-progress'
import { tr } from '../lib/i18n'
import { ChatMarkdown } from './ChatMarkdown'

function oneLine(text?: string, max = 96): string {
  if (!text) return ''
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean
}

const Progress = memo(function Progress({text}:{text:string}) {
  return <div className="activity-progress"><ChatMarkdown text={text} link={token=>token.text || token.href}/></div>
})

function StepRow({ step }: { step: ChatStep }): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const hasMore = Boolean(step.output || (step.detail && (step.detail.includes('\n') || step.detail.length > 96)))
  return (
    <div className="activity-step" data-kind={step.kind} data-status={step.status || 'done'}>
      <button
        type="button"
        className="activity-step-row"
        disabled={!hasMore}
        aria-expanded={hasMore ? expanded : undefined}
        onClick={() => hasMore && setExpanded(v => !v)}
      >
        <span className="activity-step-icon">
          {step.status === 'running' ? <LoaderCircle size={13} className="spin" /> :
            step.status === 'error' ? <AlertCircle size={13} /> :
            step.status === 'done' ? <Check size={13} /> : <Terminal size={13} />}
        </span>
        <span className="activity-step-name">{step.title || tr('Шаг')}</span>
        {step.detail && <span className="activity-step-detail">{oneLine(step.detail)}</span>}
        {hasMore && (expanded ? <ChevronDown size={13} className="activity-step-chev" /> : <ChevronRight size={13} className="activity-step-chev" />)}
      </button>
      {expanded && (
        <div className="activity-step-body">
          {step.detail && (step.detail.includes('\n') || step.detail.length > 96) && <pre className="activity-code">{step.detail}</pre>}
          {step.output && <pre className="activity-code is-output">{step.output}</pre>}
        </div>
      )}
    </div>
  )
}

export function Elapsed({started,duration}:{started:number;duration?:number}) {
  const [now,tick] = useState(Date.now)
  useEffect(()=>{
    if (duration!==undefined) return
    const timer = window.setInterval(()=>tick(Date.now()),1000)
    return ()=>window.clearInterval(timer)
  },[duration])
  const seconds = Math.floor(Math.max(0,duration ?? now-started)/1000)
  const parts = [Math.floor(seconds/60)%60,seconds%60]
  if (seconds>=3600) parts.unshift(Math.floor(seconds/3600))
  return <time className="activity-time">{parts.map(n=>String(n).padStart(2,'0')).join(':')}</time>
}

function Timing({turn}:{turn:ChatTurn}){
  const info=turn.timing
  if(!info || turn.kind==='subsession-result')return null
  const seconds=(value:number)=> (value/1000).toLocaleString(undefined,{maximumFractionDigits:2})+' '+tr('с')
  const running=turn.status==='running'
  return <details className="timing">
    <summary>{tr('Время задачи')}</summary>
    {running && !!info.lastActivity && <span>{tr('После события')} <Elapsed started={info.lastActivity}/></span>}
    {info.submission!==undefined && <span>{tr('До приёма задачи')} · {seconds(info.submission)}</span>}
    {info.waiting!==undefined && <span>{tr('В очереди')} · {seconds(info.waiting)}</span>}
    {info.prepared!==undefined && <span>{tr('Подготовка STUB')} · {seconds(info.prepared)}</span>}
    {info.first!==undefined && <span>{tr('До первого события CLI')} · {seconds(info.first)}</span>}
    {info.agent!==undefined && <span>{tr('Работа CLI')} · {seconds(info.agent)}</span>}
    {info.agent!==undefined && info.prepared!==undefined && turn.elapsedMs!==undefined && <span>{tr('Завершение')} · {seconds(Math.max(0,turn.elapsedMs-info.agent-info.prepared))}</span>}
  </details>
}

function ProgressLine({entry}:{entry:ProgressEntry}) {
  if (entry.kind==='note') return <li className="progress-note">
    <MessageSquareText size={14} aria-hidden="true"/><Progress text={entry.text}/>
  </li>
  const {status,count}=entry
  return <li className="progress-action" data-status={status}>
    {status==='running' ? <LoaderCircle className="spin" size={14}/> :
     status==='error' ? <AlertCircle size={14}/> : status==='done' ? <Check size={14}/> : <Circle size={12}/>}
    <span>{tr(actionLabel(entry))}
      {status==='error' && <> · {tr('С ошибкой')}</>}
      {status==='unknown' && <> · {tr('Нет результата')}</>}
    </span>
    {count>1 && <span className="progress-repeats">×{count}</span>}
  </li>
}

function Plan({steps}:{steps:PlanStep[]}) {
  const count=steps.filter(s=>s.status==='done').length
  const current=steps.find(s=>s.status==='running')
  return <details className="progress-plan">
    <summary>
      <ChevronRight size={14} aria-hidden="true"/>
      <span>{current?.text || tr(count===steps.length ? 'План выполнен' : 'План работы')}</span>
      <small>{count}/{steps.length}</small>
    </summary>
    <ul>{steps.map(({status,text},index)=><li data-status={status} key={index}>
      {status==='done' ? <Check size={14} aria-label={tr('Выполнено')}/> :
        <Circle size={10} fill={status==='running'?'currentColor':'none'} aria-label={tr(status==='running'?'В работе':'В ожидании')}/>}
      {text}
    </li>)}</ul>
  </details>
}

const SILENT_MS = 45000
function Silence({since}:{since:number}) {
  // Start a clock only after a real gap. No generated milestones or polling.
  const [expired,setExpired] = useState(()=>Date.now()-since>=SILENT_MS ? since : undefined)
  useEffect(()=>{
    const timer=window.setTimeout(()=>setExpired(since),Math.max(0,since+SILENT_MS-Date.now()))
    return ()=>window.clearTimeout(timer)
  },[since])
  return expired===since ? <div className="progress-silence"><Clock3 size={13}/>
    {tr('Без новых событий от агента')} <Elapsed started={since}/>
  </div> : null
}

function liveStatus(turn:ChatTurn, hasProgress:boolean):string {
  if (turn.liveControl==='paused') return tr('Задача на паузе')
  if (turn.retrying) return tr('Связь с Antigravity прервалась. Попытка {0} из {1}…',turn.retrying.attempt,turn.retrying.total)
  if (turn.compacting) return tr('Сжатие контекста…')
  if (turn.naming) return tr('Подбираю название чата…')
  if (turn.reply.trim()) return tr('Пишет ответ…')
  if (turn.steps?.some(step=>step.kind==='thinking' && !step.commentary && step.status==='running')) return tr('Размышляет…')
  if (hasProgress) return tr('Ход работы')
  return tr(turn.timing?.prepared===undefined ? 'Подготовка запроса…' : 'Ожидание первого ответа агента…')
}

export const ChatActivity = memo(function ChatActivity({ turn }: { turn: ChatTurn }): JSX.Element | null {
  const running=turn.status==='running'
  const paused=turn.liveControl==='paused'
  const elapsed=running || turn.elapsedMs!==undefined ? <Elapsed started={turn.created} duration={turn.elapsedMs}/> : null
  const [expanded,setExpanded]=useState(running)
  const [all,setAll]=useState(false)
  const [technical,setTechnical]=useState(false)
  const listRef=useRef<HTMLDivElement>(null)
  const follow=useRef(true)
  useEffect(()=>{
    setExpanded(running)
    setAll(false)
    setTechnical(false)
  },[running])
  useEffect(()=>{
    if (technical && follow.current && listRef.current) listRef.current.scrollTop=listRef.current.scrollHeight
  },[technical,turn.steps])

  const {entries,plan}=chatProgress(turn.steps || [],turn.reply)
  const steps=(turn.steps || []).filter(step=>!step.commentary && step.kind!=='thinking' && step.title!=='Plan')
  const hasProgress=!!(entries.length || plan.length)
  if (!running && !hasProgress && !steps.length) return <>{elapsed}<Timing turn={turn}/></>
  const preview=recentProgress(entries)
  const hidden=entries.length-preview.length
  const label=running ? liveStatus(turn,hasProgress) : tr('Ход работы')
  const since=turn.timing?.lastActivity ?? turn.created+(turn.timing?.prepared ?? 0)
  const available=hasProgress || steps.length>0

  return <>
    <section className="chat-activity" data-running={running} data-open={expanded}>
      <button type="button" className="activity-toggle" aria-expanded={available ? expanded : undefined}
        disabled={!available} onClick={()=>setExpanded(v=>!v)}>
        {paused ? <Pause size={14}/> : running ? <LoaderCircle size={14} className="spin"/> : <Clock3 size={14}/>}
        <span className="activity-summary" role={running?'status':undefined}>{label}</span>
        {elapsed}
        {available && (expanded ? <ChevronDown size={14} className="activity-chev"/> : <ChevronRight size={14} className="activity-chev"/>)}
      </button>
      {expanded && available && <>
        {!!plan.length && <Plan steps={plan}/>}
        {running && hidden>0 && <button className="progress-earlier" type="button" aria-expanded={all} onClick={()=>setAll(v=>!v)}>
          {all ? tr('Только последние шаги') : tr('Показать ещё {0}',hidden)}
        </button>}
        {!!entries.length && <ol className="progress-list" aria-label={tr('Ход работы')}>
          {(running && !all ? preview : entries).map(entry=><ProgressLine key={entry.id} entry={entry}/>)}
        </ol>}
        {!!steps.length && <>
          <button type="button" className="progress-details" aria-expanded={technical} onClick={()=>{
            follow.current=true
            setTechnical(v=>!v)
          }}>
            <Terminal size={13}/>{tr('Технические действия')} <span className="activity-count">{steps.length}</span>
            {technical ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}
          </button>
          {technical && <div className="activity-list" ref={listRef} onScroll={e=>{
            const el=e.currentTarget
            follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<24
          }}>{steps.map(step=><StepRow key={step.id} step={step}/>)}</div>}
        </>}
      </>}
      {running && !paused && !turn.retrying && !turn.compacting && !turn.naming && <Silence since={since}/>}
    </section>
    <Timing turn={turn}/>
  </>
})
