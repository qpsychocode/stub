// SQLite's built-in NOCASE and LIKE only fold ASCII. Use the same literal
// comparison on the board and in chat, including Cyrillic and punctuation.
export const searchQuery = (text:string) => text.trim().slice(0,160).toLowerCase()

export function searchExcerpt(text:string, needle:string):string | undefined {
  const match = text.toLowerCase().indexOf(needle)
  if (match < 0) return
  const start = Math.max(0,match-38)
  const end = match+needle.length+72
  return (start ? '…' : '')+text.slice(start,end).replace(/\s+/g,' ').trim()+(end < text.length ? '…' : '')
}
