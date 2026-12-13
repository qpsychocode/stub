import { safeStorage, app, BrowserWindow, Notification, clipboard, dialog, globalShortcut, ipcMain as electronIpc, protocol, session, shell } from 'electron'
import { rendererPolicy } from './renderer-policy'
import { interactiveImages, runInteractive } from './chat-interactive'
import { Reviews } from './chat-review'
import { sideView } from './chat-side'
import { agentTools } from './agent-tools'
import { browseChat } from './chat-browser'
import { captureChatFiles, fileAction, registerChatMedia, removeChatFile } from './chat-files'
import { ChatInputs } from './chat-inputs'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { webAddress } from '../shared/chat-files'
import { pathToFileURL } from 'node:url'
import { installedHarnesses } from './desktop-discovery'
import { PROVIDERS, type ChatAccount } from '@shared/chat'
import { API_PRESETS } from '../shared/api-endpoints'
import { ApiAccounts } from './api-accounts'
import { apiCatalog, apiChat } from './api-chat'
import { harnessUpdates } from './harness-updates'
import { ImportFlow } from './import-flow'
import { signedIn, modelCatalog } from './chat-runner'
import { workerLabel, type ChooseWorker } from './chat-workers'
import { TicketApi } from './ticket-api'
import { desktopRemote } from './remote'
import { ChatService } from './chat-service'
import { SyncAccount } from './sync-account'
import { discoverAccounts } from './chat-discovery'
import { launchSpec, runChat, listModels, createLocalProfile } from './chat-runner'
import { trackAgent } from './native-core'
import { buildPrompt, type Project, type Ticket } from '@shared/contract'
import { findChatCli, spawnTerminal } from './terminals'
import { IPC, type AgentWatch, type AppData, type AsrStatus, type HarnessTarget, type DropRequest, type SendRequest, type TerminalKind } from '@shared/contract'
import { interpretTask, transcribeTask } from './task-commands'
import { profileQuota, rememberQuota } from './chat-usage'
import { transcribeCodex } from './chat-speech'
import { closeNativeSessions, cancelNative, nativeDictation, nativeStatus, readNativeDraft } from './native-dictation'
import { AgentWatcher } from './agents'
import { AsrManager } from './asr'
import { Harness } from './harness'
import { addImage, imageDataUrl } from './images'
import { readLimits, signInClaude } from './limits'
import { cancelDownload, modelsState, refineModelDir, removeModel, startDownload } from './models'
import { availableTerminals, cloneRepo, createTerminal, hasLiveTerminals, killAllTerminals, loadLoginPath, killTerminal, pasteToTerminal, pickFolder, resizeTerminal, writeTerminal } from './terminals'
import { confirmMacLaunch } from './mac-update'
import { checkForUpdates, downloadLatestInstaller, downloadUpdate, installUpdate, startUpdates, updateState } from './updates'
import { editBoard, readBoard, closeStore, dbPath, deletedTickets, loadData, open, saveData } from './store'

// Never inherit another session's capabilities into helpers or remote transports.
delete process.env.STUB_API_TOKEN
delete process.env.STUB_API_URL
const ticketApi = new TicketApi({readBoard,editBoard},()=>send(IPC.chatSynced),async (name,project)=>{
  if (!mainWindow || mainWindow.isDestroyed()) return false
  const {response} = await dialog.showMessageBox(mainWindow,{
    type:'question',title:'STUB',cancelId:0,defaultId:0,noLink:true,
    message:english ? 'Allow access to tickets in “'+project+'” for 15 minutes?' : 'Открыть доступ к тикетам проекта «'+project+'» на 15 минут?',
    detail:english ? 'A local client identifying itself as “'+name+'” wants to read, create and edit tickets. Approve only if you initiated this request.'
      : 'Локальная программа представилась как «'+name+'» и запрашивает чтение, создание и изменение тикетов. Разрешайте доступ, только если сами запросили подключение.',
    buttons:english ? ['Deny','Allow'] : ['Отклонить','Разрешить']
  })
  return response === 1
})

function projectTerminal(projectId:string | undefined,
  start:(extra:Record<string,string>, notify:Parameters<typeof spawnTerminal>[7])=>string):string {
  const grant = ticketApi.grant(projectId)
  try {
    return start(grant.env,(channel,id,payload)=>{
      if (channel === 'exit') grant.revoke()
      send(channel === 'data' ? IPC.termDataEvt : IPC.termExitEvt,id,payload)
    })
  } catch (e) { grant.revoke(); throw e }
}

let mainWindow: BrowserWindow | null = null
let currentHotkey = ''
let quitting = false
let chat: ChatService
let endpoints: ApiAccounts
async function catalogFor(a:ChatAccount) {
  return a.api ? apiCatalog(a.api,await endpoints.key(a)) : modelCatalog(a,app.getPath('userData'),findChatCli)
}
let importer: ImportFlow
let english = false
const confirmedProfiles = new Map<string,string>()
const chooseWorker: ChooseWorker = async (candidates, task, model, reasoning) => {
  const available = candidates.filter(a => confirmedProfiles.get(a.id) === JSON.stringify(a))
  if (!available.length) throw Error(english ? 'Sign in to the requested harness or select a subagent in the composer.' : 'Войдите в запрошенный харнесс или выберите субагента в поле ввода.')
  if (!mainWindow) return
  const api=available[0].api
  const provider = api ? API_PRESETS[api.preset].name+' · API' : PROVIDERS[available[0].provider]
  const label = [provider,model || (english ? 'Default' : 'По умолчанию'),reasoning].filter(Boolean).join(' · ')
  const {response} = await dialog.showMessageBox(mainWindow,{
    type:'question',title:'STUB',cancelId:0,defaultId:0,noLink:true,
    message:english ? 'Run a subagent with ' + label + '?' : 'Запустить субагента через ' + label + '?',
    detail:(api ? (english ? 'Send the task and linked ticket as text to this API? No file or tool access.' :
      'Передать задачу и связанный тикет в API? Только текст, без доступа к файлам и инструментам.') +
      '\n' + [...new Set(available.map(a=>a.api?.baseUrl))].join('\n') :
      english ? 'Select the profile that will receive the task and linked ticket. It can access the project.' :
      'Выберите профиль, которому передадим задачу и связанный тикет. Он получит доступ к проекту.') + '\n\n' + task.slice(0,600) + (task.length>600 ? '…' : ''),
    buttons:[english ? 'Cancel' : 'Отмена', ...available.map(workerLabel)]
  })
  return available[response-1]
}
let syncAccount: SyncAccount
let remote: ReturnType<typeof desktopRemote>

const isDev = !app.isPackaged && Boolean(process.env['ELECTRON_RENDERER_URL'])
const entry = isDev ? process.env.ELECTRON_RENDERER_URL! : pathToFileURL(join(__dirname, '../renderer/index.html')).href
const renderer = rendererPolicy(entry, () => mainWindow?.webContents)

protocol.registerSchemesAsPrivileged([{scheme:'stub-media',privileges:{standard:true,secure:true,stream:true,supportFetchAPI:true}}])

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => showWindow())
  void bootstrap()
}

function send(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args)
}

function showWindow(): void {
  const w = mainWindow
  if (!w || w.isDestroyed()) return
  if (w.isMinimized()) w.restore()
  if (!w.isVisible()) w.show()
  // Briefly topmost helps Windows grant foreground to a background app.
  w.setAlwaysOnTop(true)
  w.show()
  w.focus()
  w.setAlwaysOnTop(false)
}

const asr = new AsrManager(
  (s: AsrStatus) => send(IPC.asrStatusEvt, s),
  (t: string) => send(IPC.asrPartialEvt, t)
)
const harness = new Harness(() => mainWindow)

function registerHotkey(accelerator: string): boolean {
  if (!accelerator) return false
  try {
    const ok = globalShortcut.register(accelerator, () => {
      showWindow()
      send(IPC.appHotkeyEvt)
    })
    return ok
  } catch {
    return false
  }
}

function setHotkey(accelerator: string): boolean {
  const prev = currentHotkey
  if (prev) globalShortcut.unregister(prev)
  if (registerHotkey(accelerator)) {
    currentHotkey = accelerator
    return true
  }
  // Failed: restore the previous one.
  if (prev) registerHotkey(prev)
  return false
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 520,
    minHeight: 460,
    show: false,
    // macOS keeps its own window buttons, in the place people expect them.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 15 } } : { frame: false }),
    backgroundColor: '#E9E6DF',
    title: 'STUB',
    icon: join(app.getAppPath(), 'resources', 'icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // The preload only needs `electron` (ipcRenderer/contextBridge), so the sandbox is kept on.
      sandbox: true
    }
  })
  mainWindow = win

  win.once('ready-to-show', () => {
    win.show()
    confirmMacLaunch(app.getPath('userData'))
  })
  win.on('maximize', () => send(IPC.winMaxEvt, true))
  win.on('unmaximize', () => send(IPC.winMaxEvt, false))
  win.webContents.on('did-start-loading',()=>importer?.clear())
  win.webContents.on('did-start-loading',closeNativeSessions)
  win.webContents.on('render-process-gone',closeNativeSessions)
  win.on('closed', () => {
    closeNativeSessions()
    importer?.clear()
    mainWindow = null
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    const address = webAddress(url)
    if (address) void shell.openExternal(address)
    return { action: 'deny' }
  })
  // Never navigate away from the app itself.
  win.webContents.on('will-navigate', (e, url) => {
    if (!renderer.trustedPage(url)) e.preventDefault()
  })
  win.webContents.on('will-redirect', (e, url) => {
    if (!renderer.trustedPage(url)) e.preventDefault()
  })
  void win.loadURL(entry)
}

let refineOn = false
const syncRefine = (): void => asr.setRefine(refineOn ? refineModelDir() : '')

function registerIpc(): void {
  const ipcMain = renderer.bind(electronIpc, IPC.storeSaveNow)
  const chatHandler = (channel: string, handler: (...args: any[]) => unknown): void => {
    ipcMain.handle(channel, (_event, ...args) => handler(...args))
  }
  chatHandler(IPC.chatQuota, (id,model,requested) => chat.account(id).api ? null : profileQuota(chat.account(id),model,app.getPath('userData'),findChatCli,requested===true))
  chatHandler(IPC.chatImportHistory, request => importer.handle(mainWindow!,request))
  chatHandler(IPC.chatTokens, (id,draft) => chat.contextTokens(id,draft))
  chatHandler(IPC.chatQueueChange, (id,change) => chat.queueChange(id,change))
  chatHandler(IPC.chatProjectNotes, (id,change) => chat.notes.access(id,change))
  chatHandler(IPC.chatReview, (id,action) => chat.review(id,action))
  chatHandler(IPC.chatProjectMode, (id,mode) => chat.projectMode(id,mode))
  chatHandler(IPC.chatDirect, (id,turn,action) => chat.direct(id,turn,action))
  chatHandler(IPC.chatOverview, () => chat.overview())
  chatHandler(IPC.chatTranscribe, (id,samples,language) => transcribeCodex(chat.account(id),samples,app.getPath('userData'),language))
  chatHandler(IPC.chatSync,(action,invite,folder,internet)=>syncAccount.action(mainWindow!,action,invite,folder,internet))
  chatHandler(IPC.remote,action=>remote.action(action))
  const voiceFolder = join(app.getPath('userData'),'dictation-workspace')
  chatHandler(IPC.chatNativeVoice, (id,language) => nativeDictation(chat.account(id),voiceFolder,language))
  chatHandler(IPC.chatNativeCancel, cancelNative)
  chatHandler(IPC.chatNativeStatus, id => nativeStatus(id,voiceFolder,async (provider,folder) => {
    if (!mainWindow) return false
    const reply = await dialog.showMessageBox(mainWindow,{type:'question',title:provider,
      message:provider + ' запрашивает доверие к папке диктовки STUB.',detail:folder,
      buttons:['Отмена','Доверять папке'],defaultId:0,cancelId:0})
    return reply.response === 1
  }))
  chatHandler(IPC.chatNativeDraft, readNativeDraft)
  chatHandler(IPC.chatContextLimit,(id,limit) => chat.setContextLimit(id,limit))
  chatHandler(IPC.chatMove,(id,to) => chat.moveThread(id,to))
  chatHandler(IPC.chatActiveWorker,(id,selection) => chat.setActiveWorker(id,selection))
  chatHandler(IPC.chatFork,(id,brief,selection,inputs,moveId) => chat.background(id,brief,selection,inputs,moveId))
  chatHandler(IPC.chatSearch,(project,query) => chat.search.find(project,query))
  chatHandler(IPC.chatBranch,(id,through) => chat.branchThread(id,through))
  chatHandler(IPC.chatOrganize,(id,patch)=>chat.organize(id,patch))
  chatHandler(IPC.chatRevisions,id=>chat.revisions(id))
  chatHandler(IPC.chatPin, (id, pinned) => chat.pinThread(id, pinned))
  chatHandler(IPC.chatDelete, id => chat.deleteThread(id))
  chatHandler(IPC.chatCatalog, id => catalogFor(chat.account(id)))
  chatHandler(IPC.harnessUpdates, (hidden) => harnessUpdates(chat.accounts().filter(a => !a.api && !a.muteUpdates && !(Array.isArray(hidden) && !a.host && !a.container && hidden.includes(a.provider))), app.getPath('userData'), findChatCli))
  chatHandler(IPC.chatThreads, project => chat.threads(project))
  chatHandler(IPC.chatCreateThread, (project, ticket) => chat.createThread(project, ticket))
  chatHandler(IPC.chatSignedIn, async id => {
    const profile = chat.account(id)
    confirmedProfiles.delete(id)
    const ok = profile.api ? !!await endpoints.key(profile) : await signedIn(profile, app.getPath('userData'), findChatCli, json=>rememberQuota(profile,json))
    if (ok) confirmedProfiles.set(id,JSON.stringify(profile))
    return ok
  })
  chatHandler(IPC.chatDiscover, (host, port) => discoverAccounts(host, port, app.getPath('userData'), findChatCli, chat.accounts()))
  chatHandler(IPC.chatImport, accounts => chat.importAccounts(accounts))
  chatHandler(IPC.chatAccounts, () => {
    const local = availableTerminals()
    return chat.accounts().filter(a => a.provider === 'custom' || a.id !== a.provider || a.host || a.container || a.executable ||
      a.profile || a.remoteFolder || a.name !== PROVIDERS[a.provider] || local[a.provider])
  })
  chatHandler(IPC.chatModels, async id => {
    const a=chat.account(id)
    return a.api ? (await catalogFor(a)).map(m=>m.id) : listModels(a,app.getPath('userData'),findChatCli)
  })
  chatHandler(IPC.chatTerminal, (id, ticket, model, effort, project, update) => {
    const account = chat.account(id)
    const provider = account.provider
    if (provider === 'custom') throw new Error('Custom adapter only supports chat')
    const thread = chat.thread(ticket)
    const spec = update === true ? launchSpec(account,'',app.getPath('userData'),findChatCli,'update') :
      launchSpec(account, model, chat.context(thread?.ticketId ?? ticket, thread?.projectId ?? project).folder, findChatCli, 'terminal', effort,{id:thread?.id,project:thread?.projectId ?? project,parent:thread?.parentId})
    const scope = update === true || account.host || account.container ? undefined : thread?.projectId ?? project
    return projectTerminal(scope,(extra,notify)=>spawnTerminal(provider, spec.file,
      spec.windowsVerbatimArguments ? spec.args.join(' ') : spec.args, spec.cwd, {...spec.env,...extra}, 100, 30, notify))
  })
  chatHandler(IPC.chatSaveEndpoint, async (account,key) => {
    await endpoints.save(account,key)
    confirmedProfiles.delete(account.id)
  })
  chatHandler(IPC.chatSave, (a, create) => chat.saveAccount(create === true ? createLocalProfile(a, app.getPath('userData')) : a))
  chatHandler(IPC.chatRemove, id => { confirmedProfiles.delete(id); chat.removeAccount(id) })
  chatHandler(IPC.chatSide, request => sideView(mainWindow!,request,(turn,id)=>chat.attachment(turn,id),state=>send(IPC.chatSideState,state)))
  chatHandler(IPC.chatBrowse, url => { browseChat(mainWindow!,url) })
  chatHandler(IPC.chatFileAction, (turn,id,action) => fileAction(mainWindow!,chat.attachment(turn,id),action))
  chatHandler(IPC.chatHistory, id => chat.history(id))
  chatHandler(IPC.chatStart, req => chat.submit(req))
  chatHandler(IPC.chatStop, (ticket, turn, queuedOnly) => chat.stop(ticket, turn, queuedOnly))
  ipcMain.handle(IPC.storeLoad, () => loadData())
  ipcMain.handle(IPC.storeSave, (_e, data: AppData) => {
    english = data.settings.uiLanguage === 'en'
    if (data.settings.refine !== refineOn) {
      refineOn = data.settings.refine
      syncRefine()
    }
    return saveData(data)
  })
  ipcMain.on(IPC.storeSaveNow, (e, data: AppData) => {
    try {
      saveData(data)
      e.returnValue = true
    } catch (err) {
      console.error('[stub] save failed', err)
      e.returnValue = false
    }
  })
  ipcMain.handle(IPC.storeDeleted, () => deletedTickets())

  ipcMain.on(IPC.taskNotify, (_event, title: string, body: string) => {
    if (Notification.isSupported() && typeof title === 'string' && typeof body === 'string') {
      const notification = new Notification({ title: title.slice(0, 160), body: body.slice(0, 256) })
      notification.on('click', showWindow)
      notification.show()
    }
  })
  ipcMain.handle(IPC.taskInterpret, (_e, request) => interpretTask(request))
  ipcMain.handle(IPC.taskTranscribe, (_e, samples, language) => transcribeTask(samples, language))
  ipcMain.handle(IPC.asrStatus, () => asr.getStatus())
  ipcMain.handle(IPC.asrStart, (_e, language: string) => asr.start(language))
  ipcMain.on(IPC.asrPush, (_e, samples: Float32Array) => asr.push(samples))
  ipcMain.handle(IPC.asrStop, () => asr.stop())
  ipcMain.on(IPC.asrCancel, () => asr.cancel())
  ipcMain.handle(IPC.asrReload, (_e, modelDir: string) => asr.reload(modelDir ?? ''))

  ipcMain.handle(IPC.harnessSend, (_e, req: SendRequest) => harness.send(req))
  ipcMain.handle(IPC.harnessChats, (_e, target: HarnessTarget) => harness.listChats(target))
  ipcMain.handle(IPC.harnessDrop, (_e, req: DropRequest) => harness.sendToCursor(req))
  ipcMain.handle(IPC.harnessInstalled, installedHarnesses)
  ipcMain.handle(IPC.harnessDetect, (_e, targets: HarnessTarget[]) => harness.detect(targets))

  ipcMain.handle(IPC.termAvailable, () => availableTerminals())
  ipcMain.handle(IPC.termCreate, (_e, kind: TerminalKind, cwd: string, cols: number, rows: number, projectId:string) =>
    projectTerminal(projectId,(extra,notify)=>createTerminal(kind, cwd, cols, rows, notify, extra))
  )
  ipcMain.on(IPC.termWrite, (_e, id: string, data: string) => writeTerminal(id, data))
  ipcMain.on(IPC.termResize, (_e, id: string, cols: number, rows: number) => resizeTerminal(id, cols, rows))
  ipcMain.on(IPC.termKill, (_e, id: string) => killTerminal(id))
  ipcMain.handle(IPC.termPaste, (_e, id: string, text: string, images: string[], bracketed: boolean) => pasteToTerminal(id, text, images, bracketed))
  ipcMain.handle(IPC.termPickFolder, () => pickFolder(mainWindow, 'STUB'))
  ipcMain.handle(IPC.termClone, (_e, url: string, parent: string) => cloneRepo(url, parent))
  ipcMain.handle(IPC.updatesState, () => updateState())
  ipcMain.handle(IPC.updatesLatestInstaller, () => downloadLatestInstaller())
  ipcMain.on(IPC.updatesCheck, () => void checkForUpdates())
  ipcMain.on(IPC.updatesDownload, (_event, version: string) => void downloadUpdate(version))
  ipcMain.on(IPC.updatesInstall, () => installUpdate())
  ipcMain.handle(IPC.modelsState, () => modelsState())
  ipcMain.on(IPC.modelsDownload, (_e, id: string) =>
    startDownload(id, (ev) => {
      if (ev.job === null) syncRefine()
      send(IPC.modelsEvt, ev)
    })
  )
  ipcMain.on(IPC.modelsCancel, (_e, id: string) => cancelDownload(id))
  ipcMain.handle(IPC.modelsRemove, (_e, dir: string) => {
    if (dir === refineModelDir()) asr.setRefine('') // let go of its files first
    removeModel(dir)
    syncRefine()
  })
  ipcMain.handle(IPC.imagesAdd, (_e, bytes: Uint8Array) => addImage(bytes))
  ipcMain.handle(IPC.imagesGet, (_e, id: string) => imageDataUrl(id))
  const agents = new AgentWatcher((ticketId, status) => send(IPC.agentsStatusEvt, ticketId, status))
  ipcMain.on(IPC.agentsWatch, (_e, list: AgentWatch[]) => agents.setWatches(list))
  app.on('before-quit', () => agents.stop())
  ipcMain.handle(IPC.limitsRead, () => readLimits())
  ipcMain.handle(IPC.limitsSignInClaude, () => signInClaude(mainWindow))

  ipcMain.on(IPC.clipboardWrite, (_e, text: string) => void clipboard.writeText(String(text ?? '')))

  ipcMain.on(IPC.appOpenExternal, (_e, url: unknown) => {
    const address = typeof url === 'string' && webAddress(url)
    if (address && address.startsWith('https://')) void shell.openExternal(address)
  })
  ipcMain.handle(IPC.appSetHotkey, (_e, accelerator: string) => setHotkey(accelerator))
  ipcMain.on(IPC.winMinimize, () => mainWindow?.minimize())
  ipcMain.on(IPC.winToggleMax, () => {
    if (!mainWindow) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  ipcMain.on(IPC.winClose, () => mainWindow?.close())
}

async function bootstrap(): Promise<void> {
  await app.whenReady()
  app.setAppUserModelId('com.qpsycho.stub')
  if (process.platform === 'darwin' && process.env.STUB_UPDATE_FAILED === '1') {
    delete process.env.STUB_UPDATE_FAILED
    dialog.showErrorBox('STUB', 'Не удалось запустить обновление. Открыта предыдущая версия.')
  }

  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    cb(renderer.microphone(wc, permission, details.isMainFrame, details.requestingUrl,
      'mediaTypes' in details ? details.mediaTypes : undefined))
  })
  session.defaultSession.setPermissionCheckHandler((wc, permission, _origin, details) =>
    renderer.microphone(wc, permission, details.isMainFrame, details.requestingUrl,
      details.mediaType ? [details.mediaType] : undefined))

  registerChatMedia()
  registerIpc()
  await loadLoginPath()
  let data: AppData
  try {
    data = await loadData()
    await ticketApi.listen(join(app.getPath('userData'),'ticket-api.json')).catch(()=>console.warn('Ticket API unavailable. Chat commands still work.'))
    english = data.settings.uiLanguage === 'en'
    const db = open()
    endpoints=new ApiAccounts(db,safeStorage)
    chat = new ChatService(db, (id, projectId) => {
      const row = db.prepare('SELECT data FROM tickets WHERE id=? AND deleted_at IS NULL').get(id)
      if (!row && !projectId) throw new Error('Ticket not found')
      const ticket: Ticket | undefined = row ? JSON.parse(String(row.data)) : undefined
      const projectKey = projectId || ticket!.projectId
      const meta = db.prepare("SELECT value FROM meta WHERE key='projectData'").get()
      const project: Project | undefined = JSON.parse(String(meta?.value || '{}'))[projectKey]
      const folder = project?.folder || join(app.getPath('userData'), 'chat-workspaces', encodeURIComponent(projectKey).replace(/\./g, '_'))
      if (!project?.folder) mkdirSync(folder, { recursive: true })
      return { text: ticket && ticket.projectId === projectKey ? ticket.key + '\n' + buildPrompt(ticket) : '', folder }
    }, async (account, model, context, prompt, signal, update, effort) => {
      if (account.api) return apiChat(account.api,await endpoints.key(account),model,prompt,signal,update)
      const scope = context.summarize || account.host || account.container ? undefined : context.session?.project
      const tools = scope && mainWindow ? agentTools(mainWindow,account.name,signal,english,harness) : undefined
      const grant = ticketApi.grant(scope,tools,scope ? context.agents : undefined)
      try {
        const apiUrl=tools && grant.env.STUB_API_URL
        const spec = launchSpec(account, model, context.folder, findChatCli, 'chat', effort, context.session,context.summarize,context.inputs,context.fast,apiUrl)
        Object.assign(spec.env,grant.env)
        const publish:Parameters<typeof runChat>[4]=(text,steps,usage)=>{
          const secret = grant.env.STUB_API_TOKEN
          const redact = (value: string) => secret && value.includes(secret) ? value.replaceAll(secret,'[redacted]') : value
          const safeSteps = steps?.map(s => ({
            ...s,
            title: redact(s.title),
            ...(s.detail ? { detail: redact(s.detail) } : {}),
            ...(s.output ? { output: redact(s.output) } : {})
          }))
          update(redact(text), safeSteps, usage)
        }
        if(context.interactive && !context.summarize) {
          const server=launchSpec(account,'',context.folder,findChatCli,'app-server','',undefined,false,undefined,false,apiUrl)
          server.env=spec.env
          await runInteractive(server,prompt,signal,publish,trackAgent,{
            model,effort,fast:context.fast,publish:context.interactive,
            images:interactiveImages(context.inputs||[])
          })
        } else await runChat(spec,account.provider,prompt,signal,publish,trackAgent)
      } catch (e) {
        const secret = grant.env.STUB_API_TOKEN
        if (secret && e instanceof Error && e.message.includes(secret)) e.message = e.message.replaceAll(secret,'[redacted]')
        throw e
      } finally { grant.revoke() }
    }, turn => send(IPC.chatChange, turn), (reply,account,folder,signal,inputs) => captureChatFiles(reply,account,folder,signal,() => findChatCli('docker'),inputs),
    url => { if (mainWindow) browseChat(mainWindow,url) }, chooseWorker, async (projectId,actions,account,signal)=>{
      if (account.host || account.container) {
        if (!mainWindow) throw Error('STUB window closed')
        const projectName = readBoard().projects.find(p=>p.id === projectId)?.name
        if (!projectName) throw Error('Project not found')
        const detail = JSON.stringify(actions,null,2)
        if (!detail || detail.length > 2000) throw Error(english ? 'Send fewer ticket edits at once' : 'Отправьте изменения тикетов меньшими частями')
        const {response} = await dialog.showMessageBox(mainWindow,{
          type:'question',title:'STUB',cancelId:0,defaultId:0,noLink:true,
          message:english ? 'Allow '+account.name+' to edit tickets in “'+projectName+'”?' : 'Разрешить '+account.name+' изменить тикеты проекта «'+projectName+'»?',
          detail,
          buttons:english ? ['Cancel','Apply'] : ['Отмена','Применить']
        })
        if (!response) throw Error(english ? 'Ticket edits cancelled' : 'Изменения тикетов отменены')
      }
      signal.throwIfAborted()
      return ticketApi.apply(projectId,actions).map(t=>t.key+' → '+t.status).join('\n')
    }, () => send(IPC.chatSynced), new ChatInputs(db,join(app.getPath('userData'),'chat-attachments'),removeChatFile),
    new Reviews(db,join(app.getPath('userData'),'worktrees'),path=>shell.openExternal('vscode://file'+pathToFileURL(path).pathname)),
    {confirmed:a=>confirmedProfiles.get(a.id)===JSON.stringify(a), models:catalogFor})
    importer = new ImportFlow(db,chat,()=>send(IPC.chatSynced),()=>english)
    syncAccount = new SyncAccount(db,()=>send(IPC.chatSynced))
    remote = desktopRemote(db,chat,ticketApi,()=>send(IPC.chatSynced),state=>send(IPC.remoteChanged,state))
  } catch (e) {
    // Never open an empty board over data that could not be read: it would look like everything is gone.
    dialog.showErrorBox('STUB: не удалось открыть базу', `${(e as Error).message}\n\nБаза: ${dbPath()}\nКопии по дням: папка backups рядом с ней.\n\nФайлы не изменены.`)
    app.exit(1)
    return
  }
  createWindow()

  if (!setHotkey(data.settings.hotkey || 'Control+Alt+T')) {
    console.warn('[stub] failed to register global hotkey', data.settings.hotkey)
  }

  refineOn = data.settings.refine
  syncRefine()
  asr.load(data.settings.modelDir)
  startUpdates((s) => send(IPC.updatesEvt, s))

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
}

let terminalsDrained = false
app.on('before-quit', (e) => {
  quitting = true
  // Exiting while ConPTY is still tearing its consoles down crashes the process, so give them a moment first.
  if (!terminalsDrained && hasLiveTerminals()) {
    e.preventDefault()
    terminalsDrained = true
    killAllTerminals()
    setTimeout(() => app.quit(), 700)
  }
})
app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  asr.dispose()
  harness.dispose()
  killAllTerminals()
  syncAccount?.close()
  remote?.close()
  chat?.close()
  ticketApi.close()
  closeStore()
})
app.on('window-all-closed', () => {
  if (quitting || process.platform !== 'darwin') app.quit()
})
