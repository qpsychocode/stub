import { useEffect, useState } from 'react'
import { FolderSync, KeyRound, LockKeyhole, RefreshCw, GitMerge, Globe, Monitor, Unlink2 } from 'lucide-react'
import type { SyncAction, SyncStatus } from '@shared/chat'
import { api } from '../api'
import { tr } from '../lib/i18n'

export function SyncPanel(): JSX.Element {
  const [state,setState] = useState<SyncStatus>()
  const [mode,setMode] = useState<'create'|'join'|'leave'>()
  const [key,setKey] = useState('')
  const [folder,setFolder] = useState(false)
  const [internet,setInternet] = useState(true)
  const [address,setAddress] = useState<string>()
  const [error,setError] = useState('')
  const [pending,setPending] = useState(false)
  const [copied,setCopied] = useState(false)
  useEffect(()=>{
    let alive = true
    const update = () => void api.chat.sync('status').then(s=>{ if (alive) setState(s) }).catch(e=>setError(e.message))
    update()
    const timer = setInterval(update,2000)
    return () => { alive=false; clearInterval(timer) }
  },[])
  async function act(action: SyncAction, enabled=internet) {
    setPending(true)
    setError('')
    try {
      const result = await api.chat.sync(action,action==='join' ? key.trim() : action==='address' ? address : undefined,folder,enabled)
      setState(result)
      setCopied(action==='copy')
      if (action==='leave') { setFolder(false); setAddress(undefined) }
      if (result.id || action==='leave') { setKey(''); setMode(undefined) }
    } catch (e) { setError((e as Error).message.replace(/^Error invoking remote method .*?: Error: /,'')) }
    finally { setPending(false) }
  }

  const devices=state?.deviceList ?? []
  const online=state?.id ? !!state.internet && state.internet!=='off' : internet
  const internetOption=<div className="sync-internet">
    <label className="sync-option"><input type="checkbox" checked={online} disabled={pending}
      onChange={e=>state?.id ? void act('internet',e.target.checked) : setInternet(e.target.checked)}/>
      {tr('Через интернет')}</label>
    <p>{tr('Включите на обоих компьютерах для связи из разных сетей. Узлам поиска видны IP и метка поиска. Данные передаются напрямую.')}</p>
  </div>
  return <section className="sync-panel">
    <div className="sync-heading"><span><GitMerge size={21}/></span>
      <div><h3>{tr('Проекты, тикеты и чаты')}</h3>
      <small>{state?.id ? 'STUB · '+state.id.slice(0,12) : tr('Один аккаунт для ваших устройств')}</small></div>
    </div>
    {state && (state.id || state.locked ? <>
      {state.id && <>
        <div className="sync-info">
          <div><Monitor size={16}/><strong>{tr('Устройств в сети — {0}',devices.length)}</strong></div>
          <ul className="sync-devices">
            {devices.map(device=>{
              const duplicate=device.name && devices.some(d=>d.id!==device.id && d.name===device.name)
              const name=device.name || tr('Устройство {0}',device.id.slice(0,6))
              return <li key={device.id}>
                <span title={name} dir="auto">{name}</span>
                {duplicate && <small>#{device.id.slice(0,6)}</small>}
                <small>{device.system && device.system+' · '}{tr(device.via==='self' ? 'Этот компьютер' :
                  device.via==='lan' ? 'Локальная сеть' : 'Интернет')}</small>
              </li>
            })}
          </ul>
          {devices.length===1 && <p className="sync-search">{state.incomingOnly ?
            tr('Есть входящий запрос, но получить данные не удалось. Проверьте, что STUB обновлён на обоих устройствах.') :
            tr('Ищем другие устройства в сети')}
            {devices[0].system==='macOS' && <small>{tr('Если поиск затянулся, проверьте доступ STUB в «Системные настройки → Конфиденциальность и безопасность → Локальная сеть».')}</small>}
          </p>}
          {online && <div><Globe size={16}/>{state.internet==='unavailable' ? tr('Интернет-поиск недоступен. Повторим автоматически.') :
            state.internet==='connecting' ? tr('Подключаемся к сети поиска…') :
            state.remote ? tr('Через интернет подключено устройств — {0}',state.remote) :
            state.internet==='connected' ? tr('Прямое соединение установлено') : tr('Поиск через интернет активен')}</div>}
          {state.folder && <div><FolderSync size={16}/><span title={state.folder}>{state.folder}</span></div>}
          <div aria-live="polite"><RefreshCw size={16}/>{state.busy ? tr('Объединяем изменения…') : state.last ? tr('Последняя проверка · {0}',new Date(state.last).toLocaleTimeString()) : tr('Ожидание синхронизации')}</div>
        </div>
        {state.lanFailed && <p className="pop-text">{tr('Не удалось открыть порт 49371. Входящие подключения по локальной сети недоступны.')}</p>}
        {!!state.missing && <p className="pop-text">{tr('Ожидают загрузки вложений — {0}. Повторим автоматически.',state.missing)}</p>}
      </>}
      {mode==='leave' ? <>
        <strong>{tr('Отключить синхронизацию на этом компьютере?')}</strong>
        <p className="pop-text">{tr('Проекты, тикеты и чаты останутся на компьютере. Для повторного входа сохраните ключ.')}</p>
        <div className="sync-actions"><button className="btn is-ghost" onClick={()=>setMode(undefined)}>{tr('Отмена')}</button>
          <button className="btn is-primary" disabled={pending} onClick={()=>void act('leave')}>{tr('Отвязать компьютер')}</button></div>
      </> : <>
        <button className="sync-leave" disabled={pending} onClick={()=>setMode('leave')}><Unlink2 size={14}/>{tr('Отключить синхронизацию')}</button>
        {state.id && <>
          {internetOption}
          <p className="pop-text">{tr('На другом компьютере откройте «Аккаунт» → «Войти по ключу». Сохраните ключ в менеджере паролей. Любой, у кого есть ключ, получит доступ к проектам, тикетам и чатам.')}</p>
          <div className="sync-actions">
            <button className="btn is-primary" disabled={pending} onClick={()=>void act('copy')}><KeyRound size={15}/>{tr(copied ? 'Ключ скопирован на 60 секунд' : 'Копировать ключ')}</button>
            <button className="btn is-ghost" disabled={pending || state.busy} onClick={()=>void act('refresh')}>{tr('Синхронизировать')}</button>
          </div>
          <details className="sync-manual">
            <summary>{tr('Подключить по IP')}</summary>
            <p className="pop-text">{tr('Этот компьютер · {0}',state.addresses?.join(', ') || '—')}</p>
            <div className="sync-actions">
              <input aria-label={tr('IP другого компьютера')} placeholder={tr('IP другого компьютера')} value={address ?? state.address ?? ''} onChange={e=>setAddress(e.target.value)}/>
              <button className="btn is-ghost" disabled={pending || address===undefined} onClick={()=>void act('address')}>{tr('Сохранить')}</button>
            </div>
          </details>
        </>}
      </>}
    </> : <>
      <p className="pop-text">{tr('Работайте с проектами, тикетами и чатами на Mac и Windows даже в разных сетях. Когда оба устройства будут на связи, STUB объединит изменения.')}</p>
      {!mode ? <>
        <div className="sync-info">
          <div><Monitor size={16}/>{tr('Откройте STUB на обоих компьютерах')}</div>
          <div><KeyRound size={16}/>{tr('Войдите на другом устройстве по ключу')}</div>
        </div>
        <div className="sync-actions">
          <button className="btn is-primary" onClick={()=>setMode('create')}>{tr('Создать аккаунт')}</button>
          <button className="btn is-ghost" onClick={()=>setMode('join')}>{tr('Войти по ключу')}</button>
        </div>
      </> : <>
        {mode==='join' && <input type="password" autoComplete="off" aria-label={tr('Ключ аккаунта')} placeholder={tr('Ключ аккаунта')} value={key} onChange={e=>setKey(e.target.value)}/>}
        <p className="pop-text">{tr('STUB объединит проекты, тикеты, чаты и вложения. Удаления тоже синхронизируются. Папки проектов и настройки терминалов останутся на этом устройстве.')}</p>
        {internetOption}
        <label className="sync-option"><input type="checkbox" checked={folder} onChange={e=>setFolder(e.target.checked)}/>{tr('Также через общую папку')}</label>
        {folder && <p className="pop-text">{tr('Для обмена в разное время укажите одну папку на NAS или в облаке на обоих устройствах. В ней будут храниться зашифрованные копии.')}</p>}
        <div className="sync-actions">
          <button className="btn is-ghost" disabled={pending} onClick={()=>{setMode(undefined);setError('');setKey('')}}>{tr('Отмена')}</button>
          <button className="btn is-primary" disabled={pending || (mode==='join' && !key.trim())} onClick={()=>void act(mode)}>{tr(folder ? 'Выбрать папку и объединить' : 'Включить синхронизацию')}</button>
        </div>
      </>}
    </>)}
    {(error || state?.error) && <div role="alert" className="chat-error">{error || state?.error}</div>}
    <div className="sync-privacy"><LockKeyhole size={14}/>{tr('Данные шифруются на устройстве. STUB не хранит их на своих серверах и не может восстановить ключ.')}</div>
  </section>
}
