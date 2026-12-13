import type { ChatAccount, ChatModel } from '@shared/chat'
import { api } from '../api'

const pending = new Map<string,Promise<ChatModel[]>>()
const prefix = 'stub-catalog-v2-'
const cacheKey = (a: ChatAccount) => prefix + JSON.stringify([a.id,a.provider,a.host,a.sshPort,a.container,a.profile,a.executable,a.remoteFolder,...(a.api ? [a.apiRevision,a.api.model] : [])])
export const catalogChanged = 'stub-model-catalog-changed'
const catalogLoaded = 'stub-model-catalog-loaded'

export function invalidateCatalogs(provider: ChatAccount['provider']): void {
  const matches = (key: string) => {
    if (!key.startsWith(prefix)) return false
    try { return JSON.parse(key.slice(prefix.length))?.[1] === provider } catch { return false }
  }
  for (const key of pending.keys()) if (matches(key)) pending.delete(key)
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (key && matches(key)) localStorage.removeItem(key)
    }
  } catch { /* Storage is optional. */ }
  window.dispatchEvent(new CustomEvent(catalogChanged, { detail: provider }))
}
export function cachedCatalog(a: ChatAccount): { at: number; models: ChatModel[] } | undefined {
  try {
    const row = JSON.parse(localStorage.getItem(cacheKey(a)) || 'null')
    if (row && Array.isArray(row.models)) return row
  } catch { /* Storage is optional. */ }
}
export function warmCatalog(a: ChatAccount, refresh = false): Promise<ChatModel[]> {
  const prior = refresh ? undefined : cachedCatalog(a)
  if (prior && Date.now() - prior.at < 900000) return Promise.resolve(prior.models)
  const key = cacheKey(a)
  const running = pending.get(key)
  if (running) return running
  const result = api.chat.catalog(a.id).then(models => {
    if (pending.get(key) === result) {
      try { localStorage.setItem(key,JSON.stringify({at:Date.now(),models})) } catch { /* Quota is optional. */ }
      window.dispatchEvent(new CustomEvent(catalogLoaded,{detail:{key,models}}))
    }
    return models
  }).finally(() => { if (pending.get(key) === result) pending.delete(key) })
  pending.set(key,result)
  return result
}

// Keep the composer in sync when the picker refreshes the same profile or an
// update invalidates an in-flight lookup. Never carry capabilities across profiles.
export function watchCatalog(account: ChatAccount, update: (models: ChatModel[])=>void): ()=>void {
  const key = cacheKey(account)
  const load = () => {
    const cached = cachedCatalog(account)
    if (cached && Date.now()-cached.at<900000) update(cached.models)
    else void warmCatalog(account).catch(()=>{})
  }
  const changed = (event: Event) => {
    if ((event as CustomEvent).detail!==account.provider) return
    update([])
    load()
  }
  const loaded = (event: Event) => {
    const detail = (event as CustomEvent).detail
    if (detail.key===key) update(detail.models)
  }
  window.addEventListener(catalogChanged,changed)
  window.addEventListener(catalogLoaded,loaded)
  load()
  return () => {
    window.removeEventListener(catalogChanged,changed)
    window.removeEventListener(catalogLoaded,loaded)
  }
}
const probes = new Map<string,{ at: number; result: Promise<boolean>; pending: boolean; ok?: boolean; disconnected?: boolean }>()
export const profileDisconnected = (a: ChatAccount): boolean => !!probes.get(cacheKey(a))?.disconnected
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
  let disconnected = false
  const result = api.chat.signedIn(a.id).catch(e => {
    disconnected = /STUB_(?:ELIGIBILITY_DISCONNECTED|PROFILE_UNAVAILABLE)/.test(String(e))
    return false
  }).then(ok => {
    const current = probes.get(key)
    if (current?.result !== result) return false
    current.pending = false
    current.at = Date.now()
    current.disconnected = disconnected
    current.ok = ok
    try {
      if (ok) localStorage.setItem(recentKey(a),String(current.at))
      else if (!disconnected) localStorage.removeItem(recentKey(a))
    } catch { /* Optional cache. */ }
    if (ok) void warmCatalog(a).catch(() => {})
    return ok
  })
  probes.set(key,{at:Date.now(),result,pending:true,disconnected:prev?.disconnected})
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
