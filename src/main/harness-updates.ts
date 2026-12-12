import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { accountEndpoint, type ChatAccount, type HarnessUpdate } from '../shared/chat'
import { launchSpec } from './chat-runner'

const sources = {
  codex: ['https://registry.npmjs.org/@openai/codex/latest','https://developers.openai.com/codex/cli/'],
  claude: ['https://registry.npmjs.org/@anthropic-ai/claude-code/latest','https://code.claude.com/docs/en/setup'],
  opencode: ['https://registry.npmjs.org/@opencode/cli/latest','https://opencode.ai/docs/'],
  antigravity: ['https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json','https://antigravity.google/cli'],
  droid: ['https://app.factory.ai/cli','https://docs.factory.ai/cli/getting-started/quickstart']
} as const
const upstream = new Map<string,{ at: number; version: Promise<string> }>()
function latest(provider: keyof typeof sources, remote: boolean): Promise<string> {
  const os = process.platform === 'win32' ? 'windows' : process.platform
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64'
  const url = provider === 'antigravity' && !remote ? sources[provider][0].replace('linux_amd64',os + '_' + arch) : sources[provider][0]
  const prior = upstream.get(url)
  if (prior && Date.now() - prior.at < 3600000) return prior.version
  const version = (async () => {
    const response = await fetch(url, {signal: AbortSignal.timeout(8000)})
    if (!response.ok) throw Error('Version feed unavailable')
    return provider === 'droid' ? (await response.text()).match(/^VER="([\d.]+)"/m)?.[1] || '' : String(((await response.json()) as {version?: string}).version)
  })().catch(() => '')
  upstream.set(url,{at: Date.now(), version})
  return version
}
export async function harnessUpdates(accounts: ChatAccount[], cwd: string, locate: Parameters<typeof launchSpec>[3]): Promise<HarnessUpdate[]> {
  const updates: HarnessUpdate[] = []
  const seen = new Set<string>()
  const pending = accounts.values()
  async function check(): Promise<void> {
    for (const a of pending) {
      if (a.provider === 'custom') continue
      try {
        const spec = launchSpec(a,'',cwd,locate,'version')
        const endpoint = accountEndpoint(a)
        const key = JSON.stringify([a.provider,endpoint,a.executable || spec.file])
        if (seen.has(key)) continue
        seen.add(key)
        const run = promisify(execFile)(spec.file,spec.args,{...spec,timeout:8000,windowsHide:true,maxBuffer:65536})
        run.child.stdin?.end()
        const {stdout,stderr} = await run
        const current = (stdout + ' ' + stderr).match(/(?:^|\s|\/|-)v?(\d+\.\d+\.\d+)\b/i)?.[1]
        if (!current) continue
        const next = await latest(a.provider,!!endpoint)
        if (!/^\d+\.\d+\.\d+$/.test(next)) continue
        const parts = current.split('.').map(Number)
        const diff = next.split('.').map((n,i) => Number(n) - parts[i]).find(n => n !== 0)
        if (diff && diff > 0) updates.push({accountId:a.id,provider:a.provider,host:endpoint,name:a.name + (endpoint ? ' · ' + endpoint : ''),current,latest:next,url:sources[a.provider][1]})
      } catch { /* Offline and missing installations have no verified update. */ }
    }
  }
  await Promise.all(Array.from({length:3},check))
  return updates.sort((a,b) => a.name.localeCompare(b.name))
}
