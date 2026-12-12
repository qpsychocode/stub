import type { ChatAccount, ChatModel } from '@shared/chat'
import { api } from '../api'

const pending = new Map<string,Promise<ChatModel[]>>()
const cacheKey = (a: ChatAccount) => 'stub-catalog-v2-' + JSON.stringify([a.id,a.provider,a.host,a.sshPort,a.container,a.profile,a.executable,a.remoteFolder])
export function cachedCatalog(a: ChatAccount): { at: number; models: ChatModel[] } | undefined {
  try {
    const row = JSON.parse(localStorage.getItem(cacheKey(a)) || 'null')
    if (row && Array.isArray(row.models)) return row
  } catch { /* Storage is optional. */ }
}
export function warmCatalog(a: ChatAccount): Promise<ChatModel[]> {
  const prior = cachedCatalog(a)
  if (prior && Date.now() - prior.at < 900000) return Promise.resolve(prior.models)
  const key = cacheKey(a)
  const running = pending.get(key)
  if (running) return running
  const result = api.chat.catalog(a.id).then(models => {
    try { localStorage.setItem(key,JSON.stringify({at:Date.now(),models})) } catch { /* Quota is optional. */ }
    return models
  }).finally(() => pending.delete(key))
  pending.set(key,result)
  return result
}
const probes = new Map<string,{ at: number; result: Promise<boolean>; pending: boolean; ok?: boolean }>()
const recentKey = (a: ChatAccount) => 'stub-confirmed-' + cacheKey(a)

// A hint for painting the picker while the CLI checks login. Never used as authorization.
export function recentlyConfirmed(a: ChatAccount): boolean {
  const prior = probes.get(cacheKey(a))
  if (prior?.ok !== undefined && !prior.pending) return prior.ok && Date.now() - prior.at < 86400000
  try {
    const age = Date.now() - Number(localStorage.getItem(recentKey(a)))
    return age >= 0 && age < 86400000
  } catch { return false }
}

export function forgetProfile(a: ChatAccount): void {
  probes.delete(cacheKey(a))
  try { localStorage.removeItem(recentKey(a)) } catch { /* Optional cache. */ }
}

export function prepareAccount(a: ChatAccount, force = false): Promise<boolean> {
  const key = cacheKey(a)
  const prev = probes.get(key)
  if (prev && (prev.pending || (!force && Date.now() - prev.at < (prev.ok ? 120000 : 10000)))) return prev.result
  const result = api.chat.signedIn(a.id).catch(() => false).then(ok => {
    const current = probes.get(key)
    if (current?.result !== result) return false
    current.pending = false
    current.at = Date.now()
    current.ok = ok
    try {
      if (ok) localStorage.setItem(recentKey(a),String(current.at))
      else localStorage.removeItem(recentKey(a))
    } catch { /* Optional cache. */ }
    if (ok) void warmCatalog(a).catch(() => {})
    return ok
  })
  probes.set(key,{at:Date.now(),result,pending:true})
  return result
}

export async function checkProfiles(accounts: ChatAccount[], force = false, report?: (a:ChatAccount,ok:boolean)=>void): Promise<void> {
  const rank = (a:ChatAccount) => Number(!recentlyConfirmed(a))*2 + Number(!!a.host || !!a.container)
  const queue = [...accounts].sort((a,b) => rank(a)-rank(b)).values()
  async function next(): Promise<void> {
    for (const account of queue) {
      const ok = await prepareAccount(account,force)
      report?.(account,ok)
    }
  }
  await Promise.all(Array.from({length:Math.min(4,accounts.length)},next))
}

export async function preloadCatalogs(): Promise<void> {
  await checkProfiles(await api.chat.accounts())
}
