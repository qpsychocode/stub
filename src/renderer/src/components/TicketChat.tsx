import type { Dictation } from '../store/useDictation'
import { ContextLimit } from './ContextLimit'
import { ChatVoice } from './ChatVoice'
import { AttachButton, clipboardFiles, forgetChatInputs, InputList, inputError, useChatInputs } from './ChatInputs'
import { ChatTurnView } from './ChatTurnView'
import { Elapsed } from './ChatActivity'
import { watchCatalog, prepareAccount, recentlyConfirmed, checkProfiles, forgetProfile, profileDisconnected } from '../lib/catalogs'
import { PanelResize, usePanelWidth } from './PanelResize'
import { ModelPicker } from './ModelPicker'
import { HarnessLogo } from './HarnessLogo'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Zap, ListPlus, Tickets, X, GitFork, GitBranch, ArrowUp, ChevronDown, MessageSquare, ArrowLeft, Pin, Trash2, Plus, SlidersHorizontal, Square, SquareTerminal, PanelLeft } from 'lucide-react'
import { DEFAULT_CONTEXT_LIMIT, formatReasoningLevel, accountEndpoint, PROVIDERS, type AgentSelection, type ChatAccount, type ChatTurn, type ChatThread, type ChatSearchHit } from '@shared/chat'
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

// A waiting message joins the transcript at execution time, after any
// background reports received since the message was queued.
function mergeTurn(turns: Map<string,ChatTurn>, turn: ChatTurn) {
  if (turns.get(turn.id)?.status==='queued' && turn.status!=='queued') turns.delete(turn.id)
  turns.set(turn.id,turn)
}

const ticketType = 'application/x-stub-ticket'
function Conversation({ onProfile, target, onTargetHandled, changeLimit, dict, parent, children, openChild, thread, ticket, tickets, persisted, accounts, busy, manage, preferred, showTerminal, flush, sidebarOpen, toggleSidebar }: {
  target?: ChatSearchHit; onTargetHandled: () => void
  onProfile:(account:ChatAccount,ok:boolean)=>void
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
  const workerAccount = accounts.find(a => a.id === worker?.accountId && !profileDisconnected(a))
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
  const [checking, setChecking] = useState(false)
  const submitting = useRef(false)
  const inputs = useChatInputs(thread.id,ticket,persisted,setError)
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const pinnedTop = useRef<number | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    let valid = true
    const newer = new Map<string, ChatTurn>()
    const off = api.chat.onChange(t => {
      if (!valid || (t.threadId || t.ticketId) !== thread.id) return
      mergeTurn(newer,t)
      setTurns(prev => {
        const merged = new Map(prev.map(row=>[row.id,row]))
        mergeTurn(merged,t)
        return [...merged.values()]
      })
    })
    let generation = 0, initial = true
    const reload = () => {
      const current = ++generation
      newer.clear()
      void api.chat.history(thread.id).then(rows => {
        if (!valid || current!==generation) return
        const merged = new Map(rows.map(t => [t.id, t]))
        newer.forEach(t => mergeTurn(merged,t))
        const all = [...merged.values()]
        setTurns(all)
        if (!initial) return
        initial = false
        const last = all.filter(t => !t.kind && t.status!=='queued').at(-1)
        const variant = last?.provider === 'antigravity' && !last.reasoning ? last.model.match(/^(.+?)-(low|medium|high|x-?high|max|ultra|minimal|off|none)$/) : null
        select(last?.accountId || ''); setModel(variant?.[1] || last?.model || ''); setReasoning(variant?.[2] || last?.reasoning || ''); setReady(true)
      }).catch(e => valid && setError(e.message))
    }
    reload()
    const stop = api.chat.onSync(reload)
    return () => { valid = false; alive.current = false; off(); stop() }
  }, [thread.id])
  useEffect(() => { if (preferred.id) { select(preferred.id); setModel(''); setReasoning('') } }, [preferred])
  const scrollToLatest = useCallback(() => {
    const el = log.current
    if (!el || !follow.current) return
    el.scrollTop = el.scrollHeight
    pinnedTop.current = el.scrollTop
  }, [])
  const trackScroll = () => {
    const el = log.current
    if (!el) return
    // A scroll event from our last write can arrive after the viewport shrinks
    // but before ResizeObserver runs. Only a new position signals user intent.
    const pinned = el.scrollTop === pinnedTop.current
    pinnedTop.current = null
    if (!pinned) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 70
  }
  useEffect(scrollToLatest, [scrollToLatest, turns])
  // Keep the latest reply visible when the window, queue or attachment tray changes height.
  useLayoutEffect(() => {
    const el = log.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(scrollToLatest)
    observer.observe(el)
    return () => observer.disconnect()
  }, [scrollToLatest])
  useLayoutEffect(()=>{
    if (!ready || !target || target.threadId!==thread.id) return
    const node = target.turnId && log.current?.querySelector<HTMLElement>('[data-turn="'+CSS.escape(target.turnId)+'"]')
    if (node) {
      follow.current = false
      node.setAttribute('data-search-match','')
      node.scrollIntoView({block:node.clientHeight > log.current!.clientHeight ? 'start' : 'center'})
      window.setTimeout(()=>node.removeAttribute('data-search-match'),2400)
    } else if (target.turnId) setError(tr('Сообщение больше недоступно'))
    onTargetHandled()
  },[target,thread.id,ready,onTargetHandled])
  const active = turns.find(t => t.status === 'running')
  const queueing = !!active || turns.some(t=>t.savePending || t.status==='queued')
  const account = accounts.find(a => a.id === accountId) || (!accountId ? accounts[0] : undefined)
  const [fastModel,setFastModel] = useState<{key:string;id:string}>()
  const [fast,setFast] = useState(false)
  const modelKey = JSON.stringify([account?.id,account?.provider,account?.profile,account?.host,account?.sshPort,account?.container,account?.executable,model])
  useEffect(()=>{
    setFastModel(undefined)
    if (!account || !['codex','claude','droid'].includes(account.provider)) return
    return watchCatalog(account,rows=>{
      const selected = rows.find(m=>model ? m.id===model : m.isDefault)
      setFastModel(selected?.fast ? {key:modelKey,id:selected.id} : undefined)
    })
  },[account,model,modelKey])
  useEffect(()=>setFast(false),[modelKey,fastModel?.id])
  const canFast = fastModel?.key===modelKey
  const queue = turns.filter(t=>t.status==='queued')
  const liveChildren = children.filter(child=>child.workStatus==='running')
  const moveActive = async () => {
    if (!active || submitting.current) return
    submitting.current=true
    setSending(true)
    setError('')
    try { await api.chat.forkThread(thread.id,'',undefined,undefined,active.id) }
    catch (e) { if (alive.current) setError(inputError((e as Error).message)) }
    finally { submitting.current=false; if (alive.current) setSending(false) }
  }
  const chosen = account?.id || ''
  const remote = !!(account?.host || account?.container)
  const blocked = remote && inputs.items.length > 0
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
  const recheck = async () => {
    if (!account || checking) return
    setChecking(true)
    setError('')
    try {
      const ok = await prepareAccount(account,true)
      onProfile(account,ok)
      if (!ok && !profileDisconnected(account)) setError(tr('Проверьте вход в выбранный профиль'))
    } finally { setChecking(false) }
  }
  const edit = (t: ChatTurn) => {
    if (((draft && draft !== t.message) || inputs.items.length > 0) && !window.confirm(tr('Заменить текущий черновик этим сообщением?'))) return
    inputs.edit(t)
    changeDraft(t.message)
    composerRef.current?.focus()
  }
  const branch = async (t: ChatTurn) => {
    try {
      const copy = await api.chat.branchThread(thread.id,t.id)
      if (alive.current) openChild(copy.id)
    } catch (e) { if (alive.current) setError((e as Error).message) }
  }
  const send = async (background = false, retry?: ChatTurn): Promise<void> => {
    const message = retry?.message ?? (draft.trim() || !inputs.items.length ? draft : tr('Посмотри вложения.'))
    if (!retry && blocked && !background) return
    if (!message.trim() || !account || (background && worker && !workerAccount) || (queueing && retry) || submitting.current || checking || dict.chatVoice || !ready) return
    submitting.current = true
    setSending(true); setError(''); follow.current = true
    try {
      await flush()
      const target = background && workerAccount ? workerAccount : account
      if (!retry && inputs.items.length && (target.host || target.container)) throw Error('STUB_INPUT_REMOTE')
      const ok = await prepareAccount(target,profileDisconnected(target))
      onProfile(target,ok)
      if (!ok) {
        if (target === account && profileDisconnected(target)) return
        throw Error(tr('Проверьте вход в выбранный профиль'))
      }
      const selection = { fast:canFast && fast, reasoning, accountId: account.id, model: canFast && fast ? fastModel.id : model.trim() }
      if (background) await api.chat.forkThread(thread.id,message,worker || selection,await inputs.collect())
      else await api.chat.start({ enqueue:!retry, id: crypto.randomUUID(), ticketId: thread.ticketId, threadId: thread.id, newThreadProject: thread.projectId, ...(!persisted ? {contextLimit:thread.contextLimit} : {}), ...selection, worker:workerForSend.current, message, retryOf:retry?.id, inputs:retry ? undefined : await inputs.collect() })
      if (!retry) {
        sessionStorage.removeItem(draftKey(thread.id))
        if (alive.current) { setDraft(''); inputs.clear() }
        else forgetChatInputs(thread.id)
      }
    } catch (e) { if (alive.current) setError(inputError((e as Error).message)) }
    finally { submitting.current = false; if (alive.current) setSending(false) }
  }
  return <section className="conversation" data-empty={!ticket && !turns.length && !persisted} data-dragover={over}
    onPaste={e=>{
      if (sending || (e.target !== composerRef.current && (e.target as Element).closest('input,textarea,[contenteditable=true]'))) return
      const files = clipboardFiles(e.clipboardData)
      if (!files.length) return
      e.preventDefault()
      e.stopPropagation()
      inputs.addFiles(files)
      composerRef.current?.focus()
    }}
    onDragOver={e => { if (!sending && (e.dataTransfer.types.includes(ticketType) || e.dataTransfer.types.includes('Files'))) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(true) } }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false) }}
    onDrop={e => {
      setOver(false)
      if (sending) return
      e.preventDefault()
      if (e.dataTransfer.files.length) { inputs.addFiles(e.dataTransfer.files); composerRef.current?.focus(); return }
      if (!e.dataTransfer.types.includes(ticketType)) return
      const item = tickets.find(t => t.id === e.dataTransfer.getData(ticketType))
      if (item?.images?.length) inputs.addTicket(item)
      if (item) changeDraft([draft.trimEnd(),item.key + ' · ' + item.title,item.body].filter(Boolean).join('\n\n'))
    }}>
    <header className="conversation-head"><div className="conversation-title"><button type="button" className="chat-quiet sidebar-toggle" aria-pressed={sidebarOpen} aria-label={tr('Показать или скрыть список чатов')} title={tr('Показать или скрыть список чатов')} onClick={toggleSidebar}><PanelLeft size={15}/></button><div className="conversation-title-text">{ticket && <span className="ticket-code">{ticket.key} · {ticket.title}</span>}<h2>{thread.title || tr(thread.parentId ? 'Подсессия' : 'Новый чат')}</h2></div></div>
      <div className="chat-actions"><ContextLimit value={thread.contextLimit || DEFAULT_CONTEXT_LIMIT} change={changeLimit}/>{thread.parentId && <button className="chat-quiet" onClick={parent}><ArrowLeft size={14}/>{tr('К родителю')}</button>}{account && account.provider !== 'custom' && <button className="chat-quiet" disabled={opening} onClick={() => void launch()}><SquareTerminal size={15}/>{tr('Открыть CLI')}</button>}
      <button className="chat-quiet" onClick={() => manage(chosen)}><SlidersHorizontal size={15}/>{tr('Подключения')}</button></div></header>
    <div className="chat-log" ref={log} role="log" aria-label={tr('История чата')} onScroll={trackScroll}>
      {!turns.length && ready && ticket && <div className="chat-intro"><span className="ticket-code">{ticket.key}</span><h3>{ticket.title}</h3>{ticket.body && <p>{ticket.body}</p>}</div>}
      {turns.filter(t=>t.status!=='queued').map(t => <ChatTurnView key={t.id} turn={t} children={children} openChild={openChild} retry={t=>void send(false,t)}
        edit={edit} branch={t=>void branch(t)} disabled={sending || dict.chatVoice || !ready}
        canRetry={!!account && ready && !checking && !queueing && !sending && !dict.chatVoice}/>)}
    </div>
    <div className="chat-composer">
      {liveChildren.length>0 && <div className="live-children">{liveChildren.map(child=>
        <button key={child.id} className="chat-quiet live-child" onClick={()=>openChild(child.id)}><GitBranch size={14}/><span>{tr('В фоне')} · {child.title}</span>
          {child.workStartedAt!=null && <Elapsed started={child.workStartedAt}/>}</button>)}</div>}
      {queue.length>0 && <div className="chat-queue">
        <strong>{tr('В очереди')} · {queue.length}</strong>
        {queue.map((t,i)=><div key={t.id}><span title={t.message}>{i+1}. {t.message}</span>
          {!!t.attachments?.length && <small>+{t.attachments.length}</small>}
          <button className="chat-quiet" aria-label={tr('Убрать из очереди')} title={tr('Убрать из очереди')} onClick={()=>void api.chat.stop(thread.id,t.id,true).catch(e=>setError(e.message))}><X size={14}/></button>
        </div>)}
      </div>}
      {error && <p className="chat-error" role="alert">{error}</p>}
      {account && (checking || profileDisconnected(account)) && <div className="chat-error" role="status">
        {account.provider === 'antigravity' ? tr('Не удалось проверить доступ к Antigravity. Черновик сохранён.') :
          tr('Не удалось проверить подключение к профилю. Черновик сохранён.')}
        <button type="button" className="chat-quiet" onClick={()=>void recheck()} disabled={checking || sending}>{tr(checking ? 'Проверяю доступ…' : 'Проверить снова')}</button>
      </div>}
      <InputList inputs={inputs} disabled={sending} remote={remote} ticket={ticket}/>
      <textarea ref={composerRef} autoFocus aria-label={tr('Сообщение агенту')} placeholder={tr(dict.chatVoice ? 'Говори — текст можно править прямо на ходу…' : inputs.items.length ? 'Посмотри вложения.' : 'Сообщение агенту…')} value={composerValue} readOnly={sending || (dict.chatVoice && (dict.phase === 'finishing' || dict.phase === 'processing'))} onChange={e => dict.chatVoice ? dict.editTranscript(e.target.value) : changeDraft(e.target.value)}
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
      <div className="chat-tools"><AttachButton inputs={inputs} disabled={sending}/><button type="button" className="agent-choice" data-account={chosen} ref={choice} aria-haspopup="dialog" aria-expanded={picker === 'main'} onClick={() => setPicker(picker === 'main' ? null : 'main')}>
        {account && <HarnessLogo targetId={account.provider} name={account.name} executable={account.executable}/>}<strong>{account ? (account.provider === 'custom' ? account.name : PROVIDERS[account.provider]) : tr('Выбрать харнесс')}</strong>
        {account && <span>{model || tr('По умолчанию')}{reasoning && ' · ' + formatReasoningLevel(reasoning)}</span>}<ChevronDown size={14}/>
      </button>
        {canFast && <button type="button" className="chat-quiet fast-mode" aria-pressed={fast} aria-label={tr('Быстрый режим')} title={tr('Быстрый режим · возможны дополнительные расходы')} onClick={()=>setFast(v=>!v)}><Zap size={16} fill={fast ? 'currentColor' : 'none'}/></button>}
        {!thread.parentId && !worker && <button className="worker-choice" ref={workerChoice} aria-haspopup="dialog" aria-expanded={picker === 'worker'} aria-label={tr('Выбрать субагента')} title={tr('Выбрать субагента')} onClick={()=>setPicker(picker === 'worker' ? null : 'worker')}>
          <GitFork size={15}/><span>{tr('Субагент')}</span>
        </button>}
        <ChatVoice dict={dict} threadId={thread.id} disabled={sending} initialText={() => sessionStorage.getItem(draftKey(thread.id)) || ''} replace={text => {
          const key = draftKey(thread.id)
          sessionStorage.setItem(key, text)
          if (alive.current) setDraft(text)
        }}/>
        {persisted && !thread.parentId && <button type="button" className="chat-quiet delegate-task" title={tr('Отправить задачу в фоновую подсессию')} aria-label={tr('Отправить задачу в фоновую подсессию')} disabled={(!inputs.items.length && !draft.trim()) || !account || (!!worker && !workerAccount) || !ready || checking || sending || dict.chatVoice} onClick={() => void send(true)}><GitBranch size={15}/></button>}
        {active && !active.kind && !active.childId && !thread.parentId && <button type="button" className="chat-quiet" disabled={sending} title={tr('Перенести текущую задачу без перезапуска')} onClick={()=>void moveActive()}><GitBranch size={15}/>{tr('В фон')}</button>}
        {active && <button type="button" aria-label={tr('Остановить')} className="chat-submit" onClick={() => void api.chat.stop(thread.id, active.id).catch(e => setError(e.message))}><Square size={13}/>{tr('Остановить')}</button>}
        {(!active || draft.trim() || inputs.items.length>0) && <button className="chat-submit" onClick={() => void send()} aria-label={tr(queueing ? 'В очередь' : 'Отправить')} title={tr(queueing ? 'В очередь' : 'Отправить')} disabled={!ready || (!draft.trim() && !inputs.items.length) || !account || checking || blocked || sending || dict.chatVoice}>{queueing ? <ListPlus size={17}/> : <ArrowUp size={17}/>}</button>}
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

export function TicketChat({ target, onTargetHandled, discover, onDiscovered, dict, projectId, tickets, create, back, showTerminal, flush }: {
  target?: ChatSearchHit; onTargetHandled: () => void
  discover: boolean; onDiscovered: () => void
  dict: Dictation; projectId: string; tickets: Ticket[]; create: () => void; back: () => void; showTerminal: () => void; flush: () => Promise<void>
}): JSX.Element {
  const [threads, setThreads] = useState<ChatThread[]>([])
  const [loaded,setLoaded] = useState(false)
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
  const reportProfile = useCallback((account:ChatAccount,ok:boolean) => {
    setVerified(prev=>ok ? (prev.includes(account.id) ? prev : [...prev,account.id]) : prev.filter(id=>id!==account.id))
  },[])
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
        if (alive && current === generation) { setThreads(rows); setLoaded(true) }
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
          if (valid()) reportProfile(a,ok)
        })
      } catch (e) { if (valid()) setError((e as Error).message) }
      finally { if (valid()) setBusy(false) }
    }
    void load()
    window.addEventListener('focus', load)
    return () => { alive = false; window.removeEventListener('focus',load) }
  }, [revision,reportProfile])
  useEffect(()=>{
    if (!target || !loaded) return
    if (!threads.some(t=>t.id===target.threadId)) {
      setError(tr('Сообщение больше недоступно'))
      onTargetHandled()
    } else if (id!==target.threadId) selectThread(target.threadId)
  },[target,loaded,threads,id,onTargetHandled])
  const newChat = (ticketId = ''): void => {
    const next = blank(ticketId)
    setDraftThread(next); selectThread(next.id)
  }
  const thread = threads.find(t => t.id === id) || draftThread
  const connections = (id = ''): void => { setEditing(id); setScanFirst(false); setManage(true) }
  async function changeThread(t: ChatThread, remove: boolean): Promise<void> {
    try {
      if (remove) { await api.chat.deleteThread(t.id); forgetChatInputs(t.id); localStorage.removeItem(workerKey(t.id)) }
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
    <Conversation onProfile={reportProfile} target={target} onTargetHandled={onTargetHandled} sidebarOpen={sidebarOpen} toggleSidebar={() => setSidebarOpen(v => !v)} changeLimit={async contextLimit=>{
      if (threads.some(t=>t.id===thread.id)) {
        await api.chat.setContextLimit(thread.id,contextLimit)
        setThreads(rows=>rows.map(t=>t.id===thread.id ? {...t,contextLimit} : t))
      } else setDraftThread(row=>({...row,contextLimit}))
    }} children={threads.filter(t => t.parentId === thread.id)} openChild={selectThread} dict={dict} parent={() => thread.parentId && selectThread(thread.parentId)} key={thread.id} thread={thread} ticket={tickets.find(t => t.id === thread.ticketId)} tickets={tickets} persisted={threads.some(t => t.id === thread.id)}
      accounts={accounts.filter(a => verified.includes(a.id) || profileDisconnected(a))} busy={busy} flush={flush} showTerminal={showTerminal}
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
