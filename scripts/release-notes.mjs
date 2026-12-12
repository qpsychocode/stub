import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function releaseNotes(currentVersion, level) {
  const parts = currentVersion.split('.').map(Number)
  if (parts.length !== 3 || !parts.every(Number.isSafeInteger)) throw Error('Expected a numeric desktop version')
  if (level !== 'current') {
    const index = ['major', 'minor', 'patch'].indexOf(level)
    if (index < 0) throw Error('Expected patch, minor, major or current')
    parts[index] += 1
    parts.fill(0, index + 1)
  }

  const version = parts.join('.')
  const file = join('docs', 'releases', version + '.md')
  const body = readFileSync(file, 'utf8').trim()
  const heading = /^## ([^\r\n]+)\r?\n/.exec(body)?.[1]?.trim()
  const paragraphs = body.split(/\r?\n\s*\r?\n/).slice(1)
  if (!heading || !paragraphs.some(p => /^\p{L}/u.test(p.trim()))) {
    throw Error('Add a feature heading and a user-facing description to ' + file)
  }
  return { version, file, title: 'STUB ' + version + ' — ' + heading }
}
