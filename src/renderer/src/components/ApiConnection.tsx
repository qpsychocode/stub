import type { RefObject } from 'react'
import { API_PRESETS, type ApiEndpoint, type ApiPreset, type ApiProtocol } from '@shared/api-endpoints'
import type { ChatAccount } from '@shared/chat'
import { tr } from '../lib/i18n'
import { ApiLogo } from './ApiLogo'

const label = (id:ApiPreset) => id==='custom' ? tr('Свой API') : API_PRESETS[id].name

// Do not display raw IPC exceptions. Only show known, locally written diagnostics.
export function apiConnectionError(error:unknown):string {
  const message=error instanceof Error ? error.message : ''
  if (message.includes('Secure storage unavailable')) return tr('Разблокируй системное хранилище ключей и повтори попытку.')
  if (message.includes('Use HTTPS or HTTP on localhost')) return tr('Нужен HTTPS или HTTP на localhost. Убери из адреса логин, пароль, параметры и фрагмент.')
  if (message.includes('Enter an API key') || message.includes('Enter the key only')) return tr('Вставь ключ только в поле «API-ключ».')
  if (message.includes('Invalid API settings')) return tr('Проверь протокол и ID модели.')
  if (message.includes('Connection changed')) return tr('Подключение изменилось. Открой настройки заново.')
  return tr('Не удалось изменить подключение API. Проверь настройки и повтори попытку.')
}

function defaultName(accounts:ChatAccount[],preset:ApiPreset):string {
  const title=label(preset)
  let name=title
  for(let n=2;accounts.some(a=>a.name===name);n++) name=title+' '+n
  return name
}

function defaultApi(preset:ApiPreset):ApiEndpoint {
  const {baseUrl,protocol}=API_PRESETS[preset]
  return {preset,baseUrl,protocol,model:''}
}

export function freshApi(accounts:ChatAccount[], preset:ApiPreset='openai'):ChatAccount {
  return {id:crypto.randomUUID(), name:defaultName(accounts,preset), provider:'custom', host:'', remoteFolder:'', profile:'', executable:'',
    api:defaultApi(preset)}
}

export function ApiConnection({account,endpoint,prior,accounts,change,secret}:{
  account:ChatAccount; endpoint:ApiEndpoint; prior?:ApiEndpoint; accounts:ChatAccount[]
  change:(account:ChatAccount)=>void; secret:RefObject<HTMLInputElement>
}): JSX.Element {
  const {preset,baseUrl,protocol,model}=endpoint
  const needsKey=!prior || prior.baseUrl!==baseUrl.trim() || prior.protocol!==protocol || prior.preset!==preset
  const patch=(fields:Partial<ApiEndpoint>)=>change({...account,api:{...endpoint,...fields}})
  function choose(id:ApiPreset,api=defaultApi(id)):void {
    if (id===preset) return
    const others=accounts.filter(a=>a.id!==account.id)
    const name=account.name===defaultName(others,preset) ? defaultName(others,id) : account.name
    change({...account,name,api})
  }
  return <>
    <label>{tr('Провайдер')}<span className="provider-field api-preset">
      <ApiLogo preset={preset}/>
      <select value={preset} onKeyDown={e=>{
        if(e.key==='Escape' && e.currentTarget.matches(':open')) e.stopPropagation()
      }} onChange={e=>choose(e.target.value as ApiPreset)}>
        {(Object.keys(API_PRESETS) as ApiPreset[]).map(id=><option value={id} key={id}>{label(id)}</option>)}
      </select>
    </span></label>
    <label>{tr('Имя аккаунта')}<input required maxLength={80} value={account.name} onChange={e=>change({...account,name:e.target.value})}/></label>
    <div className="api-address">
      <label>{tr('Адрес API')}<input type="url" required maxLength={1024} autoComplete="off" spellCheck={false} readOnly={preset!=='custom'}
        placeholder="https://example.com/v1" value={baseUrl} onChange={e=>patch({baseUrl:e.target.value})}/></label>
      {preset!=='custom' && <button type="button" className="chat-quiet" onClick={()=>choose('custom',{...endpoint,preset:'custom',baseUrl:''})}>{tr('Свой адрес')}</button>}
    </div>
    {preset==='custom' && <>
      <small>{tr('HTTPS или HTTP на localhost. Не добавляй ключ в адрес.')}</small>
      <label>{tr('Протокол')}<select value={protocol} onChange={e=>patch({protocol:e.target.value as ApiProtocol})}>
        <option value="openai">OpenAI Chat Completions</option>
        <option value="anthropic">Anthropic Messages</option>
      </select></label>
    </>}
    {/* Keep credentials out of React state. Do not retain a pasted key when the destination changes. */}
    <label>{tr('API-ключ')}<input key={JSON.stringify([account.id,preset,baseUrl,protocol])} ref={secret}
      type="password" autoComplete="new-password" spellCheck={false} required={needsKey} pattern=".*\S.*"
      placeholder={needsKey ? tr('Вставь API-ключ') : tr('Оставь пустым, чтобы сохранить текущий ключ')}/></label>
    <label>{tr('ID модели')}<input spellCheck={false} maxLength={180} value={model}
      placeholder={tr('Необязательно, если у API есть каталог моделей')} onChange={e=>patch({model:e.target.value})}/></label>
    <p className="api-notice">{tr('Провайдер получит текст и контекст чата. В этом режиме нет доступа к файлам, CLI и инструментам STUB.')}</p>
  </>
}
