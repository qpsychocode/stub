import { useLayoutEffect, useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, X } from 'lucide-react'
import { accountEndpoint, formatReasoningLevel, PROVIDERS, type ChatAccount, type ChatModel } from '@shared/chat'
import { cachedCatalog, catalogChanged, warmCatalog } from '../lib/catalogs'
import { tr } from '../lib/i18n'
import { brandId, modelBrandId, ModelLogo } from './HarnessLogo'
import { AccountLogo, ApiLogo, apiHost, apiName } from './ApiLogo'

type Preset={name:string;id:string;model:string;reasoning:string}
const presetKey='stub-model-presets'
function saved():Preset[]{
  try {
    const rows=JSON.parse(localStorage.getItem(presetKey)||'[]')
    return Array.isArray(rows)?rows.filter(p=>p && ['name','id','model','reasoning'].every(k=>typeof p[k]==='string')):[]
  } catch{return []}
}
export function ModelPicker({worker,accounts,current,model,reasoning,busy,onSelect,onClose,manage}: {
  worker?: boolean; accounts: ChatAccount[]; current?: ChatAccount; model: string; reasoning: string; busy: boolean
  onSelect: (id: string, model: string, reasoning: string) => void; onClose: () => void; manage: () => void
}): JSX.Element {
  const [presets,show]=useState(saved)
  const [naming,name]=useState(false)
  const store=(rows:Preset[])=>{show(rows);localStorage.setItem(presetKey,JSON.stringify(rows))}
  const root = useRef<HTMLDivElement>(null)
  const [id,setId] = useState(current?.id || '')
  const account = accounts.find(a => a.id === id) || accounts[0]
  const currentModel=model || current?.api?.model || ''
  const [selected,setSelected] = useState('')
  const list=useRef<HTMLDivElement>(null)
  const levels=useRef<HTMLFieldSetElement>(null)
  const focusLevel=useRef(false)
  const [manual,setManual]=useState(false)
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
  const group = (a: ChatAccount) => a.api ? 'api:'+a.api.preset : brandId(a.provider,a.name,a.executable.split(/[\\/]/).pop() || '')
  const groups = [...new Set(accounts.map(group))]
  const profiles = accounts.filter(a => account && group(a) === group(account))
  const entry = models?.find(m => m.id === selected)
  const level = (account && account.id === current?.id && model === selected && reasoning) || entry?.defaultLevel || ''
  const align=()=>{
    const box=list.current, menu=levels.current
    const row=box?.querySelector<HTMLElement>('[aria-expanded=true]')
    if(!box || !menu || !row)return
    const y=row.getBoundingClientRect().top-box.getBoundingClientRect().top-18
    menu.style.top=Math.max(0,Math.min(y,box.clientHeight-menu.offsetHeight))+'px'
  }
  useLayoutEffect(()=>{
    if(!entry?.levels.length || !list.current || !levels.current)return
    align()
    const observer=new ResizeObserver(align)
    observer.observe(list.current)
    observer.observe(levels.current)
    if(focusLevel.current) {
      focusLevel.current=false
      const group=levels.current
      ;(group.querySelector<HTMLButtonElement>('[aria-pressed=true]') || group.querySelector('button'))?.focus()
    }
    return ()=>observer.disconnect()
  },[entry,selected])
  function focusReasoning(next:string) {
    if(selected===next && levels.current) {
      const group=levels.current
      ;(group.querySelector<HTMLButtonElement>('[aria-pressed=true]') || group.querySelector('button'))?.focus()
    } else { focusLevel.current=true;setSelected(next) }
  }
  function switchAccount(next: string): void {
    setId(next); setSelected(''); setCustom('');setManual(false)
  }
  function choose(value: string, level = ''): void { if (account) onSelect(account.id,value,level) }
  return <div ref={root} role="dialog" tabIndex={-1} aria-labelledby="model-heading" className="model-picker" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
    <header><h2 id="model-heading">{tr(worker ? 'Выбрать субагента' : 'Харнесс и модель')}</h2><button aria-label={tr('Закрыть')} onClick={onClose}><X size={16}/></button></header>
    {worker && <p className="worker-hint">{account?.api ? tr('Субагент API получит текст и контекст задачи без доступа к файлам и инструментам.') : tr('Основной агент сам решает, когда делегировать задачу. Выбор сохраняется для этого чата. Субагент получит задачу, связанный тикет и доступ к проекту.')}</p>}
    {account ? <div className="model-columns"><nav aria-label={tr('Харнессы')}>
      {groups.map(key => { const first = accounts.find(a => group(a) === key)!
        const name = first.api ? apiName(first.api.preset) : first.provider === 'custom' && key !== 'custom' ? first.name : PROVIDERS[first.provider]
        return first && <button key={key} aria-label={name} title={name} aria-pressed={group(account) === key} onClick={() => switchAccount(first.id)}><AccountLogo account={first}/><span>{name}</span><ChevronRight size={13}/></button>
      })}
    </nav><section><h3>{tr('Модели')}</h3>
      {profiles.length > 1 && <label className="profile-choice">{tr('Аккаунт')}<select value={account.id} onChange={e => switchAccount(e.target.value)}>
        {profiles.map(a => <option value={a.id} key={a.id}>{a.name}{a.api ? ' · '+apiHost(a.api.baseUrl) : accountEndpoint(a) && ' · ' + accountEndpoint(a)}</option>)}</select></label>}
      {account.api && <small className="api-model-origin">{profiles.length===1 && account.name+' · '}{apiHost(account.api.baseUrl)}</small>}
      {presets.length>0 && <div className="preset-list">
        {presets.map(p=>{
          const profile=accounts.find(a=>a.id===p.id)
          const hint=[profile?.name || tr('Профиль недоступен'),p.model,p.reasoning].filter(Boolean).join(' · ')
          return <span key={p.name}><button type="button" disabled={!profile} title={hint} onClick={()=>onSelect(p.id,p.model,p.reasoning)}>{p.name}</button>
            <button type="button" title={tr('Убрать {0}',p.name)} onClick={()=>store(presets.filter(a=>a.name!==p.name))}>×</button></span>
        })}
      </div>}
      <div className="model-options" ref={list} data-levels={!!models?.some(m=>m.levels.length)}
        onKeyDown={e=>{
          if(!(e.target instanceof HTMLButtonElement))return
          const inLevels=levels.current?.contains(e.target)
          if(inLevels && (e.key==='ArrowLeft' || e.key==='Escape')) {
            e.preventDefault(); e.stopPropagation()
            list.current?.querySelector<HTMLButtonElement>('[aria-expanded=true]')?.focus()
          } else if(e.key==='ArrowUp' || e.key==='ArrowDown') {
            const next=e.key==='ArrowDown'?e.target.nextElementSibling:e.target.previousElementSibling
            if(next instanceof HTMLButtonElement) {e.preventDefault();next.focus()}
          }
        }}>
        <div className="model-list" onScroll={align}>
          {!account.api && <button aria-pressed={account.id===current?.id && !model} onPointerEnter={()=>setSelected('')} onFocus={()=>setSelected('')} onClick={() => choose('')}>{tr('По умолчанию')}</button>}
          {(models || []).map(m => {
            const active=account.id===current?.id && currentModel===m.id
            const expand=!!m.levels.length
            const preview=()=>setSelected(expand?m.id:'')
            return <button key={m.id} aria-pressed={active} aria-expanded={expand?selected===m.id:undefined}
              title={m.label} onPointerEnter={preview} onFocus={preview}
              onKeyDown={e=>{if(expand && e.key==='ArrowRight'){e.preventDefault();focusReasoning(m.id)}}}
              onClick={() => expand ? focusReasoning(m.id) : choose(m.id)}>
              {account.api && !modelBrandId(m.id,m.label) ? <ApiLogo preset={account.api.preset}/> : <ModelLogo id={m.id} label={m.label}/>}<span>{m.label}</span>{active && <Check size={14}/>}{expand && <ChevronRight size={14}/>}
            </button>
          })}
        </div>
        {!!entry?.levels.length && <fieldset ref={levels} className="reasoning-levels">
          <legend>{tr('Уровень рассуждения')}</legend>
          {entry.levels.map(l => <button key={l} aria-pressed={l===level} title={account.provider==='codex' && l==='persistent'?tr('Длительная работа. Для обычных задач выберите стандартный уровень модели.'):undefined} onClick={()=>choose(entry.id,l)}>{formatReasoningLevel(l)}</button>)}
        </fieldset>}
      </div>
      {!models && <small role="status">{tr('Загрузка моделей…')}</small>}
      {(loaded?.failed || (account.api && models?.length===0)) && <small role="status">{tr('Каталог недоступен. Можно указать ID модели.')}</small>}
      <button type="button" className="model-manual" aria-expanded={manual} onClick={()=>setManual(!manual)}>{tr('ID другой модели')}<ChevronRight size={12}/></button>
      {manual && <form className="model-custom"  onSubmit={e => { e.preventDefault(); if (custom.trim()) choose(custom.trim()) }}>
        <input autoFocus aria-label={tr('ID модели')} placeholder={tr('ID другой модели')} maxLength={180} value={custom} onChange={e => setCustom(e.target.value)}/>
        <button disabled={!/^[A-Za-z0-9][A-Za-z0-9._:/#+@-]*$/.test(custom.trim())} aria-label={tr('Выбрать')}><ChevronRight size={15}/></button></form>}
    </section></div> : <div className="picker-empty">{busy ? tr('Проверяем вход…') : tr('Нет подключений с подтверждённым входом')}</div>}
    {naming && current && <form className="model-custom" onSubmit={e=>{
      e.preventDefault()
      const value=String(new FormData(e.currentTarget).get('name')||'').trim()
      if(!value)return
      store([{name:value,id:current.id,model:currentModel,reasoning},...presets.filter(p=>p.name!==value)])
      name(false)
    }}>
      <input name="name" autoFocus maxLength={32} required placeholder={tr('Название набора')}/>
      <button>{tr('Сохранить')}</button>
    </form>}
    <footer><button onClick={manage}>{tr('Подключения')}</button>
      {current && (!current.api || currentModel) && <button title={[current.name,currentModel,reasoning].filter(Boolean).join(' · ')} onClick={()=>name(!naming)}>{tr(naming?'Отмена':'Сохранить текущий набор')}</button>}
      {worker && !!entry?.levels.length && <button className="worker-apply" onClick={()=>choose(entry.id,level)}><Check size={14}/>{tr('Выбрать')}{level && ' · ' + formatReasoningLevel(level)}</button>}
    </footer>
  </div>
}
