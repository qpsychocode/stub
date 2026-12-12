import { MarkdownBody, type LinkRenderer } from '../../../ui/MarkdownBody'
import { CodeBlock } from './CodeBlock'
import '../styles/chat-markdown.css'

export function ChatMarkdown({text,link}:{text:string;link:LinkRenderer}) {
  return <MarkdownBody text={text} link={link} code={CodeBlock}/>
}
