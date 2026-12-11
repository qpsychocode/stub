// The user's replacement list, one "what = with what" per line. A * at the end of a word also takes its endings: "стаб*" covers "стаба".
const WORD_EDGE_BEFORE = '(?<![\\p{L}\\p{N}])'
const WORD_EDGE_AFTER = '(?![\\p{L}\\p{N}])'
const ENDING = '\\p{L}{0,3}'

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function applyReplacements(text: string, rules: string | undefined): string {
  let out = text
  for (const line of (rules ?? '').split('\n')) {
    const at = line.indexOf('=')
    if (at < 0) continue
    const from = line.slice(0, at).trim()
    const to = line.slice(at + 1).trim()
    if (!from || !to) continue
    const open = from.endsWith('*')
    const words = (open ? from.slice(0, -1) : from).trim().split(/\s+/).map(escapeRegex).join('\\s+')
    if (!words) continue
    const re = new RegExp(WORD_EDGE_BEFORE + words + (open ? ENDING : '') + WORD_EDGE_AFTER, 'giu')
    out = out.replace(re, () => to)
  }
  return out
}
