import { EDITORS, type CliKind } from './harnesses'
// Shared contract between main, preload and renderer.
// Owned by the architect. Do not change shapes without updating both sides.

export type TicketStatus = 'todo' | 'doing' | 'done'

export interface SendRecord {
  targetId: string
  targetName: string
  at: number // epoch ms
  verified: boolean // true = paste confirmed by UI Automation or by the user
  submitted: boolean // Enter was pressed after paste
  windowTitle?: string // window the ticket landed in, when dragged out of STUB
  prompt?: string // start of the text as sent, without whitespace: how its session is recognised
  connection?: string // named CLI profile, with its own local or remote sessions
  terminal?: boolean // sent into one of STUB's own terminals; only these move to Done by themselves
}

/** Which chat of an app a project's tickets go to. title null: a new session in that section. */
export interface ChatBinding {
  group: string
  title: string | null
}

export interface ChatList {
  found: boolean // the app has a window
  supported: boolean // false: choosing a chat is not available on this system
  chats: { group: string; title: string }[]
  groups: string[]
}

export interface Project {
  id: string
  name: string
  chats?: Record<string, ChatBinding> // by harness target id
  folder?: string // where the project's terminals open
  repo?: string // the GitHub repository the project works with
  terminals?: TerminalKind[] // which terminals the project keeps open, in order; they start by themselves
  doneUnseen?: number // tickets that went to Done by themselves since the project was last looked at
}

export type TerminalKind = CliKind | 'shell'

export interface TicketImage {
  id: string // full picture lives in the database
  thumb: string // small JPEG as a data: URL
  width: number
  height: number
}

export interface Ticket {
  id: string // crypto.randomUUID()
  projectId: string
  key: string // human key, e.g. "T-014" (sequential, from AppData.seq)
  title: string
  body: string
  status: TicketStatus
  order: number // sort order inside its lane (ascending)
  source: 'voice' | 'manual'
  createdAt: number
  updatedAt: number
  sentTo: SendRecord[]
  images?: TicketImage[]
  agentOff?: boolean // the user put it back in progress by hand, so its session no longer moves it
  dueAt?: number
  remindBefore?: number // minutes before dueAt, follows rescheduling
  startedAt?: number // epoch ms it last went into "doing"; older tickets fall back to their last send
}

/** How the session working on a sent ticket is going. */
export interface AgentStatus {
  state: 'working' | 'waiting' | 'finished'
  reason?: 'question' | 'permission' | 'error' | 'stopped' // why it waits
}

export interface AgentWatch {
  ticketId: string
  sentAt: number
  key: string // SendRecord.prompt
  cwd?: string // terminal sends: the project folder, so only sessions that ran there can match
}

export interface HarnessTarget {
  id: string
  name: string // "Claude Code"
  glyph: string // 2-3 letters shown in the socket when the target has no brand logo, e.g. "CC"
  processNames: string[] // process names without .exe (Windows) or app names (macOS), case-insensitive, e.g. ["claude"]
  titleIncludes?: string // optional case-insensitive substring of the window title
  submit: boolean // press Enter after a verified paste
  builtin: boolean
}

export interface LimitWindow {
  kind: 'five_hour' | 'weekly'
  usedPercent: number // 0-100
  resetsAt: number | null // epoch ms
}

export interface HarnessLimits {
  status: 'ok' | 'signin' | 'error' | 'none' // signin: needs STUB's own login; none: this harness is not available here
  windows: LimitWindow[]
  note?: string
}

export interface UpdateState {
  status: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'installing' | 'ready' | 'error'
  current: string // running version
  version?: string // the new one
  percent?: number
  message?: string
}

/** The model that re-hears a finished dictation. It is never the live recognizer. */
export const REFINE_MODEL_ID = 'gigaam-v3'

export interface ModelJob {
  phase: 'download' | 'unpack'
  received: number
  total: number
}

export interface ModelItem {
  id: string
  name: string
  langs: string[]
  note: string
  bytes: number
  version: string // newest known
  installed: { dir: string; version: string } | null
  updateAvailable: boolean
  job: ModelJob | null
  recommended?: boolean
  accuracy?: number // % of words right on Russian speech, measured
  speed?: number // % of the fastest model's speed, measured
}

export interface ModelsState {
  items: ModelItem[]
  external: { dir: string; name: string }[] // found in other apps, never changed by STUB
  online: boolean // false: GitHub could not be asked, so versions are the built-in ones
}

export interface ModelEvent {
  id: string
  job: ModelJob | null // null: finished, one way or another
  doneDir?: string
  replacesDir?: string | null
  error?: string
}

export interface DeletedTicket {
  ticket: Ticket
  deletedAt: number // epoch ms
}

export type TaskProcessor = 'codex' | 'claude'
export interface TaskRequest {
  provider: TaskProcessor
  text: string
  language: 'ru' | 'en'
  previous: string
  lastKey: string | null
  tickets: Pick<Ticket, 'key' | 'title' | 'dueAt' | 'status'>[]
}
export type TaskCommand =
  | { action: 'create'; title: string; body: string; dueAt?: number; remindBefore?: number }
  | { action: 'reschedule'; key: string; dueAt: number }
  | { action: 'complete'; key: string }
  | { action: 'remind'; key: string; minutes: number }
  | { action: 'list'; day: string }
  | { action: 'clarify'; question: string }

export interface AppSettings {
  hiddenTargets?: string[]
  taskProcessor: 'off' | TaskProcessor
  taskVoice: 'local' | 'openai'
  theme: 'paper' | 'carbon' // light / dark
  uiLanguage: 'ru' | 'en'
  hotkey: string // GLOBAL dictation hotkey (works from any app), Electron accelerator, default "Control+Alt+T"
  voiceKey: string // IN-APP dictation shortcut (only while STUB is focused), accelerator format, default "Control+N"
  micDeviceId: string // '' = system default
  language: string // 'auto' | 'ru' | 'en' ... passed to the ASR stream
  modelDir: string // '' = auto-detect from Beautiful Voice
  returnFocus: boolean // bring STUB back to front after sending to a harness
  doneSound: boolean // chime when a ticket reaches Done
  refine: boolean // re-hear a finished dictation with the refine model, if it is installed
  replacements: string // one "what = with what" per line, see lib/replacements.ts
  targets: HarnessTarget[]
}

export interface AppData {
  /** Renderer baseline for rebasing saves racing an incoming sync. Never persisted. */
  base?: Pick<AppData,'projects'|'tickets'|'seq'|'activeProjectId'>
  version: 1
  seq: number // last used ticket number
  tickets: Ticket[]
  projects: Project[] // never empty
  activeProjectId: string
  settings: AppSettings
}

export type AsrState = 'loading' | 'ready' | 'listening' | 'finishing' | 'no-model' | 'error'

export interface AsrResult {
  text: string // the live recognizer's final text
  refined: string // the second pass; '' when there is none to trust
}

export interface AsrStatus {
  state: AsrState
  modelName: string // e.g. "nemotron-3.5-asr-streaming"
  modelDir: string
  message?: string
}

export type SendOutcome =
  | 'verified' // text was found in the focused control after paste
  | 'unverified' // pasted, but the focused control could not be read — ask the user
  | 'not-found' // no running window for this target (text left in clipboard)
  | 'focus-failed' // window exists but could not be brought to front (text left in clipboard)
  | 'chat-not-found' // the project's chat could not be opened; nothing pasted (text left in clipboard)
  | 'error'

export interface SendResult {
  outcome: SendOutcome
  submitted: boolean
  windowTitle?: string
  message?: string
}

export interface SendRequest {
  ticketId: string
  target: HarnessTarget
  chat?: ChatBinding // open this chat first; without it the text goes to whichever chat is open
  text: string
  images: string[] // pasted before the text, in order
  returnFocus: boolean
}

/** Paste into whatever window is under the cursor (a ticket dragged out of STUB). */
export interface DropRequest {
  targets: HarnessTarget[] // used to recognise the window; its process may match none of them
  text: string
  images: string[] // pasted before the text, in order
  returnFocus: boolean
}

export interface DropResult {
  outcome: SendOutcome | 'no-window' // no-window: released over STUB itself or the desktop; clipboard untouched
  submitted: boolean
  targetId?: string // matched harness target
  appName?: string // process name of the window, e.g. "claude"
  windowTitle?: string
  message?: string
}

/** submitted: typed and sent with Enter. pasted: typed, Enter left to the user. gone: that terminal is closed. */
export type TerminalPasteResult = 'submitted' | 'pasted' | 'gone'

/** The text pasted into a harness for a ticket. */
export function buildPrompt(t: Pick<Ticket, 'title' | 'body'>): string {
  const title = t.title.trim()
  const body = t.body.trim()
  if (!body) return title
  if (!title || body.toLowerCase().startsWith(title.toLowerCase().replace(/[.…]+$/, ''))) return body
  return `${title}\n\n${body}`
}

const PROMPT_KEY_LENGTH = 200

/** What a session log is searched for. Whitespace goes, since pasting into a terminal changes it. */
export function promptKeyOf(text: string): string {
  return text.replace(/\s+/g, '').slice(0, PROMPT_KEY_LENGTH)
}

export const DEFAULT_TARGETS: HarnessTarget[] = [
  { id: 'claude', name: 'Claude Code', glyph: 'CC', processNames: ['claude'], submit: false, builtin: true },
  { id: 'opencode', name: 'OpenCode', glyph: 'OC', processNames: ['OpenCode'], submit: false, builtin: true },
  // The Codex desktop app's window belongs to ChatGPT.exe; codex.exe is its windowless engine.
  { id: 'codex', name: 'Codex', glyph: 'CX', processNames: ['ChatGPT', 'Codex'], submit: false, builtin: true },
  ...EDITORS.map(([id, name, glyph]) => ({ id, name, glyph, processNames: [name], submit: false, builtin: true }))
]

export const DEFAULT_PROJECT: Project = { id: 'default', name: 'Общий' }

export const DEFAULT_SETTINGS: AppSettings = {
  taskProcessor: 'off',
  taskVoice: 'local',
  theme: 'paper',
  uiLanguage: 'ru',
  hotkey: 'Control+Alt+T',
  voiceKey: 'Control+N',
  micDeviceId: '',
  language: 'auto',
  modelDir: '',
  returnFocus: false,
  doneSound: true,
  refine: false,
  replacements: [
    'клод код = Claude Code',
    'опен код = OpenCode',
    'опенкод* = OpenCode',
    'стаб* = STUB',
    'клод* = Claude',
    'клауд* = Claude',
    'кодекс* = Codex',
    'гитхаб* = GitHub',
    'гидхаб* = GitHub',
    'немотрон* = Nemotron',
    'не матрон = Nemotron',
    'контрол плюс в = Ctrl+V',
    'контроль плюс в = Ctrl+V',
    'контрол плюс вэ = Ctrl+V',
    'контроль плюс вэ = Ctrl+V'
  ].join('\n'),
  targets: DEFAULT_TARGETS
}

/**
 * window.api — exposed by preload via contextBridge.
 * Renderer owns ticket state and persists it through store.save (debounced on the renderer side).
 */
export interface StubApi {
  remote: import('./remote').RemoteApi
  chat: import('./chat').ChatApi
  tasks: {
    notify(title: string, body: string): void
    interpret(request: TaskRequest): Promise<TaskCommand>
    transcribe(samples: Float32Array, language: string): Promise<string>
  }
  store: {
    load(): Promise<AppData>
    save(data: AppData): Promise<void>
    /** Blocks until written; for the moment the window closes. Resolves to false if the write failed. */
    saveNow(data: AppData): boolean
    deleted(): Promise<DeletedTicket[]>
  }
  asr: {
    status(): Promise<AsrStatus>
    /** Open a fresh recognition stream. Rejects if the model is not ready. */
    start(language: string): Promise<void>
    /** 16 kHz mono float32 PCM, roughly 100 ms per call. Fire-and-forget. */
    push(samples: Float32Array): void
    /** Flush, finish the stream and resolve with the final text. */
    stop(): Promise<AsrResult>
    cancel(): void
    onPartial(cb: (text: string) => void): () => void
    onStatus(cb: (s: AsrStatus) => void): () => void
    /** Reload the recognizer (e.g. after settings.modelDir changed). */
    reload(modelDir: string): Promise<AsrStatus>
  }
  harness: {
    send(req: SendRequest): Promise<SendResult>
    /** The chats an app's window shows right now. */
    listChats(target: HarnessTarget): Promise<ChatList>
    sendToCursor(req: DropRequest): Promise<DropResult>
    installed(): Promise<string[]>
    /** Which targets currently have a window. Keyed by target id. */
    detect(targets: HarnessTarget[]): Promise<Record<string, boolean>>
  }
  terminals: {
    /** Which programs can be started here. */
    available(): Promise<Record<TerminalKind, boolean>>
    create(kind: TerminalKind, cwd: string, cols: number, rows: number, projectId: string): Promise<string>
    write(id: string, data: string): void
    resize(id: string, cols: number, rows: number): void
    kill(id: string): void
    /** Types a ticket in; an AI CLI also gets Enter once the text shows in its input, a plain shell never. bracketed: the program takes pasted blocks. */
    paste(id: string, text: string, images: string[], bracketed: boolean): Promise<TerminalPasteResult>
    onData(cb: (id: string, data: string) => void): () => void
    onExit(cb: (id: string, code: number) => void): () => void
    pickFolder(): Promise<string | null>
    /** Clones into a new folder inside `parent` and resolves with its path. */
    clone(url: string, parent: string): Promise<string>
  }
  updates: {
    state(): Promise<UpdateState>
    check(): void
    download(version: string): void
    latestInstaller(): Promise<void>
    /** Restarts into the downloaded version. */
    install(): void
    onChange(cb: (s: UpdateState) => void): () => void
  }
  models: {
    state(): Promise<ModelsState>
    /** Runs in the background; follow it with onEvent. */
    download(id: string): void
    cancel(id: string): void
    remove(dir: string): Promise<void>
    onEvent(cb: (e: ModelEvent) => void): () => void
  }
  images: {
    /** Stores a picture; rejects with a readable message if it cannot be used. */
    add(bytes: Uint8Array): Promise<TicketImage>
    /** The full picture as a data: URL. */
    get(id: string): Promise<string | null>
  }
  agents: {
    /** The tickets to follow; replaces the previous list. */
    watch(list: AgentWatch[]): void
    onStatus(cb: (ticketId: string, status: AgentStatus) => void): () => void
  }
  limits: {
    /** Current plan limits, keyed by harness target id. */
    read(): Promise<Record<string, HarnessLimits>>
    /** Opens the Claude sign-in window; resolves when it closes. */
    signInClaude(): Promise<void>
  }
  clipboard: {
    write(text: string): void
  }
  app: {
    /** Re-register the global dictation hotkey. Resolves false if registration failed. */
    setHotkey(accelerator: string): Promise<boolean>
    /** Fired when the global hotkey is pressed (window is already shown and focused). */
    onHotkey(cb: () => void): () => void
    minimize(): void
    toggleMaximize(): void
    close(): void
    onMaximizedChange(cb: (maximized: boolean) => void): () => void
    /** Opens an https:// link in the default browser; anything else is ignored. */
    openExternal(url: string): void
  }
}

// IPC channel names
export const IPC = {
  remote: 'remote:action',
  remoteChanged: 'remote:changed',
  chatAccounts: 'chat:accounts',
  chatMove: 'chat:move',
  chatFork: 'chat:fork',
  chatSearch: 'chat:search',
  chatBranch: 'chat:branch',
  chatActiveWorker: 'chat:activeWorker',
  chatQuota: 'chat:quota',
  chatImportHistory: 'chat:import-history',
  chatTokens: 'chat:tokens',
  chatQueueChange: 'chat:queueChange',
  chatProjectNotes: 'chat:projectNotes',
  chatReview: 'chat:review',
  chatProjectMode: 'chat:projectMode',
  chatDirect: 'chat:direct',
  chatOverview: 'chat:overview',
  chatTranscribe: 'chat:transcribe',
  chatNativeVoice: 'chat:native-voice',
  chatNativeStatus: 'chat:native-status',
  chatNativeCancel: 'chat:native-cancel',
  chatContextLimit: 'chat:context-limit',
  chatNativeDraft: 'chat:native-draft',
  chatOrganize:'chat:organize', chatRevisions:'chat:revisions',
  chatPin: 'chat:pin',
  chatDelete: 'chat:delete',
  chatCatalog: 'chat:catalog',
  harnessUpdates: 'chat:harness-updates',
  chatThreads: 'chat:threads',
  chatCreateThread: 'chat:create-thread',
  chatSignedIn: 'chat:signed-in',
  chatDiscover: 'chat:discover',
  chatImport: 'chat:import',
  chatSave: 'chat:save-account',
  chatSaveEndpoint: 'chat:save-endpoint',
  chatRemove: 'chat:remove-account',
  chatSide: 'chat:side',
  chatSideState: 'chat:side-state',
  chatBrowse: 'chat:browse',
  chatSync: 'chat:sync',
  chatSynced: 'chat:synced',
  chatFileAction: 'chat:file-action',
  chatHistory: 'chat:history',
  chatModels: 'chat:models',
  chatTerminal: 'chat:terminal',
  chatStart: 'chat:start',
  chatStop: 'chat:stop',
  chatChange: 'chat:change',
  taskNotify: 'task:notify',
  taskInterpret: 'task:interpret',
  taskTranscribe: 'task:transcribe',
  storeLoad: 'store:load',
  storeSave: 'store:save',
  storeSaveNow: 'store:save-now', // ipcRenderer.sendSync
  storeDeleted: 'store:deleted',
  asrStatus: 'asr:status',
  asrStart: 'asr:start',
  asrPush: 'asr:push', // ipcRenderer.send
  asrStop: 'asr:stop',
  asrCancel: 'asr:cancel', // ipcRenderer.send
  asrReload: 'asr:reload',
  asrPartialEvt: 'asr:partial', // main -> renderer
  asrStatusEvt: 'asr:status-evt', // main -> renderer
  harnessSend: 'harness:send',
  harnessDrop: 'harness:drop',
  harnessChats: 'harness:chats',
  harnessInstalled: 'harness:installed',
  harnessDetect: 'harness:detect',
  termAvailable: 'term:available',
  termCreate: 'term:create',
  termWrite: 'term:write', // ipcRenderer.send
  termResize: 'term:resize', // ipcRenderer.send
  termKill: 'term:kill', // ipcRenderer.send
  termPaste: 'term:paste',
  termDataEvt: 'term:data', // main -> renderer
  termExitEvt: 'term:exit', // main -> renderer
  termPickFolder: 'term:pick-folder',
  termClone: 'term:clone',
  updatesState: 'updates:state',
  updatesCheck: 'updates:check', // ipcRenderer.send
  updatesDownload: 'updates:download',
  updatesLatestInstaller: 'updates:latestInstaller',
  updatesInstall: 'updates:install', // ipcRenderer.send
  updatesEvt: 'updates:evt', // main -> renderer
  modelsState: 'models:state',
  modelsDownload: 'models:download', // ipcRenderer.send
  modelsCancel: 'models:cancel', // ipcRenderer.send
  modelsRemove: 'models:remove',
  modelsEvt: 'models:evt', // main -> renderer
  imagesAdd: 'images:add',
  imagesGet: 'images:get',
  agentsWatch: 'agents:watch', // ipcRenderer.send
  agentsStatusEvt: 'agents:status', // main -> renderer
  limitsRead: 'limits:read',
  limitsSignInClaude: 'limits:signin-claude',
  clipboardWrite: 'clipboard:write', // ipcRenderer.send
  appSetHotkey: 'app:set-hotkey',
  appHotkeyEvt: 'app:hotkey', // main -> renderer
  winMinimize: 'win:minimize',
  winToggleMax: 'win:toggle-max',
  winClose: 'win:close',
  winMaxEvt: 'win:max-evt', // main -> renderer
  appOpenExternal: 'app:open-external' // ipcRenderer.send
} as const
