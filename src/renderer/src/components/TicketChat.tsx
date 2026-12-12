import type { Dictation } from '../store/useDictation'
import { ContextLimit } from './ContextLimit'
import { ChatVoice } from './ChatVoice'
import { ChatReply } from './ChatReply'
import { ChatActivity } from './ChatActivity'
import { prepareAccount, recentlyConfirmed, checkProfiles, forgetProfile } from '../lib/catalogs'
import { PanelResize, usePanelWidth } from './PanelResize'
import { ModelPicker } from './ModelPicker'
import { HarnessLogo } from './HarnessLogo'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Tickets, X, GitFork, GitBranch, ArrowUp, ChevronDown, MessageSquare, ArrowLeft, Pin, Trash2, Plus, SlidersHorizontal, Square, SquareTerminal, PanelLeft } from 'lucide-react'
import { DEFAULT_CONTEXT_LIMIT, formatReasoningLevel, accountEndpoint, PROVIDERS, type AgentSelection, type ChatAccount, type ChatTurn, type ChatThread } from '@shared/chat'
import type { Ticket } from '@shared/contract'
import { api } from '../api'
import { openTerminal } from '../lib/terminals'
import { tr } from '../lib/i18n'
import { ChatConnections } from './ChatConnections'
import '../styles/chat.css'

const draftKey = (id: string): string => 'stub-chat-draft-' + id

const workerKey = (id:string):string => 'stub-chat-worker-' + id
function savedWorker(id:string):AgentSelection | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(workerKey(id)) || 'null')
    if (typeof value?.accountId === 'string' && typeof value.model === 'string' && typeof (value.reasoning ?? '') === 'string')
      return {accountId:value.accountId,model:value.model,reasoning:value.reasoning ?? ''}
  } catch { /* Ignore damaged local preferences. */ }
}

const ticketType = 'application/x-stub-ticket'
function Conversation({ changeLimit, dict, parent, children, openChild, thread, ticket, tickets, persisted, accounts, busy, manage, preferred, showTerminal, flush, sidebarOpen, toggleSidebar }: {
  changeLimit:(value:number)=>Promise<void>
  children: ChatThread[]; openChild: (id:string) => void
  dict: Dictation; parent: () => void
  thread: ChatThread; ticket?: Ticket; tickets: Ticket[]; persisted: boolean; busy: boolean; accounts: ChatAccount[]; manage: (id: string) => void; preferred: { id: string }; showTerminal: () => void; flush: () => Promise<void>
  sidebarOpen: boolean; toggleSidebar: () => void
}): JSX.Element {
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [accountId, select] = useState('')
  const [model, setModel] = useState('')
  const [reasoning,setReasoning] = useState('')
  const choice = useRef<HTMLButtonElement>(null)
  const [over,setOver] = useState(false)
  const workerChoice = useRef<HTMLButtonElement>(null)
  const [picker, setPicker] = useState<'main'|'worker'|null>(null)
  const [worker,setWorker] = useState<AgentSelection | undefined>(() => thread.parentId ? undefined : savedWorker(thread.id))
  const workerAccount = accounts.find(a => a.id === worker?.accountId)
  // Authentication can finish after the user has changed the default.
  const workerForSend = useRef<AgentSelection | undefined>(undefined)
  useLayoutEffect(() => { workerForSend.current = workerAccount ? worker : undefined },[workerAccount,worker])
  const closePicker = useCallback(() => { setPicker(null); (picker === 'worker' ? workerChoice : choice).current?.focus() },[picker])
  const [opening, setOpening] = useState(false)
  const [draft, setDraft] = useState(() => sessionStorage.getItem(draftKey(thread.id)) || '')
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const composerValue = dict.chatVoice ? dict.transcript : draft
  const composerEl = composerRef.current
  const caretBefore = dict.chatVoice && composerEl ? { start: composerEl.selectionStart, end: composerEl.selectionEnd, atEnd: composerEl.selectionEnd === composerEl.value.length } : null
  useLayoutEffect(() => {
    const t = composerRef.current
    if (!dict.chatVoice || !t || !caretBefore) return
    if (caretBefore.atEnd) {
      t.setSelectionRange(composerValue.length, composerValue.length)
      t.scrollTop = t.scrollHeight
    } else {
      t.setSelectionRange(Math.min(caretBefore.start, composerValue.length), Math.min(caretBefore.end, composerValue.length))
    }
  }, [dict.chatVoice, composerValue])
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [sending, setSending] = useState(false)
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    let valid = true
    const newer = new Map<string, ChatTurn>()
    const off = api.chat.onChange(t => {
      if (!valid || (t.threadId || t.ticketId) !== thread.id) return
      newer.set(t.id, t)
      setTurns(prev => prev.some(v => v.id === t.id) ? prev.map(v => v.id === t.id ? t : v) : [...prev, t])
    })
    let generation = 0, initial = true
    const reload = () => {
      const current = ++generation
      newer.clear()
      void api.chat.history(thread.id).then(rows => {
        if (!valid || current!==generation) return
        const merged = new Map(rows.map(t => [t.id, t]))
        newer.forEach(t => merged.set(t.id, t))
        const all = [...merged.values()]
        setTurns(all)
        if (!initial) return
        initial = false
        const last = all.filter(t => !t.kind).at(-1)
        const variant = last?.provider === 'antigravity' && !last.reasoning ? last.model.match(/^(.+?)-(low|medium|high|x-?high|max|ultra|minimal|off|none)$/) : null
        select(last?.accountId || ''); setModel(variant?.[1] || last?.model || ''); setReasoning(variant?.[2] || last?.reasoning || ''); setReady(true)
      }).catch(e => valid && setError(e.message))
    }
    reload()
    const stop = api.chat.onSync(reload)
    return () => { valid = false; alive.current = false; off(); stop() }
  }, [thread.id])
  useEffect(() => { if (preferred.id) { select(preferred.id); setModel(''); setReasoning('') } }, [preferred])
  useEffect(() => { if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight }, [turns])
  const active = turns.find(t => t.status === 'running')
  const account = accounts.find(a => a.id === accountId) || (!accountId ? accounts[0] : undefined)
  const chosen = account?.id || ''
  useEffect(() => { if (ready && !accountId && chosen) select(chosen) }, [ready, accountId, chosen])
  const launch = async (): Promise<void> => {
    if (!account || account.provider === 'custom' || opening) return
    setOpening(true)
    try {
      await flush()
      await openTerminal(account.provider, thread.projectId, '', { ...account, host: accountEndpoint(account), ticket: persisted ? thread.id : thread.ticketId, model, reasoning })
      if (alive.current) showTerminal()
    } catch (e) { if (alive.current) setError((e as Error).message) }
    finally { if (alive.current) setOpening(false) }
  }
  const changeDraft = (value: string): void => { setDraft(value); sessionStorage.setItem(draftKey(thread.id), value) }
  const changeWorker = (selection?:AgentSelection):void => {
    if (selection) localStorage.setItem(workerKey(thread.id),JSON.stringify(selection))
    else localStorage.removeItem(workerKey(thread.id))
    setWorker(selection)
    void api.chat.setActiveWorker(thread.id,selection).catch(e=>{ if (alive.current) setError(e.message) })
  }
  const send = async (background = false): Promise<void> => {
    if (!draft.trim() || !account || (background && worker && !workerAccount) || (active && !background) || sending || dict.chatVoice || !ready) return
    setSending(true); setError(''); follow.current = true
    try {
      await flush()
      if (!await prepareAccount(background && workerAccount ? workerAccount : account)) throw Error(tr('Проверьте вход в выбранный профиль'))
      const selection = { reasoning, accountId: account.id, model: model.trim() }
      if (background) await api.chat.forkThread(thread.id,draft,worker || selection)
      else await api.chat.start({ id: crypto.randomUUID(), ticketId: thread.ticketId, threadId: thread.id, newThreadProject: thread.projectId, ...(!persisted ? {contextLimit:thread.contextLimit} : {}), ...selection, worker:workerForSend.current, message: draft })
      sessionStorage.removeItem(draftKey(thread.id))
      if (alive.current) setDraft('')
    } catch (e) { if (alive.current) setError((e as Error).message) } finally { if (alive.current) setSending(false) }
  }
  return <section className="conversation" data-empty={!ticket && !turns.length && !persisted} data-dragover={over}
    onDragOver={e => { if (!sending && e.dataTransfer.types.includes(ticketType)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(true) } }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false) }}
    onDrop={e => {
      setOver(false)
      if (sending || !e.dataTransfer.types.includes(ticketType)) return
      e.preventDefault()
      const item = tickets.find(t => t.id === e.dataTransfer.getData(ticketType))
      if (item) changeDraft([draft.trimEnd(),item.key + ' · ' + item.title,item.body].filter(Boolean).join('\n\n'))
    }}>
    <header className="conversation-head"><div className="conversation-title"><button type="button" className="chat-quiet sidebar-toggle" aria-pressed={sidebarOpen} aria-label={tr('Показать или скрыть список чатов')} title={tr('Показать или скрыть список чатов')} onClick={toggleSidebar}><PanelLeft size={15}/></button><div className="conversation-title-text">{ticket && <span className="ticket-code">{ticket.key} · {ticket.title}</span>}<h2>{thread.title || tr(thread.parentId ? 'Подсессия' : 'Новый чат')}</h2></div></div>
      <div className="chat-actions"><ContextLimit value={thread.contextLimit || DEFAULT_CONTEXT_LIMIT} change={changeLimit}/>{thread.parentId && <button className="chat-quiet" onClick={parent}><ArrowLeft size={14}/>{tr('К родителю')}</button>}{account && account.provider !== 'custom' && <button className="chat-quiet" disabled={opening} onClick={() => void launch()}><SquareTerminal size={15}/>{tr('Открыть CLI')}</button>}
      <button className="chat-quiet" onClick={() => manage(chosen)}><SlidersHorizontal size={15}/>{tr('Подключения')}</button></div></header>
    <div className="chat-log" ref={log} role="log" aria-label={tr('История чата')} onScroll={() => { const el = log.current!; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 70 }}>
      {!turns.length && ready && ticket && <div className="chat-intro"><span className="ticket-code">{ticket.key}</span><h3>{ticket.title}</h3>{ticket.body && <p>{ticket.body}</p>}</div>}
      {turns.map(t => <article key={t.id} className={'chat-turn ' + (t.kind || '')}>{t.kind === 'subsession-result'
        ? <header><GitBranch size={15}/><strong>{tr('Результат подсессии')}</strong><span>{t.message}</span></header>
        : t.kind === 'continuation' ? <small className="chat-working">{tr('Продолжение после подсессии')}</small>
        : <div className="chat-user">{t.message}</div>}
        <div className="chat-byline"><HarnessLogo targetId={t.provider} name={t.accountName} executable={t.executableName}/>{t.accountName}{t.model && ' / ' + t.model}{t.reasoning && ' · ' + formatReasoningLevel(t.reasoning)}{t.host && ' @ ' + t.host}<time>{new Date(t.created).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></div>
        <ChatActivity turn={t}/>
        {t.reply && <ChatReply turn={t}/>}
        {(t.childIds || (t.childId ? [t.childId] : [])).map(id => {
          const child = children.find(c => c.id === id)
          return child && <button key={id} className="chat-quiet child-link" onClick={() => openChild(id)}><GitBranch size={14}/>{child.title || tr('Подсессия')}</button>
        })}
        {t.contextCompacted && <small className="chat-working">{tr('Ранняя история сжата')}</small>}
        {['error','interrupted'].includes(t.status) && <div className="chat-error"><strong>{tr(t.status === 'interrupted' ? 'Ответ прерван' : 'Ошибка агента')}</strong> {tr(t.error)}</div>}
      </article>)}
    </div>
    <div className="chat-composer">
      {error && <p className="chat-error" role="alert">{error}</p>}
      {!!ticket?.images?.length && <small>{tr('В чат передаётся текст тикета. Для вложений используй терминал.')}</small>}
      <textarea ref={composerRef} aria-label={tr('Сообщение агенту')} placeholder={tr(dict.chatVoice ? 'Говори — текст можно править прямо на ходу…' : 'Сообщение агенту…')} value={composerValue} readOnly={dict.chatVoice && (dict.phase === 'finishing' || dict.phase === 'processing')} disabled={sending} onChange={e => dict.chatVoice ? dict.editTranscript(e.target.value) : changeDraft(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (dict.chatVoice) void dict.stop(); else void send() } }}/>
      {worker && <div className="worker-selection">
        <GitFork size={15}/><span>{tr('Субагент по умолчанию')}</span>
        <button type="button" className="worker-edit" ref={workerChoice} aria-haspopup="dialog" aria-expanded={picker==='worker'} onClick={()=>setPicker(picker==='worker' ? null : 'worker')}>
          {workerAccount && <HarnessLogo targetId={workerAccount.provider} name={workerAccount.name} executable={workerAccount.executable}/>}
          <strong>{workerAccount?.name || tr('Профиль недоступен')}</strong>
          <span>{worker.model || tr('По умолчанию')}{worker.reasoning && ' · ' + formatReasoningLevel(worker.reasoning)}</span>
        </button>
        <button type="button" aria-label={tr('Убрать субагента')} onClick={()=>changeWorker()}><X size={14}/></button>
      </div>}
      <div className="chat-tools"><button type="button" className="agent-choice" data-account={chosen} ref={choice} aria-haspopup="dialog" aria-expanded={picker === 'main'} onClick={() => setPicker(picker === 'main' ? null : 'main')}>
        {account && <HarnessLogo targetId={account.provider} name={account.name} executable={account.executable}/>}<strong>{account ? (account.provider === 'custom' ? account.name : PROVIDERS[account.provider]) : tr('Выбрать харнесс')}</strong>
        {account && <span>{model || tr('По умолчанию')}{reasoning && ' · ' + formatReasoningLevel(reasoning)}</span>}<ChevronDown size={14}/>
      </button>
        {!thread.parentId && !worker && <button className="worker-choice" ref={workerChoice} aria-haspopup="dialog" aria-expanded={picker === 'worker'} aria-label={tr('Выбрать субагента')} title={tr('Выбрать субагента')} onClick={()=>setPicker(picker === 'worker' ? null : 'worker')}>
          <GitFork size={15}/><span>{tr('Субагент')}</span>
        </button>}
        <ChatVoice dict={dict} threadId={thread.id} disabled={sending} initialText={() => sessionStorage.getItem(draftKey(thread.id)) || ''} replace={text => {
          const key = draftKey(thread.id)
          sessionStorage.setItem(key, text)
          if (alive.current) setDraft(text)
        }}/>
        {persisted && !thread.parentId && <button type="button" className="chat-quiet delegate-task" title={tr('Отправить задачу в фоновую подсессию')} aria-label={tr('Отправить задачу в фоновую подсессию')} disabled={!draft.trim() || !account || (!!worker && !workerAccount) || !ready || sending || dict.chatVoice} onClick={() => void send(true)}><GitBranch size={15}/></button>}
        {active ? <button type="button" className="chat-submit" onClick={() => void api.chat.stop(thread.id, active.id).catch(e => setError(e.message))}><Square size={13}/>{tr('Остановить')}</button> :
          <button className="chat-submit" onClick={() => void send()} aria-label={tr('Отправить')} title={tr('Отправить')} disabled={!ready || !draft.trim() || !account || sending || dict.chatVoice}><ArrowUp size={17}/></button>}
      </div>
    {picker && <ModelPicker key={picker} worker={picker==='worker'} accounts={accounts} current={picker==='worker' ? workerAccount || account : account}
      model={picker==='worker' ? worker?.model || '' : model} reasoning={picker==='worker' ? worker?.reasoning || '' : reasoning} busy={busy} onClose={closePicker}
      onSelect={(id, value, level) => {
        if (picker==='worker') changeWorker({accountId:id,model:value,reasoning:level})
        else { select(id); setModel(value); setReasoning(level) }
        closePicker()
      }}
      manage={() => { setPicker(null); manage(chosen) }}/>}
    </div>
  </section>
}

export function TicketChat({ discover, onDiscovered, dict, projectId, tickets, create, back, showTerminal, flush }: {
  discover: boolean; onDiscovered: () => void
  dict: Dictation; projectId: string; tickets: Ticket[]; create: () => void; back: () => void; showTerminal: () => void; flush: () => Promise<void>
}): JSX.Element {
  const [threads, setThreads] = useState<ChatThread[]>([])
  const blank = (ticketId = ''): ChatThread => ({id:crypto.randomUUID(), projectId, ticketId, title:'',updated:0})
  const draftSlot = 'stub-project-draft-' + projectId
  const activeSlot = 'stub-active-chat-v2-' + projectId
  const [draftThread,setDraftThread] = useState<ChatThread>(() => {
    try {
      const row = JSON.parse(sessionStorage.getItem(draftSlot) || 'null')
      if (row?.projectId === projectId && typeof row.id === 'string') return row
    } catch { /* Start with an empty composer if the saved draft is unreadable. */ }
    return blank()
  })
  const [id,setId] = useState(() => sessionStorage.getItem(activeSlot) || draftThread.id)
  useEffect(() => { sessionStorage.setItem(draftSlot,JSON.stringify(draftThread)) },[draftSlot,draftThread])
  const [status,setStatus] = useState<Ticket['status']>('todo')
  const visibilityKey = 'stub-hide-chat-tickets-' + projectId
  const [hideTickets,setHideTickets] = useState(() => localStorage.getItem(visibilityKey) === '1')
  const ticketToggle = tr(hideTickets ? 'Показать тикеты' : 'Скрыть тикеты')
  const [expanded,setExpanded] = useState('')
  const [deleting,setDeleting] = useState('')
  const [width,changeWidth] = usePanelWidth('stub-chat-sidebar-width',216,150,420)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [accounts, setAccounts] = useState<ChatAccount[]>([])
  const [verified, setVerified] = useState<string[]>([])
  const [busy, setBusy] = useState(true)
  const [revision, refresh] = useState(0)
  const [error, setError] = useState('')
  const [manage, setManage] = useState(false)
  const [scanFirst,setScanFirst] = useState(false)
  useEffect(() => { if (discover) { setScanFirst(true); setManage(true); onDiscovered() } },[discover,onDiscovered])
  const [preferred, setPreferred] = useState({ id: '' })
  const [editing, setEditing] = useState('')
  const selectThread = (next: string): void => {
    sessionStorage.setItem(activeSlot,next); setId(next); setDeleting(''); setPreferred({ id: '' })
  }
  useEffect(() => {
    let alive = true
    let generation = 0
    const load = (): void => {
      const current = ++generation
      void api.chat.threads(projectId).then(rows => {
        if (alive && current === generation) setThreads(rows)
      }).catch(e => alive && setError(e.message))
    }
    load()
    const off = api.chat.onChange(t => { if (!t.reply || t.status !== 'running') load() })
    const stop = api.chat.onSync(load)
    return () => { alive = false; off(); stop() }
  }, [projectId])
  useEffect(() => {
    let alive = true
    let generation = 0
    const load = async (): Promise<void> => {
      const current = ++generation
      const valid = (): boolean => alive && current === generation
      setBusy(true)
      try {
        const rows = await api.chat.accounts()
        if (!valid()) return
        setAccounts(rows)
        setVerified(rows.filter(recentlyConfirmed).map(a => a.id))
        await checkProfiles(rows,false,(a,ok) => {
          if (valid()) setVerified(prev => ok ? (prev.includes(a.id) ? prev : [...prev,a.id]) : prev.filter(id => id !== a.id))
        })
      } catch (e) { if (valid()) setError((e as Error).message) }
      finally { if (valid()) setBusy(false) }
    }
    void load()
    window.addEventListener('focus', load)
    return () => { alive = false; window.removeEventListener('focus',load) }
  }, [revision])
  const newChat = (ticketId = ''): void => {
    const next = blank(ticketId)
    setDraftThread(next); selectThread(next.id)
  }
  const thread = threads.find(t => t.id === id) || draftThread
  const connections = (id = ''): void => { setEditing(id); setScanFirst(false); setManage(true) }
  async function changeThread(t: ChatThread, remove: boolean): Promise<void> {
    try {
      if (remove) { await api.chat.deleteThread(t.id); localStorage.removeItem(workerKey(t.id)) }
      else await api.chat.pinThread(t.id,!t.pinned)
      const rows = await api.chat.threads(projectId)
      setThreads(rows); setDeleting('')
      if (remove && thread.id === t.id) {
        if (t.parentId) selectThread(t.parentId)
        else newChat()
      }
    } catch (e) { setError((e as Error).message) }
  }
  const [dragOver,setDragOver] = useState('')
  const chatType = 'application/x-stub-thread'
  async function move(from:string,to:string):Promise<void> {
    try { await api.chat.moveThread(from,to); setThreads(await api.chat.threads(projectId)) }
    catch (e) { setError((e as Error).message) }
  }
  const visibleThreads = threads.filter(t => !t.parentId)
  // Expand the selected chat's branch in place, including nested branches from older versions.
  const expandedIds = new Set<string>()
  for (let t: ChatThread | undefined = thread; t && !expandedIds.has(t.id); t = threads.find(row => row.id === t?.parentId)) expandedIds.add(t.id)
  for (let i = 0; i < visibleThreads.length; i++) {
    const row = visibleThreads[i]
    if (expandedIds.has(row.id)) visibleThreads.splice(i + 1,0,...threads.filter(t => t.parentId === row.id))
  }
  const statuses = {todo:'Не начатые',doing:'В процессе',done:'Завершённые'} as const
  return <div className="ticket-chat" data-sidebar={sidebarOpen ? 'open' : 'closed'} style={{'--chat-panel-width':width + 'px'} as CSSProperties}>{sidebarOpen && <div className="chat-sidebar"><aside className="chat-tickets">
    <button className="chat-back" onClick={back}><ArrowLeft size={15}/>{tr('К тикетам')}</button>
    <button className="new-chat" onClick={() => newChat()}><Plus size={16}/>{tr('Новый чат')}</button>
    <section><header><h2>{tr('История чатов')}</h2>
      <button className="toggle-tickets" title={ticketToggle} aria-label={ticketToggle} aria-expanded={!hideTickets} aria-controls="chat-tickets-list"
        onClick={() => { localStorage.setItem(visibilityKey,hideTickets ? '0' : '1'); setHideTickets(!hideTickets) }}><Tickets size={15}/></button>
    </header>
      {visibleThreads.map(t => <div className="history-row" key={t.id} data-child={!!t.parentId} data-state={t.workStatus} data-over={dragOver === t.id} draggable
        onDragStart={e => { e.dataTransfer.setData(chatType,t.id); e.dataTransfer.effectAllowed = 'move' }}
        onDragOver={e => { if (e.dataTransfer.types.includes(chatType)) { e.preventDefault(); setDragOver(t.id) } }}
        onDragLeave={() => setDragOver('')} onDragEnd={() => setDragOver('')}
        onDrop={e => { setDragOver(''); if (e.dataTransfer.types.includes(chatType)) { e.preventDefault(); void move(e.dataTransfer.getData(chatType),t.id) } }}>
        <button className="history-item" title={t.title || undefined} aria-pressed={thread.id === t.id} onClick={() => selectThread(t.id)}>{t.parentId ? <GitBranch size={14}/> : t.pinned ? <Pin size={14}/> : <MessageSquare size={14}/>}<span>{t.title || tr(t.parentId ? 'Подсессия' : 'Новый чат')}</span></button>
        <button className="history-action" aria-label={tr(t.pinned ? 'Открепить чат' : 'Закрепить чат')} title={tr(t.pinned ? 'Открепить чат' : 'Закрепить чат')} aria-pressed={!!t.pinned} onClick={() => void changeThread(t,false)}><Pin size={13}/></button>
        <button className="history-action" aria-label={tr('Удалить чат')} title={tr('Удалить чат')} onClick={() => setDeleting(t.id)}><Trash2 size={13}/></button>
        {deleting === t.id && <div className="history-confirm"><span>{tr('Удалить историю этого чата?')}</span><button onClick={() => setDeleting('')}>{tr('Отмена')}</button><button onClick={() => void changeThread(t,true)}>{tr('Удалить')}</button></div>}
      </div>)}
      {!threads.length && <small className="rail-empty">{tr('Чатов пока нет')}</small>}
    </section>
    <section id="chat-tickets-list" hidden={hideTickets}><header><h2>{tr('Тикеты')}</h2><button aria-label={tr('Новый тикет')} onClick={create}><Plus size={14}/></button></header>
      <div className="ticket-filters">{(Object.keys(statuses) as Ticket['status'][]).map(s =>
        <button key={s} data-status={s} aria-pressed={s === status} onClick={() => setStatus(s)}>{tr(statuses[s])}</button>)}</div>
      {tickets.filter(t => t.status === status).map(t => <div key={t.id}>
        <button className="chat-ticket" draggable onDragStart={e => { e.dataTransfer.setData(ticketType,t.id); e.dataTransfer.effectAllowed = 'copy' }}
          aria-expanded={expanded === t.id} onClick={() => setExpanded(expanded === t.id ? '' : t.id)}>
          <small>{t.key}<i data-status={t.status}/></small><span>{t.title}</span></button>
        {expanded === t.id && <div className="ticket-preview"><p>{t.body}</p><button className="ticket-new-chat" onClick={() => newChat(t.id)}>{tr('Новый чат по тикету')}</button></div>}
      </div>)}
      {!tickets.some(t => t.status === status) && <small className="rail-empty">{tr('Нет тикетов')}</small>}
    </section>
  </aside><PanelResize side="left" label={tr('Ширина панели тикетов')} min={150} max={420} width={width} change={changeWidth}/></div>}
    <Conversation sidebarOpen={sidebarOpen} toggleSidebar={() => setSidebarOpen(v => !v)} changeLimit={async contextLimit=>{
      if (threads.some(t=>t.id===thread.id)) {
        await api.chat.setContextLimit(thread.id,contextLimit)
        setThreads(rows=>rows.map(t=>t.id===thread.id ? {...t,contextLimit} : t))
      } else setDraftThread(row=>({...row,contextLimit}))
    }} children={threads.filter(t => t.parentId === thread.id)} openChild={selectThread} dict={dict} parent={() => thread.parentId && selectThread(thread.parentId)} key={thread.id} thread={thread} ticket={tickets.find(t => t.id === thread.ticketId)} tickets={tickets} persisted={threads.some(t => t.id === thread.id)}
      accounts={accounts.filter(a => verified.includes(a.id))} busy={busy} flush={flush} showTerminal={showTerminal}
      manage={connections} preferred={preferred}/>
    {error && <button className="chat-error chat-notice" onClick={() => setError('')} role="alert">{error}</button>}
    {manage && <ChatConnections scanFirst={scanFirst} login={async account => {
      if (account.provider === 'custom') return
      await flush()
      const contextId = threads.some(t => t.id === thread.id) ? thread.id : thread.ticketId
      await openTerminal(account.provider, projectId, '', { ...account, host: accountEndpoint(account), ticket: contextId, model: '' })
      showTerminal()
    }} accounts={accounts} initial={accounts.find(a => a.id === editing) || accounts[0]} close={() => setManage(false)} changed={async next => {
      for (const a of accounts) if (a.id === editing || a.id === next) forgetProfile(a)
      refresh(r => r+1); setPreferred({ id: next || '' })
    }}/>}
  </div>
}
