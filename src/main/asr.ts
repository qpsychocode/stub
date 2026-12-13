// Main-side manager of the ASR utilityProcess.
import { app, utilityProcess, type UtilityProcess } from 'electron'
import { discoverModel } from './model'
import { join } from 'node:path'
import type { AsrResult, AsrStatus } from '@shared/contract'

interface Pending {
  resolve: (v: { text?: string; refined?: string }) => void
  reject: (e: Error) => void
}

/** On macOS the speech library only finds its own dylibs through this variable. */
function workerEnv(): NodeJS.ProcessEnv {
  if (process.platform !== 'darwin') return process.env
  const base = app.isPackaged ? join(process.resourcesPath, 'app.asar.unpacked', 'node_modules') : join(app.getAppPath(), 'node_modules')
  const lib = join(base, `sherpa-onnx-darwin-${process.arch}`)
  return { ...process.env, DYLD_LIBRARY_PATH: [lib, process.env.DYLD_LIBRARY_PATH].filter(Boolean).join(':') }
}

export class AsrManager {
  private child: UtilityProcess | null = null
  private status: AsrStatus = { state: 'loading', modelName: '', modelDir: '' }
  private modelDir = ''
  private refineDir = ''
  private nextReq = 1
  private pending = new Map<number, Pending>()
  private idle?: NodeJS.Timeout
  private starting = false
  private disposed = false
  private statusWaiters: Array<(s: AsrStatus) => void> = []

  constructor(
    private onStatus: (s: AsrStatus) => void,
    private onPartial: (t: string) => void
  ) {}

  getStatus(): AsrStatus {
    return this.status
  }

  private setStatus(s: AsrStatus): void {
    clearTimeout(this.idle)
    this.status = s
    this.onStatus(s)
    if (s.state === 'ready' || s.state === 'no-model' || s.state === 'error') {
      this.scheduleRelease()
      const w = this.statusWaiters
      this.statusWaiters = []
      w.forEach((f) => f(s))
    }
  }

  private scheduleRelease(): void {
    clearTimeout(this.idle)
    if (!this.child || this.pending.size || this.starting || !['ready','error','no-model'].includes(this.status.state)) return
    this.idle = setTimeout(() => {
      const idle = this.child
      this.child = null
      idle?.kill()
    }, 60_000).unref()
  }

  private spawn(): void {
    const child = utilityProcess.fork(join(__dirname, 'asr-worker.js'), [], { serviceName: 'stub-asr', stdio: 'inherit', env: workerEnv() })
    this.child = child
    child.on('message', (m: { type: string; [k: string]: any }) => {
      if (this.child !== child) return
      switch (m.type) {
        case 'status':
          this.setStatus(m.status as AsrStatus)
          break
        case 'partial':
          this.onPartial(String(m.text ?? ''))
          break
        case 'reply': {
          const p = this.pending.get(m.reqId)
          if (!p) break
          this.pending.delete(m.reqId)
          this.scheduleRelease()
          if (m.ok) p.resolve({ text: m.text, refined: m.refined })
          else p.reject(new Error(m.error || 'ASR error'))
          break
        }
      }
    })
    child.on('exit', (code) => {
      if (this.child !== child) return
      this.child = null
      const err = new Error('Процесс распознавания завершился')
      for (const [, p] of this.pending) p.reject(err)
      this.pending.clear()
      if (this.disposed) return
      this.setStatus({
        state: 'error',
        modelName: this.status.modelName,
        modelDir: this.status.modelDir,
        message: `Процесс распознавания упал (код ${code}).`
      })
      // The next recording can retry with a fresh process.
      this.load(this.modelDir)
    })
  }

  /** Check only the installation at startup. No ONNX runtime until local dictation. */
  load(modelDir: string): void {
    this.modelDir = modelDir
    try {
      const { model, message } = discoverModel(modelDir)
      this.setStatus(model
        ? { state: 'ready', modelName: model.name, modelDir: model.dir }
        : { state: 'no-model', modelName: '', modelDir: '', message })
    } catch (e) {
      this.setStatus({ state: 'error', modelName: '', modelDir, message: (e as Error).message })
    }
  }

  private warm(modelDir: string): void {
    const fresh = !this.child
    if (fresh) this.spawn()
    this.setStatus({ ...this.status, state: 'loading' })
    this.child!.postMessage({ type: 'load', modelDir })
    if (fresh && this.refineDir) this.child!.postMessage({ type: 'refine', dir: this.refineDir })
  }

  /** The model that re-hears a finished dictation; '' turns that off. */
  setRefine(dir: string): void {
    if (dir === this.refineDir) return
    this.refineDir = dir
    this.child?.postMessage({ type: 'refine', dir })
  }

  reload(modelDir: string): Promise<AsrStatus> {
    // The automatic activation after download can overlap a manual selection.
    if (!this.disposed && this.statusWaiters.length && this.modelDir === modelDir && this.status.state === 'loading') {
      return new Promise(resolve => this.statusWaiters.push(resolve))
    }
    if (this.disposed || this.starting || this.pending.size || this.statusWaiters.length ||
        ['listening','finishing'].includes(this.status.state)) {
      return Promise.reject(new Error('Распознавание занято'))
    }
    this.modelDir = modelDir
    this.warm(modelDir)
    return new Promise(resolve => this.statusWaiters.push(resolve))
  }

  private call(msg: Record<string, unknown>): Promise<{ text?: string; refined?: string }> {
    if (!this.child) return Promise.reject(new Error('Распознавание не запущено'))
    const reqId = this.nextReq++
    return new Promise((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject })
      try {
        this.child!.postMessage({ ...msg, reqId })
      } catch (error) {
        this.pending.delete(reqId)
        reject(error)
      }
    })
  }

  async start(language: string): Promise<void> {
    if (this.disposed || this.starting || this.status.state !== 'ready') {
      throw new Error(this.status.message || 'Модель ещё не готова')
    }
    this.starting = true
    clearTimeout(this.idle)
    try {
      // The worker processes load → refine → start → audio in FIFO order.
      if (!this.child) this.warm(this.status.modelDir)
      await this.call({ type: 'start', language })
    } finally {
      this.starting = false
      this.scheduleRelease()
    }
  }

  push(samples: Float32Array): void {
    if (this.starting || this.status.state === 'listening') this.child?.postMessage({ type: 'push', samples })
  }

  async stop(): Promise<AsrResult> {
    const r = await this.call({ type: 'stop' })
    return { text: r.text ?? '', refined: r.refined ?? '' }
  }

  cancel(): void {
    this.child?.postMessage({ type: 'cancel' })
  }

  dispose(): void {
    this.disposed = true
    clearTimeout(this.idle)
    for (const resolve of this.statusWaiters) resolve({ ...this.status, state: 'error' })
    this.statusWaiters = []
    const child = this.child
    this.child = null
    for (const p of this.pending.values()) p.reject(new Error('Распознавание остановлено'))
    this.pending.clear()
    child?.kill()
  }
}
