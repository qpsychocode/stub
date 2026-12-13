import { createHash } from 'node:crypto'
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Transform } from 'node:stream'

export function verifyArchive(bytes: number, sha256: string, progress: (size:number)=>void): Transform {
  const hash = createHash('sha256')
  let total = 0
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      total += chunk.length
      if (total > bytes) return done(Error('Превышен размер модели'))
      hash.update(chunk)
      progress(total)
      done(null,chunk)
    },
    flush(done) {
      if (total!==bytes || hash.digest('hex')!==sha256) return done(Error('Контрольная сумма модели не совпадает. Повторите загрузку.'))
      done()
    }
  })
}

// Check the whole staging tree before inspecting model metadata or moving it into place.
export function checkModelTree(root: string): void {
  let remaining = 2*1024**3, entries = 4096
  const pending = [root]
  while (pending.length) {
    const path = pending.pop()!
    const entry = lstatSync(path)
    if (entry.isDirectory()) {
      const names = readdirSync(path)
      entries -= names.length
      if (entries<0) throw Error('Слишком много файлов модели')
      for (const name of names) pending.push(join(path,name))
    } else if (!entry.isFile() || entry.nlink!==1 || (remaining-=entry.size)<0) {
      throw Error('Недопустимый файл в архиве модели')
    }
  }
}
