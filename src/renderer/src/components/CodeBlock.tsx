import type { ReactNode } from 'react'
import { tr } from '../lib/i18n'
import { CopyButton } from './CopyButton'

const keywords = new Set(('as async await break case catch class const continue def default delete do else enum export extends false finally for from function if implements import in instanceof interface let match new null of pass public private protected raise return static switch this throw true try type typeof undefined var void while with yield ' +
  'abstract and assert bool char double elif except final fn func go impl int long mod mut none not or package pub self str string struct trait use val where ' +
  'select count insert update set table create order by desc asc distinct union drop into values left inner join on group limit having is primary key ' +
  'echo exit fi then done local return sudo npm git').split(' '))
const supported = /^(js|jsx|mjs|javascript|ts|tsx|typescript|jsonc?|css|py|python|rb|ruby|rs|rust|go|java|cpp|c|c#|cs|csharp|php|sh|shell|bash|zsh|powershell|ps1|yaml|yml|sql)$/i

// A bounded, single-pass lexical highlighter. All output stays React text.
function highlight(code: string, language: string): ReactNode {
  if (code.length > 50000 || !supported.test(language)) return code
  const hash = /^(py|python|rb|ruby|sh|shell|bash|zsh|powershell|ps1|yaml|yml)$/i.test(language)
  const sql = /^sql$/i.test(language)
  const comments = hash ? /#[^\n]*/ : sql ? /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/ : /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/
  const tokens = /"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|\x60(?:\\.|[^\x60\\])*\x60?|\b(?:0x[\da-f]+|\d+(?:\.\d+)?)\b|[a-z_$][\w$]*/
  const scanner = new RegExp(comments.source + '|' + tokens.source,'gi')
  const result: ReactNode[] = []
  let end = 0
  for (const match of code.matchAll(scanner)) {
    const value = match[0]
    const kind = /^(?:#|\/\/|\/\*|--)/.test(value) ? 'comment'
      : /^["'\x60]/.test(value) ? 'string'
      : /^\d/.test(value) ? 'number'
      : keywords.has(value.toLowerCase()) ? 'keyword' : ''
    if (!kind) continue
    if (match.index > end) result.push(code.slice(end,match.index))
    result.push(<span key={match.index} className={'syntax-'+kind}>{value}</span>)
    end = match.index+value.length
    if (result.length > 5000) return code
  }
  result.push(code.slice(end))
  return result
}

export function CodeBlock({text,lang}:{text:string;lang?:string}) {
  const language = lang?.trim().split(/\s+/)[0]?.slice(0,40) || ''
  return <div className="reply-code">
    <div className="reply-code-header"><span>{language || 'text'}</span>
      <CopyButton text={text} label={tr('Копировать код')} showLabel/>
    </div>
    <pre tabIndex={0}><code>{highlight(text,language)}</code></pre>
  </div>
}
