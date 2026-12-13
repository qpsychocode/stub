import { useState,useEffect } from 'react'
import { GitCompare } from 'lucide-react'
import type { ProjectMode,Review,ReviewAction } from '@shared/chat'
import { tr } from '../lib/i18n'
import { api } from '../api'

export function ProjectOptions({project,section}:{project:string;section:"git"|"agents"}) {
  const [mode,set]=useState<ProjectMode>()
  const [failed,fail]=useState(false)
  const update=(next?:ProjectMode)=>void api.chat.projectMode(project,next).then(set,()=>fail(true))
  useEffect(()=>{update()},[project])
  return <div className="project-options">
    {failed && <p role="alert">{tr('Настройки недоступны')}</p>}
    {mode && section==="git" && <>
      <label><input type="checkbox" checked={mode.git} onChange={e=>update({...mode,git:e.target.checked})}/>{tr('Показывать изменения Git за время задачи')}</label>
      {mode.git && <label><input type="checkbox" checked={mode.isolate} onChange={e=>update({...mode,isolate:e.target.checked})}/>{tr('Запускать новые локальные подсессии в отдельных worktree от HEAD. Копии останутся на диске.')}</label>}
    </>}
    {mode && section==="agents" && <label><input type="checkbox" checked={mode.interactive} onChange={e=>update({...mode,interactive:e.target.checked})}/>{tr('Уточнения во время работы Codex через app-server')}</label>}
  </div>
}

export function ChatReview({turn}:{turn:string}) {
  const [review,set]=useState<Review>()
  const [busy,wait]=useState(false)
  const [error,fail]=useState(false)
  const [message,change]=useState('')
  const load=async(action?:ReviewAction)=>{
    if(action && action.action!=='open' && !window.confirm(tr('Подтвердить действие с файлом «{0}»?',action.path))) return
    wait(true)
    try { set(await api.chat.review(turn,action));fail(false) } catch {fail(true)} finally { wait(false) }
  }
  return <details className="chat-review" onToggle={e=>{if(e.currentTarget.open) void load()}}>
    <summary><GitCompare size={14}/> {tr('Изменения за время задачи')} {review?.files.length}</summary>
    {error && <p role="alert">{tr('Не удалось выполнить действие. Проверь состояние репозитория.')}</p>}
    {review && <>
      <p>{review.folder}</p>
      {review.partial && <p>{tr('Часть файлов пропущена, включая правки, существовавшие до запуска.')}</p>}
      {review.files.map(({path,patch,conflict,state})=><details key={path}>
        <summary>{path} {patch && <b>+{(patch.match(/^\+(?!\+\+)/gm)||[]).length} −{(patch.match(/^-(?!--)/gm)||[]).length}</b>}</summary>
        {conflict && <p>{tr('Обнаружены другие изменения. Применение заблокировано.')}</p>}
        {patch && <pre>{patch.split('\n').map((line,i)=><span key={i} data-sign={line[0]}>{line+'\n'}</span>)}</pre>}
        {patch && <button disabled={busy} onClick={()=>void load({action:'open',path})}>{tr('Открыть в VS Code')}</button>}
        {!conflict && patch && (review.isolated && state==='pending' ?
          <button disabled={busy} onClick={()=>void load({action:'apply',path})}>{tr('Принять файл')}</button> :
          <>
            <button disabled={busy} onClick={()=>void load({action:'revert',path})}>{tr('Откатить файл')}</button>
            <input value={message} placeholder={tr('Сообщение коммита')} onChange={e=>change(e.target.value)}/>
            <button disabled={busy || !message.trim()} onClick={()=>void load({action:'commit',path,message})}>{tr('Закоммитить файл')}</button>
          </>)}
        {state==='committed' && tr('Коммит создан')}
        {state==='reverted' && tr('Изменения отменены')}
      </details>)}
    </>}
  </details>
}
