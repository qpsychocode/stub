import { Globe } from 'lucide-react'
import { API_PRESETS, type ApiPreset } from '@shared/api-endpoints'
import type { ChatAccount } from '@shared/chat'
import { HarnessLogo } from './HarnessLogo'

export const apiName = (id:ApiPreset):string =>
  id==='custom' ? 'API' : id==='anthropic' ? 'Claude API' : id==='gemini' ? 'Gemini API' : (API_PRESETS[id]?.name || '')+' API'

export function apiHost(url:string):string {
  try {return new URL(url).host} catch {return ''}
}

export function ApiLogo({preset}: {preset:ApiPreset}): JSX.Element {
  const logo = API_PRESETS[preset]?.logo
  if (!logo || preset === 'custom') return <Globe className="socket-logo" aria-hidden="true"/>
  return <HarnessLogo targetId={logo}/>
}

export function AccountLogo({account}: {account:ChatAccount}): JSX.Element {
  return account.api ? <ApiLogo preset={account.api.preset}/> :
    <HarnessLogo targetId={account.provider} name={account.name} executable={account.executable}/>
}
