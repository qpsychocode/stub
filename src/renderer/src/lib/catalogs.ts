import type { ChatAccount, ChatModel } from '@shared/chat'
import { api } from '../api'

const pending = new Map<string,Promise<ChatModel[]>>()
const cacheKey = (a: ChatAccount) => 'stub-catalog-v1-' + JSON.stringify([a.id,a.provider,a.host,a.sshPort,a.container,a.profile,a.executable,a.remoteFolder])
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
const probes = new Map<string,{ at: number; result: Promise<boolean> }>()
export function prepareAccount(a: ChatAccount, force = false): Promise<boolean> {
  const key = cacheKey(a)
  const prev = probes.get(key)
  if (!force && prev && Date.now() - prev.at < 15000) return prev.result
  const result = api.chat.signedIn(a.id).catch(() => false).then(ok => {
    if (ok) void warmCatalog(a).catch(() => {})
    return ok
  })
  probes.set(key,{at:Date.now(),result})
  return result
}
export async function preloadCatalogs(): Promise<void> {
  const accounts = (await api.chat.accounts()).values()
  async function next(): Promise<void> { for (const account of accounts) await prepareAccount(account) }
  await Promise.all(Array.from({length:3},next))
}
