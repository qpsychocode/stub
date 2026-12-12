import { createRequire } from 'node:module'
import { join } from 'node:path'
import { app } from 'electron'

interface Target { names: string[]; title: string }
export interface AgentJob { terminate(): boolean; close(): void }
interface NativeCore {
  copyFileDrop(owner: Buffer, path: string): boolean
  trackAgent?(pid: number): AgentJob | null
  countTokens(text: string): Promise<number>
  detect(targets: Target[]): Promise<boolean[]> | boolean[]
  registeredApps(): Promise<string[]>
}
let instance: NativeCore | undefined
export function core(): NativeCore {
  if (instance) return instance
  const root = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
  instance = createRequire(__filename)(join(root, 'stub-core.node')) as NativeCore
  return instance
}

export function trackAgent(pid:number): AgentJob | null {
  if (process.platform !== 'win32') return null
  try { return core().trackAgent?.(pid) ?? null }
  catch { return null }
}
