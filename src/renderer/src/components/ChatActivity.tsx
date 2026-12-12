import { memo, useEffect, useRef, useState } from 'react'
import { AlertCircle, Check, ChevronDown, ChevronRight, LoaderCircle, Sparkles, Terminal } from 'lucide-react'
import type { ChatStep, ChatTurn } from '@shared/chat'
import { tr } from '../lib/i18n'

function oneLine(text?: string, max = 96): string {
  if (!text) return ''
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean
}

function StepRow({ step }: { step: ChatStep }): JSX.Element {
  const [expanded, setExpanded] = useState(false)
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

export const ChatActivity = memo(function ChatActivity({ turn }: { turn: ChatTurn }): JSX.Element | null {
  const steps = turn.steps || []
  const running = turn.status === 'running'
  const [override, setOverride] = useState<boolean | null>(null)
  const wasRunning = useRef(running)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // Auto-collapse once the turn completes unless the user clicked after completion.
    if (wasRunning.current && !running) setOverride(null)
    wasRunning.current = running
  }, [running])

  const open = override !== null ? override : running

  useEffect(() => {
    if (running && open && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight
    }
  }, [running, open, steps])

  if (!running && steps.length === 0) return null

  if (running && steps.length === 0) {
    return (
      <div className="chat-activity is-plain" data-running="true">
        <LoaderCircle size={14} className="spin" />
        <span>{tr(turn.compacting ? 'Сжатие контекста…' : 'Агент работает…')}</span>
      </div>
    )
  }

  const activeStep = [...steps].reverse().find(s => s.status === 'running') || steps.at(-1)
  const toolCount = steps.filter(s => s.kind === 'tool').length
  const thinkCount = steps.filter(s => s.kind === 'thinking').length
  const liveLabel = turn.compacting
    ? tr('Сжатие контекста…')
    : activeStep?.kind === 'tool'
      ? activeStep.title + (activeStep.detail ? ' · ' + oneLine(activeStep.detail, 56) : '')
      : activeStep?.kind === 'thinking'
        ? tr('Размышляет…')
        : tr('Агент работает…')
  const doneLabel = toolCount > 0
    ? tr('Размышления и шаги')
    : thinkCount > 0
      ? tr('Размышления')
      : tr('Шаги агента')

  return (
    <section className="chat-activity" data-running={running} data-open={open}>
      <button type="button" className="activity-toggle" aria-expanded={open} onClick={() => setOverride(!open)}>
        {running ? <LoaderCircle size={14} className="spin" /> : <Sparkles size={13} />}
        <span className="activity-summary">{running ? liveLabel : doneLabel}</span>
        <span className="activity-count">{steps.length}</span>
        {open ? <ChevronDown size={14} className="activity-chev" /> : <ChevronRight size={14} className="activity-chev" />}
      </button>
      {open && (
        <div className="activity-list" ref={listRef}>
          {steps.map(step => <StepRow key={step.id} step={step} />)}
        </div>
      )}
    </section>
  )
})
