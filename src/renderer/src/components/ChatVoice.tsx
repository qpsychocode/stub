import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Mic, Square, LoaderCircle } from 'lucide-react'
import type { Dictation } from '../store/useDictation'
import { DictationEngine } from './DictationEngine'
import { tr } from '../lib/i18n'

export function ChatVoice({dict,threadId,initialText,replace,disabled,focused}: {
  dict:Dictation; threadId:string; initialText:()=>string; replace:(text:string)=>void; disabled:boolean; focused:boolean
}): JSX.Element {
  const [open,setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const latest = useRef(dict)
  latest.current = dict
  const live = dict.voiceThread === threadId && dict.chatVoice
  const shortcut = useRef(() => {})
  shortcut.current = () => { if (!disabled) void toggle() }
  useEffect(() => {
    if (focused) return dict.registerChatShortcut(() => shortcut.current())
  },[dict.registerChatShortcut, focused])
  useEffect(() => () => {
    const d = latest.current
    if (d.voiceThread !== threadId || !d.chatVoice) return
    if (d.phase === 'recording') void d.stop()
    if (d.phase === 'starting') d.cancel()
  }, [threadId])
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
    setOpen(!!dict.engineHint)
    await dict.startChat(async text => replace(text), initialText(), threadId)
  }
  const label = tr(live ? (dict.phase === 'recording' ? 'Завершить диктовку' : 'Обработка диктовки…') : 'Диктовать в чат')
  return <div ref={root} className="chat-voice" onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false) } }}>
    <button className="chat-quiet" aria-label={label} title={[label,dict.engineLabel].filter(Boolean).join(' · ')} data-recording={live && dict.phase === 'recording'}
      disabled={disabled || (dict.phase !== 'idle' && !(live && (dict.phase === 'recording' || dict.phase === 'starting')))} onClick={() => void toggle()}>
      {live ? dict.phase === 'recording' ? <Square size={14}/> : <LoaderCircle size={15}/> : <Mic size={16}/>}</button>
    <button className="voice-options" title={tr('Настроить диктовку')} aria-label={tr('Настроить диктовку')} aria-expanded={open} disabled={dict.phase !== 'idle'} onClick={() => setOpen(!open)}><ChevronDown size={12}/></button>
    {open && <div className="chat-voice-panel" role="group" aria-label={tr('Голосовой ввод')}>
      <DictationEngine dict={dict} />
      <details className="dictionary"><summary>{tr('Запомнить исправление')}</summary>
        <form onSubmit={e=>{
          e.preventDefault()
          const fields=new FormData(e.currentTarget)
          const from=String(fields.get('from')||'').trim(),to=String(fields.get('to')||'').trim()
          if(!from || !to || from===to)return
          window.dispatchEvent(new CustomEvent('stub-remember',{detail:[from,to]}))
          setOpen(false)
        }}>
          <input required name="from" maxLength={70} pattern="[^=]+" placeholder={tr('Как услышал STUB')}/>
          <input required name="to" maxLength={70} pattern="[^=]+" placeholder={tr('Как нужно писать')}/>
          <button className="chat-quiet">{tr('Добавить в словарь')}</button>
        </form>
      </details>
    </div>}
  </div>
}
