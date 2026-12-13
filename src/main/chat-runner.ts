import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { isAbsolute, join, posix } from 'node:path'
import { createInterface } from 'node:readline'
import { PROVIDERS, supportsDirectoryProfile, type ChatAccount, type ChatProvider, type ChatModel, type ChatStep } from '../shared/chat'
import { ChatStreamParser } from './chat-stream'
import type { AgentJob } from './native-core'
import { contextLengthExceeded, eligibilityDisconnect } from '../shared/chat-errors'

const MAX_OUTPUT = 16 * 1024 * 1024
export const validModel = (s: string): boolean => !s || /^[A-Za-z0-9][A-Za-z0-9._:/#+@-]{0,179}$/.test(s)
export const posixQuote = (s: string): string => "'" + s.replace(/'/g, "'\\''") + "'"

export function sshTarget(host: string, port?: number, tty = false) {
  if (typeof host !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,252}$/.test(host)) throw new Error('Invalid SSH host')
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid SSH port')
  const file = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe') : '/usr/bin/ssh'
  return { file, args: [tty ? '-tt' : '-T', '-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oForwardAgent=no', '-oClearAllForwardings=yes', '-oConnectTimeout=12', ...(port ? ['-p', String(port)] : []), '--', host] }
}

export function validateAccount(a: ChatAccount): void {
  if (!a || a.api!==undefined || !Object.hasOwn(PROVIDERS, a.provider) || typeof a.id !== 'string' || !/^[\w-]{1,80}$/.test(a.id)) throw new Error('Invalid connection')
  for (const value of [a.name, a.host, a.profile, a.remoteFolder, a.executable]) {
    if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x1f]/.test(value)) throw new Error('Invalid connection field')
  }
  if (!a.name.trim() || a.name.length > 80) throw new Error('Enter a connection name')
  if (a.host && !/^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,252}$/.test(a.host)) throw new Error('Invalid SSH host')
  if (a.container !== undefined && (typeof a.container !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(a.container))) throw new Error('Invalid Docker container name')
  if (a.host && a.container) throw new Error('Choose either SSH or Docker')
  if ((a.host || a.container) && !a.remoteFolder.startsWith('/')) throw new Error('Specify an absolute project folder')
  if (a.sshPort !== undefined && (!a.host || !Number.isInteger(a.sshPort) || a.sshPort < 1 || a.sshPort > 65535)) throw new Error('Invalid SSH port')
  for (const path of [a.executable, a.profile].filter(Boolean)) {
    if ((a.host || a.container) ? !path.startsWith('/') : !isAbsolute(path)) throw new Error('Use an absolute path')
  }
  if (a.provider === 'custom' && !a.executable) throw new Error('Specify the adapter executable')
  if (!supportsDirectoryProfile(a.provider) && a.profile) throw new Error('Use a separate OS user / SSH alias for each ' + PROVIDERS[a.provider] + ' login')
}

export function createLocalProfile(account: ChatAccount, userData: string): ChatAccount {
  validateAccount(account)
  if (account.host || account.container || account.profile || !supportsDirectoryProfile(account.provider)) throw new Error('Choose a local connection with directory profiles')
  const profile = join(userData, 'chat-profiles', account.provider + '-' + account.id)
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  return { ...account, profile }
}

const commands = { codex: 'codex', claude: 'claude', antigravity: 'agy', opencode: 'opencode', droid: 'droid', custom: '' }
const claudeFastVersions = new Map([
  ['opus',219], ['claude-opus-5',219], ['claude-opus-5-5',280], ['claude-fable-5-2',321]
])

export function fastRequest(provider: ChatProvider, model: string): boolean {
  if (!model) return false
  if (provider === 'claude') return claudeFastVersions.has(model)
  if (provider === 'droid') return !model.endsWith('-fast') && validModel(model+'-fast')
  return provider === 'codex'
}

export function launchSpec(account: ChatAccount, model: string, cwd: string, locate: (p: Exclude<ChatProvider,'custom'> | 'docker') => string | null, mode: 'chat' | 'models' | 'terminal' | 'dictation' | 'auth' | 'version' | 'update' | 'app-server' = 'chat', effort = '', session?: {id?: string; project?: string; parent?: string}, summarize = false, inputs?: {path:string}[], fast = false, apiUrl?:string) {
  validateAccount(account)
  if (!validModel(model)) throw new Error('Invalid model identifier')
  const { provider, profile, host } = account
  const accelerated = mode==='chat' && !summarize && fast && fastRequest(provider,model)
  const argsByProvider: Record<ChatProvider, string[]> = {
    codex: ['exec', '--color', 'never', '--skip-git-repo-check', '--ephemeral', ...(summarize ? [] : ['--json']), '--sandbox', summarize ? 'read-only' : 'workspace-write'],
    claude: summarize ? ['-p', '--no-session-persistence', '--output-format', 'text'] : ['-p', '--no-session-persistence', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'],
    antigravity: ['--sandbox', '--input-format', 'stream-json', '--output-format', 'stream-json', '--print='],
    opencode: ['run', '--format', 'json'],
    droid: ['exec', '--output-format', 'stream-json'],
    custom: []
  }
  let args = mode === 'chat' ? argsByProvider[provider] : []
  if (summarize && provider === 'claude') args.push('--tools','')
  if (summarize && provider === 'antigravity') args.push('--mode','plan','--disable-slash-commands')
  if (mode === 'app-server') args = ['app-server']
  if (mode === 'dictation' && provider === 'claude') args = ['--settings','stub-voice-settings.json','--tools','']
  if (mode === 'auth') {
    const status = {
      codex: ['login','status'], claude: ['auth','status','--json'], antigravity: ['usage','--json'],
      opencode: ['auth','list','--format','json'], droid: ['doctor','--auth','--json'], custom: ['--auth-status']
    }
    args = status[provider]
  }
  if (mode === 'models') args = provider === 'codex' ? ['debug', 'models'] : ['models']
  if (mode === 'models' && provider === 'droid') args = ['exec', '--help']
  if (mode === 'terminal' && model && provider === 'droid') throw new Error('Droid: выбери «По умолчанию», открой CLI и укажи модель через /model.')
  if (effort && !/^[a-z0-9-]{1,20}$/.test(effort)) throw Error('Invalid reasoning level')
  if (mode === 'update') args = [provider === 'opencode' ? 'upgrade' : 'update']
  if (mode === 'version') args = ['--version']
  if (model && provider !== 'custom') {
    const variant = effort && (provider === 'antigravity' || provider === 'opencode')
    args.push('--model', variant ? model + (provider === 'opencode' ? '#' : '-') + effort : accelerated && provider==='droid' ? model+'-fast' : model)
  }
  if (accelerated && provider==='claude') args.push('--settings','{"fastMode":true}')
  if (effort && provider === 'codex') args.push('-c', 'model_reasoning_effort=' + effort)
  if (effort && provider === 'claude') args.push('--effort', effort)
  if (effort && provider === 'droid') args.push('--reasoning-effort', effort)
  // Session-only integration. Do not write to the user's global CLI configuration
  // or put the actual bearer token in the command line.
  if (!host && !account.container && !summarize && (mode==='chat' || mode==='app-server') &&
      apiUrl && /^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(apiUrl)) {
    if(provider==='codex') args.push('-c',"mcp_servers.stub_control.url='"+apiUrl+"/mcp'",
      '-c',"mcp_servers.stub_control.bearer_token_env_var='STUB_API_TOKEN'")
    if(provider==='claude') args.push('--mcp-config',JSON.stringify({mcpServers:{stub_control:{
      type:'http',url:apiUrl+'/mcp',headers:{Authorization:'Bearer $'+'{STUB_API_TOKEN}'}
    }}}))
  }
  if (provider === 'codex' && mode === 'chat') {
    if (accelerated) args.push('-c', 'service_tier="priority"')
    if (!summarize) for (const {path} of inputs ?? []) {
      if (/^\.stub-input-[0-9a-f-]{36}\/\d+\.(?:png|jpe?g|webp)$/i.test(path)) args.push('--image='+path)
    }
    args.push('-')
  }
  const overrides: Record<string, string> = {}
  if (mode === 'chat' || mode === 'terminal' || mode === 'dictation') {
    overrides.STUB_HOST = 'STUB'
    if (mode==='chat' && !summarize && session?.id) {
      overrides.STUB_HARNESS = provider
      overrides.STUB_MODEL = model
      overrides.STUB_REASONING = effort
    }
    if (session?.id) overrides.STUB_SESSION_ID = session.id
    if (session?.project) overrides.STUB_PROJECT_ID = session.project
    if (session?.parent) overrides.STUB_PARENT_SESSION_ID = session.parent
  }
  if (profile) {
    if (provider === 'codex') overrides.CODEX_HOME = profile
    if (provider === 'claude') overrides.CLAUDE_CONFIG_DIR = profile
    if (provider === 'custom') overrides.STUB_PROFILE = profile
    if (provider === 'opencode') {
      overrides.XDG_DATA_HOME = profile
      // An already running OpenCode server could otherwise supply its own credentials.
      if (mode !== 'version' && mode !== 'update') args.push('--standalone')
    }
  }
  if (provider === 'custom') overrides.STUB_MODEL = model
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(?:ELECTRON_RUN_AS_NODE|NODE_OPTIONS|NODE_INSPECT_RESUME_ON_START|CSC_(?:LINK|KEY_PASSWORD)|WIN_CSC_(?:LINK|KEY_PASSWORD)|APPLE_(?:APP_SPECIFIC_PASSWORD|API_KEY)|ACTIONS_RUNTIME_TOKEN|ACTIONS_ID_TOKEN_REQUEST_TOKEN|NPM_TOKEN)$/i.test(key)) delete env[key]
  }
  const unset = profile ? ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENCODE_AUTH_CONTENT', 'OPENCODE_DB'] : []
  if (host || account.container) {
    const words = ['env', ...unset.flatMap(k => ['-u', k]), ...Object.entries(overrides).map(([k,v]) => k + '=' + v), account.executable || commands[provider], ...args]
    if (account.container) {
      const file = locate('docker')
      if (!file) throw new Error('Docker CLI not found')
      return { file, args: ['exec', '--interactive', ...(mode === 'terminal' || mode === 'update' ? ['--tty'] : []), '--workdir', account.remoteFolder, account.container, ...words], cwd: undefined, env }
    }
    const binPath = account.executable ? 'PATH=' + posixQuote(posix.dirname(account.executable)) + ':"$PATH" ' : ''
    const command = 'cd ' + posixQuote(account.remoteFolder) + ' && ' + binPath + 'exec ' + words.map(posixQuote).join(' ')
    const ssh = sshTarget(host, account.sshPort, mode === 'terminal' || mode === 'update')
    return { file: ssh.file, args: [...ssh.args, command], cwd: undefined, env }
  }
  for (const key of Object.keys(env)) {
    if (unset.includes(key.toUpperCase()) || Object.hasOwn(overrides, key.toUpperCase())) delete env[key]
  }
  Object.assign(env, overrides)
  const file = account.executable || (provider !== 'custom' && locate(provider))
  if (!file || !existsSync(file)) throw new Error(PROVIDERS[provider] + ' CLI not found')
  if (profile && !statSync(profile, { throwIfNoEntry: false })?.isDirectory()) throw new Error('CLI profile folder not found')
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
    // Use the resolved absolute shim, never search the project directory for an executable.
    if (/[%!\r\n"&|<>^]/.test(file)) throw new Error('Use a native executable for this path')
    const command = '""' + file + '" ' + args.map(arg => arg.startsWith('{"mcpServers":') ? '"'+arg.replaceAll('"','\\"')+'"' : arg === '{"fastMode":true}' ? '"{\\"fastMode\\":true}"' : arg || '""').join(' ') + '"'
    return { file: join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'), args: ['/d', '/v:off', '/s', '/c', command], cwd, env, windowsVerbatimArguments: true }
  }
  return { file, args, cwd, env }
}

function loginConfirmed(provider: ChatProvider, stdout: string, stderr: string): boolean {
  if (provider === 'codex') return /^\s*logged in\b/im.test(stdout + '\n' + stderr)
  const status = JSON.parse(stdout)
  if (provider === 'antigravity') return status.status === 'SUCCESS' && status.command?.name === 'usage'
  if (provider === 'opencode') return Array.isArray(status) && status.some(row => row?.connections?.length > 0)
  if (provider === 'droid') return Array.isArray(status.results) &&
    status.results.some((r: {id: string; status: string}) => r.id === 'auth.credentials' && r.status === 'pass') &&
    !status.results.some((r: {category: string; status: string}) => r.category === 'auth' && r.status === 'fail')
  return status.loggedIn === true
}

export async function signedIn(account: ChatAccount, cwd: string, locate: Parameters<typeof launchSpec>[3], onUsage?:(json:string)=>void): Promise<boolean> {
  let diagnostic = ''
  try {
    const spec = launchSpec(account, '', cwd, locate, 'auth')
    const result = promisify(execFile)(spec.file, spec.args, { ...spec, timeout: 15000, windowsHide: true, maxBuffer: 1024 * 1024 })
    result.child.stdin?.end()
    const { stdout, stderr } = await result
    diagnostic = stdout + '\n' + stderr
    if (!eligibilityDisconnect(account.provider,diagnostic) && loginConfirmed(account.provider,stdout,stderr)) {
      if(account.provider==='antigravity') onUsage?.(stdout)
      return true
    }
  } catch (e) {
    const err = e as { killed?:boolean; code?:string; message?:string; stdout?:string; stderr?:string }
    if (err?.killed) throw Error('STUB_PROFILE_UNAVAILABLE')
    diagnostic = [diagnostic,err?.stdout,err?.stderr,err?.message,err?.code].join('\n')
  }
  // An interrupted probe says nothing about the login. Keep the profile
  // selectable for rechecking, without granting permission to run a task.
  if (eligibilityDisconnect(account.provider,diagnostic)) throw Error('STUB_ELIGIBILITY_DISCONNECTED')
  if (/\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|ENOTFOUND)\b|timed out|deadline exceeded|service unavailable|bad gateway|fetch failed/i.test(diagnostic)) throw Error('STUB_PROFILE_UNAVAILABLE')
  return false
}

const effortOrder = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
const safeLevel = (value: string): boolean => /^[a-z0-9-]{1,20}$/.test(value)

export async function withCodexAppServer<T>(
  account: ChatAccount, cwd: string, locate: Parameters<typeof launchSpec>[3],
  use: (request: <R>(method: string, params: object) => Promise<R>) => Promise<T>
): Promise<T> {
  const spec = launchSpec(account, '', cwd, locate, 'app-server')
  const child = spawn(spec.file, spec.args, { ...spec, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'ignore'] })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const stream = lines[Symbol.asyncIterator]()
  let nextId = 0
  let received = 0
  let failure = 'Codex app-server closed before replying'
  const timeout = setTimeout(() => {
    failure = 'Codex app-server timed out'
    lines.close()
    killTree(child)
  }, 15000)
  child.on('error', () => lines.close())
  child.stdin.on('error', () => lines.close())
  const send = (packet: object) => child.stdin.write(JSON.stringify(packet) + '\n')
  async function request<R>(method: string, params: object): Promise<R> {
    const id = ++nextId
    send({ id, method, params })
    for (let row = await stream.next(); !row.done; row = await stream.next()) {
      received += Buffer.byteLength(row.value)
      if (received > MAX_OUTPUT) throw Error('Codex app-server response is too large')
      let packet
      try { packet = JSON.parse(row.value) } catch { continue }
      if (packet?.id !== id) continue
      if (packet.error || !Object.hasOwn(packet, 'result')) throw Error('Codex app-server request failed: ' + method)
      return packet.result as R
    }
    throw Error(failure)
  }
  try {
    await request('initialize', { clientInfo: { name: 'stub', title: 'STUB', version: '1' } })
    send({ method: 'initialized' })
    return await use(request)
  } finally {
    clearTimeout(timeout)
    lines.close()
    child.stdin.end()
    setTimeout(() => killTree(child), 500).unref()
  }
}

function codexFast(speeds?: string[], tiers?: {id:string}[]): boolean {
  return speeds?.includes('fast') || !!tiers?.some(t=>t.id==='priority' || t.id==='fast')
}

async function codexCatalog(account: ChatAccount, cwd: string, locate: Parameters<typeof launchSpec>[3]): Promise<ChatModel[]> {
  type Entry = { isDefault?:boolean; additionalSpeedTiers?: string[]; serviceTiers?: {id:string}[]; id: string; model?: string; displayName?: string; hidden?: boolean; supportedReasoningEfforts?: { reasoningEffort: string }[]; defaultReasoningEffort?: string }
  return withCodexAppServer(account, cwd, locate, async request => {
    const models = new Map<string, ChatModel>()
    const cursors = new Set<string>()
    let cursor: string | null = null
    do {
      const page: { data: Entry[]; nextCursor: string | null } = await request('model/list', { cursor, includeHidden: false })
      if (!Array.isArray(page?.data)) throw Error('Invalid Codex model catalog')
      for (const entry of page.data) {
        const id = entry?.model || entry?.id
        if (typeof id !== 'string' || !id || !validModel(id) || entry.hidden) continue
        const fast = codexFast(entry.additionalSpeedTiers,entry.serviceTiers)
        models.set(id, { id, ...(entry.isDefault ? {isDefault:true} : {}), ...(fast ? {fast:true} : {}), label: entry.displayName || id, levels: (entry.supportedReasoningEfforts || []).map(x => x.reasoningEffort).filter(safeLevel), defaultLevel: entry.defaultReasoningEffort })
      }
      cursor = page.nextCursor
      if (cursor && cursors.has(cursor)) throw Error('Invalid Codex catalog cursor')
      if (cursor) cursors.add(cursor)
    } while (cursor)
    return [...models.values()]
  })
}
function effortRank(value: string): number {
  const index = effortOrder.indexOf(value.toLowerCase().replace(/[-_ ]/g, ''))
  return index < 0 ? effortOrder.length : index
}

export async function modelCatalog(account: ChatAccount, cwd: string, locate: Parameters<typeof launchSpec>[3]): Promise<ChatModel[]> {
  const models = await readModelCatalog(account, cwd, locate)
  for (const model of models) model.levels.sort((a, b) => effortRank(a) - effortRank(b))
  return models
}

async function readModelCatalog(account: ChatAccount, cwd: string, locate: Parameters<typeof launchSpec>[3]): Promise<ChatModel[]> {
  if (account.provider === 'claude') {
    const catalog: ChatModel[] = ['sonnet','opus','haiku'].map(id => ({
      id, label: id, levels: id === 'haiku' ? [] : ['low','medium','high','xhigh','max']
    }))
    const fast = !!account.host || !!account.container || process.env.CLAUDE_CODE_DISABLE_FAST_MODE!=='1'
    // Keep the alias picker functional when an older CLI cannot report its version.
    try {
      const spec = launchSpec(account,'',cwd,locate,'version')
      const run = promisify(execFile)(spec.file,spec.args,{...spec,timeout:8000,windowsHide:true,maxBuffer:65536})
      run.child.stdin?.end()
      const {stdout,stderr} = await run
      const match = (stdout+' '+stderr).match(/\b(\d+)\.(\d+)\.(\d+)\b/)
      if (match) {
        const [major,minor,patch] = match.slice(1).map(Number)
        for (const [id,minPatch] of claudeFastVersions) {
          if (major<2 || (major===2 && (minor<1 || (minor===1 && patch<minPatch)))) continue
          const entry = catalog.find(m=>m.id===id)
          if (entry) entry.fast = fast
          else catalog.push({id,label:id,levels:id.startsWith('claude-opus-') ? [...catalog.find(m=>m.id==='opus')!.levels] : [],fast})
        }
      }
    } catch { /* Do not advertise acceleration without a known version. */ }
    return catalog
  }
  if (account.provider === 'custom') return []
  if (account.provider === 'codex') {
    // Older CLIs may only support the raw catalog command.
    try { return await codexCatalog(account, cwd, locate) } catch { /* Try the raw catalog. */ }
  }
  const spec = launchSpec(account, '', cwd, locate, 'models')
  const result = promisify(execFile)(spec.file, spec.args, { ...spec, timeout: 15000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 })
  result.child.stdin?.end()
  const { stdout } = await result
  if (account.provider === 'codex') {
    type Entry = {additional_speed_tiers?:string[]; service_tiers?:{id:string}[]; slug: string; display_name?: string; visibility?: string; supported_reasoning_levels?: {effort: string}[]; default_reasoning_level?: string}
    return (JSON.parse(stdout).models as Entry[]).filter(m => m.visibility !== 'hide' && m.slug && validModel(m.slug))
      .map(m => ({ id: m.slug, ...(codexFast(m.additional_speed_tiers,m.service_tiers) ? {fast:true} : {}), label: m.display_name || m.slug, levels: (m.supported_reasoning_levels || []).map(x => x.effort).filter(safeLevel), defaultLevel: m.default_reasoning_level }))
  }
  const catalog = new Map<string, ChatModel>()
  let reading = false
  for (const raw of stdout.split(/\r?\n/)) {
    if (account.provider === 'droid') {
      if (/^[A-Za-z].*:\s*$/.test(raw)) { reading = /^(Available|Custom) Models:/i.test(raw); continue }
      const detail = raw.match(/^\s*-\s*(.+?):.*?supported:\s*\[([^\]]+)\].*?default:\s*([\w-]+)/i)
      if (detail) {
        const entry = [...catalog.values()].find(m => m.label === detail[1])
        if (entry && /supports reasoning:\s*yes/i.test(raw)) { entry.levels = detail[2].split(',').map(s => s.trim()).filter(safeLevel); entry.defaultLevel = detail[3] }
      } else if (reading) {
        const match = raw.trim().match(/^(\S+)\s+(.+)$/)
        if (match && validModel(match[1])) {
          const label = match[2].trim()
          const isDefault = /\s+\(default\)$/i.test(label)
          catalog.set(match[1], {id: match[1], label: label.replace(/\s+\(default\)$/i,''), ...(isDefault ? {isDefault:true} : {}), levels: []})
        }
      }
      continue
    }
    const [token, title] = raw.trim().split('\t')
    if (!token || !validModel(token)) continue
    const variant = account.provider === 'antigravity' ? token.match(/^(.+?)-(low|medium|high|x-?high|max|ultra|minimal|off|none)$/i) : token.match(/^(.+)#([a-z0-9-]+)$/)
    const id = variant?.[1] || token
    const label = variant ? title?.replace(/\s*\((?:low|medium|high|x[- ]?high|max|ultra|minimal|off|none)\)$/i,'') : title
    const entry = catalog.get(id) || { id, label: label || id, levels: [] as string[] }
    if (variant && !entry.levels.includes(variant[2])) entry.levels.push(variant[2])
    if (variant) entry.defaultLevel = entry.levels.includes('medium') ? 'medium' : entry.levels[0]
    catalog.set(id, entry)
  }
  if (account.provider==='droid') {
    // Droid publishes separate IDs for accelerated variants. Pair only
    // explicitly advertised, current models with compatible reasoning levels.
    for (const model of catalog.values()) {
      const variant = catalog.get(model.id+'-fast')
      if (variant && /\bFast Mode\b/i.test(variant.label) && !/\bDeprecated\b/i.test(variant.label)
        && model.levels.every(level=>variant.levels.includes(level))) model.fast = true
    }
  }
  return [...catalog.values()]
}

export async function listModels(account: ChatAccount, cwd: string, locate: Parameters<typeof launchSpec>[3]): Promise<string[]> {
  return (await modelCatalog(account,cwd,locate)).flatMap(m => account.provider === 'antigravity' && m.levels.length ? m.levels.map(l => m.id + '-' + l) : [m.id])
}

export function killTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  const fallback = () => {
    try { if (child.exitCode === null && child.signalCode === null && !child.killed) child.kill() }
    catch { console.warn('Could not stop agent process') }
  }
  if (process.platform === 'win32') {
    const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
    spawn(taskkill, ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      .once('error', fallback).once('exit', code => { if (code !== 0) fallback() })
  } else {
    try { process.kill(-child.pid, 'SIGKILL') } catch { fallback() }
  }
}

export function runChat(spec: ReturnType<typeof launchSpec>, provider: ChatProvider, prompt: string, signal: AbortSignal, update: (reply: string, steps?: ChatStep[], usage?: import('../shared/chat').ChatUsage) => void, track?: (pid:number)=>AgentJob|null, idleMs = 60 * 60000): Promise<void> {
  signal.throwIfAborted()
  const input = provider === 'antigravity' ? JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n' : prompt
  const streamed = provider !== 'custom'
  return new Promise((resolve, reject) => {
    const child = spawn(spec.file, spec.args, { ...spec, windowsHide: true, detached: process.platform !== 'win32', stdio: 'pipe' })
    let job: AgentJob | null | undefined
    const parser = streamed ? new ChatStreamParser(provider) : null
    let reply = '', pending = '', diagnostic = '', failure = '', size = 0
    let stopping = false, settled = false
    let grace: NodeJS.Timeout | undefined
    const finish = (code: number | null, exitSignal?: NodeJS.Signals | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(grace)
      signal.removeEventListener('abort', stop)
      try { job?.close() } catch { console.warn('Could not close agent job') }
      try {
        if (parser) {
          if (pending) parser.feedLine(pending)
          failure ||= parser.failure
          parser.finishSteps(code !== 0 || Boolean(failure) || signal.aborted)
          const snap = parser.snapshot()
          reply = snap.reply
          update(reply.trim(), snap.steps, parser.usage)
        } else update(reply.trim())
      } catch { failure ||= 'Unexpected CLI output format' }
      if (!signal.aborted && code === 0 && !failure && reply.trim()) return resolve()
      const fallback = exitSignal ? 'Agent terminated: ' + exitSignal :
        code ? 'Agent exited with code ' + code : 'Agent returned no answer'
      const detail = (!failure || failure === 'Antigravity failed' || failure === 'Unexpected CLI output format') && eligibilityDisconnect(provider,diagnostic)
        ? diagnostic.trim() : failure || diagnostic.trim() || fallback
      // A silent crash can happen after an action. Do not treat it like a
      // missing executable or a confirmed rejection before the task started.
      const unexplainedExit = !failure && !eligibilityDisconnect(provider,detail) && !contextLengthExceeded(detail)
      const uncertain = !!child.pid && (stopping || !!exitSignal || unexplainedExit)
      reject(Object.assign(new Error(signal.aborted ? 'Stopped' : detail), { started: !!parser?.started || uncertain }))
    }
    // Let close drain the final bytes, but a descendant holding an inherited
    // pipe must not keep an exited agent in the queue until the idle timeout.
    const awaitClose = (ms: number, code: number | null, exitSignal?: NodeJS.Signals | null): void => {
      clearTimeout(timer)
      clearTimeout(grace)
      grace = setTimeout(() => {
        child.stdin.destroy()
        child.stdout.destroy()
        child.stderr.destroy()
        child.unref()
        finish(code,exitSignal)
      }, ms)
    }
    const stop = (): void => {
      if (stopping || settled) return
      stopping = true
      awaitClose(5000,null)
      try { if (job?.terminate()) return } catch { /* fall back to OS termination */ }
      try { killTree(child) } catch { console.warn('Could not stop agent process') }
    }
    const fail = (message: string): void => {
      failure ||= message
      stop()
    }
    signal.addEventListener('abort', stop, { once: true })
    const timer = setTimeout(() => fail('Agent timed out'), idleMs)
    child.on('error', e => fail(e.message))
    child.stdout.on('error', e => fail(e.message))
    child.stderr.on('error', e => fail(e.message))
    child.stdin.on('error', e => fail(e.message))
    child.once('exit', (code,exitSignal) => {
      if (!stopping && !settled) awaitClose(1500,code,exitSignal)
    })
    child.once('close', finish)
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (stopping || settled) return
      size += Buffer.byteLength(chunk)
      if (size > MAX_OUTPUT) return fail('Agent output exceeded 16 MiB')
      if (!grace) timer.refresh()
      try {
        if (parser) {
          const lines = (pending + chunk).split('\n')
          pending = lines.pop()!
          for (const text of lines) parser.feedLine(text)
          const snap = parser.snapshot()
          reply = snap.reply
          update(reply, snap.steps, parser.usage)
        } else {
          reply += chunk
          update(reply)
        }
      } catch { fail('Unexpected CLI output format') }
    })
    child.stderr.setEncoding('utf8').on('data', (s: string) => {
      if (settled) return
      if (!grace) timer.refresh()
      diagnostic = (diagnostic + s).slice(-2000)
    })
    try {
      if (child.pid) job = track?.(child.pid)
      child.stdin.end(input)
    } catch (e) { fail(e instanceof Error ? e.message : 'Agent startup failed') }
  })
}
