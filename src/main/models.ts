// Speech model catalog: download, update and removal. Models live in <userData>/models/<id>-<version>.
import { checkModelTree, verifyArchive } from './model-integrity.ts'
import { execFile } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, renameSync, lstatSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { app, net } from 'electron'
import { REFINE_MODEL_ID, type ModelEvent, type ModelItem, type ModelJob, type ModelsState } from '@shared/contract'
import { inspectModelDir, listExternalModels } from './model.ts'

const RELEASE_API = 'https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/tags/asr-models'
const DOWNLOAD_BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/'
const CHECK_EVERY_MS = 3_600_000
const MANIFEST = '.stub-model.json'
const REMOVE_MARK = '.stub-remove'

interface CatalogEntry {
  id: string
  name: string
  langs: string
  note: string
  /** Asset name before the date; the release may hold newer dates, which is what an update is. */
  prefix: string
  /** Known good version, used when GitHub cannot be asked. */
  version: string
  bytes: number
  sha256: string
  recommended?: boolean
  accuracy?: number
  speed?: number
}

// The order is the recommendation. accuracy and speed were measured on the same 60 Russian clips (SOVA and FLEURS, 8 minutes),
// run the way STUB runs them: accuracy is the share of words right, speed is a share of the fastest model's.
const CATALOG: CatalogEntry[] = [
  { id: 'vosk-ru-int8', name: 'Vosk small int8', langs: 'ru', note: 'только русский, без знаков препинания', prefix: 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-', version: '2025-08-16', bytes: 24110855, sha256: '6ba68a01ff3c5445aaf2d61e9b97b026f1149dcc9049d11af3f44f55176341d8', recommended: true, accuracy: 87, speed: 100 },
  { id: 'nemotron-35-560', name: 'Nemotron 3.5 · 560 мс', langs: 'ru en', note: 'русский и английский, со знаками препинания', prefix: 'sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-', version: '2026-06-11', bytes: 475271763, sha256: 'c6bf5e0df765f9d5b43bc9e0536d4b4b3e7d40bdf5ecf13e45f134c51c05ae3a', recommended: true, accuracy: 82, speed: 8 },
  { id: 'zipformer-multi', name: 'Zipformer, 8 языков', langs: 'ru en zh ja ar id th vi', note: 'для смеси языков', prefix: 'sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-', version: '2025-02-10', bytes: 259067783, sha256: 'b2365f521a4e68cef277d37add05e05688e087ebfd93435d53740125a96b24b0', accuracy: 80, speed: 26 },
  { id: 'vosk-ru', name: 'Vosk small', langs: 'ru', note: 'то же, что int8, но крупнее', prefix: 'sherpa-onnx-streaming-zipformer-small-ru-vosk-', version: '2025-08-16', bytes: 89653224, sha256: 'cc2e99ed0c67cae8801170e7b7539b4cac00b716076af86f974bf5b888d9370c', accuracy: 87, speed: 83 },
  { id: 'nemotron-35-160', name: 'Nemotron 3.5 · 160 мс', langs: 'ru en', note: 'отклик быстрее, но тяжелее для процессора', prefix: 'sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-160ms-int8-', version: '2026-06-11', bytes: 475273363, sha256: 'a81909a1780d84cff16d73c15e13e67d9d81d8839faf14870d507d8499f7a61a', accuracy: 81, speed: 3 },
  { id: 'kroko-en', name: 'Kroko', langs: 'en', note: 'только английский', prefix: 'sherpa-onnx-streaming-zipformer-en-kroko-', version: '2025-08-06', bytes: 57267600, sha256: 'c8676e5ff9ac2a85296e53ee0fd4d5fb1db6770e7a7647166eeafe349ade6834' },
  { id: REFINE_MODEL_ID, name: 'GigaAM v3 · уточнение', langs: 'ru', note: 'уточняет русский текст после записи', prefix: 'sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-', version: '2025-12-16', bytes: 170197019, sha256: 'f9620a0099019c6afcee26525ef9ed3297fa50dd5691c1902af0c948fc1a470b', accuracy: 93, speed: 23 }
]

const root = (): string => join(app.getPath('userData'), 'models')
const assetName = (e: CatalogEntry, version: string): string => `${e.prefix}${version}.tar.bz2`

interface Latest {
  version: string
  bytes: number
  sha256: string
}
let latest: Record<string, Latest> = {}
let checkedAt = 0
let online = false

async function refreshLatest(): Promise<void> {
  if (Date.now() - checkedAt < CHECK_EVERY_MS) return
  checkedAt = Date.now()
  try {
    const r = await net.fetch(RELEASE_API, { signal: AbortSignal.timeout(4500), headers: { accept: 'application/vnd.github+json', 'user-agent': 'STUB' } })
    if (!r.ok) throw new Error(String(r.status))
    const assets = ((await r.json()) as { assets: { name: string; size: number; digest?: string }[] }).assets
    const next: Record<string, Latest> = {}
    for (const e of CATALOG) {
      for (const a of assets) {
        // The date must follow the prefix directly: "...-vosk-" must not catch "...-vosk-int8-".
        const m = a.name.startsWith(e.prefix) ? /^(\d{4}-\d{2}-\d{2})\.tar\.bz2$/.exec(a.name.slice(e.prefix.length)) : null
        if (m && m[1]>e.version && (!next[e.id] || m[1]>next[e.id].version) &&
            Number.isSafeInteger(a.size) && a.size>0 && a.size<=1024**3 && a.digest && /^sha256:[a-f0-9]{64}$/.test(a.digest)) {
          next[e.id] = {version:m[1], bytes:a.size, sha256:a.digest.slice(7)}
        }
      }
    }
    latest = next
    online = true
  } catch {
    online = false
    checkedAt = Date.now() - CHECK_EVERY_MS + 300_000 // try again in 5 minutes
  }
}

interface Installed {
  dir: string
  version: string
}

function installedModels(): Map<string, Installed> {
  const out = new Map<string, Installed>()
  if (!existsSync(root())) return out
  for (const n of readdirSync(root())) {
    const dir = join(root(), n)
    if (!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()) continue
    if (existsSync(join(dir, REMOVE_MARK))) {
      // Its files were still held open when it was removed.
      rmSync(dir, { recursive: true, force: true, maxRetries: 1 })
      continue
    }
    if (n.startsWith('.tmp-')) {
      if (!jobs.has(n.slice(5))) rmSync(dir, { recursive: true, force: true })
      continue
    }
    try {
      const m = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as { id: string; version: string }
      const cur = out.get(m.id)
      if (inspectModelDir(dir) && (!cur || m.version > cur.version)) out.set(m.id, { dir, version: m.version })
    } catch {
      /* not one of ours */
    }
  }
  return out
}

interface Running {
  job: ModelJob
  abort: AbortController
}
const jobs = new Map<string, Running>()

export const refineModelDir = (): string => installedModels().get(REFINE_MODEL_ID)?.dir ?? ''

export async function modelsState(): Promise<ModelsState> {
  await refreshLatest()
  const installed = installedModels()
  const items: ModelItem[] = CATALOG.map((e) => {
    const l = latest[e.id]
    const inst = installed.get(e.id)
    return {
      id: e.id,
      name: e.name,
      langs: e.langs.split(' '),
      note: e.note,
      bytes: l?.bytes ?? e.bytes,
      version: l?.version ?? e.version,
      installed: inst ?? null,
      updateAvailable: Boolean(inst && l && l.version > inst.version),
      job: jobs.get(e.id)?.job ?? null,
      recommended: e.recommended,
      accuracy: e.accuracy,
      speed: e.speed
    }
  })
  return { items, external: listExternalModels(), online }
}

function unpack(archive: string, into: string): Promise<void> {
  // bsdtar ships with Windows and macOS and refuses paths that climb out of the target folder.
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
  return new Promise((res, rej) => execFile(tar, ['-xjf', archive, '-C', into], { windowsHide: true, timeout: 180_000, maxBuffer: 1 << 24 }, (e) => (e ? rej(e) : res())))
}

/** Runs in the background; progress and the outcome arrive as events. */
export function startDownload(id: string, emit: (e: ModelEvent) => void): void {
  const e = CATALOG.find((x) => x.id === id)
  if (!e || jobs.has(id)) return
  const {version,bytes:total,sha256} = latest[id] ?? e
  const running: Running = { job: { phase: 'download', received: 0, total }, abort: new AbortController() }
  jobs.set(id, running)
  const replaces = installedModels().get(id)?.dir ?? null
  const tmp = join(root(), `.tmp-${id}`)
  const run = async (): Promise<string> => {
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp, { recursive: true })
    const archive = join(tmp, 'model.tar.bz2')
    const r = await net.fetch(`${DOWNLOAD_BASE}${assetName(e, version)}`, { signal: running.abort.signal, headers: { 'user-agent': 'STUB' } })
    if (!r.ok || !r.body) throw new Error(`GitHub ответил ${r.status}`)
    running.job = { phase: 'download', received: 0, total }
    let last = 0
    const source = Readable.fromWeb(r.body as WebReadableStream<Uint8Array>)
    const integrity = verifyArchive(total,sha256,received => {
      running.job.received = received
      const now = Date.now()
      if (now - last > 200) {
        last = now
        emit({ id, job: running.job })
      }
    })
    await pipeline(source,integrity,createWriteStream(archive,{flags:'wx',mode:0o600}),{signal:running.abort.signal})
    running.job = { phase: 'unpack', received: total, total }
    emit({ id, job: running.job })
    await unpack(archive, tmp)
    rmSync(archive)
    checkModelTree(tmp)
    if (running.abort.signal.aborted) throw new DOMException('aborted', 'AbortError')
    const folder = readdirSync(tmp).map((n) => join(tmp, n)).find((p) => inspectModelDir(p))
    if (!folder) throw new Error('В архиве нет подходящих файлов модели')
    const dest = join(root(), `${id}-${version}`)
    rmSync(dest, { recursive: true, force: true })
    renameSync(folder, dest)
    writeFileSync(join(dest, MANIFEST), JSON.stringify({ id, version }))
    return dest
  }
  run()
    .then((dir) => {
      jobs.delete(id)
      rmSync(tmp, { recursive: true, force: true })
      emit({ id, job: null, doneDir: dir, replacesDir: replaces && replaces !== dir ? replaces : null })
    })
    .catch((err: Error) => {
      const cancelled = running.abort.signal.aborted
      jobs.delete(id)
      rmSync(tmp, { recursive: true, force: true, maxRetries: 3 })
      emit({ id, job: null, error: cancelled ? undefined : err.message })
    })
}

export function cancelDownload(id: string): void {
  jobs.get(id)?.abort.abort()
}

/** Only ever touches folders inside STUB's own models directory. */
export function removeModel(dir: string): void {
  const target = resolve(dir)
  if (dirname(target)!==resolve(root()) || !lstatSync(target,{throwIfNoEntry:false})?.isDirectory() ||
      !lstatSync(join(target,MANIFEST),{throwIfNoEntry:false})?.isFile()) throw new Error('Эта модель не принадлежит STUB')
  try {
    rmSync(target, { recursive: true, force: true })
  } catch {
    writeFileSync(join(target, REMOVE_MARK), '') // still loaded: gone on the next look
  }
}
