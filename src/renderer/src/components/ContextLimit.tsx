import { useRef, useState } from 'react'
import { tr } from '../lib/i18n'
import { checkContextLimit } from '@shared/chat'

export function ContextLimit({value,change}:{value:number;change:(n:number)=>Promise<void>}):JSX.Element {
  const panel = useRef<HTMLDetailsElement>(null)
  const [custom,setCustom] = useState(String(value))
  const [error,setError] = useState('')
  const [saving,setSaving] = useState(false)
  const format = (n:number) => n.toLocaleString()
  async function save(n:number):Promise<void> {
    try {
      checkContextLimit(n)
      setSaving(true)
      await change(n)
      if (panel.current) panel.current.open = false
    } catch (e) { setError((e as Error).message) }
    finally { setSaving(false) }
  }
  return <details className="context-limit" ref={panel} onToggle={e=>{if(e.currentTarget.open){setCustom(String(value));setError('')}}}
    onKeyDown={e=>{if(e.key==='Escape' && panel.current){panel.current.open=false; e.stopPropagation()}}}>
    <summary className="chat-quiet">{tr('Контекст')} · {format(value)}</summary>
    <div className="context-settings">
      <strong>{tr('Порог сжатия, токены')}</strong>
      <div className="context-presets">{[250000,500000,1000000].map(n=><button type="button" disabled={saving} aria-pressed={n===value} key={n} onClick={()=>void save(n)}>{format(n)}</button>)}</div>
      <form onSubmit={e=>{e.preventDefault();void save(Number(custom))}}>
        <input aria-label={tr('Свой порог')} type="number" min={4096} max={2000000} step="1" required value={custom} onChange={e=>setCustom(e.target.value)}/>
        <button disabled={saving}>{tr('Применить')}</button>
      </form>
      {error && <small role="alert">{error}</small>}
    </div>
  </details>
}
