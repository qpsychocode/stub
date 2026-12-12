import { MarkdownBody, type LinkRenderer } from '../../../ui/MarkdownBody'
import { CodeBlock } from './CodeBlock'
import '../styles/chat-markdown.css'

export function ChatMarkdown({text,link,inline}:{text:string;link:LinkRenderer;inline?:(text:string,code:boolean)=>React.ReactNode}) {
  return <MarkdownBody text={text} link={link} inline={inline} code={CodeBlock}/>
}
