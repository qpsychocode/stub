/** File-based recognizers get ordered, non-overlapping phrases as the user pauses. */
export class PhraseTranscription {
  private batches: Float32Array[] = []
  private length = 0
  private quiet = 0
  private queue: Float32Array[] = []
  private pending = Promise.resolve()
  private text = ''
  private stopped = false
  private error: Error | undefined

  constructor(private recognize: (audio: Float32Array) => Promise<string>, private partial: (text: string) => void) {}

  push(batch: Float32Array): void {
    if (this.stopped) return
    let energy = 0
    for (const sample of batch) energy += sample * sample
    this.quiet = energy < batch.length * 0.00006 ? this.quiet + batch.length : 0
    this.batches.push(batch)
    this.length += batch.length
    if (this.length >= 16000 * 3 && this.quiet >= 8000 || this.length >= 16000 * 20) this.flush()
  }

  private flush(): void {
    if (!this.length) return
    const audio = new Float32Array(this.length)
    let offset = 0
    for (const batch of this.batches) { audio.set(batch,offset); offset += batch.length }
    this.batches = []
    this.length = 0
    this.quiet = 0
    // Keep quiet speech. Skip only digital silence.
    if (!audio.some(sample => Math.abs(sample) > 0.0001)) return
    this.queue.push(audio)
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
