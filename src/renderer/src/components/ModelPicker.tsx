import { useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, X } from 'lucide-react'
import { accountEndpoint, PROVIDERS, type ChatAccount } from '@shared/chat'
import { api } from '../api'
import { tr } from '../lib/i18n'
import { HarnessLogo } from './HarnessLogo'

export function ModelPicker({ accounts, current, model, busy, onSelect, onClose, manage }: {
  accounts: ChatAccount[]; current?: ChatAccount; model: string; busy: boolean
  onSelect: (id: string, model: string) => void; onClose: () => void; manage: () => void
}): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [id, setId] = useState(current?.id || '')
  const account = accounts.find(a => a.id === id) || accounts[0]
  const [catalog, setCatalog] = useState<{ id: string; models: string[]; failed: boolean }>()
  const [custom, setCustom] = useState('')
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    let live = true
    setCustom('')
    if (account) api.chat.models(account.id).then(models => {
      if (live) setCatalog({ id: account.id, models, failed: false })
    }, () => { if (live) setCatalog({ id: account.id, models: [], failed: true }) })
    return () => { live = false }
  }, [account])
  const loaded = catalog?.id === account?.id ? catalog : undefined
  const profiles = accounts.filter(a => a.provider === account?.provider)
  const choose = (value: string): void => { if (account) onSelect(account.id, value) }
  return <dialog ref={dialog} className="model-picker" aria-labelledby="model-heading" onCancel={onClose} onClick={e => { if (e.target === e.currentTarget) onClose() }}>
    <div><header><h2 id="model-heading">{tr('Харнесс и модель')}</h2><button aria-label={tr('Закрыть')} onClick={onClose}><X size={17}/></button></header>
    {account ? <div className="model-columns">
      <nav aria-label={tr('Харнессы')}>{Object.entries(PROVIDERS).map(([key,name]) => {
        const first = accounts.find(a => a.provider === key)
        return first && <button key={key} aria-pressed={account.provider === key} onClick={() => setId(first.id)}>
          <HarnessLogo targetId={key}/><span>{name}</span><ChevronRight size={13}/>
        </button>
      })}</nav>
      <section><h3>{tr('Модели')}</h3>
        {profiles.length > 1 && <label className="profile-choice">{tr('Аккаунт')}<select value={account.id} onChange={e => setId(e.target.value)}>
          {profiles.map(a => <option value={a.id} key={a.id}>{a.name}{accountEndpoint(a) && ' · ' + accountEndpoint(a)}</option>)}
        </select></label>}
        <div className="model-list">{[...new Set(['', ...(loaded?.models || []), ...(account.id === current?.id && model ? [model] : [])])].map(value =>
          <button key={value} aria-pressed={account.id === current?.id && model === value} onClick={() => choose(value)}>
            <span>{value || tr('По умолчанию')}</span>{account.id === current?.id && model === value && <Check size={15}/>}
          </button>)}</div>
        {!loaded && <small role="status">{tr('Загрузка моделей…')}</small>}
        {loaded?.failed && <small role="status">{tr('Каталог недоступен. Можно указать ID модели.')}</small>}
        <form className="model-custom" onSubmit={e => { e.preventDefault(); if (custom.trim()) choose(custom.trim()) }}>
          <input aria-label={tr('ID модели')} placeholder={tr('ID другой модели')} maxLength={180} pattern={String.raw`[A-Za-z0-9][A-Za-z0-9._:\/#+@\-]*`} value={custom} onChange={e => setCustom(e.target.value)}/>
          <button disabled={!custom.trim()} aria-label={tr('Выбрать')}><ChevronRight size={16}/></button>
        </form>
      </section>
    </div> : <div className="picker-empty" role="status">{busy ? tr('Проверяем вход…') : tr('Нет подключений с подтверждённым входом')}</div>}
    <footer><button onClick={manage}>{tr('Подключения')}</button></footer></div>
  </dialog>
}
