import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC, type AgentStatus, type StubApi } from '@shared/contract'

function subscribe<T extends unknown[]>(channel: string, cb: (...args: T) => void): () => void {
  const handler = (_e: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as T))
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api: StubApi = {
  remote: {
    action: action => ipcRenderer.invoke(IPC.remote,action),
    onChange: cb => subscribe<[import('../shared/remote').RemoteStatus]>(IPC.remoteChanged,cb)
  },
  chat: {
    sync: (action,invite,folder,internet) => ipcRenderer.invoke(IPC.chatSync,action,invite,folder,internet),
    onSync: cb => subscribe<[]>(IPC.chatSynced,cb),
    sideView: request => ipcRenderer.invoke(IPC.chatSide,request),
    onSideState: cb => subscribe<[Parameters<typeof cb>[0]]>(IPC.chatSideState,cb),
    browse: url => ipcRenderer.invoke(IPC.chatBrowse, url),
    fileAction: (turn,id,action) => ipcRenderer.invoke(IPC.chatFileAction,turn,id,action),
    moveThread: (id,to) => ipcRenderer.invoke(IPC.chatMove,id,to),
    forkThread: (id,brief,selection,inputs,moveId) => ipcRenderer.invoke(IPC.chatFork,id,brief,selection,inputs,moveId),
    search: (project,query) => ipcRenderer.invoke(IPC.chatSearch,project,query),
    branchThread: (id,through) => ipcRenderer.invoke(IPC.chatBranch,id,through),
    quota: (id,model,requested) => ipcRenderer.invoke(IPC.chatQuota,id,model,requested),
    importChat: request => ipcRenderer.invoke(IPC.chatImportHistory,request),
    contextTokens: (id,draft) => ipcRenderer.invoke(IPC.chatTokens,id,draft),
    queueChange: (...args) => ipcRenderer.invoke(IPC.chatQueueChange,...args),
    projectNotes: (...args) => ipcRenderer.invoke(IPC.chatProjectNotes,...args),
    review: (...args) => ipcRenderer.invoke(IPC.chatReview,...args),
    projectMode: (...args) => ipcRenderer.invoke(IPC.chatProjectMode,...args),
    direct: (...args) => ipcRenderer.invoke(IPC.chatDirect,...args),
    overview: () => ipcRenderer.invoke(IPC.chatOverview),
    transcribe: (id,samples,language) => ipcRenderer.invoke(IPC.chatTranscribe,id,samples,language),
    nativeVoice: (id,language) => ipcRenderer.invoke(IPC.chatNativeVoice,id,language),
    nativeStatus: id => ipcRenderer.invoke(IPC.chatNativeStatus,id),
    nativeCancel: id => ipcRenderer.invoke(IPC.chatNativeCancel,id),
    setActiveWorker: (id,selection) => ipcRenderer.invoke(IPC.chatActiveWorker,id,selection),
    setContextLimit: (id,limit) => ipcRenderer.invoke(IPC.chatContextLimit,id,limit),
    nativeDraft: id => ipcRenderer.invoke(IPC.chatNativeDraft,id),
    organize: (id,patch)=>ipcRenderer.invoke(IPC.chatOrganize,id,patch),
    revisions: id=>ipcRenderer.invoke(IPC.chatRevisions,id),
    pinThread: (id, pinned) => ipcRenderer.invoke(IPC.chatPin, id, pinned),
    deleteThread: id => ipcRenderer.invoke(IPC.chatDelete, id),
    catalog: id => ipcRenderer.invoke(IPC.chatCatalog, id),
    harnessUpdates: hidden => ipcRenderer.invoke(IPC.harnessUpdates,hidden),
    threads: project => ipcRenderer.invoke(IPC.chatThreads, project),
    createThread: (project, ticket) => ipcRenderer.invoke(IPC.chatCreateThread, project, ticket),
    signedIn: id => ipcRenderer.invoke(IPC.chatSignedIn, id),
    accounts: () => ipcRenderer.invoke(IPC.chatAccounts),
    discover: (host, port) => ipcRenderer.invoke(IPC.chatDiscover, host, port),
    importAccounts: accounts => ipcRenderer.invoke(IPC.chatImport, accounts),
    models: id => ipcRenderer.invoke(IPC.chatModels, id),
    terminal: (id, ticket, model, effort, project, update) => ipcRenderer.invoke(IPC.chatTerminal, id, ticket, model, effort, project, update),
    saveEndpoint: (account, key) => ipcRenderer.invoke(IPC.chatSaveEndpoint, account, key),
    saveAccount: (account, createProfile) => ipcRenderer.invoke(IPC.chatSave, account, createProfile),
    removeAccount: id => ipcRenderer.invoke(IPC.chatRemove, id),
    history: ticket => ipcRenderer.invoke(IPC.chatHistory, ticket),
    start: request => ipcRenderer.invoke(IPC.chatStart, request),
    stop: (ticket, turn, queuedOnly) => ipcRenderer.invoke(IPC.chatStop, ticket, turn, queuedOnly),
    onChange: cb => subscribe<[Parameters<typeof cb>[0]]>(IPC.chatChange, cb)
  },
  tasks: {
    notify: (title, body) => ipcRenderer.send(IPC.taskNotify, title, body),
    interpret: (request) => ipcRenderer.invoke(IPC.taskInterpret, request),
    transcribe: (samples, language) => ipcRenderer.invoke(IPC.taskTranscribe, samples, language)
  },
  store: {
    load: () => ipcRenderer.invoke(IPC.storeLoad),
    save: (data) => ipcRenderer.invoke(IPC.storeSave, data),
    saveNow: (data) => ipcRenderer.sendSync(IPC.storeSaveNow, data) as boolean,
    deleted: () => ipcRenderer.invoke(IPC.storeDeleted)
  },
  asr: {
    status: () => ipcRenderer.invoke(IPC.asrStatus),
    start: (language) => ipcRenderer.invoke(IPC.asrStart, language),
    push: (samples) => ipcRenderer.send(IPC.asrPush, samples),
    stop: () => ipcRenderer.invoke(IPC.asrStop),
    cancel: () => ipcRenderer.send(IPC.asrCancel),
    onPartial: (cb) => subscribe<[string]>(IPC.asrPartialEvt, cb),
    onStatus: (cb) => subscribe<[Parameters<typeof cb>[0]]>(IPC.asrStatusEvt, cb),
    reload: (modelDir) => ipcRenderer.invoke(IPC.asrReload, modelDir)
  },
  harness: {
    installed: () => ipcRenderer.invoke(IPC.harnessInstalled),
    send: (req) => ipcRenderer.invoke(IPC.harnessSend, req),
    listChats: (target) => ipcRenderer.invoke(IPC.harnessChats, target),
    sendToCursor: (req) => ipcRenderer.invoke(IPC.harnessDrop, req),
    detect: (targets) => ipcRenderer.invoke(IPC.harnessDetect, targets)
  },
  terminals: {
    available: () => ipcRenderer.invoke(IPC.termAvailable),
    create: (kind, cwd, cols, rows, projectId) => ipcRenderer.invoke(IPC.termCreate, kind, cwd, cols, rows, projectId),
    write: (id, data) => ipcRenderer.send(IPC.termWrite, id, data),
    resize: (id, cols, rows) => ipcRenderer.send(IPC.termResize, id, cols, rows),
    kill: (id) => ipcRenderer.send(IPC.termKill, id),
    paste: (id, text, images, bracketed) => ipcRenderer.invoke(IPC.termPaste, id, text, images, bracketed),
    onData: (cb) => subscribe<[string, string]>(IPC.termDataEvt, cb),
    onExit: (cb) => subscribe<[string, number]>(IPC.termExitEvt, cb),
    pickFolder: () => ipcRenderer.invoke(IPC.termPickFolder),
    clone: (url, parent) => ipcRenderer.invoke(IPC.termClone, url, parent)
  },
  updates: {
    state: () => ipcRenderer.invoke(IPC.updatesState),
    check: () => ipcRenderer.send(IPC.updatesCheck),
    download: (version) => ipcRenderer.send(IPC.updatesDownload, version),
    latestInstaller: () => ipcRenderer.invoke(IPC.updatesLatestInstaller),
    install: () => ipcRenderer.send(IPC.updatesInstall),
    onChange: (cb) => subscribe<[Parameters<typeof cb>[0]]>(IPC.updatesEvt, cb)
  },
  models: {
    state: () => ipcRenderer.invoke(IPC.modelsState),
    download: (id) => ipcRenderer.send(IPC.modelsDownload, id),
    cancel: (id) => ipcRenderer.send(IPC.modelsCancel, id),
    remove: (dir) => ipcRenderer.invoke(IPC.modelsRemove, dir),
    onEvent: (cb) => subscribe<[Parameters<typeof cb>[0]]>(IPC.modelsEvt, cb)
  },
  images: {
    add: (bytes) => ipcRenderer.invoke(IPC.imagesAdd, bytes),
    get: (id) => ipcRenderer.invoke(IPC.imagesGet, id)
  },
  agents: {
    watch: (list) => ipcRenderer.send(IPC.agentsWatch, list),
    onStatus: (cb) => subscribe<[string, AgentStatus]>(IPC.agentsStatusEvt, cb)
  },
  limits: {
    read: () => ipcRenderer.invoke(IPC.limitsRead),
    signInClaude: () => ipcRenderer.invoke(IPC.limitsSignInClaude)
  },
  clipboard: {
    write: (text) => ipcRenderer.send(IPC.clipboardWrite, text)
  },
  app: {
    setHotkey: (accelerator) => ipcRenderer.invoke(IPC.appSetHotkey, accelerator),
    onHotkey: (cb) => subscribe<[]>(IPC.appHotkeyEvt, cb),
    minimize: () => ipcRenderer.send(IPC.winMinimize),
    toggleMaximize: () => ipcRenderer.send(IPC.winToggleMax),
    close: () => ipcRenderer.send(IPC.winClose),
    onMaximizedChange: (cb) => subscribe<[boolean]>(IPC.winMaxEvt, cb),
    openExternal: (url) => ipcRenderer.send(IPC.appOpenExternal, url)
  }
}

contextBridge.exposeInMainWorld('api', api)
