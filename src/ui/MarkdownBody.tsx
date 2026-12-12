import type { MarkedToken, Token, Tokens } from 'marked'
import { Fragment, type ComponentType, type ReactNode } from 'react'
import { markdownTokens } from '../shared/markdown'

export type LinkRenderer = (token: Tokens.Link | Tokens.Image) => ReactNode
const entities: Record<string,string> = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:'\u00a0'}

// Both STUB interfaces render the same syntax. Each supplies its own code
// and link presentation so a phone never imports desktop APIs or file handlers.
export function MarkdownBody({text,link,code:CodeBlock,inline}:{
  inline?:(text:string,code:boolean)=>ReactNode
  text:string;link:LinkRenderer;code:ComponentType<{text:string;lang?:string}>
}) {
  const tokens = markdownTokens(text)
  if (!tokens) return <div className="reply-plain">{text}</div>
  const render = (items:Token[],depth = 0): ReactNode => {
    if (depth > 32) return items.map(t=>t.raw).join('')
    const nested = (children:Token[]) => render(children,depth+1)
    function element(t:MarkedToken): ReactNode {
      switch (t.type) {
        case 'def': case 'space': return null
        case 'text': {
          if(t.tokens) return nested(t.tokens)
          const value=t.text.replace(/&(amp|lt|gt|quot|apos|nbsp);/g,(_,name:string)=>entities[name])
          return inline?.(value,false) ?? value
        }
        case 'escape': return t.text
        case 'paragraph': return <div className="reply-paragraph">{nested(t.tokens)}</div>
        case 'br': return <br/>
        case 'hr': return <hr/>
        case 'heading': {
          const Heading = (['h2','h3','h4','h5','h6','h6'] as const)[t.depth-1]
          return <Heading>{nested(t.tokens)}</Heading>
        }
        case 'em': return <em>{nested(t.tokens)}</em>
        case 'strong': return <strong>{nested(t.tokens)}</strong>
        case 'del': return <del>{nested(t.tokens)}</del>
        case 'code': return <CodeBlock text={t.text} lang={t.lang}/>
        case 'codespan': return inline?.(t.text,true) ?? <code>{t.text}</code>
        case 'blockquote': return <blockquote>{nested(t.tokens)}</blockquote>
        case 'list': return t.ordered
          ? <ol start={typeof t.start === 'number' ? t.start : 1}>{nested(t.items)}</ol>
          : <ul>{nested(t.items)}</ul>
        case 'list_item': return <li className={t.task ? 'reply-task' : undefined}>{nested(t.tokens)}</li>
        case 'checkbox': return <input type="checkbox" checked={t.checked} disabled readOnly/>
        case 'table': {
          const cells = (row:Tokens.TableCell[], Cell:'td'|'th') => row.map((cell,i) =>
            <Cell key={i} scope={Cell === 'th' ? 'col' : undefined} style={{textAlign:cell.align || 'left'}}>{nested(cell.tokens)}</Cell>)
          return <div className="reply-table" tabIndex={0}><table>
            <thead><tr>{cells(t.header,'th')}</tr></thead>
            <tbody>{t.rows.map((row,i)=><tr key={i}>{cells(row,'td')}</tr>)}</tbody>
          </table></div>
        }
        case 'link': case 'image': return link(t)
        // Agent-provided HTML is always literal text, even when streaming.
        case 'html': return t.raw
      }
    }
    return items.map((item,i)=><Fragment key={i}>{element(item as MarkedToken)}</Fragment>)
  }
  return <div className="reply-markdown">{render(tokens)}</div>
}
