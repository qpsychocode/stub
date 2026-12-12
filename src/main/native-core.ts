import { createRequire } from 'node:module'
import { join } from 'node:path'
import { app } from 'electron'

interface Target { names: string[]; title: string }
interface NativeCore {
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
