/// <reference types="vite/client" />
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, posix } from 'node:path'
import { defaultAccounts, PROVIDERS, type ChatAccount, type ChatProvider } from '../shared/chat'
import { sshTarget, validateAccount } from './chat-runner'
import scanScript from './discover-agents.sh?raw'

type Provider = Exclude<ChatProvider, 'custom'>
const MAX_RESULTS = 512

async function directories(parent: string): Promise<string[]> {
  try {
    return (await readdir(parent, { withFileTypes: true }))
      .filter(e => e.isDirectory() || e.isSymbolicLink()).map(e => join(parent, e.name))
  } catch { return [] }
}

function profileName(provider: Provider, folder: string, remote: boolean): string {
  const name = remote ? posix.basename(folder) : basename(folder)
  return (PROVIDERS[provider] + (name ? ' · ' + name : '')).slice(0, 80)
}

function candidate(provider: Provider, executable: string, profile: string, host = '', sshPort?: number, remoteFolder = ''): ChatAccount {
  return { id: randomUUID(), provider, name: profileName(provider, profile, !!host), executable, profile, host, sshPort, remoteFolder }
}

async function localProfiles(provider: Provider, userData: string, entries: string[], saved: ChatAccount[]): Promise<string[]> {
  if (provider === 'antigravity' || provider === 'droid') return []
  const home = homedir()
  const standard = provider === 'opencode' ? join(home, '.local', 'share') : join(home, '.' + provider)
  const env = { codex: process.env.CODEX_HOME, claude: process.env.CLAUDE_CONFIG_DIR, opencode: process.env.XDG_DATA_HOME }[provider]
  const existing = new Set((await directories(join(userData, 'chat-profiles'))).filter(d => basename(d).startsWith(provider + '-')))
  for (const a of saved) if (a.provider === provider && !a.host && !a.container && a.profile) existing.add(a.profile)
  const prefix = '.' + provider
  const possible = entries.filter(d => basename(d).startsWith(prefix) && /^[-_0-9]/.test(basename(d).slice(prefix.length)))
  possible.push(...await directories(join(home, '.' + provider, 'profiles')), ...await directories(join(home, '.' + provider + '-profiles')))
  if (env && isAbsolute(env) && env !== standard) possible.push(env, standard)
  const markers = { codex: ['config.toml', 'auth.json', 'sessions'], claude: ['settings.json', '.claude.json', '.credentials.json', 'projects'], opencode: ['opencode'] }[provider]
  for (const dir of possible) {
    for (const marker of markers) {
      if (await stat(join(dir, marker)).then(() => true, () => false)) { existing.add(dir); break }
    }
  }
  const found: string[] = []
  for (const path of existing) {
    if (isAbsolute(path) && !/[\x00-\x1f]/.test(path) && await stat(path).then(s => s.isDirectory(), () => false)) found.push(path)
  }
  return found
}

function remoteOutput(host: string, port?: number): Promise<string> {
  const { file, args } = sshTarget(host, port)
  return new Promise((resolve, reject) => {
    const child = execFile(file, [...args, 'sh -s'], { encoding: 'utf8', timeout: 20000, maxBuffer: 2 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim().slice(-800) || err.message))
      else resolve(stdout)
    })
    child.stdin?.on('error', () => { /* execFile reports transport failures */ })
    child.stdin?.end(scanScript.replace(/\r\n/g, '\n') + '\n')
  })
}

export function parseRemoteScan(output: string, host: string, port?: number): ChatAccount[] {
  const fields = output.split('\0')
  const [header, home] = fields
  if (!header.endsWith('STUB-AGENTS-1') || !home?.startsWith('/') || fields.at(-2) !== 'END' || fields.at(-1) !== '' || (fields.length - 4) % 3) throw new Error('Invalid SSH discovery response')
  const results: ChatAccount[] = []
  const seen = new Set<string>()
  for (let i = 2; i < fields.length - 2; i += 3) {
    const [provider, executable, profile] = fields.slice(i, i + 3)
    if (!Object.hasOwn(PROVIDERS, provider) || provider === 'custom' || !executable.startsWith('/')) throw new Error('Invalid SSH discovery result')
    const row = candidate(provider as Provider, executable, profile, host, port, home)
    validateAccount(row)
    const key = JSON.stringify([provider, executable, profile])
    if (seen.has(key)) continue
    seen.add(key)
    results.push(row)
    if (results.length > MAX_RESULTS) throw new Error('Too many discovered profiles')
  }
  return results
}

export async function discoverAccounts(host: string, port: number | undefined, userData: string, locate: (p: Provider) => string | null, saved: ChatAccount[]): Promise<ChatAccount[]> {
  if (typeof host !== 'string' || (!host && port !== undefined)) throw new Error('Invalid discovery target')
  let rows: ChatAccount[]
  if (host) {
    rows = parseRemoteScan(await remoteOutput(host, port), host, port)
  } else {
    const entries = await directories(homedir())
    rows = []
    for (const { provider } of defaultAccounts()) {
      if (provider === 'custom') continue
      const file = locate(provider)
      if (!file) continue
      rows.push(candidate(provider, file, ''))
      for (const profile of await localProfiles(provider, userData, entries, saved)) rows.push(candidate(provider, file, profile))
    }
  }
  for (const row of rows) {
    const previous = saved.find(a => a.host === host && a.sshPort === port && !a.container && a.provider === row.provider && a.profile === row.profile && (!a.executable || a.executable === row.executable) && a.remoteFolder === row.remoteFolder)
    if (previous) row.name = previous.name
  }
  return rows
}
