import { lexer, walkTokens, type Token, type MarkedToken } from 'marked'

// Parse once per render. A very large paste or excessive nesting remains readable
// as plain text, without asking React to mount an unbounded number of elements.
export function markdownTokens(text: string): MarkedToken[] | undefined {
  if (text.length > 256 * 1024) return
  try {
    const tokens = lexer(text,{gfm:true,breaks:true})
    let count = 0
    walkTokens(tokens,() => { if (++count > 16000) throw Error('Too many tokens') })
    return tokens as MarkedToken[]
  } catch { return }
}

export function projectPath(value: string) {
  return !!value && value.length <= 4096 && !/^[#?]|^[/\\]{2}|[\x00-\x1f]/.test(value) &&
    (!/^[a-z][\w+.-]*:/i.test(value) || /^[a-z]:[\\/]/i.test(value))
}

// Match the renderer exactly. Examples inside code, HTML and inline code cannot
// cause an implicit file copy. URLs and file: links never become attachments.
export function attachmentTargets(text: string, limit: number): Set<string> {
  const sources = new Set<string>()
  if (limit <= 0 || !text.includes('[')) return sources
  const tokens = markdownTokens(text)
  if (tokens) walkTokens(tokens,(token: Token) => {
    if (sources.size < limit && (token.type === 'link' || token.type === 'image') && projectPath(token.href)) sources.add(token.href)
  })
  return sources
}
