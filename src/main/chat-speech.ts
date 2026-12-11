import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { ChatAccount } from '../shared/chat'
import { launchSpec } from './chat-runner'
import { requestTranscript, speechUpload } from './task-commands'
import { findChatCli } from './terminals'

/** Ask this profile's CLI so OS keychains and Codex-managed logins work too. */
async function codexLogin(account: ChatAccount, cwd: string): Promise<string> {
  const spec = launchSpec(account, '', cwd, findChatCli, 'app-server')
  const child = spawn(spec.file, spec.args, { ...spec, windowsHide:true, stdio:['pipe','pipe','ignore'] })
  const lines = createInterface({input:child.stdout})
  const timeout = setTimeout(() => { lines.close(); child.stdin.end(); child.kill() }, 15000)
  const send = (packet: unknown): void => { child.stdin.write(JSON.stringify(packet) + '\n') }
  child.stdin.on('error', () => lines.close())
  child.on('error', () => lines.close())
  try {
    send({id:1,method:'initialize',params:{clientInfo:{name:'stub',title:'STUB',version:'1'}}})
    for await (const line of lines) {
      const packet = JSON.parse(line)
      if (packet.error) break
      if (packet.id === 1) {
        send({method:'initialized'})
        send({id:2,method:'getAuthStatus',params:{includeToken:true,refreshToken:false}})
      }
      if (packet.id === 2) {
        if (['chatgpt','chatgptAuthTokens'].includes(packet.result?.authMethod) && typeof packet.result.authToken === 'string' && packet.result.authToken) return packet.result.authToken
        break
      }
    }
    throw Error('Для диктовки войди в этот профиль Codex через ChatGPT.')
  } finally {
    clearTimeout(timeout)
    lines.close()
    child.stdin.end()
    child.kill()
  }
}

export async function transcribeCodex(account: ChatAccount, samples: Float32Array, cwd: string): Promise<string> {
  if (account.provider !== 'codex' || account.host || account.container) throw Error('Выбери локальный профиль Codex.')
  const form = speechUpload(samples)
  const token = await codexLogin(account, cwd)
  return requestTranscript('https://chatgpt.com/backend-api/transcribe', form, token)
}
