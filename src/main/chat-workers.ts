import { accountEndpoint, PROVIDERS, type AgentSelection, type ChatAccount, type ChatProvider } from '../shared/chat'
import { validModel } from './chat-runner'

export type Worker = { account: ChatAccount; model: string; reasoning?: string }
export type ChooseWorker = (candidates: ChatAccount[], task: string, model: string, reasoning: string) => Promise<ChatAccount | undefined>

export function selectedWorker(accounts: ChatAccount[], selection: AgentSelection): Worker {
  const account = accounts.find(a => a.id === selection.accountId)
  const { model, reasoning } = selection
  if (!account || typeof model !== 'string' || !validModel(model) ||
    (reasoning !== undefined && (typeof reasoning !== 'string' || (reasoning && !/^[a-z0-9-]{1,20}$/.test(reasoning))))) {
    throw Error('Invalid subagent selection')
  }
  return { account, model, reasoning }
}

export function workerLabel(account: ChatAccount): string {
  return [account.name, accountEndpoint(account)].filter(Boolean).join(' · ')
}

// The model can ask for a provider, never supply a command, profile path, or account ID.
export function delegation(token: string, worker?: Worker) {
  const usage = 'You decide when to delegate independent work. Use STUB for subagents, especially when the user asks for delegation. Answer directly when no delegation is useful. Never delegate if the user forbids it. ' +
    'To delegate, append up to three lines, one per independent task: STUB_FORK followed by a space and JSON {"token":"<token>","task":"<standalone task>"}. Use the supplied token, up to 8000 characters per task. STUB runs them in the background and returns reports automatically. Do not wait, duplicate work or include secrets. ' +
    (worker ? 'The user chose a default worker for this chat. STUB uses the latest selection at launch. Other profiles receive only the task and linked ticket, with project access.'
      : 'By default the worker uses your profile and model. For another harness include "provider" (codex for GPT, claude, antigravity, opencode, droid, or custom), optionally "model" (exact CLI ID) and "reasoning". STUB asks for confirmation before switching. Other profiles receive only the task and linked ticket, with project access.')
  return {token,usage,...(worker ? {worker:{ provider:worker.account.provider, model:worker.model, reasoning:worker.reasoning }} : {})}
}

export async function resolveWorker(request: Record<string,unknown>, current: Worker, chosen: Worker | undefined,
  accounts: ChatAccount[], choose: ChooseWorker): Promise<Worker | undefined> {
  if (chosen) return chosen
  const provider = request.provider ?? current.account.provider
  if (typeof provider !== 'string' || !Object.hasOwn(PROVIDERS,provider) || request.accountId !== undefined) throw Error('Invalid worker provider')
  const same = provider === current.account.provider
  const model = request.model ?? (same ? current.model : '')
  const reasoning = request.reasoning ?? (same && model === current.model ? current.reasoning || '' : '')
  if (typeof model !== 'string' || !validModel(model) || typeof reasoning !== 'string' ||
      (reasoning && !/^[a-z0-9-]{1,20}$/.test(reasoning))) throw Error('Invalid worker model or reasoning')
  if (same && model === current.model && reasoning === (current.reasoning || '')) return current
  const candidates = same ? [current.account] : accounts.filter(a => a.provider === (provider as ChatProvider))
  const account = await choose(candidates, String(request.task), model, reasoning)
  if (account && !candidates.includes(account)) throw Error('Invalid worker profile')
  return account && {account,model,reasoning}
}
