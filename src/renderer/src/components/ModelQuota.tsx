import { useEffect, useRef, useState } from 'react'
import type { ChatAccount, ChatQuota } from '@shared/chat'
import { api } from '../api'
import { tr } from '../lib/i18n'

const left=(used:number)=>Math.max(0,Math.min(100,100-used))
const remaining=(used:number)=>tr('Осталось {0}%',left(used).toLocaleString())
const duration=(m:number)=>m%1440===0 ? tr('{0} дн.',String(m/1440)) :
  m%60===0 ? tr('{0} ч',String(m/60)) : tr('{0} мин',String(m))

export function QuotaRing({used}:{used?:number}) {
  return <svg width="18" height="18" viewBox="0 0 20 20" fill="none" strokeWidth="2.5" aria-hidden="true">
    <circle cx="10" cy="10" r="8" stroke="var(--line-strong)" strokeDasharray={used===undefined?'3 2':undefined}/>
    {used!==undefined && <circle cx="10" cy="10" r="8" stroke={used>=85?'var(--accent)':'currentColor'} pathLength="100" strokeDasharray={left(used)+' 100'} transform="rotate(-90 10 10)"/>}
  </svg>
}

function QuotaWindows({windows}:{windows:ChatQuota['windows']}) {
  return <>{windows.map((w,i)=><section key={i}>
    <b>{remaining(w.used)}{w.minutes ? ' · '+duration(w.minutes) : ''}</b>
    <span>{tr('Израсходовано {0}%',w.used.toLocaleString())}</span>
    {w.resetsAt && <small>{tr('Обновление квоты')} · {new Date(w.resetsAt).toLocaleString()}</small>}
  </section>)}</>
}

export function ModelQuota({account,model}:{account:ChatAccount;model:string}) {
  const panel=useRef<HTMLDetailsElement>(null)
  const [data,setData]=useState<{id:string;model:string;quota:ChatQuota|null}>()
  const remote=account.provider==='antigravity' && !!(account.host || account.container)
  const [requested,setRequested]=useState(false)
  useEffect(()=>{
    let live=true
    const refresh=async()=>{
      if (document.hidden) return
      const quota=await api.chat.quota(account.id,model,remote && requested).catch(()=>null)
      if (live) setData({id:account.id,model,quota})
    }
    void refresh()
    if (remote && requested) return ()=>{live=false}
    const timer=setInterval(refresh,60000)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{live=false;clearInterval(timer);document.removeEventListener('visibilitychange',refresh)}
  },[account.id,model,remote,requested])
  const quota=data?.id===account.id && data.model===model ? data.quota : undefined
  const label=quota===undefined ? tr('Получаем квоту…') : !quota ? remote && !requested ? tr('Квоты профиля') : tr('Квота недоступна') :
    quota.groups ? tr('Квоты профиля') : quota.group ? tr('Групповая квота') :
    quota.model ? tr('Квота модели') : tr('Общая квота профиля')
  const first=quota?.windows[0]
  const hint=[label,quota?.group,first && remaining(first.used),first?.minutes && duration(first.minutes)].filter(Boolean).join(' · ')
  return <details className="model-quota" ref={panel}
    onToggle={e=>{
      if (!remote) return
      if (e.currentTarget.open && !quota) setData(undefined)
      setRequested(e.currentTarget.open)
    }}
    onBlur={e=>{ if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open=false }}
    onKeyDown={e=>{ if(e.key==='Escape' && panel.current?.open){panel.current.open=false;e.stopPropagation()} }}>
    <summary className="chat-quiet" title={hint} aria-label={hint}>
      <QuotaRing used={first?.used}/>
    </summary>
    <div tabIndex={-1}>
      <strong>{label}</strong>
      <small>{[account.name,quota?.group || quota?.model].filter(Boolean).join(' · ')}</small>
      {quota && <QuotaWindows windows={quota.windows}/>}
      {quota?.groups?.map((g,i)=><div className="quota-pool" key={i}>
        <strong>{g.name}</strong>
        <QuotaWindows windows={g.windows}/>
      </div>)}
    </div>
  </details>
}
