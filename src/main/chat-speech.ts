import type { ChatAccount } from '../shared/chat'
import { withCodexAppServer } from './chat-runner'
import { requestTranscript, speechUpload } from './task-commands'
import { findChatCli } from './terminals'

/** Ask this profile's CLI so OS keychains and Codex-managed logins work too. */
async function codexLogin(account: ChatAccount, cwd: string, refreshToken = false): Promise<string> {
  const { authMethod, authToken } = await withCodexAppServer(account, cwd, findChatCli, request =>
    request<{ authMethod: string | null; authToken: string | null }>('getAuthStatus', { includeToken: true, refreshToken }))
  if ((authMethod === 'chatgpt' || authMethod === 'chatgptAuthTokens') && authToken) return authToken
  throw Error('Для диктовки войди в этот профиль Codex через ChatGPT.')
}

export async function transcribeCodex(account: ChatAccount, samples: Float32Array, cwd: string, language?: string): Promise<string> {
  if (account.provider !== 'codex' || account.host || account.container) throw Error('Выбери локальный профиль Codex.')
  const form = speechUpload(samples)
  const token = await codexLogin(account, cwd)
  const url = 'https://chatgpt.com/backend-api/transcribe'
  try { return await requestTranscript(url, form, token, language) }
  catch (e) {
    if (!/HTTP 401$/.test(String(e))) throw e
    return requestTranscript(url, form, await codexLogin(account, cwd, true), language)
  }
}
