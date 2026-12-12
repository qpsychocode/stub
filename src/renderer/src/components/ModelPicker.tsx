import { useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, X } from 'lucide-react'
import { accountEndpoint, formatReasoningLevel, PROVIDERS, type ChatAccount, type ChatModel } from '@shared/chat'
import { cachedCatalog, catalogChanged, warmCatalog } from '../lib/catalogs'
import { tr } from '../lib/i18n'
import { brandId, HarnessLogo, ModelLogo } from './HarnessLogo'

export function ModelPicker({worker,accounts,current,model,reasoning,busy,onSelect,onClose,manage}: {
  worker?: boolean; accounts: ChatAccount[]; current?: ChatAccount; model: string; reasoning: string; busy: boolean
  onSelect: (id: string, model: string, reasoning: string) => void; onClose: () => void; manage: () => void
}): JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const [id,setId] = useState(current?.id || '')
  const account = accounts.find(a => a.id === id) || accounts[0]
  const [selected,setSelected] = useState(model)
  const [custom,setCustom] = useState('')
  const [catalog,setCatalog] = useState<{account:ChatAccount; models:ChatModel[]; failed?:boolean}>()
  useEffect(() => {
    if (!account) return
    let revision = 0
    const refresh = () => {
      const current = ++revision
      void warmCatalog(account, true).then(models => current === revision && setCatalog({account,models}),
        () => current === revision && setCatalog({account,models:cachedCatalog(account)?.models || [],failed:true}))
    }
    const changed = (event: Event) => {
      if ((event as CustomEvent).detail === account.provider) refresh()
    }
    refresh()
    window.addEventListener(catalogChanged, changed)
    return () => { revision++; window.removeEventListener(catalogChanged, changed) }
  },[account])
  useEffect(() => {
    root.current?.focus()
    const outside = (e: PointerEvent) => { if (!(e.target as Element).closest('.agent-choice,.worker-choice,.worker-edit,.model-picker')) onClose() }
    document.addEventListener('pointerdown',outside)
    return () => document.removeEventListener('pointerdown',outside)
  },[onClose])
  const loaded = catalog && catalog.account === account ? catalog : undefined
  const models = loaded?.models ?? (account && cachedCatalog(account)?.models)
  const group = (a: ChatAccount) => brandId(a.provider,a.name,a.executable.split(/[\\/]/).pop() || '')
  const groups = [...new Set(accounts.map(group))]
  const profiles = accounts.filter(a => account && group(a) === group(account))
  const entry = models?.find(m => m.id === selected)
  const level = (account && account.id === current?.id && model === selected && reasoning) || entry?.defaultLevel || ''
  useEffect(() => {
    if (worker && entry?.levels.length) root.current?.querySelector('.reasoning-levels')?.scrollIntoView({block:'nearest'})
  },[worker,selected,entry?.levels.length])
  function switchAccount(next: string): void {
    setId(next); setSelected(next === current?.id ? model : ''); setCustom('')
  }
  function choose(value: string, level = ''): void { if (account) onSelect(account.id,value,level) }
  return <div ref={root} role="dialog" tabIndex={-1} aria-labelledby="model-heading" className="model-picker" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
    <header><h2 id="model-heading">{tr(worker ? 'Выбрать субагента' : 'Харнесс и модель')}</h2><button aria-label={tr('Закрыть')} onClick={onClose}><X size={16}/></button></header>
    {worker && <p className="worker-hint">{tr('Основной агент сам решает, когда делегировать задачу. Выбор сохраняется для этого чата. Субагент получит задачу, связанный тикет и доступ к проекту.')}</p>}
    {account ? <div className="model-columns"><nav aria-label={tr('Харнессы')}>
      {groups.map(key => { const first = accounts.find(a => group(a) === key)!
        const name = first.provider === 'custom' && key !== 'custom' ? first.name : PROVIDERS[first.provider]
        return first && <button key={key} aria-label={name} title={name} aria-pressed={group(account) === key} onClick={() => switchAccount(first.id)}><HarnessLogo targetId={key}/><span>{name}</span><ChevronRight size={13}/></button>
      })}
    </nav><section><h3>{tr('Модели')}</h3>
      {profiles.length > 1 && <label className="profile-choice">{tr('Аккаунт')}<select value={account.id} onChange={e => switchAccount(e.target.value)}>
        {profiles.map(a => <option value={a.id} key={a.id}>{a.name}{accountEndpoint(a) && ' · ' + accountEndpoint(a)}</option>)}</select></label>}
      <div className="model-list"><button aria-pressed={!selected} onClick={() => choose('')}>{tr('По умолчанию')}</button>
        {(models || []).map(m => <button key={m.id} aria-pressed={selected === m.id} onClick={() => m.levels.length ? setSelected(m.id) : choose(m.id)}>
          <ModelLogo id={m.id} label={m.label}/><span>{m.label}</span>{selected === m.id && <Check size={14}/>}</button>)}</div>
      {!!entry?.levels.length && <fieldset className="reasoning-levels"><legend>{tr('Уровень рассуждения')}</legend>{entry.levels.map(l =>
        <button key={l} aria-pressed={l === level} onClick={() => choose(entry.id,l)}>{formatReasoningLevel(l)}</button>)}</fieldset>}
      {!models && <small role="status">{tr('Загрузка моделей…')}</small>}
      {loaded?.failed && <small role="status">{tr('Каталог недоступен. Можно указать ID модели.')}</small>}
      <form className="model-custom" onSubmit={e => { e.preventDefault(); if (custom.trim()) choose(custom.trim()) }}>
        <input aria-label={tr('ID модели')} placeholder={tr('ID другой модели')} maxLength={180} value={custom} onChange={e => setCustom(e.target.value)}/>
        <button disabled={!/^[A-Za-z0-9][A-Za-z0-9._:/#+@-]*$/.test(custom.trim())} aria-label={tr('Выбрать')}><ChevronRight size={15}/></button></form>
    </section></div> : <div className="picker-empty">{busy ? tr('Проверяем вход…') : tr('Нет подключений с подтверждённым входом')}</div>}
    <footer><button onClick={manage}>{tr('Подключения')}</button>
      {worker && !!entry?.levels.length && <button className="worker-apply" onClick={()=>choose(entry.id,level)}><Check size={14}/>{tr('Выбрать')}{level && ' · ' + formatReasoningLevel(level)}</button>}
    </footer>
  </div>
}
