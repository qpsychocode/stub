import { useEffect, useRef, useState } from 'react'
import type { ChatAccount, ChatQuota } from '@shared/chat'
import { api } from '../api'
import { tr } from '../lib/i18n'

export function ModelQuota({account,model}:{account:ChatAccount;model:string}) {
  const panel=useRef<HTMLDetailsElement>(null)
  const [data,setData]=useState<{model:string;quota:ChatQuota|null}>()
  useEffect(()=>{
    let live=true
    const refresh=async()=>{
      if (document.hidden) return
      const quota=await api.chat.quota(account.id,model).catch(()=>null)
      if (live) setData({model,quota})
    }
    void refresh()
    const timer=setInterval(refresh,60000)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{live=false;clearInterval(timer);document.removeEventListener('visibilitychange',refresh)}
  },[account.id,model])
  const quota=data?.model===model ? data.quota : null
  const label=quota ? (quota.model ? tr('Квота модели') : tr('Общая квота профиля')) : tr('Квота недоступна')
  const used=quota?.windows[0]?.used
  const remaining=(n:number)=>tr('Осталось {0}%',Math.max(0,100-n).toLocaleString())
  const hint=label+(used===undefined?'':' · '+remaining(used))
  return <details className="model-quota" ref={panel}
    onBlur={e=>{ if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open=false }}
    onKeyDown={e=>{ if(e.key==='Escape' && panel.current?.open){panel.current.open=false;e.stopPropagation()} }}>
    <summary className="chat-quiet" title={hint} aria-label={hint}>
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" strokeWidth="2.5" aria-hidden="true">
        <circle cx="10" cy="10" r="8" stroke="var(--line-strong)" strokeDasharray={used===undefined?'3 2':undefined}/>
        {used!==undefined && <circle cx="10" cy="10" r="8" stroke={used>=85?'var(--accent)':'currentColor'} pathLength="100" strokeDasharray={Math.min(100,used)+' 100'} transform="rotate(-90 10 10)"/>}
      </svg>
    </summary>
    <div tabIndex={-1}>
      <strong>{label}</strong>
      <small>{quota?.model || account.name}</small>
      {quota?.windows.map((w,i)=><section key={i}>
        <b>{remaining(w.used)}</b>
        <span>{tr('Израсходовано {0}%',w.used.toLocaleString())}{w.minutes ? ' · '+(w.minutes%60===0 ? tr('{0} ч',String(w.minutes/60)) : tr('{0} мин',String(w.minutes))) : ''}</span>
        {w.resetsAt && <small>{tr('Обновление квоты')} · {new Date(w.resetsAt).toLocaleString()}</small>}
      </section>)}
    </div>
  </details>
}
