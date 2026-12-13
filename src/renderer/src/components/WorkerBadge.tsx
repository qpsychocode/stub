import { GitBranch } from 'lucide-react'
import { PROVIDERS,formatReasoningLevel,type ChatThread } from '@shared/chat'
import { HarnessLogo } from './HarnessLogo'
import { ApiLogo, apiName } from './ApiLogo'

export function WorkerBadge({thread:t}:{thread:ChatThread}):JSX.Element {
  if (!t.workProvider) return <GitBranch size={14}/>
  const model=t.workModel?.replace(/^claude-(haiku|opus|sonnet)-(\d+)-(\d+)(?:-\d{8})?$/i,(_,family,major,minor)=>
    family[0].toUpperCase()+family.slice(1)+' '+major+'.'+minor)
    .replace(/^gemini-(\d+(?:\.\d+)?)-(pro|flash)$/i,(_,version,tier)=>'Gemini '+version+' '+tier[0].toUpperCase()+tier.slice(1))
  const provider=t.workApiPreset ? apiName(t.workApiPreset) : PROVIDERS[t.workProvider]
  const label=[provider,t.workModel,t.workReasoning && formatReasoningLevel(t.workReasoning)].filter(Boolean).join(' · ')
  return <span className="worker-badge" title={label} aria-label={label}>
    {t.workApiPreset ? <ApiLogo preset={t.workApiPreset}/> : <HarnessLogo targetId={t.workProvider} name={t.workModel}/>}
    <small>{model || provider}{t.workReasoning && ' · '+formatReasoningLevel(t.workReasoning)}</small>
  </span>
}
