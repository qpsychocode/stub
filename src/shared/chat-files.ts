export interface ChatFile { source: string; name: string; id?: string; bytes?: number; sha256?: string; origin?: 'user' | 'ticket' }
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

