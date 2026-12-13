import { WorkerBadge } from './WorkerBadge'
import { ChatReview } from './ChatReview'
import { Fragment, useEffect, useRef, useState } from 'react'
import { Ticket, Volume2, Square, GitBranch, Pencil, RotateCcw } from 'lucide-react'
import { formatReasoningLevel, turnRequestText, visibleReply, type ChatThread, type ChatTurn } from '@shared/chat'
import { agentDiagnostic, contextLengthExceeded, eligibilityDisconnect } from '@shared/chat-errors'
import { tr } from '../lib/i18n'
import { ChatReply, Resource } from './ChatReply'
import { inputError } from './ChatInputs'
import { ChatActivity } from './ChatActivity'
import { CopyButton } from './CopyButton'
import { HarnessLogo } from './HarnessLogo'
import { ApiLogo } from './ApiLogo'

function ReadAnswer({text}:{text:string}) {
  const [reading,setReading]=useState(false)
  const [missing,setMissing]=useState(false)
  const current=useRef<SpeechSynthesisUtterance>()
  useEffect(()=>()=>{ if (current.current) window.speechSynthesis?.cancel() },[])
  if (typeof window==='undefined' || !window.speechSynthesis) return null
  const label=tr(reading ? 'Остановить чтение' : 'Прочитать начало ответа')
  const toggle=()=>{
    const speech=window.speechSynthesis
    if (reading) { speech.cancel(); setReading(false);current.current=undefined;return }
    const short=text.replace(/`{3}[^]*?(?:`{3}|$)/g,' ').replace(/https?:\/\/\S+|[*#_`]/g,' ').replace(/\s+/g,' ').trim().slice(0,650)
    const lang=/[а-яё]/i.test(short)?'ru':'en'
    const voice=speech.getVoices().find(v=>v.localService && v.lang.toLowerCase().startsWith(lang))
    if (!voice || !short) { setMissing(true); return }
    speech.cancel()
    const item=new SpeechSynthesisUtterance(short)
    item.voice=voice
    item.lang=voice.lang
    current.current=item
    item.onend=item.onerror=()=>{ if(current.current===item){current.current=undefined;setReading(false)} }
    setMissing(false)
    setReading(true)
    speech.speak(item)
  }
  return <><button type="button" className="chat-quiet" title={label} aria-label={label} onClick={toggle}>
    {reading ? <Square size={13}/> : <Volume2 size={15}/>}</button>{missing && <small role="status">{tr('Нет локального голоса для этого текста')}</small>}</>
}

function failureReason(turn: ChatTurn, detail: string): string {
  if (detail === 'STUB_CHAT_SAVE_FAILED') return tr('Не удалось сохранить результат. Скопируйте ответ и проверьте свободное место на диске.')
  if (detail === 'STUB_QUEUE_ENDED') return tr('STUB закрылся, пока сообщение было в очереди. Оно не отправлено.')
  if (detail === 'STUB_DELIVERY_UNKNOWN') return tr('Нет подтверждения от Codex. Проверь задачу перед повтором.')
  if (detail === 'STUB_STEER_SAVE_FAILED') return tr('Codex принял сообщение, но STUB не смог сохранить его в текущей задаче. Не отправляй его повторно.')
  if (detail === 'Agent timed out') return tr('Агент не присылал данные целый час. Проверьте, что он успел сделать, перед повтором.')
  if (contextLengthExceeded(detail)) return tr('Запрос не помещается в контекст модели. Сократите сообщение или выберите модель с большим контекстом.')
  if (/Agent output exceeded/i.test(detail)) return tr('Вывод агента превысил 16 МБ. Разделите задачу на части.')
  if (/\b(?:ENOSPC|SQLITE_FULL)\b|no space left on device|database or disk is full/i.test(detail)) return tr('Недостаточно места на диске. Освободите место и повторите запрос.')
  if (/\b(?:EACCES|EPERM)\b/i.test(detail)) return tr('Проверьте права на запуск агента и доступ к папке проекта.')
  if (/\b(?:500|502|503|504|529)\b|service unavailable|bad gateway|overloaded_error/i.test(detail)) return tr('Сервис агента временно недоступен. Повторите запрос позже.')
  if (/^Agent (?:terminated|exited)|\bEPIPE\b/i.test(detail)) return tr('Процесс агента прервался. Проверьте результат перед повтором.')
  if (turn.status === 'interrupted') return tr(detail === 'STUB session ended' ? 'STUB закрылся до завершения ответа.' : 'Агент остановлен')
  if (eligibilityDisconnect(turn.provider,detail)) return tr('Связь с Antigravity прервалась во время проверки доступа. Повторите запрос или выберите другой профиль.')
  if (/rate.?limit|quota|too many requests|\b429\b|resource_exhausted/i.test(detail)) return tr('Достигнут лимит запросов. Подождите или выберите другой профиль.')
  if (/not (?:logged|signed) in|unauthenticated|login required|unauthorized|authentication_error|invalid[_ -](?:grant|api[_ -]?key)|\b401\b/i.test(detail)) return tr('Проверьте вход в профиль в разделе «Подключения».')
  if (/\b(?:403|permission[_ ]denied|access denied|forbidden)\b/i.test(detail)) return tr('Доступ запрещён. Проверьте права профиля и выбор модели.')
  if (/model[_ ]not[_ ]found|unknown model|unsupported model|model .{0,120}(?:does not exist|not supported)/i.test(detail)) return tr('Модель недоступна для этого профиля. Выберите другую модель или профиль.')
  if (detail === 'Unexpected CLI output format') return tr('Не удалось прочитать ответ агента. Проверьте версию CLI.')
  if (/\bENOENT\b|CLI not found|command not found/i.test(detail)) return tr('Не найден CLI агента. Проверьте путь в разделе «Подключения».')
  if (/timeout|timed out|ETIMEDOUT|deadline exceeded/i.test(detail)) return tr('Время ожидания истекло. Попробуйте ещё раз.')
  if (/\b(?:EOF|ECONNRESET|ECONNREFUSED|ENETUNREACH|ENOTFOUND|EAI_AGAIN)\b|fetch failed|network error/i.test(detail)) return tr('Не удалось подключиться к агенту. Проверьте соединение и повторите запрос.')
  if (!detail || detail === 'Agent returned no answer') return tr('Агент не вернул ответ. Попробуйте ещё раз.')
  const known = inputError(detail)
  if (known !== detail) return known
  if (/^[А-ЯЁ]/.test(detail) && detail.length <= 180 && !detail.includes('\n')) return tr(detail)
  return tr('Агент не завершил задачу. Перед повтором проверьте результат и технические подробности.')
}

function CreateTickets({text}:{text:string}){
  const [value,set]=useState('')
  const [split,divide]=useState(false)
  const [done,saved]=useState(0)
  const parts=(split?value.split(/\r?\n/):[value]).map(s=>s.trim()).filter(Boolean)
  const label=tr('Создать тикеты из текста')
  return <>
    <button className="chat-quiet" title={label} aria-label={label} onMouseDown={e=>e.preventDefault()} onClick={e=>{
      const sel=window.getSelection()
      const article=e.currentTarget.closest('article')
      const selection=sel && article?.contains(sel.anchorNode) && article.contains(sel.focusNode)?sel.toString().trim():''
      saved(0);divide(false);set(selection || text)
    }}><Ticket size={14}/></button>
    {!!done && <small role="status">{tr('Создано тикетов')} · {done}</small>}
    {value!=='' && <form className="make-tickets" onSubmit={e=>{
      e.preventDefault()
      if(!parts.length || parts.length>30)return
      window.dispatchEvent(new CustomEvent('stub-new-tickets',{detail:parts}))
      saved(parts.length);set('')
    }}>
      <textarea className="input" aria-label={label} value={value} onChange={e=>set(e.target.value||' ')} rows={4} autoFocus/>
      <label><input type="checkbox" checked={split} onChange={e=>divide(e.target.checked)}/>{tr('Каждая строка отдельно')}</label>
      <button type="button" className="chat-quiet" onClick={()=>set('')}>{tr('Отмена')}</button>
      <button className="btn is-primary" disabled={!parts.length || parts.length>30}>{tr('Создать')} · {parts.length} / 30</button>
    </form>}
  </>
}

type Props = {
  activityBar?: HTMLDivElement | null
  turn: ChatTurn
  subsession?: boolean
  children: ChatThread[]
  openChild: (id:string) => void
  retry: (t:ChatTurn) => void
  edit: (t:ChatTurn) => void
  branch: (t:ChatTurn) => void
  switchProfile?:()=>void
  canRetry: boolean
  disabled: boolean
}
export function ChatTurnView({turn:t,activityBar,subsession,children,openChild,retry,edit,branch,canRetry,disabled,switchProfile}:Props) {
  const failed = t.status === 'error' || t.status === 'interrupted'
  const copyText = failed ? visibleReply(t.reply) : t.reply
  const detail = failed ? agentDiagnostic(t.error) : ''
  const reason = failed ? failureReason(t,detail) : ''
  const branchLabel = tr('Создать ветку отсюда')
  const editLabel = tr('Изменить запрос')
  const inputs = (index?:number) => {
    const files = t.attachments?.filter(f=>f.origin && f.clarification===index)
    return files?.length ? <div className="sent-inputs">{files.map((file,i)=>
      <Resource key={i} file={file} turn={t.id} link={{target:file.name,label:file.name,image:false}}/>)}</div> : null
  }
  return <article className={'chat-turn ' + (t.kind || '')} data-turn={t.id}>
    {t.kind === 'subsession-result'
      ? <header><GitBranch size={15}/><strong>{tr('Результат подсессии')}</strong><span>{t.message}</span></header>
      : t.kind === 'continuation' ? <small className="chat-working">{tr('Продолжение после подсессии')}</small>
      : <><div className="chat-user">{t.message}</div>
        {inputs()}
        <div className="turn-actions request-actions">
          <CreateTickets text={t.message}/><CopyButton text={turnRequestText(t)} label={tr('Копировать запрос')}/>
          <button type="button" className="chat-quiet" title={editLabel} aria-label={editLabel} disabled={disabled} onClick={()=>edit(t)}><Pencil size={14}/></button>
        </div></>}
    <div className="chat-byline">{!subsession && t.kind!=='subsession-result' && (t.apiPreset ? <ApiLogo preset={t.apiPreset}/> : <HarnessLogo targetId={t.provider} name={t.accountName} executable={t.executableName}/>)}{t.accountName}{t.apiPreset && ' · API'}{t.fast && ' ⚡'}{t.model && ' / ' + t.model}{t.reasoning && ' · ' + formatReasoningLevel(t.reasoning)}{t.host && ' @ ' + t.host}<time>{new Date(t.created).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></div>
    {t.clarifications?.map((text,i)=><Fragment key={i}><div className="chat-user">{text}</div>{inputs(i)}</Fragment>)}
    <ChatActivity turn={t} bar={activityBar}/>
    {t.reply && <ChatReply turn={t}/>}
    {t.reviewable && <ChatReview turn={t.id}/>}
    {(t.childIds || (t.childId ? [t.childId] : [])).map(id => {
      const child = children.find(c => c.id === id)
      return child && <button key={id} className="chat-quiet child-link" onClick={() => openChild(id)}><WorkerBadge thread={child}/>{child.title || tr('Подсессия')}</button>
    })}
    {t.contextCompacted && <small className="chat-working">{tr('Ранняя история сжата')}</small>}
    {t.savePending && <div className="chat-error" role="alert">
      {tr('Результат пока не сохранён. STUB повторит сохранение и продолжит очередь. Проверьте место на диске и скопируйте ответ перед выходом.')}
    </div>}
    {failed && <div className="chat-error">
      <div role="status">{reason}</div>
      {detail && reason !== tr(detail) && t.status !== 'interrupted' && <details>
        <summary>{tr('Технические подробности')}</summary>
        <pre>{detail}</pre>
      </details>}
    </div>}
    {t.status !== 'running' && <div className="turn-actions">
      {failed && !t.kind && !t.savePending && detail!=='STUB_STEER_SAVE_FAILED' && <button type="button" className="chat-quiet retry-request" disabled={!canRetry}
        onClick={() => {
          if ((!t.workStarted && !t.steps?.length && !t.reply) || window.confirm(tr('Действия могли выполниться частично. Отправить запрос повторно?'))) retry(t)
        }}><RotateCcw size={14}/>{tr('Повторить запрос')}</button>}
      {failed && !t.kind && switchProfile && <button className="chat-quiet" type="button" disabled={disabled}
        onClick={switchProfile}>{tr('Сменить профиль или модель')}</button>}
      {copyText && t.status==='done' && <ReadAnswer text={copyText}/>}
      {copyText && <CreateTickets text={copyText}/>}
      {copyText && <CopyButton label={tr('Копировать ответ')} text={copyText}/>}
      <button type="button" className="chat-quiet" title={branchLabel} aria-label={branchLabel} disabled={disabled || t.savePending} onClick={()=>branch(t)}><GitBranch size={14}/></button>
    </div>}
  </article>
}
