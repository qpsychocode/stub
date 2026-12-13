import { createPortal } from 'react-dom'
import { useRef, useState } from 'react'
import { BookOpen, Pin, Trash2, X } from 'lucide-react'
import type { NoteChange, ProjectNotes as Notes } from '@shared/chat'
import { tr } from '../lib/i18n'
import { api } from '../api'
import { useEscLayer } from '../lib/layers'

export function ProjectNotes({project}:{project:string}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [open,show]=useState(false)
  const [data,set]=useState<Notes>()
  const [error,fail]=useState(false)
  const [text,change]=useState('')
  const [id,edit]=useState('')
  const current=data?.items.find(n=>n.id===id)
  const update=async (action?:NoteChange)=>{
    try {
      set(await api.chat.projectNotes(project,action))
      fail(false)
      if(!action || ('id' in action && action.id===id) || ('remove' in action && action.remove===id) || ('text' in action && !action.id)){ edit('');change('') }
    } catch { fail(true) }
  }
  useEscLayer(open,()=>dialog.current?.close())
  return <>
    <button className="toggle-tickets" title={tr('Память проекта')} aria-label={tr('Память проекта')} onClick={()=>{
      dialog.current?.showModal();show(true);void update()
    }}><BookOpen size={15}/>{tr('Память проекта')}</button>
    {createPortal(<dialog className="agent-center project-notes" ref={dialog} onClose={()=>show(false)}>
      <header><strong>{tr('Память проекта')}</strong><button aria-label={tr('Закрыть')} onClick={()=>dialog.current?.close()}><X size={17}/></button></header>
      <div>
        <p>{tr('До 20 подтверждённых записей передаются агентам проекта. Сначала закреплённые. Не добавляй секреты.')}</p>
        <label><input type="checkbox" checked={!!data?.auto} onChange={e=>void update({auto:e.target.checked})}/>{tr('Предлагать записи из строк «Запомни», «Решение» и «Правило»')}</label>
        {data?.items.map(n=><div className="agent-row" key={n.id}>
          <button onClick={()=>{edit(n.id);change(n.text)}}>{n.suggestion && <small>{tr('Проверь перед сохранением')} · </small>}{n.text}</button>
          {!n.suggestion && <button aria-pressed={n.pinned} aria-label={tr('Закрепить запись')} onClick={()=>void update({...n,pinned:!n.pinned})}><Pin size={15}/></button>}
          <button aria-label={tr('Удалить')} onClick={()=>void update({remove:n.id})}><Trash2 size={15}/></button>
        </div>)}
      </div>
      {error && <p role="alert">{tr('Проверь текст. Секреты и длинные идентификаторы запрещены. Лимит — 50 записей.')}</p>}
      <form onSubmit={e=>{e.preventDefault();void update({id:id||undefined,text,pinned:!!current?.pinned})}}>
        <textarea rows={1} aria-label={tr('Запись для проекта')} placeholder={tr('Запись для проекта')} maxLength={500} value={text} onChange={e=>change(e.target.value)}
          onKeyDown={e=>{
            if(e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing){
              e.preventDefault()
              if (text.trim() && !e.repeat) e.currentTarget.form?.requestSubmit()
            }
          }}/>
        {id && <button type="button" onClick={()=>{edit('');change('')}}>{tr('Отмена')}</button>}
        <button disabled={!text.trim()}>{tr('Сохранить')}</button>
      </form>
    </dialog>,document.body)}
  </>
}
