import { ModelPicker } from './ModelPicker'
import { HarnessLogo } from './HarnessLogo'
import { useEffect, useRef, useState } from 'react'
import { ArrowUp, ChevronDown, MessageSquare, MessagesSquare, Plus, SlidersHorizontal, Square, SquareTerminal } from 'lucide-react'
import { accountEndpoint, PROVIDERS, type ChatAccount, type ChatTurn, type ChatThread } from '@shared/chat'
import type { Ticket } from '@shared/contract'
import { api } from '../api'
import { openTerminal } from '../lib/terminals'
import { tr } from '../lib/i18n'
import { ChatConnections } from './ChatConnections'
import '../styles/chat.css'

const draftKey = (id: string): string => 'stub-chat-draft-' + id

function Conversation({ thread, ticket, accounts, busy, manage, preferred, showTerminal, flush }: {
  thread: ChatThread; ticket?: Ticket; busy: boolean; accounts: ChatAccount[]; manage: (id: string) => void; preferred: { id: string }; showTerminal: () => void; flush: () => Promise<void>
}): JSX.Element {
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [accountId, select] = useState('')
  const [model, setModel] = useState('')
  const [picker, setPicker] = useState(false)
  const [opening, setOpening] = useState(false)
  const [draft, setDraft] = useState(() => sessionStorage.getItem(draftKey(thread.id)) || '')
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
    void api.chat.history(thread.id).then(rows => {
      if (!valid) return
      const merged = new Map(rows.map(t => [t.id, t]))
      newer.forEach(t => merged.set(t.id, t))
      const all = [...merged.values()]
      setTurns(all); select(all.at(-1)?.accountId || ''); setModel(all.at(-1)?.model || ''); setReady(true)
    }).catch(e => valid && setError(e.message))
    return () => { valid = false; alive.current = false; off() }
  }, [thread.id])
  useEffect(() => { if (preferred.id) { select(preferred.id); setModel('') } }, [preferred])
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
      await openTerminal(account.provider, thread.projectId, '', { ...account, host: accountEndpoint(account), ticket: thread.id, model })
      if (alive.current) showTerminal()
    } catch (e) { if (alive.current) setError((e as Error).message) }
    finally { if (alive.current) setOpening(false) }
  }
  const changeDraft = (value: string): void => { setDraft(value); sessionStorage.setItem(draftKey(thread.id), value) }
  const send = async (): Promise<void> => {
    if (!draft.trim() || !account || active || sending || !ready) return
    setSending(true); setError(''); follow.current = true
    try {
      await flush()
      await api.chat.start({ id: crypto.randomUUID(), ticketId: thread.ticketId, threadId: thread.id, accountId: account.id, model: model.trim(), message: draft })
      sessionStorage.removeItem(draftKey(thread.id))
      if (alive.current) setDraft('')
    } catch (e) { if (alive.current) setError((e as Error).message) } finally { if (alive.current) setSending(false) }
  }
  return <section className="conversation">
    <header className="conversation-head"><div>{ticket && <span className="ticket-code">{ticket.key} · {ticket.title}</span>}<h2>{thread.title || tr('Новый чат')}</h2></div>
      <div className="chat-actions">{account && account.provider !== 'custom' && <button className="chat-quiet" disabled={opening} onClick={() => void launch()}><SquareTerminal size={15}/>{tr('Открыть CLI')}</button>}
      <button className="chat-quiet" onClick={() => manage(chosen)}><SlidersHorizontal size={15}/>{tr('Подключения')}</button></div></header>
    <div className="chat-log" ref={log} role="log" aria-label={tr('История чата')} onScroll={() => { const el = log.current!; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 70 }}>
      {!turns.length && ready && <div className="chat-intro"><MessageSquare size={25}/><h3>{ticket ? tr('Обсудить тикет') : tr('С чего начнём?')}</h3>{ticket && <p>{ticket.body}</p>}</div>}
      {turns.map(t => <article key={t.id} className="chat-turn"><div className="chat-user">{t.message}</div>
        <div className="chat-byline"><HarnessLogo targetId={t.provider}/>{t.accountName}{t.model && ' / ' + t.model}{t.host && ' @ ' + t.host}<time>{new Date(t.created).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></div>
        {t.reply && <div className="chat-reply">{t.reply}</div>}
        {t.status === 'running' && <small className="chat-working">{tr('Агент работает…')}</small>}
        {['error','interrupted'].includes(t.status) && <div className="chat-error"><strong>{tr(t.status === 'interrupted' ? 'Ответ прерван' : 'Ошибка агента')}</strong> {t.error}</div>}
      </article>)}
    </div>
    <form className="chat-composer" onSubmit={e => { e.preventDefault(); void send() }}>
      {error && <p className="chat-error" role="alert">{error}</p>}
      {!!ticket?.images?.length && <small>{tr('В чат передаётся текст тикета. Для вложений используй терминал.')}</small>}
      <textarea aria-label={tr('Сообщение агенту')} placeholder={tr('Сообщение агенту…')} value={draft} disabled={sending} onChange={e => changeDraft(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }}/>
      <div className="chat-tools"><button type="button" className="agent-choice" data-account={chosen} aria-haspopup="dialog" onClick={() => setPicker(true)}>
        {account && <HarnessLogo targetId={account.provider}/>}<strong>{account ? PROVIDERS[account.provider] : tr('Выбрать харнесс')}</strong>
        {account && <span>{model || tr('По умолчанию')}</span>}<ChevronDown size={14}/>
      </button>
        {active ? <button type="button" className="chat-submit" onClick={() => void api.chat.stop(thread.id, active.id).catch(e => setError(e.message))}><Square size={13}/>{tr('Остановить')}</button> :
          <button className="chat-submit" aria-label={tr('Отправить')} title={tr('Отправить')} disabled={!ready || !draft.trim() || !account || sending}><ArrowUp size={17}/></button>}
      </div>
    </form>
    {picker && <ModelPicker accounts={accounts} current={account} model={model} busy={busy} onClose={() => setPicker(false)}
      onSelect={(id, value) => { select(id); setModel(value); setPicker(false) }}
      manage={() => { setPicker(false); manage(chosen) }}/>}
  </section>
}

export function TicketChat({ projectId, tickets, create, showTerminal, flush }: {
  projectId: string; tickets: Ticket[]; create: () => void; showTerminal: () => void; flush: () => Promise<void>
}): JSX.Element {
  const [threads, setThreads] = useState<ChatThread[]>([])
  const lastKey = 'stub-active-chat-' + projectId
  const [id, setId] = useState(() => sessionStorage.getItem(lastKey) || '')
  const [accounts, setAccounts] = useState<ChatAccount[]>([])
  const [verified, setVerified] = useState<string[]>([])
  const [busy, setBusy] = useState(true)
  const [revision, refresh] = useState(0)
  const [error, setError] = useState('')
  const [manage, setManage] = useState(false)
  const [preferred, setPreferred] = useState({ id: '' })
  const [editing, setEditing] = useState('')
  const creating = useRef(false)
  const selectThread = (next: string): void => {
    sessionStorage.setItem(lastKey,next); setId(next); setPreferred({ id: '' })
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
    return () => { alive = false; off() }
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
        const pending = rows.values()
        const probe = async (): Promise<void> => {
          for (const a of pending) {
            if (!valid()) return
            const ok = await api.chat.signedIn(a.id).catch(() => false)
            if (valid()) setVerified(prev => ok ? [...new Set([...prev,a.id])] : prev.filter(id => id !== a.id))
          }
        }
        await Promise.all(Array.from({ length: Math.min(4,rows.length) }, probe))
      } catch (e) { if (valid()) setError((e as Error).message) }
      finally { if (valid()) setBusy(false) }
    }
    void load()
    window.addEventListener('focus', load)
    return () => { alive = false; window.removeEventListener('focus',load) }
  }, [revision])
  const newChat = async (ticketId = ''): Promise<void> => {
    if (creating.current) return
    creating.current = true
    try {
      await flush()
      const next = await api.chat.createThread(projectId, ticketId)
      setThreads(rows => [next,...rows.filter(row => row.id !== next.id)])
      selectThread(next.id)
    } catch (e) { setError((e as Error).message) }
    finally { creating.current = false }
  }
  const thread = threads.find(t => t.id === id) || threads[0]
  const connections = (id = ''): void => { setEditing(id); setManage(true) }
  return <div className="ticket-chat"><aside className="chat-tickets">
    <button className="new-chat" onClick={() => void newChat()}><Plus size={16}/>{tr('Новый чат')}</button>
    <section><header><h2>{tr('История чатов')}</h2></header>
      {threads.map(t => <button className="history-item" key={t.id} aria-pressed={thread?.id === t.id} onClick={() => selectThread(t.id)}>
        <MessageSquare size={14}/><span>{t.title || tr('Новый чат')}</span></button>)}
      {!threads.length && <small className="rail-empty">{tr('Чатов пока нет')}</small>}
    </section>
    <section><header><h2>{tr('Тикеты')}</h2><button aria-label={tr('Новый тикет')} onClick={create}><Plus size={14}/></button></header>
      {tickets.map(t => <button className="chat-ticket" key={t.id} title={tr('Начать чат по тикету {0}', t.key)} onClick={() => void newChat(t.id)}>
        <small>{t.key}<i data-status={t.status}/></small><span>{t.title}</span></button>)}
    </section>
  </aside>
    {thread ? <Conversation key={thread.id} thread={thread} ticket={tickets.find(t => t.id === thread.ticketId)}
      accounts={accounts.filter(a => verified.includes(a.id))} busy={busy} flush={flush} showTerminal={showTerminal}
      manage={connections} preferred={preferred}/> :
      <div className="chat-welcome"><MessagesSquare size={32} strokeWidth={1.4}/><h2>{tr('Чаты проекта')}</h2>
      <button className="new-chat" onClick={() => void newChat()}><Plus size={15}/>{tr('Новый чат')}</button>
      <button className="chat-quiet" onClick={() => connections()}>{tr('Подключения')}</button></div>}
    {error && <button className="chat-error chat-notice" onClick={() => setError('')} role="alert">{error}</button>}
    {manage && <ChatConnections login={async account => {
      if (account.provider === 'custom') return
      await flush()
      const current = thread || await api.chat.createThread(projectId)
      await openTerminal(account.provider, projectId, '', { ...account, host: accountEndpoint(account), ticket: current.id, model: '' })
      showTerminal()
    }} accounts={accounts} initial={accounts.find(a => a.id === editing) || accounts[0]} close={() => setManage(false)} changed={async next => {
      setAccounts(await api.chat.accounts()); refresh(r => r+1); setPreferred({ id: next || '' })
    }}/>}
  </div>
}
