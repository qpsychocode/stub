import './styles/workflow.css'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { buildPrompt, DEFAULT_TARGETS, DEFAULT_SETTINGS, REFINE_MODEL_ID, type AgentStatus, type AgentWatch, type AppSettings, type DropResult, type HarnessLimits, type UpdateState, type AsrState, type AsrStatus, type HarnessTarget, type SendResult } from '@shared/contract'
import { CLI_PROGRAMS } from '@shared/harnesses'
import { api } from './api'
import { setLanguage, tr } from './lib/i18n'
import { useTaskCommands } from './store/useTaskCommands'
import { useBoard } from './store/useBoard'
import { useDictation, type Draft } from './store/useDictation'
import { useNow } from './lib/useNow'
import { playDoneSound } from './lib/sound'
import { matchesAccelerator } from './lib/format'
import type { ChatSearchHit } from '@shared/chat'
import { hasOpenLayer } from './lib/layers'
import { ProjectSearch } from './components/ProjectSearch'
import { PanelBoundary } from './components/PanelBoundary'
import { priority } from './components/TicketReview'
import { AgentCenter } from './components/AgentCenter'
import { HarnessUpdates } from './components/HarnessUpdates'
import { Titlebar } from './components/Titlebar'
import { Workspace } from './components/Workspace'
import { HarnessRail, type PendingConfirm } from './components/HarnessRail'
import { ProjectTabs } from './components/ProjectTabs'
import { TerminalPane } from './components/TerminalPane'
import { AgentStatusContext } from './components/TicketCard'
import { activeTerminal, takesBlocks } from './lib/terminals'
import { VoiceCapsule } from './components/VoiceCapsule'
import { TicketSheet } from './components/TicketSheet'
import { Popover } from './components/Popover'
import { useToast } from './components/Toasts'

const INITIAL_ASR: AsrStatus = { state: 'loading', modelName: '', modelDir: '' }

const TicketChat = lazy(() => import('./components/TicketChat').then(m => ({ default: m.TicketChat })))
const SettingsPopover = lazy(() => import('./components/SettingsPopover').then(m => ({ default: m.SettingsPopover })))

export function App(): JSX.Element {
  const { state, dispatch, canUndo, undoLabel, undo: undoBoard, saveError, flush } = useBoard()
  const { settings, tickets, projects, activeProjectId, ready } = state
  setLanguage(settings.uiLanguage ?? 'ru')
  const toast = useToast()
  const now = useNow(30000)

  const stateRef = useRef(state)
  stateRef.current = state

  // A file dropped outside a drop zone must not make the window navigate to it.
  useEffect(() => {
    const block = (e: DragEvent): void => e.preventDefault()
    window.addEventListener('dragover', block)
    window.addEventListener('drop', block)
    return () => {
      window.removeEventListener('dragover', block)
      window.removeEventListener('drop', block)
    }
  }, [])

  const [theme,displayTheme] = useState(settings.theme)
  useEffect(() => {
    const media=matchMedia('(prefers-color-scheme: dark)')
    const update=()=>{
      const next=localStorage.getItem('stub-system-theme')==='1'?(media.matches?'carbon':'paper'):settings.theme
      displayTheme(next)
      document.documentElement.dataset.theme=next
      document.documentElement.dataset.density=localStorage.getItem('stub-density') || 'normal'
    }
    update()
    window.addEventListener('stub-appearance',update)
    media.addEventListener('change',update)
    return ()=>{window.removeEventListener('stub-appearance',update);media.removeEventListener('change',update)}
  }, [settings.theme])

  // ---- ASR status
  const [asr, setAsr] = useState<AsrStatus>(INITIAL_ASR)
  useEffect(() => {
    let alive = true
    void api.asr.status().then((s) => alive && setAsr(s))
    const off = api.asr.onStatus(setAsr)
    return () => {
      alive = false
      off()
    }
  }, [])

  // ---- harness detection (every 4 s)
  const [running, setRunning] = useState<Record<string, boolean>>({})
  const [installed, setInstalled] = useState<string[]>([])
  useEffect(() => {
    if (!ready) return
    let alive = true
    const refresh = (): void => { if (!document.hidden) void api.harness.installed().then(ids => alive && setInstalled(ids)).catch(() => undefined) }
    refresh()
    const timer = window.setInterval(refresh, 60000)
    window.addEventListener('focus', refresh)
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [ready])
  const visibleTargets = useMemo(() => settings.targets.filter(t => {
    if (!t.builtin || projects.some(p => p.chats?.[t.id])) return true
    const original = DEFAULT_TARGETS.find(d => d.id === t.id)
    if (!original || t.submit || t.titleIncludes || t.name !== original.name || t.glyph !== original.glyph ||
      t.processNames.join('|') !== original.processNames.join('|')) return true
    return installed.includes(t.id) || running[t.id]
  }), [settings.targets, projects, installed, running])
  const targetsKey = useMemo(() => JSON.stringify(settings.targets.map((t) => [t.id, t.processNames, t.titleIncludes])), [settings.targets])
  useEffect(() => {
    if (!ready) return
    let alive = true
    let pending = false
    const tick = (): void => {
      if (pending || document.hidden) return
      pending = true
      void api.harness
        .detect(stateRef.current.settings.targets)
        .then((r) => alive && setRunning(prev => JSON.stringify(prev) === JSON.stringify(r) ? prev : r))
        .catch(() => undefined)
        .finally(() => { pending = false })
    }
    tick()
    document.addEventListener('visibilitychange', tick)
    const id = window.setInterval(tick, 4000)
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', tick)
      window.clearInterval(id)
    }
  }, [ready, targetsKey])

  // ---- STUB's own updates
  const [update, setUpdate] = useState<UpdateState>({ status: 'idle', current: '' })
  useEffect(() => {
    let useSnapshot = true
    const unsubscribe = api.updates.onChange(next => {
      useSnapshot = false
      setUpdate(next)
      if (next.message && (next.status === 'ready' || next.status === 'available')) {
        toast({kind:'err', label: tr(next.status === 'ready' ? 'Не удалось установить обновление' : 'Не удалось скачать обновление'),text:next.message})
      }
    })
    void api.updates.state().then(initial => { if (useSnapshot) setUpdate(initial) })
    return () => { useSnapshot = false; unsubscribe() }
  }, [])

  // ---- speech model downloads: they outlive the settings panel, so the outcome is handled here
  const asrRef = useRef(asr)
  asrRef.current = asr
  useEffect(
    () =>
      api.models.onEvent((e) => {
        if (e.job !== null) return
        if (e.error) toast({ kind: 'err', label: tr('МОДЕЛЬ'), text: tr('Не удалось скачать модель: {0}', e.error) })
        if (!e.doneDir) return
        const old = e.replacesDir
        const current = asrRef.current
        // Take it into use if there was no working model, or if it is a newer version of the one in use.
        const wasActive = Boolean(old && current.modelDir === old)
        const use = e.id !== REFINE_MODEL_ID && (wasActive || current.state !== 'ready')
        const after = (): void => {
          if (old) void api.models.remove(old)
        }
        if (use) {
          dispatch({ type: 'settings', patch: { modelDir: e.doneDir } })
          void api.asr.reload(e.doneDir).then((s) => {
            setAsr(s)
            after()
          })
        } else after()
        toast({ kind: 'ok', label: tr('МОДЕЛЬ'), text: tr('Модель скачана: {0}', e.id) })
      }),
    [dispatch, toast]
  )

  // ---- plan limits (every 3 min); a failed read keeps the last good numbers
  const [limits, setLimits] = useState<Record<string, HarnessLimits>>({})
  const refreshLimits = useCallback(() => {
    void api.limits
      .read()
      .then((next) =>
        setLimits((prev) => {
          const merged = { ...next }
          for (const id of Object.keys(next)) if (next[id].status === 'error' && prev[id]?.status === 'ok') merged[id] = prev[id]
          return merged
        })
      )
      .catch(() => undefined)
  }, [])
  useEffect(() => {
    if (!ready) return
    refreshLimits()
    const id = window.setInterval(refreshLimits, 180000)
    return () => window.clearInterval(id)
  }, [ready, refreshLimits])

  // ---- settings
  const patchSettings = useCallback((patch: Partial<AppSettings>) => dispatch({ type: 'settings', patch }), [dispatch])
  const jumpChat=(hit:ChatSearchHit,project:string)=>{
    if(project===activeProjectId)setSearchTarget(hit)
    else {pendingJump.current={project,hit};dispatch({type:'project-activate',id:project})}
    setTerminalOpen(false);setChatOpen(true)
  }
  const [searchOpen,setSearchOpen] = useState(false)
  const [searchTarget,setSearchTarget] = useState<ChatSearchHit>()
  const pendingJump=useRef<{project:string;hit:ChatSearchHit}>()
  useEffect(()=>{
    const jump=pendingJump.current
    setSearchTarget(jump?.project===activeProjectId ? jump.hit : undefined)
    pendingJump.current=undefined
    setSearchOpen(false)
  },[activeProjectId])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const settingsBtn = useRef<HTMLButtonElement>(null)

  // ---- tickets
  const [freshId, setFreshId] = useState<string | null>(null)
  const [sheetId, setSheetId] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const draggingRef = useRef(false)
  draggingRef.current = dragging

  const createTicket = useCallback(
    (d: Draft) => {
      const id = crypto.randomUUID()
      dispatch({ type: 'create', ticket: { id, title: d.title, body: d.body, status: d.status, source: d.source, images: d.images } })
      setFreshId(id)
      window.setTimeout(() => setFreshId((cur) => (cur === id ? null : cur)), 1200)
    },
    [dispatch]
  )

  useEffect(()=>{
    const add=(e:Event)=>{
      const rows=(e as CustomEvent<string[]>).detail
      if(!Array.isArray(rows) || rows.length>30)return
      for(const body of rows) if(typeof body==='string' && body.trim())createTicket({
        title:body.split('\n')[0].replace(/^\s*(?:[-*#]+|\d+[.)])\s+/,'').slice(0,140)||body.slice(0,140),
        body,status:'todo',source:'manual',images:[]
      })
    }
    window.addEventListener('stub-new-tickets',add)
    return ()=>window.removeEventListener('stub-new-tickets',add)
  },[createTicket])
  const onCommand = useTaskCommands(stateRef, dispatch, toast)
  const dict = useDictation({ settings, asr, projectId: activeProjectId, onCommand, onCreate: createTicket, toast })
  useEffect(()=>{
    function remember(e:Event){
      const [from,to]=(e as CustomEvent<[string,string]>).detail
      if(!from || !to || /[=\r\n]/.test(from+to))return
      const rules=(settings.replacements||'').split('\n').filter(line=>line.trim() && line.split('=')[0].trim().toLowerCase()!==from.toLowerCase())
      patchSettings({replacements:[from+' = '+to,...rules].join('\n')})
      toast({kind:'ok',label:tr('Словарь'),text:from+' → '+to})
    }
    window.addEventListener('stub-remember',remember)
    return ()=>window.removeEventListener('stub-remember',remember)
  },[settings.replacements,patchSettings,toast])
  const dictRef = useRef(dict)
  dictRef.current = dict

  const displayState: AsrState = dict.phase === 'recording' ? 'listening' : dict.phase === 'finishing' ? 'finishing' : dict.phase === 'recovery' ? 'error' : dict.remote ? (dict.engineHint ? 'error' : 'ready') : asr.state

  useEffect(() => api.app.onHotkey(() => dictRef.current.toggle()), [])

  const undo = useCallback(() => {
    const top = stateRef.current.past[stateRef.current.past.length - 1]
    if (!top) return
    undoBoard()
    setSheetId((cur) => (cur && top.tickets.some((t) => t.id === cur) ? cur : null))
    const sent = top.label.startsWith(tr('отправка'))
    toast({ kind: 'info', label: tr('ОТМЕНЕНО'), text: sent ? tr('{0} — текст в харнессе остался, удали его там вручную', top.label) : top.label })
  }, [undoBoard, toast])
  const undoRef = useRef(undo)
  undoRef.current = undo

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const d = dictRef.current
      const el = e.target instanceof HTMLElement ? e.target : null
      const editable = !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))
      if (e.defaultPrevented || el?.closest('.project-search')) return
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.code === 'KeyK' || e.key.toLowerCase() === 'k')) {
        if (e.isComposing || draggingRef.current || hasOpenLayer() || document.querySelector('dialog[open]') ||
          el?.closest('.xterm')) return
        e.preventDefault()
        setSearchOpen(true)
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.code === 'KeyZ' || e.key.toLowerCase() === 'z')) {
        if (editable || draggingRef.current || d.phase === 'recording' || d.phase === 'finishing') return
        e.preventDefault()
        undoRef.current()
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'KeyN') {
        e.preventDefault()
        d.openManual()
      } else if (matchesAccelerator(e, stateRef.current.settings.voiceKey ?? DEFAULT_SETTINGS.voiceKey)) {
        // While recording, the focused transcript field must not swallow the stop shortcut.
        if (e.repeat || (editable && !el?.closest('.chat-composer') && d.phase !== 'recording') || draggingRef.current || (d.phase !== 'idle' && d.phase !== 'recording')) return
        e.preventDefault()
        d.toggle()
      } else if (e.key === 'Enter' && !e.shiftKey && d.phase === 'recording' && !e.isComposing) {
        e.preventDefault()
        void d.stop()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const copyPrompt = useCallback(
    (id: string) => {
      const t = stateRef.current.tickets.find((x) => x.id === id)
      if (!t) return
      api.clipboard.write(buildPrompt(t))
      toast({ kind: 'ok', label: tr('СКОПИРОВАНО'), text: tr('{0} — промпт в буфере', t.key) })
    },
    [toast]
  )

  const deleteTicket = useCallback(
    (id: string) => {
      const t = stateRef.current.tickets.find((x) => x.id === id)
      dispatch({ type: 'delete', id })
      setSheetId((cur) => (cur === id ? null : cur))
      if (t) toast({ kind: 'info', label: tr('УДАЛЕНО'), text: t.key })
    },
    [dispatch, toast]
  )

  const markDone = useCallback((id: string) => dispatch({ type: 'update', id, patch: { status: 'done' } }), [dispatch])

  // ---- what the sessions working on sent tickets are doing
  const [agentStatus, setAgentStatus] = useState<Record<string, AgentStatus>>({})
  const watchList = useMemo(() => {
    const list: AgentWatch[] = []
    for (const t of tickets) {
      const last = t.sentTo[t.sentTo.length - 1]
      if (t.status === 'doing' && !t.agentOff && last?.prompt && !last.connection) {
        const cwd = last.terminal ? projects.find((p) => p.id === t.projectId)?.folder : undefined
        list.push({ ticketId: t.id, sentAt: last.at, key: last.prompt, ...(cwd ? { cwd } : {}) })
      }
    }
    return JSON.stringify(list)
  }, [tickets, projects])
  useEffect(() => {
    if (state.ready) api.agents.watch(JSON.parse(watchList) as AgentWatch[])
  }, [state.ready, watchList])
  useEffect(
    () =>
      api.agents.onStatus((ticketId, status) => {
        setAgentStatus((cur) => ({ ...cur, [ticketId]: status }))
        if (status.state !== 'finished') return
        const t = stateRef.current.tickets.find((x) => x.id === ticketId)
        if (t?.status !== 'doing') return
        // Only a ticket sent into STUB's own terminal moves by itself: a chat in a desktop app ends turns without the work being done.
        if (!t.sentTo[t.sentTo.length - 1]?.terminal) return
        dispatch({ type: 'update', id: ticketId, patch: { status: 'done' } })
        if (!(stateRef.current.activeProjectId === t.projectId && document.hasFocus())) dispatch({ type: 'project-done-add', id: t.projectId })
        toast({ kind: 'ok', label: tr('ГОТОВО'), text: tr('{0}: {1} закончил работу', t.key, t.sentTo[t.sentTo.length - 1]?.targetName ?? '') })
      }),
    [dispatch, toast]
  )

  // Looking at the project again clears the red dot on its tab.
  useEffect(() => {
    const seen = (): void => dispatch({ type: 'project-done-seen', id: stateRef.current.activeProjectId })
    window.addEventListener('focus', seen)
    return () => window.removeEventListener('focus', seen)
  }, [dispatch])

  // A ticket reaching Done chimes, however it got there.
  const doneBefore = useRef<Map<string, boolean> | null>(null)
  useEffect(() => {
    if (!state.ready) return
    const before = doneBefore.current
    if (before && settings.doneSound !== false && tickets.some((t) => t.status === 'done' && before.get(t.id) === false)) playDoneSound()
    doneBefore.current = new Map(tickets.map((t) => [t.id, t.status === 'done']))
  }, [state.ready, tickets, settings.doneSound])

  // ---- send flow
  const [sending, setSending] = useState<{ ticketId: string; targetId: string } | null>(null)
  const [pending, setPending] = useState<(PendingConfirm & { ticketId: string; submitted: boolean }) | null>(null)
  const [flash, setFlash] = useState<string | null>(null)

  const markSent = useCallback(
    (ticketId: string, target: HarnessTarget, submitted: boolean) => {
      const s = stateRef.current
      const ticket = s.tickets.find((t) => t.id === ticketId)
      if (!ticket) return
      // Remember which chat took it, when the project names one.
      const chat = s.projects.find((p) => p.id === ticket.projectId)?.chats?.[target.id]
      const chatName = chat ? chat.title ?? tr('{0} · новая сессия', chat.group) : undefined
      dispatch({ type: 'sent', id: ticketId, record: { targetId: target.id, targetName: target.name, at: Date.now(), verified: true, submitted, ...(chatName ? { windowTitle: chatName } : {}) } })
      setFlash(target.id)
      window.setTimeout(() => setFlash((cur) => (cur === target.id ? null : cur)), 1500)
      toast({ kind: 'ok', label: tr('ОТПРАВЛЕНО'), text: tr('Отправлено в {0}{1}', chatName ? `${target.name} · ${chatName}` : target.name, submitted ? tr(' и запущено') : '') })
    },
    [dispatch, toast]
  )

  const sendTicket = useCallback(
    async (ticketId: string, targetId: string) => {
      const s = stateRef.current
      const ticket = s.tickets.find((t) => t.id === ticketId)
      const target = s.settings.targets.find((t) => t.id === targetId)
      if (!ticket || !target) return
      setPending(null)
      setSending({ ticketId, targetId })
      let res: SendResult
      try {
        const chat = s.projects.find((p) => p.id === ticket.projectId)?.chats?.[targetId]
        res = await api.harness.send({ ticketId, target, chat, text: buildPrompt(ticket), images: (ticket.images ?? []).map((i) => i.id), returnFocus: s.settings.returnFocus })
      } catch (e) {
        res = { outcome: 'error', submitted: false, message: (e as Error).message }
      }
      setSending(null)
      if (!stateRef.current.tickets.some((t) => t.id === ticketId)) return
      const manual = tr('Текст в буфере — вставь вручную (Ctrl+V)')
      switch (res.outcome) {
        case 'chat-not-found':
          toast({ kind: 'warn', label: target.name.toUpperCase(), text: tr('Не смог открыть чат проекта. {0}', manual) })
          break
        case 'verified':
          markSent(ticketId, target, res.submitted)
          break
        case 'unverified':
          if (localStorage.getItem('stub-alert-approval')!=='off') toast({kind:'info',label:tr('Требуется подтверждение'),text:target.name})
          setPending({ ticketId, targetId, windowTitle: res.windowTitle, submitted: res.submitted })
          break
        case 'not-found':
          toast({ kind: 'warn', label: target.name.toUpperCase(), text: tr('Окно не найдено. {0}', manual) })
          break
        case 'focus-failed':
          toast({ kind: 'warn', label: target.name.toUpperCase(), text: tr('Не удалось вывести окно вперёд. {0}', manual) })
          break
        default:
          toast({ kind: 'err', label: tr('ОШИБКА ОТПРАВКИ'), text: res.message ? `${res.message}. ${manual}` : manual })
      }
    },
    [markSent, toast]
  )

  const sendToCursor = useCallback(
    async (ticketId: string) => {
      const s = stateRef.current
      const ticket = s.tickets.find((t) => t.id === ticketId)
      if (!ticket) return
      setPending(null)
      setSending({ ticketId, targetId: '' })
      let res: DropResult
      try {
        res = await api.harness.sendToCursor({ targets: s.settings.targets, text: buildPrompt(ticket), images: (ticket.images ?? []).map((i) => i.id), returnFocus: s.settings.returnFocus })
      } catch (e) {
        res = { outcome: 'error', submitted: false, message: (e as Error).message }
      }
      setSending(null)
      if (!stateRef.current.tickets.some((t) => t.id === ticketId)) return
      const manual = tr('Текст в буфере — вставь вручную (Ctrl+V)')
      if (res.outcome === 'no-window') {
        toast({ kind: 'info', label: tr('НЕ ОТПРАВЛЕНО'), text: tr('Отпусти тикет над окном нейронки') })
      } else if (res.outcome === 'verified' || res.outcome === 'unverified') {
        const target = s.settings.targets.find((t) => t.id === res.targetId)
        const name = target?.name ?? res.appName ?? tr('окно')
        const project = s.projects.find((p) => p.id === ticket.projectId)?.name
        dispatch({
          type: 'sent',
          id: ticketId,
          record: { targetId: target?.id ?? `app:${res.appName ?? ''}`, targetName: name, at: Date.now(), verified: res.outcome === 'verified', submitted: res.submitted, windowTitle: res.windowTitle }
        })
        if (target) {
          setFlash(target.id)
          window.setTimeout(() => setFlash((cur) => (cur === target.id ? null : cur)), 1500)
        }
        if (res.outcome === 'verified') toast({ kind: 'ok', label: tr('ОТПРАВЛЕНО'), text: `${ticket.key} · ${project} → ${name}` })
        else toast({ kind: 'warn', label: tr('ПРОВЕРЬ ВСТАВКУ'), text: tr('Не смог проверить вставку в {0}. Если текста нет: {1}', name, manual) })
      } else {
        toast({ kind: res.outcome === 'error' ? 'err' : 'warn', label: tr('НЕ ОТПРАВЛЕНО'), text: res.message ? `${res.message}. ${manual}` : manual })
      }
    },
    [dispatch, toast]
  )

  const [terminalOpen, setTerminalOpen] = useState(() => {
    try {
      return localStorage.getItem('stub-terminal-open') === '1'
    } catch {
      return false
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('stub-terminal-open', terminalOpen ? '1' : '0')
    } catch {
      /* the panel just won't be remembered */
    }
  }, [terminalOpen])
  // With a terminal open the board sends there, so the other apps' sockets step aside; a send still waiting for a yes keeps them.
  const [discoverAgents,setDiscoverAgents] = useState(false)
  const [chatOpen, setChatOpen] = useState(() => localStorage.getItem('stub-chat-open') === '1')
  useEffect(() => { localStorage.setItem('stub-chat-open', chatOpen ? '1' : '0') }, [chatOpen])
  useEffect(()=>{
    if(ready && activeProjectId)localStorage.setItem('stub-mode-'+activeProjectId,chatOpen?'chat':terminalOpen?'term':'board')
  },[activeProjectId,ready,terminalOpen,chatOpen])
  const activateProject=(id:string)=>{
    const mode=localStorage.getItem('stub-mode-'+id)
    if(mode){setChatOpen(mode==='chat');setTerminalOpen(mode==='term')}
    dispatch({type:'project-activate',id})
  }
  const railHidden = (terminalOpen || chatOpen) && !pending
  useEffect(() => {
    if (railHidden) document.documentElement.style.setProperty('--rail-w', '0px')
    else document.documentElement.style.removeProperty('--rail-w')
  }, [railHidden])

  const sendToTerminal = useCallback(
    async (ticketId: string) => {
      const s = stateRef.current
      const ticket = s.tickets.find((t) => t.id === ticketId)
      const term = ticket && activeTerminal(ticket.projectId)
      if (!ticket || !term) return
      if (term.remote && ticket.images?.length) {
        toast({ kind: 'warn', label: tr('ТЕРМИНАЛ'), text: tr('Вложение хранится на этом компьютере. Открой локальный терминал или загрузи файл на сервер.') })
        return
      }
      const result = await api.terminals.paste(term.id, buildPrompt(ticket), (ticket.images ?? []).map((i) => i.id), takesBlocks(term.id))
      if (result === 'gone') {
        toast({ kind: 'warn', label: tr('ТЕРМИНАЛ'), text: tr('Этот терминал уже закрыт') })
        return
      }
      const known = s.settings.targets.find((t) => t.id === term.kind)
      const name = term.connection ?? known?.name ?? (term.kind === 'shell' ? tr('Терминал') : CLI_PROGRAMS[term.kind][0])
      const folder = s.projects.find((p) => p.id === ticket.projectId)?.folder
      const submitted = result === 'submitted'
      dispatch({ type: 'sent', id: ticketId, record: { targetId: known?.id ?? 'app:terminal', targetName: name, at: Date.now(), verified: true, submitted, terminal: true, ...(term.connection ? { connection: term.connection } : {}), ...(folder ? { windowTitle: folder } : {}) } })
      // An AI CLI that never showed the text was busy with a menu or a question: it may have swallowed it, so no Enter was sent.
      if (submitted) toast({ kind: 'ok', label: tr('В ТЕРМИНАЛЕ'), text: tr('{0}: отправлено в {1}', ticket.key, name) })
      else if (term.kind === 'shell') toast({ kind: 'ok', label: tr('В ТЕРМИНАЛЕ'), text: tr('{0}: текст вставлен, Enter за тобой', ticket.key) })
      else toast({ kind: 'warn', label: tr('В ТЕРМИНАЛЕ'), text: tr('{0}: {1} занят меню или вопросом, Enter не нажал. Проверь терминал', ticket.key, name) })
    },
    [dispatch, toast]
  )

  const moveToProject = useCallback(
    (ticketId: string, projectId: string) => {
      const s = stateRef.current
      const ticket = s.tickets.find((t) => t.id === ticketId)
      const project = s.projects.find((p) => p.id === projectId)
      if (!ticket || !project) return
      dispatch({ type: 'update', id: ticketId, patch: { projectId } })
      toast({ kind: 'ok', label: tr('ПЕРЕНЕСЕНО'), text: `${ticket.key} → ${project.name}` })
    },
    [dispatch, toast]
  )

  const [stars,rerank]=useState(0)
  useEffect(()=>{
    const update=()=>rerank(n=>n+1)
    window.addEventListener('stub-priority',update)
    return ()=>window.removeEventListener('stub-priority',update)
  },[])
  const boardTickets = useMemo(() => tickets.filter(t=>t.projectId===activeProjectId)
    .sort((a,b)=>Number(priority(b.id))-Number(priority(a.id)) || a.order-b.order), [tickets, activeProjectId,stars])
  const projectCounts = useMemo(() => {
    const counts: Record<string, { open: number; total: number }> = {}
    for (const t of tickets) {
      const c = (counts[t.projectId] ??= { open: 0, total: 0 })
      c.total++
      if (t.status !== 'done') c.open++
    }
    return counts
  }, [tickets])

  const answerPending = useCallback(
    (yes: boolean) => {
      const p = pending
      setPending(null)
      if (!p) return
      const target = stateRef.current.settings.targets.find((t) => t.id === p.targetId)
      if (yes && target) markSent(p.ticketId, target, p.submitted)
      else toast({ kind: 'info', label: tr('БУФЕР'), text: tr('Текст в буфере — вставь вручную (Ctrl+V)') })
    },
    [pending, markSent, toast]
  )

  const sheetTicket = sheetId ? tickets.find((t) => t.id === sheetId) : undefined

  if (!ready) {
    return (
      <div className="splash">
        <div className="splash-mark">STUB</div>
        <div className="splash-sub">{tr('загружаю доску…')}</div>
      </div>
    )
  }

  return (
    <div className="app" key={settings.uiLanguage ?? 'ru'}>
      <Titlebar center={<AgentCenter projects={projects} jump={(project,hit)=>jumpChat(hit,project)}/>}
        asr={dict.remote ? {...asr, message:dict.engineHint} : asr} voiceLabel={dict.engineLabel}
        displayState={displayState}
        saveError={saveError}
        update={update}
        theme={theme}
        settingsOpen={settingsOpen}
        settingsRef={settingsBtn}
        canUndo={canUndo}
        undoLabel={undoLabel}
        onSearch={()=>{ setSettingsOpen(false); setSearchOpen(true) }}
        onUndo={undo}
        onToggleTheme={() => {localStorage.removeItem('stub-system-theme'); patchSettings({ theme: theme === 'paper' ? 'carbon' : 'paper' }); window.dispatchEvent(new Event('stub-appearance'))}}
        onToggleSettings={() => setSettingsOpen((o) => !o)}
      />
      <main className="stage">
        <AgentStatusContext.Provider value={agentStatus}>
        <Workspace
          chat={chatOpen ? <PanelBoundary key={activeProjectId} name={tr('Чат')} close={()=>setChatOpen(false)}>
            <Suspense fallback={null}><TicketChat inspect={setSheetId} discover={discoverAgents} onDiscovered={() => setDiscoverAgents(false)}
              target={searchTarget} onTargetHandled={()=>setSearchTarget(undefined)} dict={dict} projectId={activeProjectId}
              tickets={boardTickets} back={() => setChatOpen(false)} flush={flush} create={dict.openManual}
              showTerminal={() => { setChatOpen(false); setTerminalOpen(true) }}/></Suspense>
          </PanelBoundary> : undefined}
          tickets={boardTickets}
          now={now}
          freshId={freshId}
          sendingId={sending?.ticketId ?? null}
          onLayout={(layout, movedId) => dispatch({ type: 'layout', layout, movedId })}
          onSend={(ticketId, targetId) => void sendTicket(ticketId, targetId)}
          onSendOutside={(ticketId) => void sendToCursor(ticketId)}
          onMoveToProject={moveToProject}
          onSendToTerminal={(ticketId) => void sendToTerminal(ticketId)}
          terminals={
            <PanelBoundary name={tr('Терминал')} hidden={!terminalOpen || chatOpen} close={()=>setTerminalOpen(false)}>
            <TerminalPane
              open={terminalOpen && !chatOpen}
              project={projects.find((p) => p.id === activeProjectId) ?? projects[0]}
              theme={theme}
              dragging={dragging}
              onUpdate={(id, patch) => dispatch({ type: 'project-update', id, patch })}
            />
            </PanelBoundary>
          }
          onEdit={setSheetId}
          onCopy={copyPrompt}
          onDelete={deleteTicket}
          onDone={markDone}
          onDraggingChange={setDragging}
          tabs={
            <ProjectTabs
              projects={projects}
              activeId={activeProjectId}
              counts={projectCounts}
              onMove={(id,to) => dispatch({type:'project-move',id,to})}
              onActivate={activateProject}
              onAdd={(fields) => dispatch({ type: 'project-add', project: { id: crypto.randomUUID(), ...fields } })}
              onUpdate={(id, fields) => dispatch({ type: 'project-update', id, patch: fields })}
              onDelete={(id) => dispatch({ type: 'project-delete', id })}
              targets={visibleTargets}
              chatOpen={chatOpen}
              onToggleChat={() => { setChatOpen(o => !o); setTerminalOpen(false) }}
              terminalOpen={terminalOpen && !chatOpen}
              onToggleTerminal={() => { setTerminalOpen(o => chatOpen || !o); setChatOpen(false) }}
              onBindChat={(id, targetId, chat) => dispatch({ type: 'project-chat', id, targetId, chat })}
            />
          }
          rail={
            railHidden ? null : (
            <HarnessRail
              targets={visibleTargets}
              availableTargets={DEFAULT_TARGETS.filter(t => (installed.includes(t.id) || settings.hiddenTargets?.includes(t.id)) && !visibleTargets.some(v => v.id === t.id))}
              running={running}
              limits={limits}
              chats={projects.find((p) => p.id === activeProjectId)?.chats}
              onSignInClaude={() => void api.limits.signInClaude().then(refreshLimits)}
              dragging={dragging}
              sendingTargetId={sending?.targetId ?? null}
              flashTargetId={flash}
              pending={pending}
              onConfirm={answerPending}
              onFindCli={() => { setChatOpen(true); setTerminalOpen(false); setDiscoverAgents(true) }}
              onChangeTargets={(targets) => {
                const removed = visibleTargets.filter(t => t.builtin && !targets.some(k => k.id === t.id))
                const hiddenTargets = [...new Set([...(settings.hiddenTargets || []),...removed.map(t => t.id)])].filter(id => !targets.some(t => t.id === id))
                patchSettings({hiddenTargets, targets:[...targets,...settings.targets.filter(t => !visibleTargets.includes(t) && !targets.some(k => k.id === t.id))]})
              }}
            />
            )
          }
        />
        </AgentStatusContext.Provider>
        {dict.phase === 'recovery' && <div className="voice-recovery" role="alert">
          <strong>{dict.engineLabel}</strong>
          <span>{tr('В памяти осталась запись. Сообщение не отправлено.')}</span>
          <button className="btn is-primary" onClick={()=>void dict.stop()}>{tr('Повторить распознавание')}</button>
          <select className="input" value="" aria-label={tr('Распознать остаток записи через')} onChange={e=>{
            const target=e.target.value
            if(target && (target==='local' || window.confirm(tr('Передать нераспознанное аудио выбранному сервису?'))))dict.retryWith(target)
          }}>
            <option value="">{tr('Другой способ…')}</option>
            {asr.state==='ready' && <option value="local">STUB · {asr.modelName}</option>}
            {dict.voiceProfiles.filter(a=>a.provider==='codex').map(a=><option key={a.id} value={a.id}>{a.name} · ChatGPT</option>)}
            <option value="openai">OpenAI API</option>
          </select>
          <button className="btn is-ghost" onClick={dict.keepTranscript}>{tr('Оставить только текст')}</button>
        </div>}
        {dict.phase !== 'recovery' && !dict.chatVoice && (!chatOpen || dict.phase !== 'idle') && <VoiceCapsule d={dict} asr={asr} hotkey={settings.hotkey} voiceKey={settings.voiceKey ?? DEFAULT_SETTINGS.voiceKey} />}
      </main>
      <HarnessUpdates hidden={settings.hiddenTargets} projectId={activeProjectId} showTerminal={() => { setChatOpen(false); setTerminalOpen(true) }}/>
      {searchOpen && <ProjectSearch key={activeProjectId} project={activeProjectId} projects={projects} tickets={tickets}
        commands={[
          {title:tr('Новый чат'),run:()=>jumpChat({title:'',threadId:'',newTicket:''},activeProjectId)},
          {title:tr('Новый тикет'),run:()=>{setChatOpen(false);setTerminalOpen(false);dict.openManual()}},
          {title:tr('Доска'),run:()=>{setChatOpen(false);setTerminalOpen(false)}},
          {title:tr('Чат'),run:()=>{setTerminalOpen(false);setChatOpen(true)}},
          {title:tr('Терминал'),run:()=>{setTerminalOpen(true);setChatOpen(false)}},
          {title:tr('Настройки'),run:()=>setSettingsOpen(true)},
          {title:tr('Добавить харнесс'),run:()=>{setDiscoverAgents(true);setChatOpen(true);setTerminalOpen(false)}}
        ]}
        close={()=>setSearchOpen(false)} openTicket={(id,project)=>{
          if(project!==activeProjectId)dispatch({type:'project-activate',id:project})
          setSheetId(id)
        }} openChat={jumpChat}/>}

      <AnimatePresence>
        {sheetTicket && (
          <TicketSheet
            key={sheetTicket.id}
            ticket={sheetTicket}
            openChat={id=>{setSearchTarget({threadId:id || '',title:'',newTicket:id?undefined:sheetTicket.id});setTerminalOpen(false);setChatOpen(true)}}
            onSave={(id, patch) => dispatch({ type: 'update', id, patch })}
            onDelete={deleteTicket}
            onCopy={copyPrompt}
            onClose={() => setSheetId(null)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {settingsOpen && (
          <Popover anchor={settingsBtn.current} placement="bottom-end" width={Math.min(690,window.innerWidth-32)} onClose={() => setSettingsOpen(false)}>
            <PanelBoundary name={tr('Настройки')} close={()=>setSettingsOpen(false)}>
            <Suspense fallback={null}><SettingsPopover settings={settings} asr={asr} dict={dict} onChange={patchSettings} onAsr={setAsr} update={update} onRestoreTicket={(ticket) => dispatch({ type: 'restore', ticket })} /></Suspense>
            </PanelBoundary>
          </Popover>
        )}
      </AnimatePresence>
    </div>
  )
}
