import { HarnessLogo } from './HarnessLogo'
import { useEffect, useRef, useState } from 'react'
import { ArrowUp, MessageSquare, Plus, SlidersHorizontal, Square, SquareTerminal } from 'lucide-react'
import { accountEndpoint, PROVIDERS, type ChatAccount, type ChatTurn } from '@shared/chat'
import type { Ticket } from '@shared/contract'
import { api } from '../api'
import { openTerminal } from '../lib/terminals'
import { tr } from '../lib/i18n'
import { ChatConnections } from './ChatConnections'
import '../styles/chat.css'

const draftKey = (id: string): string => 'stub-chat-draft-' + id

function Conversation({ ticket, accounts, manage, preferred, showTerminal, flush }: {
  ticket: Ticket; accounts: ChatAccount[]; manage: (id: string) => void; preferred: { id: string }; showTerminal: () => void; flush: () => Promise<void>
}): JSX.Element {
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [accountId, select] = useState('')
  const [model, setModel] = useState('')
  const [catalog, setCatalog] = useState<string[]>([])
  const [manual, setManual] = useState(false)
  const [opening, setOpening] = useState(false)
  const [draft, setDraft] = useState(() => sessionStorage.getItem(draftKey(ticket.id)) || '')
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
      if (!valid || t.ticketId !== ticket.id) return
      newer.set(t.id, t)
      setTurns(prev => prev.some(v => v.id === t.id) ? prev.map(v => v.id === t.id ? t : v) : [...prev, t])
    })
    void api.chat.history(ticket.id).then(rows => {
      if (!valid) return
      const merged = new Map(rows.map(t => [t.id, t]))
      newer.forEach(t => merged.set(t.id, t))
      const all = [...merged.values()]
      setTurns(all); select(all.at(-1)?.accountId || ''); setModel(all.at(-1)?.model || ''); setReady(true)
    }).catch(e => valid && setError(e.message))
    return () => { valid = false; alive.current = false; off() }
  }, [ticket.id])
  useEffect(() => { if (preferred.id) { select(preferred.id); setModel(''); setManual(false) } }, [preferred])
  useEffect(() => { if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight }, [turns])
  const active = turns.find(t => t.status === 'running')
  const chosen = accountId || accounts[0]?.id || ''
  const account = accounts.find(a => a.id === chosen)
  useEffect(() => {
    let current = true
    setCatalog([])
    if (account) void api.chat.models(account.id).then(ids => { if (current) setCatalog(ids) }).catch(() => {})
    return () => { current = false }
  }, [account])
  const launch = async (): Promise<void> => {
    if (!account || account.provider === 'custom' || opening) return
    setOpening(true)
    try {
      await flush()
      await openTerminal(account.provider, ticket.projectId, '', { ...account, host: accountEndpoint(account), ticket: ticket.id, model })
      if (alive.current) showTerminal()
    } catch (e) { if (alive.current) setError((e as Error).message) }
    finally { if (alive.current) setOpening(false) }
  }
  const changeDraft = (value: string): void => { setDraft(value); sessionStorage.setItem(draftKey(ticket.id), value) }
  const send = async (): Promise<void> => {
    if (!draft.trim() || !account || active || sending || !ready) return
    setSending(true); setError(''); follow.current = true
    try {
      await flush()
      await api.chat.start({ id: crypto.randomUUID(), ticketId: ticket.id, accountId: account.id, model: model.trim(), message: draft })
      sessionStorage.removeItem(draftKey(ticket.id))
      if (alive.current) setDraft('')
    } catch (e) { if (alive.current) setError((e as Error).message) } finally { if (alive.current) setSending(false) }
  }
  const models = [...new Set([...catalog, ...turns.filter(t => t.accountId === chosen && t.model).map(t => t.model), ...(model ? [model] : [])])]
  return <section className="conversation">
    <header className="conversation-head"><div><span className="ticket-code">{ticket.key}</span><h2>{ticket.title}</h2></div>
      <div className="chat-actions">{account && account.provider !== 'custom' && <button className="chat-quiet" disabled={opening} onClick={() => void launch()}><SquareTerminal size={15}/>{tr('Открыть CLI')}</button>}
      <button className="chat-quiet" onClick={() => manage(chosen)}><SlidersHorizontal size={15}/>{tr('Подключения')}</button></div></header>
    <div className="chat-log" ref={log} role="log" aria-label={tr('История чата')} onScroll={() => { const el = log.current!; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 70 }}>
      {!turns.length && ready && <div className="chat-intro"><MessageSquare size={25}/><h3>{tr('Обсудить тикет')}</h3><p>{ticket.body || tr('Текст тикета будет передан агенту вместе с сообщением.')}</p></div>}
      {turns.map(t => <article key={t.id} className="chat-turn"><div className="chat-user">{t.message}</div>
        <div className="chat-byline"><HarnessLogo targetId={t.provider}/>{t.accountName}{t.model && ' / ' + t.model}{t.host && ' @ ' + t.host}<time>{new Date(t.created).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></div>
        {t.reply && <div className="chat-reply">{t.reply}</div>}
        {t.status === 'running' && <small className="chat-working">{tr('Агент работает…')}</small>}
        {['error','interrupted'].includes(t.status) && <div className="chat-error"><strong>{tr(t.status === 'interrupted' ? 'Ответ прерван' : 'Ошибка агента')}</strong> {t.error}</div>}
      </article>)}
    </div>
    <form className="chat-composer" onSubmit={e => { e.preventDefault(); void send() }}>
      {error && <p className="chat-error" role="alert">{error}</p>}
      {!!ticket.images?.length && <small>{tr('В чат передаётся текст тикета. Для вложений используй терминал.')}</small>}
      <textarea aria-label={tr('Сообщение агенту')} placeholder={tr('Сообщение агенту…')} value={draft} disabled={sending} onChange={e => changeDraft(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }}/>
      <div className="chat-tools"><label><span className="chat-account-label">{account && <HarnessLogo targetId={account.provider}/>} {tr('Аккаунт')}</span><select value={chosen} onChange={e => { select(e.target.value); setModel(''); setManual(false) }}>
        {!account && <option value={chosen}>{tr('Выбери подключение')}</option>}{Object.entries(PROVIDERS).map(([id, name]) => {
          const group = accounts.filter(a => a.provider === id)
          return group.length > 0 && <optgroup key={id} label={name}>{group.map(a =>
            <option key={a.id} value={a.id}>{a.name}{accountEndpoint(a) && ' @ ' + accountEndpoint(a)}</option>)}</optgroup>
        })}</select></label>
        <label>{tr('Модель')}<select value={manual ? '__manual' : model} onChange={e => {
          const value = e.target.value
          setManual(value === '__manual'); setModel(value === '__manual' ? '' : value)
        }}>
          <option value="">{tr('По умолчанию')}</option>
          {models.map(m => <option key={m} value={m}>{m}</option>)}
          <option value="__manual">{tr('Другая модель…')}</option>
        </select></label>
        {manual && <label>{tr('ID модели')}<input autoFocus value={model} onChange={e => setModel(e.target.value)}/></label>}
        {active ? <button type="button" className="chat-submit" onClick={() => void api.chat.stop(ticket.id, active.id).catch(e => setError(e.message))}><Square size={13}/>{tr('Остановить')}</button> :
          <button className="chat-submit" disabled={!ready || !draft.trim() || !account || sending}><ArrowUp size={16}/>{tr('Отправить')}</button>}
      </div>
    </form>
  </section>
}

export function TicketChat({ tickets, create, showTerminal, flush }: { tickets: Ticket[]; create: () => void; showTerminal: () => void; flush: () => Promise<void> }): JSX.Element {
  const [id, setId] = useState('')
  const ticket = tickets.find(t => t.id === id) || tickets[0]
  const [accounts, setAccounts] = useState<ChatAccount[]>([])
  const [error, setError] = useState('')
  const [manage, setManage] = useState(false)
  const [preferred, setPreferred] = useState({ id: '' })
  const [editing, setEditing] = useState('')
  useEffect(() => {
    let alive = true
    const refresh = (): void => { void api.chat.accounts().then(rows => alive && setAccounts(prev =>
      JSON.stringify(prev) === JSON.stringify(rows) ? prev : rows)).catch(e => alive && setError(e.message)) }
    refresh()
    window.addEventListener('focus', refresh)
    return () => { alive = false; window.removeEventListener('focus', refresh) }
  }, [])
  return <div className="ticket-chat"><aside className="chat-tickets"><header><h2>{tr('Тикеты')}</h2><button aria-label={tr('Новый тикет')} onClick={create}><Plus size={16}/></button></header>
    {tickets.map(t => <button className="chat-ticket" key={t.id} aria-pressed={ticket?.id === t.id} onClick={() => { setId(t.id); setPreferred({ id: '' }) }}><small>{t.key}<i data-status={t.status}/></small><span>{t.title}</span></button>)}</aside>
    {ticket ? <Conversation key={ticket.id} ticket={ticket} accounts={accounts} flush={flush} showTerminal={showTerminal} manage={id => { setEditing(id); setManage(true) }} preferred={preferred}/> :
      <div className="chat-intro"><h3>{tr('В проекте пока нет тикетов')}</h3><button className="btn is-primary" onClick={create}>{tr('Новый тикет')}</button>
      <button className="chat-quiet" onClick={() => setManage(true)}>{tr('Подключения')}</button></div>}
    {error && <p role="alert">{error}</p>}
    {manage && <ChatConnections accounts={accounts} initial={accounts.find(a => a.id === editing) || accounts[0]} close={() => setManage(false)} changed={async next => {
      setAccounts(await api.chat.accounts()); setPreferred({ id: next || '' })
    }}/>}
  </div>
}
