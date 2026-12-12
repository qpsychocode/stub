// Runs inside utilityProcess. Owns sherpa-onnx-node; talks to main via process.parentPort.
import { createRequire } from 'node:module'
import { AsrEngine } from './asr-core.ts'
import { Refiner, trustedRefinement } from './asr-refine.ts'
import { discoverModel, inspectModelDir } from './model.ts'

type State = 'loading' | 'ready' | 'listening' | 'finishing' | 'no-model' | 'error'
interface Status {
  state: State
  modelName: string
  modelDir: string
  message?: string
}

const port = process.parentPort
let status: Status = { state: 'loading', modelName: '', modelDir: '' }
let engine: AsrEngine | null = null
let refiner: Refiner | null = null
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let sherpa: any = null

function loadSherpa(): unknown {
  if (!sherpa) sherpa = createRequire(__filename)('sherpa-onnx-node')
  return sherpa
}

function setStatus(next: Status): void {
  status = next
  port.postMessage({ type: 'status', status })
}

function ensureEngine(): AsrEngine {
  if (!engine) {
    engine = new AsrEngine(loadSherpa(), (text) => port.postMessage({ type: 'partial', text }))
  }
  return engine
}

function load(modelDirSetting: string): void {
  setStatus({ state: 'loading', modelName: '', modelDir: '' })
  const found = discoverModel(modelDirSetting)
  if (!found.model) {
    setStatus({ state: 'no-model', modelName: '', modelDir: '', message: found.message })
    return
  }
  const m = found.model
  try {
    const e = ensureEngine()
    setStatus({ state: 'loading', modelName: m.name, modelDir: m.dir })
    e.load(m)
    setStatus({ state: 'ready', modelName: m.name, modelDir: m.dir })
  } catch (err) {
    setStatus({
      state: 'error',
      modelName: m.name,
      modelDir: m.dir,
      message: `Не удалось загрузить модель: ${(err as Error).message}`
    })
  }
}

/** Without this model everything still works, on the live text alone. */
function loadRefiner(dir: string): void {
  try {
    const m = dir ? inspectModelDir(dir) : undefined
    if (!m) {
      refiner?.unload()
      return
    }
    refiner ??= new Refiner(loadSherpa())
    refiner.load(m)
  } catch (err) {
    console.error('[stub] refine model did not load', err)
    refiner?.unload()
  }
}

function reply(reqId: number, ok: boolean, extra: Record<string, unknown> = {}): void {
  port.postMessage({ type: 'reply', reqId, ok, ...extra })
}

port.on('message', (e) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const msg = e.data as { type: string; [k: string]: any }
  switch (msg.type) {
    case 'load':
      // This is a dedicated process. Keep ordering with the first audio packets.
      load(String(msg.modelDir ?? ''))
      break
    case 'refine':
      loadRefiner(String(msg.dir ?? ''))
      break
    case 'start': {
      try {
        if (status.state !== 'ready' || !engine) throw new Error(status.message ?? 'Модель не готова')
        const language = String(msg.language ?? 'auto')
        engine.start(language)
        if (language === 'ru' || language === 'auto') refiner?.begin()
        setStatus({ ...status, state: 'listening' })
        reply(msg.reqId, true)
      } catch (err) {
        reply(msg.reqId, false, { error: (err as Error).message })
      }
      break
    }
    case 'push':
      if (status.state !== 'listening') break
      engine?.push(msg.samples as Float32Array)
      refiner?.push(msg.samples as Float32Array)
      break
    case 'stop': {
      if (!engine || (status.state !== 'listening' && status.state !== 'finishing')) {
        reply(msg.reqId, true, { text: '', refined: '' })
        break
      }
      setStatus({ ...status, state: 'finishing' })
      engine
        .stop()
        .then(async (text) => {
          const refined = trustedRefinement(text, (await refiner?.finish()) ?? '')
          setStatus({ ...status, state: 'ready' })
          reply(msg.reqId, true, { text, refined })
        })
        .catch((err) => {
          refiner?.cancel()
          setStatus({ ...status, state: 'ready' })
          reply(msg.reqId, false, { error: (err as Error).message })
        })
      break
    }
    case 'cancel':
      engine?.cancel()
      refiner?.cancel()
      if (status.state === 'listening' || status.state === 'finishing') setStatus({ ...status, state: 'ready' })
      break
  }
})

port.postMessage({ type: 'alive' })
