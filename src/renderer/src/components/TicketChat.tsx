import { useDraftUndo } from './useDraftUndo'
import { ComposeMenu, stash } from './ComposeMenu'
import { Fragment } from 'react'
import { group, markSeen, readShelf, unread, type Shelf } from './history'
import { ProjectNotes } from './ProjectNotes'
import { ChatQueue } from './ChatQueue'
import type { Dictation } from '../store/useDictation'
import { ChatSide, openSide } from './ChatSide'
import { ModelQuota } from './ModelQuota'
import { ContextLimit } from './ContextLimit'
import { ChatVoice } from './ChatVoice'
import { AttachButton, clipboardFiles, forgetChatInputs, InputList, inputError, useChatInputs } from './ChatInputs'
import { ChatImport } from './ChatImport'
import { ChatLayoutMenu } from './ChatControls'
import { WorkerBadge } from './WorkerBadge'
import { ChatTurnView } from './ChatTurnView'
import { Elapsed } from './ChatActivity'
import { watchCatalog, prepareAccount, recentlyConfirmed, checkProfiles, forgetProfile, profileDisconnected } from '../lib/catalogs'
import { PanelResize, usePanelWidth } from './PanelResize'
import { ModelPicker } from './ModelPicker'
import { AccountLogo, apiHost } from './ApiLogo'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Globe, Pause, Play, Folder, Import, Zap, ListPlus, Tickets, X, GitFork, GitBranch, GitBranchPlus, ArrowUp, ChevronDown, MessageSquare, ArrowLeft, Pin, Trash2, Plus, SlidersHorizontal, Square, PanelLeft } from 'lucide-react'
import { DEFAULT_CONTEXT_LIMIT, routineEffort, formatReasoningLevel, accountEndpoint, PROVIDERS, turnRequestText, type AgentSelection, type ChatAccount, type ChatTurn, type ChatThread, type ChatSearchHit } from '@shared/chat'
import type { Ticket } from '@shared/contract'
import { api } from '../api'
import { openTerminal } from '../lib/terminals'
import { tr } from '../lib/i18n'
import { ChatConnections } from './ChatConnections'
import '../styles/chat.css'
import '../styles/chat-controls.css'

const draftKey = (id: string): string => 'stub-chat-draft-' + id

const workerKey = (id:string):string => 'stub-chat-worker-' + id
const mainKey = (id:string):string => 'stub-chat-main-' + id
function savedChoice(key:string):AgentSelection | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null')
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
function Conversation({ inspect,focused, focus, split, closePane, expand, wide, onProfile, target, onTargetHandled, changeLimit, dict, parent, children, openChild, thread, ticket, tickets, persisted, accounts, busy, manage, preferred, canDelegate:delegationEnabled, flush, sidebarOpen, toggleSidebar }: {
  inspect:(id:string)=>void
  target?: ChatSearchHit; onTargetHandled: () => void
  focused:boolean; focus:()=>void; split?:()=>void; closePane?:()=>void; expand:()=>void; wide:boolean
  onProfile:(account:ChatAccount,ok:boolean)=>void
  changeLimit:(value:number)=>Promise<void>
  children: ChatThread[]; openChild: (id:string) => void
  dict: Dictation; parent: () => void
  thread: ChatThread; ticket?: Ticket; tickets: Ticket[]; persisted: boolean; busy: boolean; accounts: ChatAccount[]; manage: (id: string) => void; preferred: { id: string }; canDelegate:boolean; flush: () => Promise<void>
  sidebarOpen: boolean; toggleSidebar: () => void
}): JSX.Element {
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [accountId, select] = useState('')
  const account = accounts.find(a => a.id === accountId) || (!accountId ? accounts[0] : undefined)
  const canDelegate = delegationEnabled && !account?.api
  const [resolved,setResolved] = useState({key:'',id:'',routine:''})
  const [model, setModel] = useState('')
  const [effortChoice,setReasoning] = useState('')
  const [sticky,keepPersistent]=useState(false)
  const pinKey=(id:string,value:string)=>'stub-persistent-'+JSON.stringify([thread.id,id,value])
  const choice = useRef<HTMLButtonElement>(null)
  const [over,setOver] = useState(false)
  const workerChoice = useRef<HTMLButtonElement>(null)
  const [picker, setPicker] = useState<'main'|'worker'|null>(null)
  const [savedWorker,setWorker] = useState<AgentSelection | undefined>(() => delegationEnabled ? savedChoice(workerKey(thread.id)) : undefined)
  const workerAccount = canDelegate ? accounts.find(a => a.id === savedWorker?.accountId && !profileDisconnected(a)) : undefined
  const worker = !canDelegate ? undefined : savedWorker && !savedWorker.model && workerAccount?.api?.model
    ? {...savedWorker,model:workerAccount.api.model} : savedWorker
  // Authentication can finish after the user has changed the default.
  const workerForSend = useRef<AgentSelection | undefined>(undefined)
  useLayoutEffect(() => { workerForSend.current = worker },[worker])
  const closePicker = useCallback(() => { setPicker(null); (picker === 'worker' ? workerChoice : choice).current?.focus() },[picker])
  const [draft, setDraft] = useState(() => sessionStorage.getItem(draftKey(thread.id)) || '')
  useEffect(()=>{
    const sync = (e:Event) => {
      if ((e as CustomEvent).detail === thread.id) setDraft(sessionStorage.getItem(draftKey(thread.id)) || '')
    }
    window.addEventListener('stub-voice-draft',sync)
    return ()=>window.removeEventListener('stub-voice-draft',sync)
  },[thread.id])
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const voiceHere = dict.chatVoice && dict.voiceThread === thread.id
  const recording = voiceHere && dict.phase === 'recording'
  const voiceBusy = voiceHere && !recording
  const composerValue = voiceHere ? dict.transcript : draft
  const composerEl = composerRef.current
  const caretBefore = voiceHere && composerEl ? { start: composerEl.selectionStart, end: composerEl.selectionEnd, atEnd: composerEl.selectionEnd === composerEl.value.length } : null
  useLayoutEffect(() => {
    const t = composerRef.current
    if (!voiceHere || !t || !caretBefore) return
    if (caretBefore.atEnd) {
      t.setSelectionRange(composerValue.length, composerValue.length)
      t.scrollTop = t.scrollHeight
    } else {
      t.setSelectionRange(Math.min(caretBefore.start, composerValue.length), Math.min(caretBefore.end, composerValue.length))
    }
  }, [voiceHere, composerValue])
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [sending, setSending] = useState(false)
  const [checking, setChecking] = useState(false)
  const submitting = useRef(false)
  const inputs = useChatInputs(thread.id,ticket,persisted,setError)
  const log = useRef<HTMLDivElement>(null)
  const scrollKey = 'stub-scroll-' + thread.id
  const follow = useRef(localStorage.getItem(scrollKey) === null)
  const restored = useRef(false)
  useLayoutEffect(()=>{
    if (!ready || restored.current) return
    restored.current = true
    if (!follow.current && log.current) log.current.scrollTop = Number(localStorage.getItem(scrollKey)) || 0
  },[ready,scrollKey])
  useLayoutEffect(()=>()=>{
    if (!restored.current || !log.current) return
    if (follow.current) localStorage.removeItem(scrollKey)
    else localStorage.setItem(scrollKey,String(log.current.scrollTop))
  },[scrollKey])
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
        const last = all.filter(t => !t.kind && t.status!=='queued' && t.accountId!=='import').at(-1)
        const saved = savedChoice(mainKey(thread.id))
        const variant = last?.provider === 'antigravity' && !last.reasoning ? last.model.match(/^(.+?)-(low|medium|high|x-?high|max|ultra|minimal|off|none)$/) : null
        const selected=saved || last
        const pin=selected?.reasoning==='persistent' && localStorage.getItem(pinKey(selected.accountId,selected.model))==='1'
        keepPersistent(pin)
        select(selected?.accountId || '')
        setModel(saved ? saved.model : variant?.[1] || last?.model || '')
        setReasoning(saved ? saved.reasoning || '' : last?.provider==='codex' && last.reasoning==='persistent' && !pin ? '@routine' : variant?.[2] || last?.reasoning || '')
        setReady(true)
      }).catch(e => valid && setError(e.message))
    }
    reload()
    const stop = api.chat.onSync(reload)
    return () => { valid = false; alive.current = false; off(); stop() }
  }, [thread.id])
  const applied = useRef<typeof preferred | undefined>(undefined)
  useEffect(()=>{
    if (!ready || !preferred.id || applied.current===preferred) return
    applied.current=preferred
    select(preferred.id)
    setModel('')
    setReasoning('')
    keepPersistent(false)
  },[ready,preferred])
  useLayoutEffect(()=>{
    if (ready && accountId) localStorage.setItem(mainKey(thread.id),JSON.stringify({accountId,model,reasoning:effortChoice}))
  },[thread.id,ready,accountId,model,effortChoice])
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
    if (!pinned) {
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 70
      if (follow.current) localStorage.removeItem(scrollKey)
      else localStorage.setItem(scrollKey,String(el.scrollTop))
    }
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
  const queueSending = turns.some(t=>t.status==='queued' && t.queueSending)
  const queueing = !!active || turns.some(t=>t.savePending || t.status==='queued')
  const [fastModel,setFastModel] = useState<{key:string;id:string}>()
  const [fastPreference,setFastPreference] = useState<{key:string;value:boolean}>()
  const modelKey = JSON.stringify([account?.id,account?.provider,account?.profile,account?.host,account?.sshPort,account?.container,account?.executable,model])
  useEffect(()=>{
    setFastModel(undefined)
    if (!account || !['codex','claude','droid'].includes(account.provider)) return
    return watchCatalog(account,rows=>{
      const selected = rows.find(m=>model ? m.id===model : m.isDefault)
      setResolved({key:modelKey,id:selected?.id || '',routine:routineEffort(selected)})
      setFastModel(selected?.fast ? {key:modelKey,id:selected.id} : undefined)
    })
  },[account,model,modelKey])
  const routine=resolved.key===modelKey ? resolved.routine : ''
  const reasoning=effortChoice==='@routine'?routine:effortChoice
  const persistent=account?.provider==='codex' && reasoning==='persistent'
  const pinMode=(checked:boolean)=>{
    if(!account)return
    if(checked)localStorage.setItem(pinKey(account.id,model),'1')
    else localStorage.removeItem(pinKey(account.id,model))
    keepPersistent(checked)
  }
  const fastKey='stub-fast-'+JSON.stringify([thread.id,account?.id,fastModel?.id])
  const fast=fastModel?.key===modelKey && (fastPreference?.key===fastKey ? fastPreference.value : localStorage.getItem(fastKey)==='1')
  function toggleFast() {
    if(fast) localStorage.removeItem(fastKey)
    else localStorage.setItem(fastKey,'1')
    setFastPreference({key:fastKey,value:!fast})
  }
  const selectedModel = model.trim() || account?.api?.model || (resolved.key===modelKey ? resolved.id : '')
  const needsModel = !!account?.api && !selectedModel
  const canFast = fastModel?.key===modelKey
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
  const blocked = (remote || !!account?.api) && inputs.items.length > 0
  const filesNotice=tr('API принимает только текст. Убери вложения или выбери локальный CLI.')
  useEffect(() => { if (ready && !accountId && chosen) select(chosen) }, [ready, accountId, chosen])
  const changeDraft = (value: string): void => { setDraft(value); sessionStorage.setItem(draftKey(thread.id), value) }
  const undoDraft=useDraftUndo(composerRef,composerValue,voiceHere,voiceHere ? dict.editTranscript : changeDraft)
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
    const message = turnRequestText(t)
    if (((draft && draft !== message) || inputs.items.length > 0) && !window.confirm(tr('Заменить текущий черновик этим сообщением?'))) return
    stash(thread.id,draft)
    inputs.edit(t)
    changeDraft(message)
    composerRef.current?.focus()
  }
  const branch = async (t: ChatTurn) => {
    try {
      const copy = await api.chat.branchThread(thread.id,t.id)
      if (alive.current) openChild(copy.id)
    } catch (e) { if (alive.current) setError((e as Error).message) }
  }
  const direct=async(op:'pause'|'resume'|'steer')=>{
    if(!active?.liveControl || submitting.current || sending) return
    if(op==='resume' && !window.confirm(tr('Продолжить в том же диалоге Codex? Проверь, что успело выполниться до паузы.'))) return
    submitting.current=true
    setSending(true);setError('')
    try {
      await api.chat.direct(thread.id,active.id,op==='steer'?{op,text:draft}:{op})
      if(op==='steer') { undoDraft.reset(); changeDraft('') }
    } catch {setError(tr('Нет подтверждения от Codex. Проверь задачу перед повтором.'))}
    finally {submitting.current=false;setSending(false)}
  }
  const send = async (background = false, retry?: ChatTurn): Promise<void> => {
    if (voiceBusy || (recording && (retry || background))) return
    if (background && !canDelegate) return
    if (needsModel) { setPicker('main'); return }
    if (workerAccount?.api && !worker?.model) { setPicker('worker'); return }
    let message = retry ? turnRequestText(retry) : (draft.trim() || !inputs.items.length ? draft : tr('Посмотри вложения.'))
    if (!retry && blocked && !background) return
    if (worker && !workerAccount) { setError(tr('Профиль субагента недоступен. Выбери другой или убери субагента.')); return }
    if ((!recording && !message.trim()) || !account || (queueing && retry) || submitting.current || checking || !ready) return
    submitting.current = true
    setSending(true); setError(''); follow.current = true
    try {
      if (recording) {
        const recognized = await dict.stop()
        if (!recognized) return
        message = recognized
      }
      const sentAt=Date.now()
      const target = background && workerAccount ? workerAccount : account
      if (target.api && (retry ? retry.attachments?.some(f=>f.origin) : inputs.items.length)) throw Error(filesNotice)
      if (!retry && inputs.items.length && (target.host || target.container)) throw Error('STUB_INPUT_REMOTE')
      const [ok] = await Promise.all([prepareAccount(target,profileDisconnected(target)),flush()])
      onProfile(target,ok)
      if (!ok) {
        if (target === account && profileDisconnected(target)) return
        throw Error(tr('Проверьте вход в выбранный профиль'))
      }
      const selection = { fast:canFast && fast, reasoning, accountId: account.id, model: account.api ? selectedModel : canFast && fast ? fastModel.id : model.trim() }
      if (background) await api.chat.forkThread(thread.id,message,worker || selection,await inputs.collect())
      else await api.chat.start({ sentAt, enqueue:!retry, id: crypto.randomUUID(), ticketId: thread.ticketId, threadId: thread.id, newThreadProject: thread.projectId, ...(!persisted ? {contextLimit:thread.contextLimit} : {}), ...selection, worker:canDelegate ? workerForSend.current : undefined, message, retryOf:retry?.id, inputs:retry ? undefined : await inputs.collect() })
      if(persistent && !sticky && !background && alive.current) setReasoning(prev=>prev==='persistent'?'@routine':prev)
      if (!retry) {
        stash(thread.id,draft)
        sessionStorage.removeItem(draftKey(thread.id))
        if (alive.current) { undoDraft.reset(); setDraft(''); inputs.clear() }
        else forgetChatInputs(thread.id)
      }
    } catch (e) { if (alive.current) setError(inputError((e as Error).message)) }
    finally { submitting.current = false; if (alive.current) setSending(false) }
  }
  return <section className="conversation" data-focused={focused} data-wide={wide} onFocusCapture={focus} onPointerDownCapture={focus} data-empty={!ticket && !turns.length && !persisted} data-dragover={over}
    onPaste={e=>{
      if (voiceBusy || sending || (e.target !== composerRef.current && (e.target as Element).closest('input,textarea,[contenteditable=true]'))) return
      const files = clipboardFiles(e.clipboardData)
      if (!files.length) return
      e.preventDefault()
      e.stopPropagation()
      if (account?.api) { setError(filesNotice);return }
      inputs.addFiles(files)
      composerRef.current?.focus()
    }}
    onDragOver={e => { if (!sending && (e.dataTransfer.types.includes(ticketType) || e.dataTransfer.types.includes('Files'))) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(true) } }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false) }}
    onDrop={e => {
      setOver(false)
      if (sending || voiceBusy) return
      e.preventDefault()
      if (e.dataTransfer.files.length && account?.api) { setError(filesNotice); return }
      if (e.dataTransfer.files.length) { inputs.addFiles(e.dataTransfer.files); composerRef.current?.focus(); return }
      if (!e.dataTransfer.types.includes(ticketType)) return
      const item = tickets.find(t => t.id === e.dataTransfer.getData(ticketType))
      if (item?.images?.length && !account?.api) inputs.addTicket(item)
      if (item) changeDraft([draft.trimEnd(),item.key + ' · ' + item.title,item.body].filter(Boolean).join('\n\n'))
    }}>
    <header className="conversation-head"><div className="conversation-title"><button type="button" className="chat-quiet sidebar-toggle" aria-pressed={sidebarOpen} aria-label={tr('Показать или скрыть список чатов')} onClick={toggleSidebar}><PanelLeft size={15}/></button><div className="conversation-title-text">{ticket && <button className="ticket-code" onClick={()=>inspect(ticket.id)}>{ticket.key} · {ticket.title} ↗</button>}<h2>{thread.title || tr(thread.parentId ? 'Подсессия' : 'Новый чат')}</h2></div></div>
      <div className="chat-actions">
        <button className="chat-quiet open-browser" aria-label={tr('Внутренний браузер')} onClick={()=>openSide({action:'web',url:''})}><Globe size={15}/></button>
        <ChatLayoutMenu {...{split,closePane,expand,wide}}/>
        <ContextLimit live={active?.modelContext} id={thread.id} draft={draft} revision={[turns.length,turns.at(-1)?.id,active?.id,turns.at(-1)?.status].join('/')} value={thread.contextLimit || DEFAULT_CONTEXT_LIMIT} change={changeLimit}/>{thread.parentId && <button className="chat-quiet" aria-label={tr('К родителю')} onClick={parent}><ArrowLeft size={15}/></button>}
      <button className="chat-quiet" aria-label={tr('Подключения')} onClick={() => manage(chosen)}><SlidersHorizontal size={15}/></button></div></header>
    {turns.length>=4 && <nav className="chat-markers" aria-label={tr('Переход к запросу')}>
      {turns.filter(t=>!t.kind && t.status!=='queued').map(t=><button type="button" key={t.id} title={t.message.slice(0,120)} aria-label={t.message.slice(0,120)}
        onClick={()=>{
          follow.current=false
          const el=log.current?.querySelector<HTMLElement>('[data-turn="'+CSS.escape(t.id)+'"]')
          el?.scrollIntoView({block:'start'})
          if (el && !matchMedia('(prefers-reduced-motion: reduce)').matches) el.animate([{opacity:.55},{opacity:1}],{duration:280})
        }}/>)}
    </nav>}
    <div className="chat-log" ref={log} role="log" aria-label={tr('История чата')} onScroll={trackScroll}>
      {!turns.length && ready && ticket && <div className="chat-intro"><span className="ticket-code">{ticket.key}</span><h3>{ticket.title}</h3>{ticket.body && <p>{ticket.body}</p>}</div>}
      {turns.filter(t=>t.status!=='queued').map(t => <ChatTurnView key={t.id} turn={t} children={children} openChild={openChild} retry={t=>void send(false,t)}
        switchProfile={()=>setPicker('main')} edit={edit} branch={t=>void branch(t)} disabled={sending || voiceHere || !ready}
        canRetry={!!account && !needsModel && ready && !checking && !queueing && !sending && !voiceHere}/>)}
    </div>
    <div className="chat-composer">
      {liveChildren.length>0 && <div className="live-children">{liveChildren.map(child=>
        <button key={child.id} className="chat-quiet live-child" onClick={()=>openChild(child.id)}><WorkerBadge thread={child}/><span>{tr('В фоне')} · {child.title}</span>
          {child.workStartedAt!=null && <Elapsed started={child.workStartedAt}/>}</button>)}</div>}
      <ChatQueue accounts={accounts} thread={thread.id} child={!canDelegate} busy={sending} turns={turns} fail={setError}/>
      {voiceHere && (dict.phase==='finishing' || dict.phase==='processing') && <small role="status">{tr('Обработка диктовки…')}</small>}
      {error && <p className="chat-error" role="alert">{error}</p>}
      {account && (checking || profileDisconnected(account)) && <div className="chat-error" role="status">
        {account.provider === 'antigravity' ? tr('Не удалось проверить доступ к Antigravity. Черновик сохранён.') :
          tr('Не удалось проверить подключение к профилю. Черновик сохранён.')}
        <button type="button" className="chat-quiet" onClick={()=>void recheck()} disabled={checking || sending}>{tr(checking ? 'Проверяю доступ…' : 'Проверить снова')}</button>
      </div>}
      <InputList inputs={inputs} disabled={sending} remote={remote} ticket={account?.api ? undefined : ticket}/>
      {account?.api && blocked && <small role="status">{filesNotice}</small>}
      {persistent && <div className="long-mode">
        <span>{tr('Persistent для длительных задач')}</span>
        <label><input type="checkbox" checked={sticky} onChange={e=>pinMode(e.target.checked)}/>{tr('Оставить для чата')}</label>
        <button type="button" className="chat-quiet" onClick={()=>{pinMode(false);setReasoning('@routine')}}>{routine || tr('По умолчанию')}</button>
      </div>}
      <textarea ref={composerRef} autoFocus={focused} aria-label={tr('Сообщение агенту')} placeholder={tr(voiceHere ? 'Говори — текст можно править прямо на ходу…' : queueing ? 'Следующая задача… Enter — в очередь' : inputs.items.length ? 'Посмотри вложения.' : 'Сообщение агенту…')} value={composerValue} readOnly={sending || voiceBusy} onChange={undoDraft.input} onSelect={undoDraft.select}
        onKeyDown={e => { if (undoDraft.key(e)) return; if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!e.repeat) void send() } }}/>
      {worker && <div className="worker-selection">
        <GitFork size={15}/><span>{tr('Субагент по умолчанию')}</span>
        <button type="button" className="worker-edit" ref={workerChoice} aria-haspopup="dialog" aria-expanded={picker==='worker'} onClick={()=>setPicker(picker==='worker' ? null : 'worker')}>
          {workerAccount && <AccountLogo account={workerAccount}/>}
          <strong>{workerAccount?.name || tr('Профиль недоступен')}</strong>
          <span>{worker.model || tr('По умолчанию')}{worker.reasoning && ' · ' + formatReasoningLevel(worker.reasoning)}</span>
        </button>
        <button type="button" aria-label={tr('Убрать субагента')} onClick={()=>changeWorker()}><X size={14}/></button>
      </div>}
      <div className="chat-tools"><ComposeMenu thread={thread} tickets={tickets} disabled={sending || voiceHere}
          worker={canDelegate?()=>setPicker('worker'):undefined}
          insert={(value,replace)=>{
            stash(thread.id,draft)
            changeDraft(replace?value:[draft.trimEnd(),value].filter(Boolean).join('\n\n'))
            composerRef.current?.focus()
          }}>{!account?.api && <AttachButton inputs={inputs} disabled={sending || voiceHere}/>}</ComposeMenu><button type="button" className="agent-choice" data-account={chosen} ref={choice} aria-haspopup="dialog" aria-expanded={picker === 'main'} onClick={() => setPicker(picker === 'main' ? null : 'main')} title={account?.api && apiHost(account.api.baseUrl)}>
        {account && <AccountLogo account={account}/>}<strong>{account ? (account.provider === 'custom' ? account.name : PROVIDERS[account.provider]) : tr('Выбрать харнесс')}</strong>
        {account?.api && <small className="api-tag">API</small>}
        {account && <span>{selectedModel || tr(needsModel ? 'Выбрать модель' : 'По умолчанию')}{reasoning && ' · ' + formatReasoningLevel(reasoning)}</span>}<ChevronDown size={14}/>
      </button>
        {account && !account.api && <ModelQuota key={modelKey} account={account} model={selectedModel}/>}
        {canFast && <button type="button" className="chat-quiet fast-mode" aria-pressed={fast} aria-label={tr('Быстрый режим')} title={tr('Быстрый режим · возможны дополнительные расходы')} onClick={toggleFast}><Zap size={16} fill={fast ? 'currentColor' : 'none'}/></button>}
        {canDelegate && !worker && <button className="worker-choice" ref={workerChoice} aria-haspopup="dialog" aria-expanded={picker === 'worker'} aria-label={tr('Выбрать субагента')} title={tr('Выбрать субагента')} onClick={()=>setPicker(picker === 'worker' ? null : 'worker')}>
          <GitFork size={15}/><span>{tr('Субагент')}</span>
        </button>}
        {persisted && canDelegate && <button type="button" className="chat-quiet delegate-task" title={tr('Отправить задачу в фоновую подсессию')} aria-label={tr('Отправить задачу в фоновую подсессию')} disabled={(!inputs.items.length && !draft.trim()) || !account || (!!worker && !workerAccount) || !ready || checking || sending || voiceHere} onClick={() => void send(true)}><GitBranchPlus size={15}/><span className="delegate-name">{tr('Новая в фоне')}</span></button>}
        {active && !active.apiPreset && !active.kind && !active.childId && canDelegate && <button type="button" className="chat-quiet" disabled={sending || queueSending} aria-label={tr('Текущую в фон')} title={tr('Перенести текущую задачу без перезапуска')} onClick={()=>void moveActive()}><GitBranch size={15}/><span className="delegate-name">{tr('Текущую в фон')}</span></button>}
        {active?.liveControl && <button type="button" className="chat-quiet" disabled={sending || queueSending}
          aria-label={tr(active.liveControl==='paused'?'Продолжить задачу':'Приостановить задачу')}
          title={tr(active.liveControl==='paused'?'Продолжить задачу':'Приостановить задачу')}
          onClick={()=>void direct(active.liveControl==='paused'?'resume':'pause')}>
          {active.liveControl==='paused'?<Play size={15}/>:<Pause size={15}/>}</button>}
        {active?.liveControl==='active' && !voiceHere && !inputs.items.length && draft.trim() &&
          <button type="button" className="chat-quiet" disabled={sending || queueSending} onClick={()=>void direct('steer')}>{tr('Уточнить сейчас')}</button>}
        <div className="chat-send-actions">
          {active && <button type="button" aria-label={tr('Остановить')} title={tr('Остановить')} className="chat-quiet chat-stop" onClick={() => void api.chat.stop(thread.id, active.id).catch(e => setError(e.message))}><Square size={13} fill="currentColor"/></button>}
          <ChatVoice focused={focused} dict={dict} threadId={thread.id} disabled={sending} initialText={() => sessionStorage.getItem(draftKey(thread.id)) || ''} replace={text => {
            const key = draftKey(thread.id)
            sessionStorage.setItem(key, text)
            window.dispatchEvent(new CustomEvent('stub-voice-draft',{detail:thread.id}))
          }}/>
          <button type="button" className={'chat-submit'+(queueing ? ' queue-submit' : '')} onClick={() => void send()}
            aria-label={tr(queueing ? 'В очередь' : 'Отправить')} aria-keyshortcuts="Enter"
            title={tr(queueing ? 'В очередь' : 'Отправить')+' · Enter'}
            disabled={!ready || (!recording && !draft.trim() && !inputs.items.length) || !account || needsModel || checking || blocked || sending || voiceBusy}>
            {queueing ? <><ListPlus size={17}/>{tr('В очередь')}</> : <ArrowUp size={17}/>}
          </button>
        </div>
      </div>
    {picker && <ModelPicker key={picker} worker={picker==='worker'} accounts={accounts} current={picker==='worker' ? workerAccount || account : account}
      model={picker==='worker' ? worker?.model || '' : model} reasoning={picker==='worker' ? worker?.reasoning || '' : reasoning} busy={busy} onClose={closePicker}
      onSelect={(id, value, level) => {
        if (picker==='worker') changeWorker({accountId:id,model:value,reasoning:level})
        else {
          keepPersistent(level==='persistent' && localStorage.getItem(pinKey(id,value))==='1')
          select(id); setModel(value); setReasoning(level)
        }
        closePicker()
      }}
      manage={() => { setPicker(null); manage(chosen) }}/>}
    </div>
  </section>
}

export function TicketChat({ inspect, target, onTargetHandled, discover, onDiscovered, dict, projectId, tickets, create, back, showTerminal, flush }: {
  target?: ChatSearchHit; onTargetHandled: () => void
  inspect:(id:string)=>void
  discover: boolean; onDiscovered: () => void
  dict: Dictation; projectId: string; tickets: Ticket[]; create: () => void; back: () => void; showTerminal: () => void; flush: () => Promise<void>
}): JSX.Element {
  const [threads, setThreads] = useState<ChatThread[]>([])
  const [loaded,setLoaded] = useState(false)
  const blank = (ticketId = ''): ChatThread => ({id:crypto.randomUUID(), projectId, ticketId, title:'',updated:0})
  const layoutKey = 'stub-panes-' + projectId
  const [layout,setLayout] = useState<{panes:ChatThread[];current:string}>(()=>{
    try {
      const saved = JSON.parse(localStorage.getItem(layoutKey) || 'null')
      if (Array.isArray(saved?.panes) && saved.panes.length && saved.panes.length<=4 &&
          saved.panes.every((p:ChatThread)=>p?.projectId===projectId && typeof p.id==='string' && typeof p.ticketId==='string') &&
          new Set(saved.panes.map((p:ChatThread)=>p.id)).size===saved.panes.length && saved.panes.some((p:ChatThread)=>p.id===saved.current)) return saved
    } catch { /* Start with one pane. */ }
    const first = blank()
    first.id = sessionStorage.getItem('stub-active-chat-v2-'+projectId) || first.id
    return {panes:[first],current:first.id}
  })
  const {panes,current:id} = layout
  const [maximized,setMaximized] = useState('')
  const [wide,setWide] = useState(()=>localStorage.getItem('stub-wide-chat')!=='0')
  useEffect(()=>{
    // Store identifiers and layout only. Recover existing chats from SQLite.
    const rows = panes.map(({id,ticketId,contextLimit})=>({id,projectId,ticketId,contextLimit,updated:0,title:'',
      saved:threads.some(row=>row.id===id) || (!loaded && (panes.find(p=>p.id===id) as {saved?:boolean})?.saved)}))
    localStorage.setItem(layoutKey,JSON.stringify({panes:rows,current:id}))
  },[layout,threads,loaded,projectId])
  const focusPane = (key:string) => {
    if (key===id) return
    setLayout(prev=>({...prev,current:key}))
    if (maximized) setMaximized(key)
    setPreferred({id:''})
  }
  const split = () => {
    const next = blank()
    setMaximized('')
    setLayout(prev=>prev.panes.length>=4 ? prev : {panes:[...prev.panes,next],current:next.id})
    setPreferred({id:''})
  }
  const closePane = (key:string) => {
    setMaximized('')
    setLayout(prev=>{
      const rest = prev.panes.filter(p=>p.id!==key)
      if (!rest.length) rest.push(blank())
      return {panes:rest,current:prev.current===key ? rest[0].id : prev.current}
    })
  }
  const [status,setStatus] = useState<Ticket['status']>('todo')
  const visibilityKey = 'stub-hide-chat-tickets-' + projectId
  const [hideTickets,setHideTickets] = useState(() => localStorage.getItem(visibilityKey) === '1')
  const ticketToggle = tr(hideTickets ? 'Показать тикеты' : 'Скрыть тикеты')
  const [expanded,setExpanded] = useState('')
  const [deleting,setDeleting] = useState('')
  const [width,changeWidth] = usePanelWidth('stub-chat-sidebar-width',216,150,420)
  const [guide,showGuide]=useState(()=>localStorage.getItem('stub-chat-intro')!=='seen')
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [accounts, setAccounts] = useState<ChatAccount[]>([])
  const [verified, setVerified] = useState<string[]>([])
  const reportProfile = useCallback((account:ChatAccount,ok:boolean) => {
    setVerified(prev=>ok ? (prev.includes(account.id) ? prev : [...prev,account.id]) : prev.filter(id=>id!==account.id))
  },[])
  const [busy, setBusy] = useState(true)
  const [revision, refresh] = useState(0)
  const [error, setError] = useState('')
  const [importing,setImporting] = useState(false)
  const [manage, setManage] = useState(false)
  const [scanFirst,setScanFirst] = useState(false)
  useEffect(() => { if (discover) { setScanFirst(true); setManage(true); onDiscovered() } },[discover,onDiscovered])
  const [preferred, setPreferred] = useState({ id: '' })
  const [editing, setEditing] = useState('')
  const selectThread = (next: string, draft?: ChatThread, source=id): void => {
    const pane = draft || threads.find(t=>t.id===next) || {...blank(),id:next}
    setLayout(prev=>({current:next,panes:prev.panes.some(p=>p.id===next) ? prev.panes : prev.panes.map(p=>p.id===source ? pane : p)}))
    if (maximized) setMaximized(next)
    setDeleting(''); setPreferred({ id: '' })
  }
  useEffect(() => {
    let alive = true
    let generation = 0
    const load = (): void => {
      const current = ++generation
      void api.chat.threads(projectId).then(rows => {
        if (alive && current === generation) {
          setThreads(rows); setLoaded(true)
          setLayout(prev=>{
            const lost = prev.panes.filter(p=>(p as ChatThread & {saved?:boolean}).saved && !rows.some(t=>t.id===p.id))
            if (!lost.length) return prev
            const rest = prev.panes.filter(p=>!lost.includes(p))
            if (!rest.length) rest.push(blank())
            return {panes:rest,current:rest.some(p=>p.id===prev.current) ? prev.current : rest[0].id}
          })
        }
      }).catch(e => alive && setError(e.message))
    }
    load()
    const live=new Set<string>()
    const off=api.chat.onChange(t=>{
      if(t.status==='running'){
        if(live.has(t.id))return
        live.add(t.id)
      }else live.delete(t.id)
      load()
    })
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
    if(target.newTicket!==undefined){newChat(target.newTicket);onTargetHandled();return}
    if (!threads.some(t=>t.id===target.threadId)) {
      setError(tr('Сообщение больше недоступно'))
      onTargetHandled()
    } else if (id!==target.threadId) selectThread(target.threadId)
  },[target,loaded,threads,id,onTargetHandled])
  const newChat = (ticketId = ''): void => {
    const next = blank(ticketId)
    selectThread(next.id,next)
  }
  const openPanes = panes.map(p=>threads.find(t=>t.id===p.id) || p)
  const thread = openPanes.find(t=>t.id===id) || openPanes[0]
  const connections = (id = ''): void => { setEditing(id); setScanFirst(false); setManage(true) }
  async function changeThread(t: ChatThread, remove: boolean): Promise<void> {
    try {
      if (remove) { await api.chat.deleteThread(t.id); forgetChatInputs(t.id); sessionStorage.removeItem(draftKey(t.id)); sessionStorage.removeItem("stub-draft-history-"+t.id); localStorage.removeItem(workerKey(t.id)) }
      else await api.chat.pinThread(t.id,!t.pinned)
      const rows = await api.chat.threads(projectId)
      setThreads(rows); setDeleting('')
      if (remove && panes.some(p=>p.id===t.id)) {
        if (panes.length===1 && t.parentId) selectThread(t.parentId)
        else closePane(t.id)
      }
    } catch (e) { setError((e as Error).message) }
  }
  const [dragOver,setDragOver] = useState('')
  const chatType = 'application/x-stub-thread'
  async function move(from:string,to:string):Promise<void> {
    try { await api.chat.moveThread(from,to); setThreads(await api.chat.threads(projectId)) }
    catch (e) { setError((e as Error).message) }
  }
  const folderKey='stub-chat-folders-'+projectId
  const [folders,setFolders]=useState<Record<string,string>>(()=>{
    try { return JSON.parse(localStorage.getItem(folderKey)||'{}') || {} } catch { return {} }
  })
  const [filter,filterBy]=useState('')
  const [filing,file]=useState('')
  const names=[...new Set(threads.filter(t=>!t.parentId).map(t=>folders[t.id]).filter(Boolean))].sort()
  const shelfKey='stub-shelf-'+projectId
  const [shelves,storeShelf]=useState(()=>readShelf(shelfKey))
  const [shelf,setShelf]=useState<Shelf>('')
  const [checked,check]=useState<string[]>([])
  const [editId,editRow]=useState('')
  const [fold,collapse]=useState<Record<string,boolean>>({})
  const [recent,groupDates]=useState(()=>localStorage.getItem('stub-group-chats')==='1')
  useEffect(()=>{
    const see=()=>{if(document.hasFocus())markSeen(thread)}
    see()
    window.addEventListener('focus',see)
    return ()=>window.removeEventListener('focus',see)
  },[thread])
  function shelve(keys:string[],next:Shelf){
    const map={...shelves}
    for(const key of keys) {
      if(next)map[key]=next
      else delete map[key]
    }
    localStorage.setItem(shelfKey,JSON.stringify(map))
    storeShelf(map);editRow('');check([])
    if(next && keys.includes(id))closePane(id)
  }
  async function organize(t:ChatThread,form:FormData){
    const title=String(form.get('title')||'').trim()
    const ticketId=String(form.get('ticket')||'')
    try{
      if(ticketId!==t.ticketId) await api.chat.organize(t.id,{ticketId})
      if(title && title!==t.title)await api.chat.organize(t.id,{title})
      setThreads(await api.chat.threads(projectId))
      editRow('')
    }catch(e){setError((e as Error).message)}
  }
  const visibleThreads = threads.filter(t => !t.parentId && (shelves[t.id]||'')===shelf && (!filter || folders[t.id]===filter))
  if(recent){
    const rank=['Сейчас в работе','Закреплённые','Сегодня','Вчера','Раньше']
    visibleThreads.sort((a,b)=>rank.indexOf(group(a))-rank.indexOf(group(b)) || b.updated-a.updated)
  }
  const groups=new Map<string,string>()
  const expandedIds = new Set<string>()
  for (let t: ChatThread | undefined = thread; t && !expandedIds.has(t.id); t = threads.find(row => row.id === t?.parentId)) expandedIds.add(t.id)
  let last=''
  for (let i=0;i<visibleThreads.length;i++){
    const row=visibleThreads[i]
    if(recent && !row.parentId && group(row)!==last)groups.set(row.id,last=group(row))
    if(fold[row.id] ?? expandedIds.has(row.id))visibleThreads.splice(i+1,0,...threads.filter(t=>t.parentId===row.id))
  }
  const statuses = {todo:'Не начатые',doing:'В процессе',done:'Завершённые'} as const
  return <div className="ticket-chat" data-sidebar={sidebarOpen ? 'open' : 'closed'} style={{'--chat-panel-width':width + 'px'} as CSSProperties}>{sidebarOpen && <div className="chat-sidebar"><aside className="chat-tickets">
    <button className="chat-back" onClick={back}><ArrowLeft size={15}/>{tr('К тикетам')}</button>
    <div className="chat-start">
      <button className="new-chat" onClick={() => newChat()}><Plus size={16}/>{tr('Новый чат')}</button>
      <button className="chat-import-button" aria-label={tr('Импорт чата')} onClick={()=>setImporting(true)}><Import size={16}/></button>
    </div>
    {guide && loaded && !threads.length && <div className="quick-start">
      <strong>{tr('Первый чат')}</strong>
      {!busy && !verified.length ? <button onClick={()=>{setScanFirst(true);setManage(true)}}>{tr('Найти агента на компьютере')}</button> :
        <span>{tr('Выбери модель под полем ввода. Enter отправит задачу, Shift+Enter добавит строку.')}</span>}
      <span>{tr('Перетащи тикет в сообщение или начни без него.')}</span>
      <button onClick={()=>{localStorage.setItem('stub-chat-intro','seen');showGuide(false)}}>{tr('Пропустить')}</button>
    </div>}
    <section><header><h2>{tr('История чатов')}</h2>
      <ProjectNotes project={projectId}/>
      <button className="toggle-tickets" title={ticketToggle} aria-label={ticketToggle} aria-expanded={!hideTickets} aria-controls="chat-tickets-list"
        onClick={() => { localStorage.setItem(visibilityKey,hideTickets ? '0' : '1'); setHideTickets(!hideTickets) }}><Tickets size={15}/></button>
    </header>
      {!!threads.length && <div className="history-tools">
        <select aria-label={tr('Раздел истории')} value={shelf} onChange={e=>{setShelf(e.target.value as Shelf);check([]);filterBy('');editRow('')}}>
          {(['','archive','trash'] as const).map(s=><option key={s} value={s}>{tr(s==='trash'?'Корзина':s?'Архив':'Все чаты')} · {threads.filter(t=>!t.parentId && (shelves[t.id]||'')===s).length}</option>)}
        </select>
        <button aria-pressed={recent} title={tr('Сгруппировать по дате')} onClick={()=>{localStorage.setItem('stub-group-chats',recent?'0':'1');groupDates(!recent)}}>{tr(recent?'По дате':'Вручную')}</button>
      </div>}
      {!!checked.length && <div className="history-tools"><button onClick={()=>check([])}>× {checked.length}</button>
        <button onClick={()=>shelve(checked,shelf?'':'archive')}>{tr(shelf?'Вернуть':'В архив')}</button>
        {shelf!=='trash' && <button onClick={()=>shelve(checked,'trash')}>{tr('В корзину')}</button>}</div>}
      {!!names.length && <select className="folder-select" aria-label={tr('Папки чатов')} value={filter} onChange={e=>filterBy(e.target.value)}>
        <option value="">{tr('Все чаты')}</option>
        {names.map(n=><option key={n}>{n}</option>)}
      </select>}
      {visibleThreads.map(t => <Fragment key={t.id}>
        {groups.has(t.id) && <small className="history-date">{tr(groups.get(t.id)!)}</small>}
        <div className="history-row" data-checked={checked.includes(t.id)} data-unread={t.id!==id && t.workStatus!=='running' && unread(t.id,t.updated)}
        onContextMenu={e=>{if(!(e.target instanceof HTMLInputElement)){e.preventDefault();editRow(editId===t.id?'':t.id)}}} data-child={!!t.parentId} data-state={t.workStatus} data-over={dragOver === t.id} draggable={!recent && !editId}
        onDragStart={e => { e.dataTransfer.setData(chatType,t.id); e.dataTransfer.effectAllowed = 'move' }}
        onDragOver={e => { if (e.dataTransfer.types.includes(chatType)) { e.preventDefault(); setDragOver(t.id) } }}
        onDragLeave={() => setDragOver('')} onDragEnd={() => setDragOver('')}
        onDrop={e => { setDragOver(''); if (e.dataTransfer.types.includes(chatType)) { e.preventDefault(); void move(e.dataTransfer.getData(chatType),t.id) } }}>
        <button className="history-item" title={t.title || undefined} aria-pressed={thread.id === t.id} onDoubleClick={()=>editRow(t.id)} onKeyDown={e=>{if(e.key==='F2')editRow(t.id)}} onClick={e=>{
          if(!t.parentId && (e.ctrlKey || e.metaKey || checked.length)) check(prev=>prev.includes(t.id)?prev.filter(k=>k!==t.id):[...prev,t.id])
          else {selectThread(t.id);collapse(prev=>({...prev,[t.id]:true}))}
        }}>{t.parentId ? <WorkerBadge thread={t}/> : t.pinned ? <Pin size={14}/> : <MessageSquare size={14}/>}<span>{t.title || tr(t.parentId ? 'Подсессия' : 'Новый чат')}</span></button>
        {!t.parentId && <button className="history-action folder-action" title={folders[t.id] || tr('Настройки чата')} aria-label={tr('Настройки чата')} onClick={()=>editRow(editId===t.id?'':t.id)}><Folder size={13}/></button>}
        {editId===t.id && <form className="history-confirm" onSubmit={e=>{e.preventDefault();void organize(t,new FormData(e.currentTarget))}} onKeyDown={e=>{if(e.key==='Escape')editRow('')}}>
          <input autoFocus aria-label={tr('Название чата')} name="title" defaultValue={t.title} maxLength={140} />
          <select className="folder-select" aria-label={tr('Связанный тикет')} name="ticket" defaultValue={t.ticketId}>
            <option value="">{tr('Без тикета')}</option>
            {t.ticketId && !tickets.some(k=>k.id===t.ticketId) && <option value={t.ticketId}>{tr('Тикет недоступен')}</option>}
            {tickets.map(k=><option key={k.id} value={k.id}>{k.key} · {k.title}</option>)}
          </select>
          <button>{tr('Сохранить')}</button><button type="button" onClick={()=>editRow('')}>{tr('Отмена')}</button>
          {!t.parentId && <>
            <button type="button" onClick={()=>{file(t.id);editRow('')}}>{tr('Папка чата')}</button>
            <button type="button" onClick={()=>{check([t.id]);editRow('')}}>{tr('Выбрать')}</button>
            <button type="button" onClick={()=>shelve([t.id],shelf?'':'archive')}>{tr(shelf?'Вернуть':'В архив')}</button>
            <small>{tr('Архив и корзина на этом устройстве')}</small>
          </>}
          {threads.some(row=>row.parentId===t.id) && <button type="button" onClick={()=>{collapse({...fold,[t.id]:!(fold[t.id]??expandedIds.has(t.id))});editRow('')}}>{tr((fold[t.id]??expandedIds.has(t.id))?'Свернуть подсессии':'Показать подсессии')}</button>}
        </form>}
        {filing===t.id && <form className="history-confirm" onSubmit={e=>{
          e.preventDefault()
          const value=String(new FormData(e.currentTarget).get('name') || '').trim()
          const next={...folders,[t.id]:value}
          setFolders(next);localStorage.setItem(folderKey,JSON.stringify(next));file('');filterBy('')
        }}>
          <input autoFocus aria-label={tr('Папка чата')} placeholder={tr('Без папки')} name="name" list="chat-folder-list" maxLength={45} defaultValue={folders[t.id] || ''}/>
          <datalist id="chat-folder-list">{names.map(n=><option key={n} value={n}/>)}</datalist>
          <button type="button" onClick={()=>file('')}>{tr('Отмена')}</button><button>{tr('Сохранить')}</button>
        </form>}
        <button className="history-action" aria-label={tr(t.pinned ? 'Открепить чат' : 'Закрепить чат')} title={tr(t.pinned ? 'Открепить чат' : 'Закрепить чат')} aria-pressed={!!t.pinned} onClick={() => void changeThread(t,false)}><Pin size={13}/></button>
        <button className="history-action" aria-label={tr(t.parentId || shelf==='trash'?'Удалить навсегда':'В корзину')} title={tr(t.parentId || shelf==='trash'?'Удалить навсегда':'В корзину')} onClick={() => t.parentId || shelf==='trash'?setDeleting(t.id):shelve([t.id],'trash')}><Trash2 size={13}/></button>
        {deleting === t.id && <div className="history-confirm"><span>{tr('Удалить историю этого чата?')}</span><button onClick={() => setDeleting('')}>{tr('Отмена')}</button><button onClick={() => void changeThread(t,true)}>{tr('Удалить')}</button></div>}
      </div></Fragment>)}
      {!visibleThreads.length && <small className="rail-empty">{tr('Чатов пока нет')}</small>}
    </section>
    <section id="chat-tickets-list" hidden={hideTickets}><header><h2>{tr('Тикеты')}</h2><button aria-label={tr('Новый тикет')} onClick={create}><Plus size={14}/></button></header>
      <div className="ticket-filters">{(Object.keys(statuses) as Ticket['status'][]).map(s =>
        <button key={s} data-status={s} aria-pressed={s === status} onClick={() => setStatus(s)}>{tr(statuses[s])}</button>)}</div>
      {tickets.filter(t => t.status === status).map(t => <div key={t.id}>
        <button className="chat-ticket" draggable onDragStart={e => { e.dataTransfer.setData(ticketType,t.id); e.dataTransfer.effectAllowed = 'copy' }}
          aria-expanded={expanded === t.id} onClick={() => setExpanded(expanded === t.id ? '' : t.id)}>
          <small>{t.key}<i data-status={t.status}/></small><span>{t.title}</span></button>
        {expanded === t.id && <div className="ticket-preview"><p>{t.body}</p><button onClick={()=>inspect(t.id)}>{tr('Открыть тикет')} ↗</button>
          {threads.filter(c=>c.ticketId===t.id).map(c=><button key={c.id} onClick={()=>selectThread(c.id)}>{c.title || tr('Чат')}</button>)}<button className="ticket-new-chat" onClick={() => newChat(t.id)}>{tr('Новый чат по тикету')}</button></div>}
      </div>)}
      {!tickets.some(t => t.status === status) && <small className="rail-empty">{tr('Нет тикетов')}</small>}
    </section>
  </aside><PanelResize side="left" label={tr('Ширина панели тикетов')} min={150} max={420} width={width} change={changeWidth}/></div>}
    <ChatSide><div className="chat-panes" data-count={maximized ? 1 : panes.length}>
    {openPanes.map(thread=><div key={thread.id} className="chat-pane" hidden={!!maximized && maximized!==thread.id}>
    <Conversation inspect={inspect} focused={id===thread.id} focus={()=>focusPane(thread.id)}
      split={panes.length<4 ? split : undefined} closePane={panes.length>1 ? ()=>closePane(thread.id) : undefined}
      wide={panes.length>1 ? !!maximized : wide}
      expand={()=>{
        if (panes.length>1) setMaximized(maximized ? '' : thread.id)
        else { localStorage.setItem('stub-wide-chat',wide ? '0' : '1'); setWide(!wide) }
      }}
      onProfile={reportProfile} target={target?.threadId===thread.id ? target : undefined} onTargetHandled={onTargetHandled} sidebarOpen={sidebarOpen} toggleSidebar={() => setSidebarOpen(v => !v)} changeLimit={async contextLimit=>{
      if (threads.some(t=>t.id===thread.id)) {
        await api.chat.setContextLimit(thread.id,contextLimit)
        setThreads(rows=>rows.map(t=>t.id===thread.id ? {...t,contextLimit} : t))
      } else setLayout(prev=>({...prev,panes:prev.panes.map(p=>p.id===thread.id ? {...p,contextLimit} : p)}))
    }} children={threads.filter(t => t.parentId === thread.id)} openChild={next=>selectThread(next,undefined,thread.id)} dict={dict} parent={() => thread.parentId && selectThread(thread.parentId,undefined,thread.id)} key={thread.id} thread={thread} ticket={tickets.find(t => t.id === thread.ticketId)} tickets={tickets} persisted={threads.some(t => t.id === thread.id)}
      accounts={accounts.filter(a => verified.includes(a.id) || profileDisconnected(a))} busy={busy} flush={flush}
      canDelegate={!thread.parentId || threads.some(p=>p.id===thread.parentId && !p.parentId)}
      manage={connections} preferred={id===thread.id ? preferred : {id:''}}/>
    </div>)}
    </div></ChatSide>
    {error && <button className="chat-error chat-notice" onClick={() => setError('')} role="alert">{error}</button>}
    {importing && <ChatImport projectId={projectId} close={()=>setImporting(false)} saved={next=>{
      setThreads(rows=>[next,...rows.filter(t=>t.id!==next.id)])
      setShelf(''); filterBy(''); selectThread(next.id,next)
    }}/>}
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
