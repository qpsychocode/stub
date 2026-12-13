import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronsUp, Check, Pencil, Trash2, Paperclip, Link2, Combine, Pause, Play, SendHorizontal, LoaderCircle, Ellipsis } from 'lucide-react'
import { formatReasoningLevel, queueSendMode, type ChatAccount, type ChatModel, type ChatTurn, type QueueChange, type QueueSend } from '@shared/chat'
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
  const list=useRef<HTMLDivElement>(null)
  const details=useRef<HTMLDivElement>(null)
  useEffect(()=>{details.current?.scrollIntoView({block:'nearest'})},[expanded])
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
    if(now==='background' && !window.confirm(tr('Текущий агент не получит это сообщение. Перенести его задачу в фон и запустить выбранную отдельно? Обе задачи смогут одновременно менять одни и те же файлы.'))) return
    if(now==='steer' && active && (active.reasoning!==turn.reasoning || !!active.fast!==!!turn.fast) &&
      !window.confirm(tr('Настройки задач различаются. Отправить сообщение как уточнение с настройками текущей задачи?'))) return
    lock.current=true
    setSending(turn.id)
    setReceipt(undefined)
    fail('')
    try {
      await api.chat.queueChange(thread,{id:turn.id,now,activeId:active?.id || '',expectedMessage:turn.message,expectedEffort:turn.reasoning})
      const message=now==='steer' ? tr('Агент принял уточнение')
        : now==='background' ? tr('Текущая задача в фоне. Выбранная запущена здесь.')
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
    <strong role="status" aria-atomic="true">{tr('В очереди')} · {queue.length}</strong>
    <button type="button" className="chat-quiet pause-queue" aria-label={pauseLabel} title={pauseLabel}
      onClick={()=>void update({id:queue[0].id,pause:!paused})}>
      {paused ? <Play size={13}/> : <Pause size={13}/>}<span>{pauseLabel}</span>
    </button>
    {queue.map((turn,i)=>{
      const {id,message,attachments}=turn
      const previous=queue[i-1]
      const combinable=previous && !previous.queueSending && !previous.queueEditing && !attachments?.length && !previous.attachments?.length &&
        !turn.afterSuccess && turn.accountId===previous.accountId && turn.model===previous.model &&
        turn.reasoning===previous.reasoning && turn.fast===previous.fast
      const mode=queueSendMode(turn,active,child || !!turn.apiPreset || !!active?.apiPreset)
      const inFlight=turn.queueSending || sending===id
      const label=tr('Отправить сейчас')
      const hint=inFlight ? tr('Отправка…')
        : turn.afterSuccess ? tr('Сначала отключи «Только после успеха»')
        : active?.liveControl==='paused' ? tr('Сначала продолжи текущую задачу')
        : mode==='steer' ? tr('Передать работающему агенту как уточнение')
        : mode==='background' ? tr('Перенести текущую задачу в фон и запустить эту')
        : mode==='start' ? tr('Запустить эту задачу вне очереди')
        : tr('Текущая задача не принимает уточнения')
      const open=expanded===id
      if(turn.queueEditing?.startsWith('desktop-')) return <QueueEditor key={turn.queueEditing} turn={turn} update={update}/>
      return <div className="queue-item" key={id} draggable={!turn.queueEditing && !inFlight && !open}
      onDragStart={e=>{e.dataTransfer.setData(type,id);e.dataTransfer.effectAllowed='move'}}
      onDragOver={e=>{if(e.dataTransfer.types.includes(type)) e.preventDefault()}}
      onDrop={e=>{
        if(!e.dataTransfer.types.includes(type)) return
        e.preventDefault();e.stopPropagation()
        const from=e.dataTransfer.getData(type)
        if(from!==id) void update({id:from,before:id})
      }}>
        <span className="queue-message" title={message}>{i+1}. {message}</span>
        <QueueFiles turn={turn}/>
        {turn.queueEditing ? <div className="queue-actions">
          {tr('Правка на телефоне')}
          <button type="button" className="chat-quiet" onClick={()=>{
            if(window.confirm(tr('Отменить правку на телефоне? Задача может сразу запуститься с прежним текстом.')))
              void update({id,edit:'cancel',expectedEdit:turn.queueEditing,expectedMessage:message})
          }}>{tr('Отменить правку')}</button>
        </div> : <div className="queue-actions">
        <button type="button" className="chat-quiet queue-now" aria-label={label} title={hint}
          aria-busy={!!inFlight} disabled={!mode || blocked} onClick={e=>{if(mode && e.detail<2) void sendNow(turn,mode)}}>
          {inFlight ? <LoaderCircle size={14} className="spin"/> : <SendHorizontal size={14}/>}
          <span>{inFlight ? tr('Отправка…') : label}</span><small>{tr('Сейчас')}</small>
        </button>
        <button type="button" className="chat-quiet queue-edit" title={tr('Редактировать')} aria-label={tr('Править сообщение в очереди')}
          disabled={!!inFlight} onClick={()=>{expand('');void update({id,edit:'desktop',expectedMessage:message})}}>
          <Pencil size={14}/><span>{tr('Редактировать')}</span>
        </button>
        <button type="button" className="chat-quiet queue-remove" title={tr('Удалить')} aria-label={tr('Убрать из очереди')}
          disabled={!!inFlight} onClick={e=>{
            if(e.detail>1 || (attachments?.length && !window.confirm(tr('Убрать задачу вместе с вложениями? Вернуть можно будет только текст.'))))return
            void update({id,remove:true,expectedMessage:message})
          }}>
          <Trash2 size={15}/><span>{tr('Удалить')}</span>
        </button>
        <button type="button" className="chat-quiet queue-more" aria-label={tr('Действия с задачей')} title={tr('Действия с задачей')}
          disabled={!!inFlight} aria-expanded={open} onClick={()=>expand(open?'':id)}>
          {turn.afterSuccess ? <Link2 size={14}/> : <Ellipsis size={16}/>}
        </button>
        </div>}
        {open && !inFlight && !turn.queueEditing && <div className="queue-options" ref={details}>
            {previous && <button type="button" className="chat-quiet" onClick={async ()=>{
              if(await update({id,before:queue[0].id})) {
                expand('')
                list.current?.scrollTo({top:0})
              }
            }}>
              <ChevronsUp size={14}/>{tr('В начало очереди')}
            </button>}
            {previous && <button type="button" className="chat-quiet" aria-label={tr('Выше')} title={tr('Выше')} onClick={()=>void update({id,before:previous.id})}><ArrowUp size={14}/></button>}
            {i<queue.length-1 && <button type="button" className="chat-quiet" aria-label={tr('Ниже')} title={tr('Ниже')} onClick={()=>void update({id,before:queue[i+1].id})}><ArrowDown size={14}/></button>}
            <CopyButton text={message} label={tr('Копировать запрос')}/>
            <button type="button" className="chat-quiet" aria-pressed={!!turn.afterSuccess} onClick={()=>void update({id,afterSuccess:!turn.afterSuccess})}><Link2 size={14}/>{tr('Только после успеха')}</button>
            {combinable && <button type="button" className="chat-quiet" aria-label={tr('Объединить с предыдущим')} title={tr('Объединить с предыдущим')} onClick={()=>{if(window.confirm(tr('Отправить оба текста одним заданием?'))) void update({id,combine:previous.id})}}><Combine size={14}/></button>}
            <QueueProfile turn={turn} account={accounts?.find(a=>a.id===turn.accountId)} update={update}/>
        </div>}
    </div>})}
  </div>{notice}</>
}
