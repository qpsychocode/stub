import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, ArrowDown, ArrowUp, ChevronsUp, Check, Pencil, Trash2, Paperclip, Link2, Combine, Pause, Play, SendHorizontal, LoaderCircle, Ellipsis, GitBranchPlus, GripVertical, Square } from 'lucide-react'
import { canForkQueued, formatReasoningLevel, queueSendMode, type ChatAccount, type ChatModel, type ChatTurn, type QueueChange, type QueueSend } from '@shared/chat'
import { tr } from '../lib/i18n'
import { cachedCatalog,watchCatalog } from '../lib/catalogs'
import { stash } from './ComposeMenu'
import { CopyButton } from './CopyButton'
import { inputError } from './ChatInputs'
import { api } from '../api'

function QueueProfile({turn,account,update}:{turn:ChatTurn;account?:ChatAccount;update:(change:QueueChange)=>void}) {
  const match=(rows:ChatModel[])=>rows.find(m=>turn.model?m.id===turn.model:m.isDefault)
  const [entry,set]=useState(()=>account && match(cachedCatalog(account)?.models || []))
  useEffect(()=>{
    if(account?.provider!=='codex')return
    return watchCatalog(account,rows=>set(match(rows)))
  },[account,turn.model])
  const levels=account?.provider==='codex'?entry?.levels:undefined
  const title=[turn.accountName,turn.model,turn.reasoning].filter(Boolean).join(' · ')
  return <>
    <small className="queue-profile" title={title}>{levels?.length?[turn.accountName,turn.model].filter(Boolean).join(' · '):title}</small>
    {!!levels?.length && <select aria-label={tr('Уровень рассуждения')} className="queue-effort" disabled={turn.savePending || turn.queueSending}
      value={turn.reasoning || ''} onChange={e=>update({id:turn.id,effort:e.target.value})}>
      {!levels.includes(turn.reasoning||'') && <option disabled value={turn.reasoning||''}>{turn.reasoning||tr('По умолчанию')}</option>}
      {levels.map(l=><option key={l} value={l}>{formatReasoningLevel(l)}</option>)}
    </select>}
  </>
}

function QueueFiles({turn}:{turn:ChatTurn}) {
  const files=turn.attachments
  if(!files?.length) return null
  return <small className="queue-files" title={files.map(f=>f.name).join('\n')}>
    <Paperclip size={13}/>{files.length}
  </small>
}

function QueueEditor({turn,update}:{turn:ChatTurn;update:(change:QueueChange)=>Promise<boolean>}) {
  const key='stub-queue-draft-'+turn.queueEditing
  const [text,set]=useState(()=>{
    try {return sessionStorage.getItem(key) ?? turn.message} catch {return turn.message}
  })
  const [saving,setSaving]=useState(false)
  const save=async (cancel=false)=>{
    if(saving || (!cancel && !text.trim())) return
    setSaving(true)
    const version={id:turn.id,expectedEdit:turn.queueEditing,expectedMessage:turn.message}
    if(await update(cancel ? {...version,edit:'cancel'} : {...version,message:text})) {
      try {sessionStorage.removeItem(key)} catch { /* Session storage may be unavailable. */ }
    } else setSaving(false)
  }
  return <div className="queue-editor">
    <textarea autoFocus aria-label={tr('Править сообщение в очереди')} value={text} rows={2} maxLength={200000} disabled={saving}
      onFocus={e=>e.currentTarget.parentElement?.scrollIntoView({block:'nearest'})}
      onChange={e=>{
        set(e.target.value)
        try {sessionStorage.setItem(key,e.target.value)} catch { /* Keep editing in memory. */ }
      }} onKeyDown={e=>{
        if(e.nativeEvent.isComposing || (e.key!=='Escape' && !(e.key==='Enter' && (e.ctrlKey || e.metaKey)))) return
        e.preventDefault();e.stopPropagation()
        void save(e.key==='Escape')
      }}/>
    <div>
      <QueueFiles turn={turn}/>
      <span>{tr('Задача ждёт окончания правки')}</span>
      <button type="button" className="chat-quiet" title="Esc" disabled={saving} onClick={()=>void save(true)}>{tr('Отмена')}</button>
      <button type="button" className="chat-quiet queue-save" title="Ctrl / ⌘ + Enter" disabled={!text.trim() || saving} onClick={()=>void save()}>
        <Check size={14}/>{tr('Сохранить')}
      </button>
    </div>
  </div>
}

export function ChatQueue({accounts,thread,turns,child=false,busy=false,fail}:{accounts?:ChatAccount[];thread:string;turns:ChatTurn[];child?:boolean;busy?:boolean;fail:(s:string)=>void}) {
  const [expanded,expand]=useState('')
  const [choice,choose]=useState<{id:string;activeId:string;message:string}>()
  const [drop,setDrop]=useState('')
  const list=useRef<HTMLDivElement>(null)
  const details=useRef<HTMLDivElement>(null)
  useEffect(()=>{details.current?.scrollIntoView({block:'nearest'})},[expanded,choice])
  const [sending,setSending]=useState('')
  const [receipt,setReceipt]=useState<{thread:string;message:string}>()
  useEffect(()=>{
    if(!receipt) return
    const timer=window.setTimeout(()=>setReceipt(undefined),4000)
    return ()=>window.clearTimeout(timer)
  },[receipt])
  const lock=useRef(false)
  const active=turns.find(t=>t.status==='running')
  const queue=turns.filter(t=>t.status==='queued')
  useEffect(()=>{
    if(choice && (choice.activeId!==active?.id || !queue.some(t=>t.id===choice.id && t.message===choice.message &&
      queueSendMode(t,active)==='interrupt'))) choose(undefined)
  },[choice,turns])
  const [collapsed,collapse]=useState(false)
  const editing=queue.some(t=>t.queueEditing?.startsWith('desktop-'))
  useEffect(()=>{if(!queue.length || editing) collapse(false)},[queue.length,editing])
  const blocked=busy || !!sending || queue.some(t=>t.queueSending) || turns.some(t=>t.savePending)
  const pending=turns.filter(t=>t.resumable && t.unsent && t.status==='interrupted').map(t=>t.id)
  const update=async (change:QueueChange)=>{
    try {
      await api.chat.queueChange(thread,change)
      if('remove' in change) {
        stash(thread,change.expectedMessage)
        setReceipt({thread,message:tr('Задача удалена из очереди')})
      }
      return true
    } catch { fail(tr('Очередь изменилась. Проверь порядок задач.'));return false }
  }
  const sendNow=async (turn:ChatTurn,now:QueueSend['now'])=>{
    if(lock.current || blocked) return
    if(now==='steer' && active && (active.model!==turn.model || active.reasoning!==turn.reasoning || !!active.fast!==!!turn.fast) &&
      !window.confirm(tr('Настройки задач различаются. Отправить сообщение как уточнение с настройками текущей задачи?'))) return
    lock.current=true
    choose(undefined)
    expand('')
    setSending(turn.id)
    setReceipt(undefined)
    fail('')
    try {
      await api.chat.queueChange(thread,{id:turn.id,now,activeId:active?.id || '',expectedMessage:turn.message,expectedEffort:turn.reasoning})
      const message=now==='steer' ? tr('Агент принял уточнение')
        : now==='fork' ? tr('Сообщение отправлено в новую подсессию')
        : now==='interrupt' ? tr('Задача остановлена. Сообщение отправлено в этот чат.')
        : tr('Задача запущена вне очереди')
      setReceipt({thread,message})
    } catch(e) {
      const message=(e as Error).message
      const known=inputError(message)
      fail(known!==message ? known : message.includes('STUB_DELIVERY_UNKNOWN') ? tr('Нет подтверждения от Codex. Проверь задачу перед повтором.')
        : message.includes('STUB_STEER_SAVE_FAILED') ? tr('Codex принял сообщение, но STUB не смог сохранить его в текущей задаче. Не отправляй его повторно.')
        : message.includes('STUB_STEER_REJECTED') ? tr('Агент не принял уточнение. Сообщение осталось в очереди.')
        : tr('Не удалось отправить сейчас. Проверь текущую задачу и очередь.'))
    } finally {lock.current=false;setSending('')}
  }
  const notice=receipt?.thread===thread && <small className="queue-receipt" role="status"><Check size={14}/>{receipt.message}</small>
  if(!queue.length) return <>
    {!!pending.length && !turns.some(t=>t.status==='running' || t.savePending) &&
      <button className="chat-quiet" onClick={()=>void update({resume:pending})}>{tr('Продолжить очередь')} · {pending.length}</button>}
    {notice}
  </>
  const paused=!!queue[0].queuePaused
  const pauseLabel=tr(paused?'Продолжить очередь':'Приостановить очередь')
  const type='application/x-stub-pending'
  return <><div className="chat-queue" ref={list}>
    <div className="queue-heading">
      <button type="button" className="queue-toggle" disabled={editing} aria-expanded={!collapsed}
        onClick={()=>{expand('');choose(undefined);collapse(!collapsed)}}>
        {collapsed ? <ChevronRight size={14}/> : <ChevronDown size={14}/>}
        <strong role="status" aria-atomic="true">{tr('В очереди')} · {queue.length}</strong>
      </button>
      <button type="button" className="chat-quiet pause-queue" aria-label={pauseLabel} title={pauseLabel}
        onClick={()=>void update({id:queue[0].id,pause:!paused})}>
        {paused ? <Play size={13}/> : <Pause size={13}/>}
      </button>
    </div>
    {!collapsed && queue.map((turn,i)=>{
      const {id,message,attachments}=turn
      const previous=queue[i-1]
      const combinable=previous && !previous.queueSending && !previous.queueEditing && !attachments?.length && !previous.attachments?.length &&
        !turn.afterSuccess && turn.accountId===previous.accountId && turn.model===previous.model &&
        turn.reasoning===previous.reasoning && turn.fast===previous.fast
      const mode=queueSendMode(turn,active)
      const fork=canForkQueued(turn,active,child)
      const forkLabel=tr('Отправить задачу в фоновую подсессию')
      const choosing=mode==='interrupt' && choice?.id===id && choice.activeId===active?.id && choice.message===message
      const inFlight=turn.queueSending || sending===id
      const label=tr('Отправить сейчас')
      const hint=inFlight ? tr('Отправка…')
        : turn.afterSuccess ? tr('Сначала отключи «Только после успеха»')
        : active?.liveControl==='paused' ? tr('Сначала продолжи текущую задачу')
        : mode==='steer' ? tr('Передать работающему агенту как уточнение')
        : mode==='interrupt' ? tr('Выбрать способ отправки')
        : mode==='start' ? tr('Запустить эту задачу вне очереди')
        : tr('Текущая задача не принимает уточнения')
      const open=expanded===id
      const movable=queue.length>1 && !turn.queueEditing && !blocked
      const gripLabel=tr('Перетащить или переместить с помощью Alt + ↑ / ↓')
      if(turn.queueEditing?.startsWith('desktop-')) return <QueueEditor key={turn.queueEditing} turn={turn} update={update}/>
      return <div className="queue-item" key={id} data-drop={drop===id || undefined}
      onKeyDown={e=>{if(e.key==='Escape' && (choosing || open)) {e.stopPropagation();choose(undefined);expand('')}}}
      onDragOver={e=>{if(movable && e.dataTransfer.types.includes(type)) {e.preventDefault();setDrop(id)}}}
      onDrop={e=>{
        if(!movable || !e.dataTransfer.types.includes(type)) return
        e.preventDefault();e.stopPropagation()
        setDrop('')
        const from=e.dataTransfer.getData(type)
        if(from!==id) void update({id:from,before:id})
      }}>
        {queue.length>1 && <button type="button" className="chat-quiet queue-grip" title={gripLabel} aria-label={gripLabel}
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" draggable={movable} disabled={!movable}
          onDragStart={e=>{e.dataTransfer.setData(type,id);e.dataTransfer.effectAllowed='move';e.dataTransfer.setDragImage(e.currentTarget.parentElement!,12,14)}}
          onDragEnd={()=>setDrop('')}
          onClick={()=>{choose(undefined);expand(open?'':id)}}
          onKeyDown={e=>{
            if(!e.altKey || !['ArrowUp','ArrowDown'].includes(e.key)) return
            e.preventDefault();e.stopPropagation()
            const target=e.key==='ArrowUp'?previous:queue[i+1]
            if(target) void update({id,before:target.id})
          }}><GripVertical size={15}/></button>}
        <span className="queue-message" title={message}>{i+1}. {message}</span>
        <QueueFiles turn={turn}/>
        {turn.queueEditing ? <div className="queue-actions">
          {tr('Правка на телефоне')}
          <button type="button" className="chat-quiet" onClick={()=>{
            if(window.confirm(tr('Отменить правку на телефоне? Задача может сразу запуститься с прежним текстом.')))
              void update({id,edit:'cancel',expectedEdit:turn.queueEditing,expectedMessage:message})
          }}>{tr('Отменить правку')}</button>
        </div> : <div className="queue-actions">
        <button type="button" className="chat-quiet queue-now" aria-label={label} title={label+' · '+hint}
          aria-expanded={mode==='interrupt'?!!choosing:undefined} aria-busy={!!inFlight} disabled={!mode || blocked} onClick={e=>{
            if(!mode || e.detail>1) return
            if(mode==='interrupt' && active) {
              expand('')
              choose(choosing?undefined:{id,activeId:active.id,message})
            } else void sendNow(turn,mode)
          }}>
          {inFlight ? <LoaderCircle size={14} className="spin"/> : <SendHorizontal size={14}/>}
        </button>
        {fork && <button type="button" className="chat-quiet queue-fork" title={forkLabel} aria-label={forkLabel}
          disabled={blocked} onClick={e=>{if(e.detail<2) void sendNow(turn,'fork')}}><GitBranchPlus size={15}/></button>}
        <button type="button" className="chat-quiet queue-edit" title={tr('Редактировать')} aria-label={tr('Править сообщение в очереди')}
          disabled={!!inFlight} onClick={()=>{expand('');choose(undefined);void update({id,edit:'desktop',expectedMessage:message})}}>
          <Pencil size={14}/>
        </button>
        <button type="button" className="chat-quiet queue-remove" title={tr('Удалить')} aria-label={tr('Убрать из очереди')}
          disabled={!!inFlight} onClick={e=>{
            if(e.detail>1 || (attachments?.length && !window.confirm(tr('Убрать задачу вместе с вложениями? Вернуть можно будет только текст.'))))return
            void update({id,remove:true,expectedMessage:message})
          }}>
          <Trash2 size={15}/>
        </button>
        <button type="button" className="chat-quiet queue-more" aria-label={tr('Действия с задачей')} title={tr('Действия с задачей')}
          disabled={!!inFlight} aria-expanded={open} onClick={()=>{choose(undefined);expand(open?'':id)}}>
          {turn.afterSuccess ? <Link2 size={14}/> : <Ellipsis size={16}/>}
        </button>
        </div>}
        {choosing && !inFlight && <div className="queue-options queue-destination" ref={details}>
          <span>{tr('Текущая задача не принимает уточнения')}. {tr('Для отправки в этот чат нужно остановить задачу. Частичный ответ сохранится.')}</span>
          <button type="button" className="chat-quiet" disabled={blocked} onClick={()=>void sendNow(turn,'interrupt')}>
            <Square size={12}/>{tr('Остановить и отправить сюда')}
          </button>
          {fork && <button type="button" className="chat-quiet" disabled={blocked} onClick={()=>void sendNow(turn,'fork')}>
            <GitBranchPlus size={14}/>{tr('В новую подсессию')}
          </button>}
          <button type="button" className="chat-quiet" onClick={()=>choose(undefined)}>{tr('Отмена')}</button>
        </div>}
        {open && !inFlight && !turn.queueEditing && <div className="queue-options" ref={details}>
            {previous && <button type="button" className="chat-quiet" title={tr('В начало очереди')} aria-label={tr('В начало очереди')} onClick={async ()=>{
              if(await update({id,before:queue[0].id})) {
                expand('')
                list.current?.scrollTo({top:0})
              }
            }}>
              <ChevronsUp size={14}/>
            </button>}
            {previous && <button type="button" className="chat-quiet" aria-label={tr('Выше')} title={tr('Выше')} onClick={()=>void update({id,before:previous.id})}><ArrowUp size={14}/></button>}
            {i<queue.length-1 && <button type="button" className="chat-quiet" aria-label={tr('Ниже')} title={tr('Ниже')} onClick={()=>void update({id,before:queue[i+1].id})}><ArrowDown size={14}/></button>}
            <CopyButton text={message} label={tr('Копировать запрос')}/>
            <button type="button" className="chat-quiet" aria-label={tr('Только после успеха')} title={tr('Только после успеха')} aria-pressed={!!turn.afterSuccess} onClick={()=>void update({id,afterSuccess:!turn.afterSuccess})}><Link2 size={14}/></button>
            {combinable && <button type="button" className="chat-quiet" aria-label={tr('Объединить с предыдущим')} title={tr('Объединить с предыдущим')} onClick={()=>{if(window.confirm(tr('Отправить оба текста одним заданием?'))) void update({id,combine:previous.id})}}><Combine size={14}/></button>}
            <QueueProfile turn={turn} account={accounts?.find(a=>a.id===turn.accountId)} update={update}/>
        </div>}
    </div>})}
  </div>{notice}</>
}
