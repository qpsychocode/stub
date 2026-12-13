import type { ChatAccount, ChatModel } from '@shared/chat'

const key = (account: ChatAccount) => 'stub-fast-v2-' + JSON.stringify([account.id, account.provider])
const changed = 'stub-fast-changed'

function choices(account: ChatAccount): Record<string, boolean> {
  try {
    const data = JSON.parse(localStorage.getItem(key(account)) || '{}')
    if (data && typeof data === 'object' && !Array.isArray(data)) return data
  } catch { /* Ignore damaged preferences. */ }
  return {}
}

export function fastEnabled(account: ChatAccount, thread: string, model: string): boolean {
  const saved = choices(account)[model]
  if (typeof saved === 'boolean') return saved
  // Older versions only stored enabled switches, scoped to a single chat.
  return localStorage.getItem('stub-fast-' + JSON.stringify([thread, account.id, model])) === '1'
}

export function saveFast(account: ChatAccount, model: string, enabled: boolean): void {
  localStorage.setItem(key(account), JSON.stringify({...choices(account), [model]: enabled}))
  window.dispatchEvent(new Event(changed))
}

export function watchFast(update: () => void): () => void {
  window.addEventListener(changed, update)
  window.addEventListener('storage', update)
  return () => {
    window.removeEventListener(changed, update)
    window.removeEventListener('storage', update)
  }
}

// A send can beat the initial catalog response. Only wait if Fast might apply.
export async function pendingFastModel(account: ChatAccount, thread: string, model: string,
  load: () => Promise<ChatModel[]>): Promise<string> {
  if (model ? !fastEnabled(account, thread, model) : !Object.values(choices(account)).includes(true)) return ''
  const rows = await load().catch(() => [])
  const selected = rows.find(row => model ? row.id === model : row.isDefault)
  return selected?.fast && fastEnabled(account, thread, selected.id) ? selected.id : ''
}
