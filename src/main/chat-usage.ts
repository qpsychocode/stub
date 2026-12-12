import type { ChatAccount, ChatQuota } from '../shared/chat'
import { withCodexAppServer } from './chat-runner'

interface Window { usedPercent:number; windowDurationMins?:number|null; resetsAt?:number|null }
interface Bucket { limitId?:string|null; primary?:Window|null; secondary?:Window|null }
interface Limits { rateLimits?:Bucket; rateLimitsByLimitId?:Record<string,Bucket>|null }

export function selectQuota(data:Limits,model:string):ChatQuota|null {
  const buckets = data.rateLimitsByLimitId
  const exact = model && buckets && Object.hasOwn(buckets,model) ? buckets[model] : undefined
  const legacy = data.rateLimits
  const bucket = exact || buckets?.codex || (!legacy?.limitId || legacy.limitId==='codex' ? legacy : undefined)
  if (!bucket) return null
  const windows = [bucket.primary,bucket.secondary].flatMap(w=>{
    if (!w || !Number.isFinite(w.usedPercent) || w.usedPercent<0) return []
    return [{used:w.usedPercent, minutes:w.windowDurationMins || undefined, resetsAt:w.resetsAt ? w.resetsAt*1000 : undefined}]
  })
  return windows.length ? {model:exact ? model : undefined,windows} : null
}

const cache = new Map<string,{until:number; pending:Promise<Limits>}>()
export async function profileQuota(account:ChatAccount, model:string,cwd:string,locate:Parameters<typeof withCodexAppServer>[2]):Promise<ChatQuota|null> {
  if (account.provider!=='codex' || account.host || account.container) return null
  const key = JSON.stringify(account)
  const now = Date.now()
  for (const [k,v] of cache) if (now>=v.until) cache.delete(k)
  let entry = cache.get(key)
  if (!entry) {
    const pending = withCodexAppServer(account,cwd,locate,request=>request<Limits>('account/rateLimits/read',{}))
    entry = {until:now+30000,pending}
    cache.set(key,entry)
  }
  try { return selectQuota(await entry.pending,model) } catch { return null }
}
