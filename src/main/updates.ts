// STUB's own updates, from the public qpsychocode/stub-releases repository.
import { app, net, shell } from 'electron'
import { rmSync } from 'node:fs'
import { downloadMac, installMac, signedAsset, verifyImage, type Download } from './mac-update'
import pin from './mac-public.json'
import { autoUpdater } from 'electron-updater'
import type { UpdateState } from '@shared/contract'

const CHECK_EVERY_MS = 15 * 60_000
const RELEASES = 'https://github.com/qpsychocode/stub-releases/releases'
const LATEST_API = 'https://api.github.com/repos/qpsychocode/stub-releases/releases/latest'
const MAC = process.platform === 'darwin'
let state: UpdateState = { status: 'idle', current: app.getVersion() }
let emit: (s: UpdateState) => void = () => undefined
let macDownload: Download | undefined
let windowsDownload: {path:string;sha256:string;size:number} | undefined
let installing = false
let pendingCheck: Promise<void> | undefined

function set(next: Omit<UpdateState, 'current'>): void {
  state = { ...next, current: app.getVersion() }
  emit(state)
}

export const updateState = (): UpdateState => state

export function downloadLatestInstaller(): Promise<void> {
  const asset = process.platform === 'win32' ? 'STUB-Setup.exe'
    : MAC && (process.arch === 'arm64' || process.arch === 'x64') ? 'STUB-' + process.arch + '.dmg' : ''
  return shell.openExternal(RELEASES + '/latest' + (asset ? '/download/' + asset : ''))
}

export function startUpdates(onChange: (s: UpdateState) => void): void {
  emit = onChange
  if (!app.isPackaged) return
  if (MAC) {
    app.once('will-quit',()=>{
      if (macDownload) {
        try { rmSync(macDownload.dir,{recursive:true,force:true}) } catch { /* OS temporary directory */ }
      }
    })
  } else {
    autoUpdater.disableWebInstaller = true
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.logger = null
    autoUpdater.on('download-progress', (p) => {
      if (state.status === 'downloading') set({ ...state, percent: Math.round(p.percent) })
    })
    autoUpdater.on('error', (e) => {
      if (state.status === 'ready') set({ ...state, message: e.message })
    })
  }
  void checkForUpdates()
  setInterval(() => void checkForUpdates(), CHECK_EVERY_MS)
}

async function latestMacVersion(): Promise<string | undefined> {
  const response = await net.fetch(LATEST_API, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'STUB' } })
  if (!response.ok) throw new Error(String(response.status))
  const { tag_name } = await response.json() as { tag_name?: string }
  const version = tag_name?.match(/^v(\d+\.\d+\.\d+)$/)?.[1]
  if (!version) throw new Error('Invalid release tag')
  const current = app.getVersion().split('.').map(Number)
  const difference = version.split('.').map((part, i) => Number(part) - current[i]).find(n => n !== 0)
  return difference !== undefined && difference > 0 ? version : undefined
}

async function check(): Promise<void> {
  const previous = state
  if (previous.status !== 'available') set({ status: 'checking' })
  try {
    let version: string | undefined
    if (MAC) version = await latestMacVersion()
    else {
      const result = await autoUpdater.checkForUpdates()
      if (result?.isUpdateAvailable) version = result.updateInfo.version
    }
    set(version ? { status: 'available', version } : { status: 'none' })
  } catch (error) {
    if (previous.status !== 'available') set({ status: 'error', message: (error as Error).message })
  }
}

export function checkForUpdates(): Promise<void> {
  if (!app.isPackaged || installing || state.status === 'ready' || state.status === 'downloading') return Promise.resolve()
  pendingCheck ??= check().finally(() => { pendingCheck = undefined })
  return pendingCheck
}

export async function downloadUpdate(version: string): Promise<void> {
  if (pendingCheck) await pendingCheck
  if (state.status !== 'available' || state.version !== version) return
  set({ status: 'downloading', version, percent: 0 })
  try {
    if (MAC) {
      macDownload = await downloadMac(RELEASES,version,process.arch,pin.key,(url,opts)=>net.fetch(url,opts),
        percent=>set({status:'downloading',version,percent}))
      set({status:'ready',version})
    } else {
      windowsDownload = undefined
      const signed = await signedAsset(RELEASES,version,'win32-x64',pin.key,(url,opts)=>net.fetch(url,opts))
      const paths = await autoUpdater.downloadUpdate()
      if (paths.length!==1 || !/\.exe$/i.test(paths[0])) throw Error('Неверный формат обновления STUB.')
      const file = {...signed,path:paths[0]}
      await verifyImage(file)
      windowsDownload = file
      set({status:'ready',version})
    }
  } catch (error) {
    set({ status: 'available', version, message: (error as Error).message })
  }
}

export async function installUpdate(): Promise<void> {
  if (state.status !== 'ready' || installing) return
  if (!MAC) {
    if (!windowsDownload) return
    const version = state.version!
    installing = true
    set({status:'installing',version})
    try {
      await verifyImage(windowsDownload)
      autoUpdater.quitAndInstall(true,true)
    } catch (error) {
      installing = false
      windowsDownload = undefined
      set({status:'available',version,message:(error as Error).message})
    }
    return
  }
  if (!macDownload) return
  installing = true
  const version = macDownload.version
  set({status:'installing',version})
  try {
    await installMac(macDownload,app.getPath('userData'))
    app.quit()
  } catch (error) {
    installing = false
    set({status:'ready',version,message:(error as Error).message})
  }
}
