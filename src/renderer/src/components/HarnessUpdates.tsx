import { useEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import type { HarnessUpdate } from '@shared/chat'
import { openTerminal } from '../lib/terminals'
import { invalidateCatalogs } from '../lib/catalogs'
import { api } from '../api'
import { tr } from '../lib/i18n'

export function HarnessUpdates({projectId,showTerminal,hidden}: {projectId:string; hidden?:string[]; showTerminal:()=>void}): JSX.Element | null {
  const [updates,setUpdates] = useState<HarnessUpdate[]>([])
  const [open,setOpen] = useState(false)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const updating = useRef(new Map<string,HarnessUpdate>())
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    let revision = 0
    const check = () => { const rev = ++revision; void api.chat.harnessUpdates(hidden).then(list => { if (live && rev === revision) setUpdates(list) }).catch(() => {}) }
    const changed = () => { setUpdates([]); check() }
    window.addEventListener('stub-connections',changed)
    setUpdates([])
    const off = api.terminals.onExit(id => {
      const update = updating.current.get(id)
      if (!update) return
      updating.current.delete(id)
      invalidateCatalogs(update.provider)
      check()
    })
    const initial = setTimeout(check, 2500)
    const timer = setInterval(check,3600000)
    return () => { live = false; window.removeEventListener('stub-connections',changed); off(); clearTimeout(initial); clearInterval(timer) }
  },[hidden])
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown',close)
    document.addEventListener('keydown',escape)
    return () => { document.removeEventListener('pointerdown',close); document.removeEventListener('keydown',escape) }
  },[open])
  const isUpdating = (id: string) => [...updating.current.values()].some(u => u.accountId === id)
  async function update(u: HarnessUpdate): Promise<void> {
    if (busy || isUpdating(u.accountId)) return
    setBusy(true); setError('')
    try {
      const id = await openTerminal(u.provider,projectId,'',{id:u.accountId,name:u.name,host:u.host,ticket:'',model:'',update:true})
      updating.current.set(id,u); setOpen(false); showTerminal()
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  return updates.length ? <div className="harness-updates" ref={root}>
    <button className="update-btn" onClick={() => setOpen(!open)} aria-expanded={open}><Download size={13}/> {tr('Обновления CLI')} · {updates.length}</button>
    {open && <div className="harness-update-list">{updates.map(u => <div className="update-row" key={u.accountId}>
      <strong>{u.name}</strong><span>{u.current} → {u.latest}</span><button disabled={busy || isUpdating(u.accountId)} onClick={() => void update(u)}>{tr('Обновить')}</button><button onClick={() => api.app.openExternal(u.url)}>{tr('Как обновить')} ↗</button></div>)}{error && <small role="alert">{error}</small>}</div>}
  </div> : null
}
