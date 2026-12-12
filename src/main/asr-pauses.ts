// Cuts long speech at pauses: the offline recognizer loses words past about a minute, and every cut risks a made-up word at its edge, so cuts stay rare.
const SAMPLE_RATE = 16000
const FRAME = 320 // 20 ms
const MIN_PHRASE = 30 * SAMPLE_RATE
const MAX_PHRASE = 45 * SAMPLE_RATE
const PAUSE_FRAMES = 15 // 300 ms
const SEARCH_BACK = 10 * SAMPLE_RATE // how far back a forced cut looks for the quietest moment
const MIN_LEVEL = 0.004

export class PauseSplitter {
  private buf = new Float32Array(MAX_PHRASE + SAMPLE_RATE)
  private len = 0
  private scanned = 0 // frames already looked at, in samples
  private quietRun = 0
  private heardSpeech = false
  private floor = MIN_LEVEL / 3
  private levels: number[] = [] // one per scanned frame

  /** Returns the phrases this audio completed. */
  push(samples: Float32Array): Float32Array[] {
    const out: Float32Array[] = []
    let at = 0
    while (at < samples.length) {
      const n = Math.min(samples.length - at, this.buf.length - this.len)
      this.buf.set(samples.subarray(at, at + n), this.len)
      this.len += n
      at += n
      this.scan(out)
    }
    return out
  }

  private scan(out: Float32Array[]): void {
    while (this.scanned + FRAME <= this.len) {
      let sum = 0
      for (let i = this.scanned; i < this.scanned + FRAME; i++) sum += this.buf[i] * this.buf[i]
      const level = Math.sqrt(sum / FRAME)
      this.levels.push(level)
      this.scanned += FRAME
      // The floor follows quiet quickly and loud slowly, so it settles on the room's noise.
      this.floor += (level - this.floor) * (level < this.floor ? 0.2 : 0.002)
      if (level > Math.max(MIN_LEVEL, this.floor * 3)) {
        this.heardSpeech = true
        this.quietRun = 0
      } else {
        this.quietRun++
      }
      if (this.quietRun >= PAUSE_FRAMES && this.scanned >= MIN_PHRASE && this.heardSpeech) {
        this.cut(this.scanned - (this.quietRun * FRAME) / 2, out)
      } else if (this.scanned >= MAX_PHRASE) {
        this.cut(this.heardSpeech ? this.quietestPoint() : this.scanned, out)
      }
    }
  }

  private quietestPoint(): number {
    const first = Math.max(0, this.levels.length - Math.floor(SEARCH_BACK / FRAME))
    let best = first
    for (let i = first; i < this.levels.length; i++) if (this.levels[i] <= this.levels[best]) best = i
    return (best + 1) * FRAME
  }

  private cut(point: number, out: Float32Array[]): void {
    const hadSpeech = this.heardSpeech
    if (hadSpeech) out.push(this.buf.slice(0, point))
    this.buf.copyWithin(0, point, this.len)
    this.len -= point
    // Whatever is left after the cut is looked at again as the start of the next phrase.
    this.levels = []
    this.scanned = 0
    this.quietRun = 0
    this.heardSpeech = false
    const floor = this.floor
    const held: Float32Array[] = []
    this.scan(held)
    this.floor = floor
    out.push(...held)
  }

  /** The unfinished phrase, once recording has stopped. */
  flush(): Float32Array | null {
    const rest = this.heardSpeech ? this.buf.slice(0, this.len) : null
    this.len = 0
    this.scanned = 0
    this.quietRun = 0
    this.heardSpeech = false
    this.levels = []
    return rest
  }
}
