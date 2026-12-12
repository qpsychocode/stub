export interface ChatFile { source: string; name: string; id?: string; bytes?: number; sha256?: string; origin?: 'user' | 'ticket'; clarification?: number }
export type ChatInput =
  | {type:'file'; name:string; data:Uint8Array}
  | {type:'ticket'; ticketId:string; id:string}
  | {type:'saved'; turn:string; id:string}
export const MAX_INPUTS = 8
export const MAX_INPUT_BYTES = 30 * 1024 * 1024
export const MAX_TURN_BYTES = 64 * 1024 * 1024
export interface ReplyLink { label: string; target: string; image: boolean }

export function webAddress(value: string): string | undefined {
  if (!/^https?:\/\//i.test(value) || value.length > 8192) return
  try {
    const url = new URL(value)
    if (!url.username && !url.password) return url.href
  } catch { /* Incomplete streaming URL. */ }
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


export const previewable = (name:string):boolean =>
  /\.(?:pdf|txt|log|md|mdx|jsonl?|csv|yaml|yml|toml|ini|sql|xml|html?|css|scss|[cm]?[jt]sx?|vue|svelte|rs|go|rb|py|php|java|swift|kt|c|h|cpp|hpp|cs|sh|ps1|diff|patch)$/i.test(name)

// A display name only. The main process resolves and checks the path on demand.
export function replyName(source:string):string {
  const part=source.replace(/(?:#L\d+(?:C\d+)?(?:-L?\d+)?|:\d+(?::\d+)?)$/i,'').split(/[\\/]/).at(-1) || ''
  try { return decodeURIComponent(part) } catch { return part }
}

// Only free text goes to search. Never submit local paths, private URLs or
// text that looks like a different protocol to a search engine.
export function browserAddress(value:string):string|undefined {
  const raw=value.trim()
  if(!raw || raw.length>8192 || /[\\\x00-\x1f]/.test(raw)) return
  if(/^https?:\/\//i.test(raw)) return webAddress(raw)
  if(/^(?:localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0)(?:[:/?#]|$)/i.test(raw)) return webAddress('http://'+raw)
  if(/^(?:[^/\s:]+\.[^/\s:]+|[\w-]+:\d+)(?:[:/?#]|$)/.test(raw)) return webAddress('https://'+raw)
  if(/^(?:\w[\w.+-]*:|[/.~]|.*@)/i.test(raw) || raw.includes('://')) return
  return searchUrl(raw)
}
export function searchUrl(query:string):string {
  return 'https://duckduckgo.com/?q='+encodeURIComponent(query)
}
