import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Mic, Square, LoaderCircle } from 'lucide-react'
import type { Dictation } from '../store/useDictation'
import { DictationEngine } from './DictationEngine'
import { tr } from '../lib/i18n'

export function ChatVoice({dict,threadId,initialText,replace,disabled}: {
  dict:Dictation; threadId:string; initialText:()=>string; replace:(text:string)=>void; disabled:boolean
}): JSX.Element {
  const [open,setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const own = useRef(false)
  const latest = useRef(dict)
  latest.current = dict
  const live = own.current && dict.chatVoice
  const shortcut = useRef(() => {})
  shortcut.current = () => { if (!disabled) void toggle() }
  useEffect(() => {
    const unregister = dict.registerChatShortcut(() => shortcut.current())
    return () => {
      unregister()
      if (own.current && latest.current.chatVoice) latest.current.cancel()
      own.current = false
    }
  },[dict.registerChatShortcut, threadId])
  useEffect(() => {
    if (!open) return
    const outside = (e:PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown',outside)
    return () => document.removeEventListener('pointerdown',outside)
  },[open])
  async function toggle():Promise<void> {
    if (live && dict.phase === 'recording') { await dict.stop(); return }
    if (live && dict.phase === 'starting') { dict.cancel(); return }
    if (dict.phase !== 'idle') return
    own.current = true
    setOpen(!!dict.engineHint)
    await dict.startChat(async text => replace(text), initialText())
  }
  const label = tr(live ? (dict.phase === 'recording' ? 'Завершить диктовку' : 'Обработка диктовки…') : 'Диктовать в чат')
  return <div ref={root} className="chat-voice" onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false) } }}>
    <button className="chat-quiet" aria-label={label} title={label} data-recording={live && dict.phase === 'recording'}
      disabled={disabled || (dict.phase !== 'idle' && !(live && (dict.phase === 'recording' || dict.phase === 'starting')))} onClick={() => void toggle()}>
      {live ? dict.phase === 'recording' ? <Square size={14}/> : <LoaderCircle size={15}/> : <Mic size={16}/>}</button>
    <button className="voice-options" title={tr('Настроить диктовку')} aria-label={tr('Настроить диктовку')} aria-expanded={open} disabled={dict.phase !== 'idle'} onClick={() => setOpen(!open)}><ChevronDown size={12}/></button>
    {open && <div className="chat-voice-panel" role="group" aria-label={tr('Голосовой ввод')}>
      <DictationEngine dict={dict} />
    </div>}
  </div>
}
