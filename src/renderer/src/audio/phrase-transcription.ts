const RATE = 16000

// For uninterrupted speech, look back for a quiet 100 ms window rather than
// cutting exactly at the time limit. Keep both sides, including soft consonants.
function quietBoundary(audio: Float32Array): number {
  const width = RATE / 10
  let best = Infinity, point = audio.length
  for (let start = audio.length - 10 * RATE; start + width <= audio.length - RATE; start += width / 2) {
    let energy = 0
    for (let i = start; i < start + width; i++) energy += audio[i] * audio[i]
    if (energy <= best) {
      best = energy
      point = start + width / 2
    }
  }
  return point
}

/** Keep normal requests together. A pause is not necessarily a sentence boundary. */
export class PhraseTranscription {
  private batches: Float32Array[] = []
  private length = 0
  private quiet = 0
  private queue: Float32Array[] = []
  private pending = Promise.resolve()
  private text = ''
  private stopped = false
  private error: Error | undefined

  constructor(private recognize: (audio: Float32Array) => Promise<string>, private partial: (text: string) => void,
    private preview = false) {}

  push(batch: Float32Array): void {
    if (this.stopped) return
    let energy = 0
    for (const sample of batch) energy += sample * sample
    this.quiet = energy < batch.length * 0.00006 ? this.quiet + batch.length : 0
    this.batches.push(batch)
    this.length += batch.length
    if (this.length >= RATE * (this.preview ? 8 : 60) && this.quiet >= RATE * 0.7) this.flush()
    else if (this.length >= RATE * (this.preview ? 30 : 90)) this.flush(true)
  }

  private flush(forced = false): void {
    if (!this.length) return
    const audio = new Float32Array(this.length)
    let offset = 0
    for (const batch of this.batches) { audio.set(batch,offset); offset += batch.length }
    const end = forced ? quietBoundary(audio) : audio.length
    this.batches = end < audio.length ? [audio.slice(end)] : []
    this.length = audio.length - end
    this.quiet = 0
    // Keep quiet speech. Skip only digital silence.
    const clip = audio.subarray(0,end)
    if (!clip.some(sample => Math.abs(sample) > 0.0001)) return
    this.queue.push(clip)
    this.drain()
  }

  // Commit a phrase only after a successful response. If one fails, later
  // microphone batches stay behind it until the user retries or discards.
  private drain(): void {
    this.pending = this.pending.then(async () => {
      while (!this.stopped && !this.error && this.queue.length) {
        const next = (await this.recognize(this.queue[0])).trim()
        if (this.stopped) return
        this.queue.shift()
        if (next) {
          this.text = [this.text,next].filter(Boolean).join(' ')
          this.partial(this.text)
        }
      }
    }).catch(e => { this.error = e instanceof Error ? e : Error(String(e)) })
  }

  retryWith(recognize:(samples:Float32Array)=>Promise<string>):void {
    if(!this.stopped && this.error)this.recognize=recognize
  }

  async finish(retry = false): Promise<string> {
    this.flush()
    if (retry && this.error) {
      this.error = undefined
      this.drain()
    }
    await this.pending
    if (this.error) throw this.error
    return this.text
  }

  cancel(): void {
    this.stopped = true
    this.queue = []
    this.batches = []
    this.length = 0
  }
}
