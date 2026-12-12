import { HarnessLogo } from './HarnessLogo'
import { useEffect, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { PROVIDERS, type ChatAccount } from '@shared/chat'
import { api } from '../api'
import { tr } from '../lib/i18n'

export function DiscoverConnections({ initialHost, initialPort, done, back }: {
  initialHost: string; initialPort?: number; done: (id: string) => Promise<void>; back: () => void
}): JSX.Element {
  const [remote, setRemote] = useState(!!initialHost)
  const [host, setHost] = useState(initialHost)
  const [port, setPort] = useState(initialPort?.toString() || '')
  const [rows, setRows] = useState<ChatAccount[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [folder, setFolder] = useState('')
  const [status, setStatus] = useState<'idle' | 'scanning' | 'done'>('idle')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const generation = useRef(0)
  const clear = (): void => {
    generation.current++; setRows([]); setSelected([]); setFolder(''); setStatus('idle'); setError('')
  }
  async function scan(target: string, sshPort?: number): Promise<void> {
    clear()
    const token = generation.current
    setStatus('scanning')
    try {
      const results = await api.chat.discover(target, sshPort)
      if (token !== generation.current) return
      setRows(results); setFolder(results[0]?.remoteFolder || ''); setStatus('done')
    } catch (e) {
      if (token === generation.current) { setError((e as Error).message); setStatus('idle') }
    }
  }
  useEffect(() => {
    if (!remote) void scan('')
    return () => { generation.current++ }
  }, [remote])
  const add = async (idsToAdd = selected): Promise<void> => {
    setSaving(true); setError('')
    try {
      const chosen = rows.filter(r => idsToAdd.includes(r.id)).map(r => ({ ...r, remoteFolder: remote ? folder : '' }))
      const ids = await api.chat.importAccounts(chosen)
      await done(ids[0])
    } catch (e) { setError((e as Error).message); setSaving(false) }
  }
  return <div className="discover-connections">
    <div className="discover-tabs">{[false, true].map(server => <button key={String(server)} className="chat-quiet" disabled={saving} aria-pressed={remote === server}
      onClick={() => { if (server !== remote) { clear(); setRemote(server) } }}>{tr(server ? 'Сервер по SSH' : 'На компьютере')}</button>)}</div>
    <form className="discover-target" onSubmit={e => { e.preventDefault(); void scan(remote ? host.trim() : '', remote && port ? Number(port) : undefined) }}>
      {remote && <div className="connection-host">
        <label>{tr('Хост или SSH alias')}<input autoFocus required value={host} disabled={saving} placeholder="user@host" onChange={e => { clear(); setHost(e.target.value) }}/></label>
        <label>{tr('Порт SSH')}<input type="number" min={1} max={65535} value={port} disabled={saving} placeholder={tr('Из SSH config')} onChange={e => { clear(); setPort(e.target.value) }}/></label>
      </div>}
      <button className="chat-quiet" disabled={saving || status === 'scanning' || (remote && !host.trim())}><Search size={14}/>{tr(status === 'scanning' ? 'Ищу агентов…' : 'Найти CLI и профили')}</button>
    </form>
    {status === 'done' && !rows.length && <p role="status">{tr('Поддерживаемые CLI не найдены.')}</p>}
    {rows.length > 0 && <div className="discovered-list">{Object.entries(PROVIDERS).map(([id, name]) => {
      const group = rows.filter(r => r.provider === id)
      return group.length > 0 && <fieldset key={id}><legend><HarnessLogo targetId={id}/>{name}</legend>{group.map(r =>
        <div className="discovered-row" key={r.id}><label><input type="checkbox" checked={selected.includes(r.id)} disabled={saving} onChange={e => setSelected(e.target.checked ? [...selected, r.id] : selected.filter(v => v !== r.id))}/>
          <span>{r.name === name && !r.profile ? tr('Текущий профиль CLI') : r.name}<small>{r.profile || r.executable}</small></span></label><button className="chat-quiet" disabled={saving || (remote && !folder.startsWith('/'))} onClick={() => void add([r.id])}>{tr('Подключить')}</button></div>)}</fieldset>
    })}</div>}
    {remote && rows.length > 0 && <label>{tr('Рабочая папка агента')}<input value={folder} disabled={saving} onChange={e => setFolder(e.target.value)}/></label>}
    {error && <p role="alert">{error}</p>}
    <footer><button className="btn is-ghost" disabled={saving} onClick={back}>{tr('Назад')}</button>
      <button className="btn is-primary" disabled={saving || !selected.length || (remote && !folder.startsWith('/'))} onClick={() => void add()}>{tr('Подключить ({0})', selected.length)}</button></footer>
  </div>
}
