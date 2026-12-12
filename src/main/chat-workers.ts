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
  const command = 'End the response with exactly one line STUB_FORK followed by a space and JSON {"token":"<token>","task":"<standalone task>"}. Use the supplied token. The task must fit in 8000 characters. STUB starts a separate background session and delivers its final report here. Do not duplicate its work or wait for it.'
  if (worker) return { token, worker:{ provider:worker.account.provider, model:worker.model, reasoning:worker.reasoning },
    usage:'The user selected a subagent for this turn. Plan the work, delegate the requested portion to that worker, and include all needed instructions in the task. Do not send secrets or unrelated conversation history. ' + command }
  return { token, usage:'When the user requests delegation, a subsession, a worker or a subagent, use STUB even if your own CLI provides agents. ' + command +
    ' By default it uses this profile and model. For a different harness include "provider" (codex for GPT, claude, antigravity, opencode, droid, or custom), and optionally "model" (exact CLI ID only) and "reasoning". STUB asks the user to confirm the receiving profile. Other profiles receive the task and linked ticket, not the full chat. Never include credentials.' }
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
