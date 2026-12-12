import { GitBranch, Pencil, RotateCcw } from 'lucide-react'
import { formatReasoningLevel, visibleReply, type ChatThread, type ChatTurn } from '@shared/chat'
import { agentDiagnostic, contextLengthExceeded, eligibilityDisconnect } from '@shared/chat-errors'
import { tr } from '../lib/i18n'
import { ChatReply, Resource } from './ChatReply'
import { inputError } from './ChatInputs'
import { ChatActivity } from './ChatActivity'
import { CopyButton } from './CopyButton'
import { HarnessLogo } from './HarnessLogo'

function failureReason(turn: ChatTurn, detail: string): string {
  if (detail === 'STUB_CHAT_SAVE_FAILED') return tr('Не удалось сохранить результат. Скопируйте ответ и проверьте свободное место на диске.')
  if (detail === 'STUB_QUEUE_ENDED') return tr('STUB закрылся, пока сообщение было в очереди. Оно не отправлено.')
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

type Props = {
  turn: ChatTurn
  children: ChatThread[]
  openChild: (id:string) => void
  retry: (t:ChatTurn) => void
  edit: (t:ChatTurn) => void
  branch: (t:ChatTurn) => void
  canRetry: boolean
  disabled: boolean
}
export function ChatTurnView({turn:t,children,openChild,retry,edit,branch,canRetry,disabled}:Props) {
  const failed = t.status === 'error' || t.status === 'interrupted'
  const copyText = failed ? visibleReply(t.reply) : t.reply
  const detail = failed ? agentDiagnostic(t.error) : ''
  const reason = failed ? failureReason(t,detail) : ''
  const branchLabel = tr('Создать ветку отсюда')
  const editLabel = tr('Изменить запрос')
  return <article className={'chat-turn ' + (t.kind || '')} data-turn={t.id}>
    {t.kind === 'subsession-result'
      ? <header><GitBranch size={15}/><strong>{tr('Результат подсессии')}</strong><span>{t.message}</span></header>
      : t.kind === 'continuation' ? <small className="chat-working">{tr('Продолжение после подсессии')}</small>
      : <><div className="chat-user">{t.message}</div>
        {t.attachments?.some(f=>f.origin) && <div className="sent-inputs">{t.attachments.filter(f=>f.origin).map((file,i)=>
          <Resource key={i} file={file} turn={t.id} link={{target:file.name,label:file.name,image:false}}/>)}</div>}
        <div className="turn-actions request-actions">
          <CopyButton text={t.message} label={tr('Копировать запрос')}/>
          <button type="button" className="chat-quiet" title={editLabel} aria-label={editLabel} disabled={disabled} onClick={()=>edit(t)}><Pencil size={14}/></button>
        </div></>}
    <div className="chat-byline"><HarnessLogo targetId={t.provider} name={t.accountName} executable={t.executableName}/>{t.accountName}{t.fast && ' ⚡'}{t.model && ' / ' + t.model}{t.reasoning && ' · ' + formatReasoningLevel(t.reasoning)}{t.host && ' @ ' + t.host}<time>{new Date(t.created).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></div>
    <ChatActivity turn={t}/>
    {t.reply && <ChatReply turn={t}/>}
    {(t.childIds || (t.childId ? [t.childId] : [])).map(id => {
      const child = children.find(c => c.id === id)
      return child && <button key={id} className="chat-quiet child-link" onClick={() => openChild(id)}><GitBranch size={14}/>{child.title || tr('Подсессия')}</button>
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
      {failed && !t.kind && !t.savePending && <button type="button" className="chat-quiet retry-request" disabled={!canRetry}
        onClick={() => {
          if ((!t.workStarted && !t.steps?.length && !t.reply) || window.confirm(tr('Действия могли выполниться частично. Отправить запрос повторно?'))) retry(t)
        }}><RotateCcw size={14}/>{tr('Повторить запрос')}</button>}
      {copyText && <CopyButton label={tr('Копировать ответ')} text={copyText}/>}
      <button type="button" className="chat-quiet" title={branchLabel} aria-label={branchLabel} disabled={disabled || t.savePending} onClick={()=>branch(t)}><GitBranch size={14}/></button>
    </div>}
  </article>
}
