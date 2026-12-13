import { ProjectOptions } from './ChatReview'
import { HarnessLogo } from './HarnessLogo'
import { ApiConnection, apiConnectionError, freshApi } from './ApiConnection'
import { ApiLogo, apiHost } from './ApiLogo'
import { useRef, useState } from 'react'
import { FolderOpen, KeyRound, Plus, X } from 'lucide-react'
import { accountEndpoint, PROVIDERS, supportsDirectoryProfile, type ChatAccount, type ChatProvider } from '@shared/chat'
import { api } from '../api'
import { tr } from '../lib/i18n'
import { useEscLayer } from '../lib/layers'
import { DiscoverConnections } from './DiscoverConnections'
import '../styles/chat-providers.css'

type Location = 'local' | 'ssh' | 'docker'
type ProfileMode = 'default' | 'existing' | 'create'

function fresh(provider: ChatProvider, accounts: ChatAccount[]): ChatAccount {
  const name = PROVIDERS[provider]
  let candidate: string = name
  for (let i = 2; accounts.some(a => a.name === candidate); i++) candidate = name + ' ' + i
  return { id: crypto.randomUUID(), name: candidate, provider, host: '', remoteFolder: '', executable: '', profile: '' }
}

const locationOf = (a: ChatAccount): Location => a.container ? 'docker' : a.host ? 'ssh' : 'local'

export function ChatConnections({ project, scanFirst, accounts, initial, changed, close, login }: {
  project: string; scanFirst: boolean; accounts: ChatAccount[]; initial?: ChatAccount; changed: (selected?: string) => Promise<void>; close: () => void; login: (account: ChatAccount) => Promise<void>
}): JSX.Element {
  const [form, set] = useState<ChatAccount>(() => initial || fresh('codex', accounts))
  const secret = useRef<HTMLInputElement>(null)
  const [location, setLocation] = useState<Location>(() => locationOf(form))
  const [profileMode, setProfileMode] = useState<ProfileMode>(form.profile ? 'existing' : 'default')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [discovering, setDiscovering] = useState(scanFirst)
  useEscLayer(true, close)
  const local = location === 'local'
  const hasProfiles = supportsDirectoryProfile(form.provider)
  const prior = accounts.find(a => a.id === form.id)
  const editing = !!prior
  const endpoints = accounts.filter(a=>a.api)
  const patch = (p: Partial<ChatAccount>): void => set(f => ({ ...f, ...p }))
  const pick = (a: ChatAccount, additional = false): void => {
    set(a)
    const directory = supportsDirectoryProfile(a.provider)
    setLocation(additional && !directory ? 'ssh' : locationOf(a))
    setProfileMode(a.profile ? 'existing' : additional && directory ? 'create' : 'default')
    setError(''); setConfirm(false)
  }
  const add = (provider: ChatProvider): void => pick(fresh(provider, accounts), accounts.some(a => a.provider === provider))
  const move = (value: Location): void => {
    setLocation(value)
    setProfileMode(value === 'local' && hasProfiles && !editing ? 'create' : 'default')
    patch({ host: '', container: undefined, sshPort: undefined, remoteFolder: '', profile: '', executable: '' })
  }
  const browse = async (): Promise<void> => {
    try {
      const profile = await api.terminals.pickFolder()
      if (profile) patch({ profile })
    } catch (e) { setError((e as Error).message) }
  }
  const save = async (remove: boolean): Promise<void> => {
    setBusy(true); setError('')
    try {
      if (remove) await api.chat.removeAccount(form.id)
      else if (form.api) {
        const account={...form,name:form.name.trim(),api:{...form.api,baseUrl:form.api.baseUrl.trim(),model:form.api.model.trim()}}
        await api.chat.saveEndpoint(account,secret.current?.value.trim() || '')
        if (secret.current) secret.current.value=''
      }
      else await api.chat.saveAccount({ ...form, name: form.name.trim() }, profileMode === 'create')
      window.dispatchEvent(new Event('stub-connections'))
      await changed(remove ? undefined : form.id)
      close()
    } catch (e) { setError(form.api ? apiConnectionError(e) : (e as Error).message) } finally { setBusy(false) }
  }
  return <div className="chat-scrim"><section className="chat-dialog" role="dialog" aria-modal="true" aria-label={tr('Подключения агентов')}>
    <header><h2>{tr(discovering ? 'Найти CLI и профили' : 'Подключения агентов')}</h2><button aria-label={tr('Закрыть')} onClick={close}><X size={18}/></button></header>
    {discovering ? <DiscoverConnections initialHost={scanFirst ? '' : form.host} initialPort={form.sshPort} back={() => setDiscovering(false)} done={async id => { window.dispatchEvent(new Event('stub-connections')); await changed(id); close() }}/> :
    <div className="connection-layout">
      <aside><button disabled={busy} onClick={() => add('codex')}><Plus size={14}/> {tr('Новое подключение')}</button>
        <button className="add-api" disabled={busy} aria-pressed={!!form.api && !editing} onClick={()=>pick(freshApi(accounts))}><KeyRound size={14}/>{tr('Подключить API')}</button>
        <button className="find-connections" disabled={busy} onClick={() => setDiscovering(true)}>{tr('Найти CLI и профили')}</button>
        <ProjectOptions project={project} section="agents"/>
        {endpoints.length>0 && <section><h3>API</h3>{endpoints.map(a=>
          <button key={a.id} className="api-account" disabled={busy} aria-pressed={a.id===form.id} onClick={()=>pick(a)}>
            <ApiLogo preset={a.api!.preset}/><span>{a.name}<small>{apiHost(a.api!.baseUrl)}</small></span>
          </button>)}</section>}
        {Object.entries(PROVIDERS).map(([id, name]) => {
          const group = accounts.filter(a => !a.api && a.provider === id)
          return group.length > 0 && <section key={id}><h3><HarnessLogo targetId={id}/>{name}</h3>{group.map(a =>
            <button key={a.id} disabled={busy} aria-pressed={a.id === form.id} onClick={() => pick(a)}>{a.provider === 'custom' && <HarnessLogo targetId={a.provider} name={a.name} executable={a.executable}/>} {a.name}<small>{accountEndpoint(a) || tr('На компьютере')}</small></button>)}</section>
        })}</aside>
      <form onSubmit={e => { e.preventDefault(); if (!busy) void save(false) }}>
        {editing && <button type="button" className="chat-quiet add-account" disabled={busy} onClick={() => form.api ? pick(freshApi(accounts,form.api.preset)) : add(form.provider)}><Plus size={14}/>{tr('Ещё аккаунт {0}', form.api ? 'API' : PROVIDERS[form.provider])}</button>}
        {form.api ? <ApiConnection account={form} endpoint={form.api} prior={prior?.api} accounts={accounts} secret={secret}
          change={next=>{set(next);setConfirm(false);setError('')}}/> : <>
        <label>{tr('Провайдер')}<span className="provider-field">
          <HarnessLogo targetId={form.provider} name={form.name} executable={form.executable}/>
          <select value={form.provider} onKeyDown={e => {
            if (e.key === 'Escape' && e.currentTarget.matches(':open')) e.stopPropagation()
          }} onChange={e => {
            const provider = e.target.value as ChatProvider
            // Keep the old profile linked to its chats and in-flight work.
            add(provider)
          }}>{Object.entries(PROVIDERS).map(([v,n]) => <option key={v} value={v}>{n}</option>)}</select>
        </span></label>
        <label>{tr('Имя аккаунта')}<input autoFocus required maxLength={80} placeholder={tr('Например, Codex рабочий')} value={form.name} onChange={e => patch({ name: e.target.value })}/></label>
        <label>{tr('Место запуска')}<select value={location} onChange={e => move(e.target.value as Location)}>
          <option value="local">{tr('На компьютере')}</option><option value="ssh">{tr('Сервер по SSH')}</option><option value="docker">{tr('Контейнер Docker')}</option>
        </select></label>
        {location === 'ssh' && <div className="connection-host">
          <label>{tr('Хост или SSH alias')}<input required placeholder="user@host" value={form.host} onChange={e => patch({ host: e.target.value.trim() })}/></label>
          <label>{tr('Порт SSH')}<input type="number" min={1} max={65535} placeholder={tr('Из SSH config')} value={form.sshPort ?? ''} onChange={e => patch({ sshPort: e.target.value ? Number(e.target.value) : undefined })}/></label>
        </div>}
        {location === 'docker' && <label>{tr('Имя контейнера')}<input required placeholder="agent-work" value={form.container || ''} onChange={e => patch({ container: e.target.value.trim() })}/></label>}
        {!local && <label>{tr('Рабочая папка агента')}<input required placeholder="/srv/project" value={form.remoteFolder} onChange={e => patch({ remoteFolder: e.target.value })}/></label>}
        {hasProfiles && <label>{tr('Профиль CLI')}<select value={profileMode} onChange={e => { setProfileMode(e.target.value as ProfileMode); patch({ profile: '' }) }}>
          <option value="default">{tr('Текущий логин CLI')}</option>
          <option value="existing">{tr('Существующий каталог профиля')}</option>
          {local && <option value="create">{tr('Создать отдельный профиль')}</option>}
        </select></label>}
        {profileMode === 'existing' && <div className="connection-path"><label>{tr('Каталог профиля CLI')}<input required value={form.profile} onChange={e => patch({ profile: e.target.value })}/></label>
          {local && <button type="button" className="chat-quiet" onClick={() => void browse()} aria-label={tr('Выбрать папку')}><FolderOpen size={16}/></button>}</div>}
        <label>{tr('Исполняемый файл')}<input required={form.provider === 'custom'} placeholder={form.provider === 'custom' ? tr('Абсолютный путь к адаптеру') : tr('Автоопределение')} value={form.executable} onChange={e => patch({ executable: e.target.value })}/></label>
        {profileMode === 'create' && form.provider !== 'custom' && <p>{tr('После сохранения открой это подключение и нажми «Войти через CLI».')}</p>}
        {!hasProfiles && <p>{tr('Для отдельного логина используй другого пользователя по SSH или отдельный контейнер.')}</p>}
        {location === 'ssh' && <p>{tr('Нужны вход по SSH-ключу и подтверждённый ключ сервера. CLI запускается на сервере.')}</p>}
        {location === 'docker' && <p>{tr('Укажи запущенный Linux-контейнер с установленным CLI и доступом к папке проекта.')}</p>}
        {form.provider === 'custom' && <p>{tr('Адаптер читает запрос из stdin и пишет ответ в stdout. Модель передаётся в STUB_MODEL.')}</p>}
        {form.provider !== 'custom' && <label className="connection-notify"><input type="checkbox" checked={!form.muteUpdates} onChange={e => patch({muteUpdates:!e.target.checked})}/>{tr('Проверять обновления CLI')}</label>}
        </>}
        {error && <p role="alert">{error}</p>}
        <footer>{editing && form.provider !== 'custom' && <button type="button" className="btn is-ghost" disabled={busy} onClick={async () => {
          setBusy(true)
          try { await login(accounts.find(a => a.id === form.id)!); close() }
          catch (e) { setError((e as Error).message); setBusy(false) }
        }}>{tr('Войти через CLI')}</button>}
          {editing && <button type="button" className="btn is-ghost" disabled={busy} onClick={() => confirm ? void save(true) : setConfirm(true)}>{tr(confirm ? 'Подтвердить удаление' : 'Удалить')}</button>}
          <button type="submit" className="btn is-primary" disabled={busy}>{tr('Сохранить')}</button></footer>
      </form>
    </div>}
  </section></div>
}
