import type { ChatAccount } from '../shared/chat'
import { withCodexAppServer } from './chat-runner'
import { requestTranscript, speechUpload } from './task-commands'
import { findChatCli } from './terminals'

/** Ask this profile's CLI so OS keychains and Codex-managed logins work too. */
async function codexLogin(account: ChatAccount, cwd: string): Promise<string> {
  const { authMethod, authToken } = await withCodexAppServer(account, cwd, findChatCli, request =>
    request<{ authMethod: string | null; authToken: string | null }>('getAuthStatus', { includeToken: true, refreshToken: false }))
  if ((authMethod === 'chatgpt' || authMethod === 'chatgptAuthTokens') && authToken) return authToken
  throw Error('Для диктовки войди в этот профиль Codex через ChatGPT.')
}

export async function transcribeCodex(account: ChatAccount, samples: Float32Array, cwd: string): Promise<string> {
  if (account.provider !== 'codex' || account.host || account.container) throw Error('Выбери локальный профиль Codex.')
  const form = speechUpload(samples)
  const token = await codexLogin(account, cwd)
  return requestTranscript('https://chatgpt.com/backend-api/transcribe', form, token)
}
