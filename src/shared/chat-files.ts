export interface ChatFile { source: string; name: string; id?: string; bytes?: number }
export interface ReplyLink { label: string; target: string; image: boolean }
export type ReplyPart = string | ReplyLink

export function webAddress(value: string): string | undefined {
  if (!/^https?:\/\//i.test(value) || value.length > 8192) return
  try {
    const url = new URL(value)
    if (!url.username && !url.password) return url.href
  } catch { /* Incomplete streaming URL. */ }
}

export function replyParts(text: string): ReplyPart[] {
  // Code samples stay literal. Angle brackets support file names containing spaces.
  const tokens = /(?:\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\x60\n]*\x60)|(!?)\[([^\]\n]{0,512})\]\((?:<([^>\n]{1,4096})>|((?:[^()\s]|\([^()\n]*\)){1,4096}))\)|https?:\/\/[^\s<>"\x60]+/gi
  const parts: ReplyPart[] = []
  let end = 0
  for (const match of text.matchAll(tokens)) {
    if (match[0].startsWith('\x60')) continue
    let raw = match[4] || match[3] || match[0].replace(/[.,;:!?]+$/, '')
    if (match[1] === undefined && raw.endsWith(')')) {
      const extra = (raw.match(/\)/g)?.length || 0) - (raw.match(/\(/g)?.length || 0)
      if (extra > 0) raw = raw.slice(0,-Math.min(extra,raw.match(/\)+$/)![0].length))
    }
    if (!raw || (!webAddress(raw) && (/^[a-z][\w+.-]*:/i.test(raw) && !/^[a-z]:[\\/]/i.test(raw) || /^[/\\]{2}/.test(raw)))) continue
    const start = match.index!
    if (start > end) parts.push(text.slice(end,start))
    parts.push({ label:match[2] || raw, target:raw, image:match[1] === '!' })
    end = start + (match[1] !== undefined ? match[0].length : raw.length)
  }
  if (end < text.length) parts.push(text.slice(end))
  return parts
}

const mediaTypes: Record<string,string> = {
  png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp', avif:'image/avif', bmp:'image/bmp', svg:'image/svg+xml',
  mp4:'video/mp4', webm:'video/webm', mov:'video/quicktime', ogv:'video/ogg',
  mp3:'audio/mpeg', wav:'audio/wav', ogg:'audio/ogg', oga:'audio/ogg', m4a:'audio/mp4', flac:'audio/flac', aac:'audio/aac'
}
export function mediaType(path: string): string | undefined {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase()
  return ext && Object.hasOwn(mediaTypes,ext) ? mediaTypes[ext] : undefined
}

