// The second pass over a dictation: an offline model hears the same audio and its text replaces the live one.
// `sherpa` is injected so this file never requires the native addon itself.
import { PauseSplitter } from './asr-pauses.ts'
import type { ModelFiles } from './model.ts'

const SAMPLE_RATE = 16000
const THREADS = 4 // measured: more threads get in each other's way and it slows down
const MAX_WAIT_MS = 20_000 // a slow computer falls back to the live text instead of holding up the ticket
const MIN_WORDS_KEPT = 0.6

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

export class Refiner {
  private rec: Any = null
  private splitter: PauseSplitter | null = null
  private parts: string[] = []
  private next = 0
  private chain: Promise<void> = Promise.resolve()
  private run = 0
  private failed = false

  constructor(private sherpa: Any) {}

  get loaded(): boolean {
    return this.rec !== null
  }

  load(m: ModelFiles): void {
    this.cancel()
    this.rec = new this.sherpa.OfflineRecognizer({
      featConfig: { sampleRate: SAMPLE_RATE, featureDim: 64 },
      modelConfig: {
        transducer: { encoder: m.encoder, decoder: m.decoder, joiner: m.joiner },
        tokens: m.tokens,
        numThreads: THREADS,
        provider: 'cpu',
        debug: 0,
        modelType: 'nemo_transducer'
      },
      decodingMethod: 'greedy_search'
    })
  }

  unload(): void {
    this.cancel()
    this.rec = null
  }

  begin(): void {
    if (!this.rec) return
    this.run++
    this.splitter = new PauseSplitter()
    this.parts = []
    this.next = 0
    this.failed = false
  }

  /** Long speech is decoded phrase by phrase as it comes, so stopping only has to wait for the last phrase. */
  push(samples: Float32Array): void {
    if (!this.splitter) return
    for (const phrase of this.splitter.push(samples)) this.enqueue(phrase)
  }

  private enqueue(samples: Float32Array): void {
    const run = this.run
    const index = this.next++
    this.chain = this.chain.then(async () => {
      if (run !== this.run || !this.rec) return
      try {
        const stream = this.rec.createStream()
        stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE })
        await this.rec.decodeAsync(stream)
        if (run === this.run) this.parts[index] = String(this.rec.getResult(stream).text ?? '').trim()
      } catch (err) {
        console.error('[stub] refine failed', err)
        if (run === this.run) this.failed = true
      }
    })
  }

  /** Resolves with the whole text, or '' when there is none in time. */
  async finish(): Promise<string> {
    if (!this.splitter) return ''
    const rest = this.splitter.flush()
    this.splitter = null
    if (rest) this.enqueue(rest)
    const run = this.run
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<string>((r) => (timer = setTimeout(() => r(''), MAX_WAIT_MS)))
    const done = this.chain.then(() => (this.failed || run !== this.run ? '' : this.parts.filter(Boolean).join(' ')))
    const text = await Promise.race([done, late])
    clearTimeout(timer)
    this.run++ // whatever is still decoding belongs to nobody now
    return text
  }

  cancel(): void {
    this.splitter = null
    this.run++
  }
}

const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length

/** The refined text if it can be trusted; the model is Russian only and has been seen dropping chunks of speech. */
export function trustedRefinement(live: string, refined: string): string {
  if (!refined || !live) return ''
  const cyrillic = (live.match(/\p{Script=Cyrillic}/gu) ?? []).length
  const latin = (live.match(/\p{Script=Latin}/gu) ?? []).length
  if (cyrillic < latin) return ''
  if (wordCount(refined) < wordCount(live) * MIN_WORDS_KEPT) return ''
  return refined
}
