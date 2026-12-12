import { memo, useEffect, useRef, useState } from 'react'
import { AlertCircle, Check, ChevronDown, ChevronRight, LoaderCircle, Sparkles, Terminal } from 'lucide-react'
import { visibleReply, type ChatStep, type ChatTurn } from '@shared/chat'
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
  if (step.commentary && step.detail) return <Progress text={visibleReply(step.detail)}/>
  if (step.kind === 'thinking') {
    return (
      <div className="activity-thinking" data-status={step.status || 'done'}>
        {step.detail || tr('Размышляет…')}
      </div>
    )
  }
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
            step.kind === 'tool' ? <Check size={13} /> : <Terminal size={13} />}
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

export const ChatActivity = memo(function ChatActivity({ turn }: { turn: ChatTurn }): JSX.Element | null {
  const running = turn.status === 'running'
  const elapsed = running || turn.elapsedMs!==undefined ? <Elapsed started={turn.created} duration={turn.elapsedMs}/> : null
  const history = (turn.steps || []).filter(s=>!s.commentary || (s.detail && s.detail!==turn.reply && visibleReply(s.detail)))
  const note = running && !turn.reply.trim() ? history.filter(s=>s.commentary).at(-1) : undefined
  const progress = note?.detail && <Progress text={visibleReply(note.detail)}/>
  const steps = history.filter(s=>s!==note)
  const [override, setOverride] = useState<boolean | null>(null)
  const wasRunning = useRef(running)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // Auto-collapse once the turn completes unless the user clicked after completion.
    if (wasRunning.current && !running) setOverride(null)
    wasRunning.current = running
  }, [running])

  const open = override ?? false

  useEffect(() => {
    if (running && open && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight
    }
  }, [running, open, steps])

  if (!running && steps.length === 0) return elapsed

  if (running && steps.length === 0) {
    return (
      <>
      {progress}
      <div className="chat-activity is-plain" data-running="true">
        <LoaderCircle size={14} className="spin" />
        <span role="status">{turn.retrying
          ? tr('Связь с Antigravity прервалась. Попытка {0} из {1}…',turn.retrying.attempt,turn.retrying.total)
          : tr(turn.naming ? 'Подбираю название чата…' : turn.compacting ? 'Сжатие контекста…' : 'Агент работает…')}</span>
        {elapsed}
      </div></>
    )
  }

  const activity = steps.filter(s=>!s.commentary)
  const activeStep = [...activity].reverse().find(s => s.status === 'running') || activity.at(-1)
  const toolCount = steps.filter(s => s.kind === 'tool').length
  const thinkCount = activity.filter(s => s.kind === 'thinking').length
  const liveLabel = turn.compacting
    ? tr('Сжатие контекста…')
    : activeStep?.kind === 'tool'
      ? tr('Выполняю задачу…')
      : activeStep?.kind === 'thinking'
        ? tr('Размышляет…')
        : tr('Агент работает…')
  const doneLabel = toolCount > 0
    ? tr('Размышления и шаги')
    : thinkCount > 0
      ? tr('Размышления')
      : tr('Шаги агента')

  return (
    <>
    {progress}
    <section className="chat-activity" data-running={running} data-open={open}>
      <button type="button" className="activity-toggle" aria-expanded={open} onClick={() => setOverride(!open)}>
        {running ? <LoaderCircle size={14} className="spin" /> : <Sparkles size={13} />}
        <span className="activity-summary">{running ? liveLabel : doneLabel}</span>
        {elapsed}
        <span className="activity-count">{steps.length}</span>
        {open ? <ChevronDown size={14} className="activity-chev" /> : <ChevronRight size={14} className="activity-chev" />}
      </button>
      {open && (
        <div className="activity-list" ref={listRef}>
          {steps.map(step => <StepRow key={step.id} step={step} />)}
        </div>
      )}
    </section></>
  )
})
