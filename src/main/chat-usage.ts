import type { ChatAccount, ChatQuota } from '../shared/chat'
import { signedIn, withCodexAppServer } from './chat-runner'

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

type SelectQuota = (model:string)=>ChatQuota|null

function duration(window:unknown):number|undefined {
  if(window==='weekly') return 7*24*60
  if(window==='daily') return 24*60
  const parsed=typeof window==='string' && /^(\d{1,4})([mhd])$/.exec(window)
  return parsed ? Number(parsed[1])*(parsed[2]==='d'?1440:parsed[2]==='h'?60:1) : undefined
}

// agy usage --json reports pools shared across models. Its top-level usage
// counts tokens spent by the CLI command itself, not the account's quota.
function antigravityQuota(json:string):SelectQuota {
  let command
  try {
    const data=JSON.parse(json)
    if(data?.status==='SUCCESS') command=data.command
  } catch { return ()=>null }
  const rows=command?.name==='usage' && command.data?.groups
  if(!Array.isArray(rows)) return ()=>null
  const groups:NonNullable<ChatQuota['groups']>=[]
  for(const row of rows.slice(0,20)) {
    if(typeof row?.name!=='string' || !row.name.trim() || row.name.length>100 || !Array.isArray(row.buckets)) continue
    const windows:ChatQuota['windows']=[]
    for(const bucket of row.buckets.slice(0,10)) {
      const left=bucket?.remaining_fraction
      if(!Number.isFinite(left) || left<0 || left>1) continue
      const reset=typeof bucket.reset_time==='string'?Date.parse(bucket.reset_time):NaN
      windows.push({used:Math.round((1-left)*1000)/10, minutes:duration(bucket.window),
        resetsAt:Number.isFinite(reset)?reset:undefined})
    }
    if(windows.length) groups.push({name:row.name, windows})
  }
  if(!groups.length) return ()=>null
  // Keep the parsed quotas only. Never cache or forward the full CLI response.
  return model=>{
    const family=/\b(gemini|claude|gpt)(?:\b|\d)/i.exec(model.split('/').pop() || '')?.[1]?.toLowerCase()
    const matches=family ? groups.filter(g=>g.name.toLowerCase().split(/[^a-z]+/).includes(family)) : []
    // The automatic model may be unknown. List every pool rather than attributing
    // a random pool to the model selected implicitly by the CLI.
    const selected=matches.length===1 ? matches[0] : !family && groups.length===1 ? groups[0] : undefined
    return selected ? {group:selected.name,windows:selected.windows} : {windows:[],groups}
  }
}

const cache = new Map<string,{until:number; pending:Promise<SelectQuota>}>()
// A successful Antigravity login check already ran the quota command.
export function rememberQuota(account:ChatAccount,json:string) {
  if(account.provider!=='antigravity') return
  cache.set(JSON.stringify(account),{until:Date.now()+30000,pending:Promise.resolve(antigravityQuota(json))})
}

export async function profileQuota(account:ChatAccount, model:string,cwd:string,locate:Parameters<typeof withCodexAppServer>[2],requested=false):Promise<ChatQuota|null> {
  const remote=!!(account.host || account.container)
  if (account.provider!=='antigravity' && (account.provider!=='codex' || remote)) return null
  const key = JSON.stringify(account)
  const now = Date.now()
  for (const [k,v] of cache) if (now>=v.until) cache.delete(k)
  let entry = cache.get(key)
  if (!entry) {
    // Rendering the ring must not start SSH/Docker. A remote lookup is only
    // requested when the user explicitly opens the quota details.
    if(remote && !requested) return null
    const pending = (async():Promise<SelectQuota>=>{
      if(account.provider==='antigravity') {
        let select:SelectQuota=()=>null
        await signedIn(account,cwd,locate,json=>{select=antigravityQuota(json)})
        return select
      }
      const data=await withCodexAppServer(account,cwd,locate,request=>request<Limits>('account/rateLimits/read',{}))
      return model=>selectQuota(data,model)
    })()
    entry = {until:now+30000,pending}
    cache.set(key,entry)
  }
  try { return (await entry.pending)(model) } catch { return null }
}
