import type {ApiEndpoint, ApiPreset} from './api-endpoints'
export const PROVIDERS = {
  codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity', opencode: 'OpenCode', droid: 'Factory Droid', custom: 'Custom CLI'
} as const
// Commands can arrive split across several stream chunks. Do not copy or
// persist an incomplete tool request as a visible part of a failed reply.
export function visibleReply(text: string): string {
  let out = text
  for (let i=0; i<6; i++) {
    const next = out.replace(/(?:\r?\n|^)STUB_(?:TITLE|FORK|TICKETS|BROWSER)(?:[ \t][^\r\n]*)?(?:\r?\n)?$/, '')
    if (out === next) break
    out = next
  }
  return out
}

export function formatReasoningLevel(level: string): string {
  return level === 'xhigh' ? 'x-high' : level
}

export const WORKER_ERRORS = {
  cancelled: 'Запуск субагента отменён',
  changed: 'Профиль субагента изменился. Выберите его заново.'
}

export type ChatProvider = keyof typeof PROVIDERS

/** No credentials here. The CLI authenticates on the machine on which it runs. */
export interface ChatAccount {
  id: string
  name: string
  provider: ChatProvider
  api?: ApiEndpoint
  apiRevision?: string
  host: string // OpenSSH config alias, empty for this computer
  sshPort?: number
  container?: string // existing Linux container on the Docker host
  muteUpdates?: boolean
  remoteFolder: string
  profile: string // existing CLI configuration directory
  executable: string // optional absolute path to the CLI or a custom stdin/stdout adapter
}

export const supportsDirectoryProfile = (p: ChatProvider): boolean =>
  p === 'codex' || p === 'claude' || p === 'opencode' || p === 'custom'

export function accountEndpoint(account: ChatAccount): string {
  if (account.container) return 'docker/' + account.container
  return account.host && account.sshPort ? account.host + ':' + account.sshPort : account.host
}

export const defaultAccounts = (): ChatAccount[] =>
  (['codex', 'claude', 'antigravity', 'opencode', 'droid'] as const).map(provider => ({
    id: provider, name: PROVIDERS[provider], provider, host: '', remoteFolder: '', executable: '', profile: ''
  }))

export const DEFAULT_CONTEXT_LIMIT = 250000
export function checkContextLimit(value:number):void {
  if (!Number.isSafeInteger(value) || value < 4096 || value > 2000000) throw Error('Порог контекста должен быть от 4 096 до 2 000 000 токенов.')
}
export interface ChatThread {
  contextLimit?: number
  id: string
  projectId: string
  ticketId: string
  title: string
  pinned?: number
  parentId?: string
  brief?: string
  workStatus?: ChatTurn['status']
  workProvider?: ChatProvider
  workApiPreset?: ApiPreset
  workModel?: string
  workReasoning?: string
  workAccountId?: string
  workStartedAt?: number | null
  updated: number
}

export interface ChatStep {
  commentary?: boolean
  id: string
  kind: 'thinking' | 'tool' | 'status'
  title: string
  detail?: string
  output?: string
  status?: 'running' | 'done' | 'error' | 'unknown'
}

export interface ChatUsage { input:number; output:number; usd?:number }
export interface ChatQuota {
  model?:string
  group?:string
  groups?:{name:string; windows:ChatQuota['windows']}[]
  windows:{used:number; minutes?:number; resetsAt?:number}[]
}
export interface AgentOverview {
  jobs:{provider?:ChatProvider;apiPreset?:ApiPreset;model?:string;paused?:boolean;queuePaused?:boolean;activity?:string;updated:number;threadId:string; projectId:string; title:string; agent:string; status:ChatTurn['status']; created:number; elapsedMs?:number; queued:number; parentId:string}[]
  usage:(ChatUsage & {projectId:string; model:string; agent:string; calls:number; priced:number})[]
}

export type Direct={op:'steer';text:string}|{op:'pause'|'resume'}
export interface ChatTurn {
  liveControl?:'active'|'paused'
  clarifications?:string[]
  modelContext?:{used:number;limit:number}
  reviewable?:boolean
  usage?: ChatUsage
  /** Local view only. The agent has stopped and the final database write is pending. */
  savePending?: boolean
  fast?: boolean
  timing?:{submission?:number;waiting?:number;prepared?:number;first?:number;lastActivity?:number;agent?:number}
  elapsedMs?: number
  moved?: boolean
  queuedWorker?: AgentSelection
  queuePaused?:boolean
  /** While this version is being edited, FIFO waits when it reaches the row. */
  queueEditing?:string
  /** Reserved for a live delivery. Never automatically replay this on restart. */
  queueSending?:boolean
  afterSuccess?:boolean
  queuedTarget?: string
  resumable?: boolean
  unsent?: boolean
  naming?: boolean
  retrying?: { attempt: number; total: number }
  workStarted?: boolean
  attachments?: import('./chat-files').ChatFile[]
  steps?: ChatStep[]
  compacting?: boolean
  contextCompacted?: boolean
  kind?: 'subsession-result' | 'continuation'
  reportIds?: string[]
  threadId?: string
  id: string
  ticketId: string
  created: number
  accountId: string
  accountName: string
  executableName?: string
  childId?: string
  childIds?: string[]
  apiPreset?: ApiPreset
  apiRevision?: string
  provider: ChatProvider
  host: string
  model: string
  reasoning?: string
  ticketContext: string
  message: string
  reply: string
  status: 'queued' | 'running' | 'done' | 'error' | 'interrupted'
  error: string
}

export interface ChatModel { isDefault?:boolean; fast?: boolean; id: string; label: string; levels: string[]; defaultLevel?: string }
export interface HarnessUpdate { accountId: string; provider: Exclude<ChatProvider,'custom'>; host: string; name: string; current: string; latest: string; url: string }

// Persistent is a long-running Codex mode. Returning to the model's normal
// setting must never silently reselect it or invent an unsupported level.
export function routineEffort(model?:ChatModel):string {
  if(!model || !model.levels.includes('persistent')) return ''
  return [model.defaultLevel,'medium','low'].find(level=>level && level!=='persistent' && model.levels.includes(level)) || ''
}

export interface AgentSelection { fast?: boolean; accountId: string; model: string; reasoning?: string }

export interface ChatRequest {
  sentAt?:number
  /** Ordinary messages wait their turn by default. Set false to reject a busy chat. */
  enqueue?: boolean
  fast?: boolean
  inputs?: import('./chat-files').ChatInput[]
  retryOf?: string
  worker?: AgentSelection
  contextLimit?: number
  newThreadProject?: string
  threadId?: string
  id: string // generated by the client, stable across delivery retries
  ticketId: string
  accountId: string
  model: string
  reasoning?: string
  message: string
}

export type InternetState = 'off'|'connecting'|'searching'|'unavailable'|'connected'
export interface SyncDevice {
  id: string
  name: string
  system: 'Windows' | 'macOS' | 'Linux' | ''
  via: 'self' | 'lan' | 'internet'
}
export interface SyncStatus {
  deviceList?: SyncDevice[]
  id?: string
  folder?: string
  devices?: number
  internet?: InternetState
  remote?: number
  lanFailed?: boolean
  incomingOnly?: boolean
  addresses?: string[]
  address?: string
  copies?: number
  busy?: boolean
  last?: number
  missing?: number
  error?: string
  locked?: boolean
}
export type SyncAction = 'status' | 'create' | 'join' | 'copy' | 'refresh' | 'leave' | 'address' | 'internet'
export interface ChatSearchHit {
  newChat?:boolean
  insertTicket?:string
  threadId: string
  title: string
  turnId?: string
  snippet?: string
}

export type SideRequest = {action:'web';url:string} | {action:'navigate';url:string} | {action:'file';turn:string;id:string}
  | {action:'layout';x:number;y:number;width:number;height:number}
  | {action:'close'|'hide'|'back'|'forward'|'reload'}

export type ReviewAction={action:'apply'|'revert'|'commit'|'open';path:string;message?:string}
export interface Review {files:{path:string;patch:string;conflict:boolean;state:'pending'|'applied'|'reverted'|'committed'}[];isolated:boolean;partial?:boolean;folder?:string}
export interface ProjectMode { git:boolean;isolate:boolean;interactive:boolean }
export type QueueSend = {id:string; now:'steer'|'interrupt'|'fork'|'start'; activeId:string; expectedMessage:string; expectedEffort?:string}
export type QueueChange = QueueSend | {id:string;effort:string} | {id:string;pause:boolean} | {id:string;afterSuccess:boolean}
  | {id:string;combine:string} | {resume:string[]} | {id:string;before:string}
  | {id:string;edit:'desktop'|'phone'|'cancel';expectedMessage:string;expectedEdit?:string}
  | {id:string;message:string;expectedMessage?:string;expectedEdit?:string}
  | {id:string;remove:true;expectedMessage:string}

// Keep later instructions together with the original prompt when editing or retrying.
export function turnRequestText(turn: Pick<ChatTurn,'message'|'clarifications'>):string {
  return [turn.message,...(turn.clarifications || [])].join('\n\n')
}

// The main process rechecks the exact action the user saw. A finishing turn
// must never turn a clarification into an independent launch or vice versa.
export function queueSendMode(turn:ChatTurn, active:ChatTurn|undefined):Exclude<QueueSend['now'],'fork'>|undefined {
  if(turn.status!=='queued' || turn.queueSending || turn.queueEditing || turn.afterSuccess) return
  if(!active) return 'start'
  if(active.status!=='running' || active.liveControl==='paused') return
  if(active.liveControl==='active' && active.accountId===turn.accountId && active.provider===turn.provider &&
     turn.message.length<=20000) return 'steer'
  return 'interrupt'
}

export function canForkQueued(turn:ChatTurn,active:ChatTurn|undefined,atLimit:boolean):boolean {
  return !atLimit && !turn.apiPreset && !active?.apiPreset && !!queueSendMode(turn,active)
}
export type NoteChange = {auto:boolean} | {remove:string} | {id?:string;text:string;pinned:boolean}
export interface ProjectNotes { auto:boolean; items:{id:string;text:string;pinned:boolean;suggestion?:boolean}[] }

export interface ChatApi {
  quota(id:string,model:string,requested?:boolean):Promise<ChatQuota|null>
  importChat(request:import('./import-flow').ImportAction):Promise<import('./import-flow').ImportResult>
  contextTokens(id:string,draft:string):Promise<number>
  queueChange(thread:string,change:QueueChange):Promise<void>
  projectNotes(project:string,change?:NoteChange):Promise<ProjectNotes>
  review(id:string,action?:ReviewAction):Promise<Review>
  projectMode(project:string,mode?:ProjectMode):Promise<ProjectMode>
  direct(thread:string,turn:string,action:Direct):Promise<void>
  overview():Promise<AgentOverview>
  search(projectId: string, query: string): Promise<ChatSearchHit[]>
  sync(action: SyncAction, invite?: string, folder?: boolean, internet?: boolean): Promise<SyncStatus>
  onSync(cb: () => void): () => void
  browse(url: string): Promise<void>
  sideView(request:SideRequest):Promise<void>
  onSideState(cb:(state:{url:string;failed:boolean})=>void):()=>void
  fileAction(turn: string, id: string, action: 'open' | 'reveal' | 'save' | 'copyFile' | 'copyPath'): Promise<void>
  threads(projectId: string): Promise<ChatThread[]>
  createThread(projectId: string, ticketId?: string): Promise<ChatThread>
  moveThread(id: string, to: string): Promise<void>
  forkThread(parent: string, brief?: string, selection?: AgentSelection, inputs?: ChatRequest['inputs'], moveId?: string): Promise<ChatThread>
  branchThread(thread: string, through: string): Promise<ChatThread>
  transcribe(id: string, samples: Float32Array, language?: string): Promise<string>
  nativeVoice(accountId: string, language?: string): Promise<string>
  nativeStatus(id:string): Promise<{text:string; recording:boolean; ended:boolean}>
  nativeCancel(id:string): Promise<void>
  nativeDraft(terminalId: string): Promise<string>
  setActiveWorker(threadId:string, selection?:AgentSelection): Promise<void>
  setContextLimit(id:string, limit:number): Promise<void>
  organize(id:string,patch:{title:string}|{ticketId:string}):Promise<void>
  revisions(id:string):Promise<{at:number;action:string;title:string;body:string;status:string}[]>
  pinThread(id: string, pinned: boolean): Promise<void>
  deleteThread(id: string): Promise<void>
  catalog(accountId: string): Promise<ChatModel[]>
  harnessUpdates(hidden?: string[]): Promise<HarnessUpdate[]>
  signedIn(id: string): Promise<boolean>
  discover(host: string, port?: number): Promise<ChatAccount[]>
  importAccounts(accounts: ChatAccount[]): Promise<string[]>
  accounts(): Promise<ChatAccount[]>
  models(accountId: string): Promise<string[]>
  terminal(accountId: string, ticketId: string, model: string, reasoning?: string, projectId?: string, update?: boolean): Promise<string>
  saveEndpoint(account:ChatAccount, key:string):Promise<void>
  saveAccount(account: ChatAccount, createProfile?: boolean): Promise<void>
  removeAccount(id: string): Promise<void>
  history(ticketId: string): Promise<ChatTurn[]>
  start(request: ChatRequest): Promise<void>
  stop(ticketId: string, turnId: string, queuedOnly?:boolean): Promise<void>
  onChange(cb: (turn: ChatTurn) => void): () => void
}
