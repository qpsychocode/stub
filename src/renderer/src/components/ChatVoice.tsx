import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Mic, Square, LoaderCircle } from 'lucide-react'
import type { ChatAccount } from '@shared/chat'
import type { Dictation } from '../store/useDictation'
import { api } from '../api'
import { tr } from '../lib/i18n'

export function ChatVoice({dict,accounts,threadId,append,disabled}: {
  dict:Dictation; accounts:ChatAccount[]; threadId:string; append:(text:string)=>void; disabled:boolean
}): JSX.Element {
  const [open,setOpen] = useState(false)
  const [engine,setEngine] = useState(() => localStorage.getItem('stub-chat-asr') || 'local')
  const [editor,setEditor] = useState(() => localStorage.getItem('stub-chat-voice-editor') || '')
  const [owner,setOwner] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const own = useRef(false)
  const latest = useRef(dict)
  latest.current = dict
  const editing = accounts.filter(a => ['codex','claude','antigravity'].includes(a.provider))
  const selected = editing.find(a => a.id === editor)
  const live = owner && dict.chatVoice
  useEffect(() => () => { if (own.current && latest.current.chatVoice) latest.current.cancel() },[threadId])
  useEffect(() => {
    if (!open) return
    const outside = (e:PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown',outside)
    return () => document.removeEventListener('pointerdown',outside)
  },[open])
  async function toggle():Promise<void> {
    if (live && dict.phase === 'recording') { await dict.stop(); return }
    if (dict.phase !== 'idle') return
    own.current = true; setOwner(true); setOpen(false)
    await dict.startChat(async text => {
      if (!selected) { append(text); return }
      try { append(await api.chat.polishVoice(selected.id,text) || text) }
      catch (error) { append(text); throw error }
    },engine === 'openai')
  }
  const label = tr(live ? (dict.phase === 'recording' ? 'Завершить диктовку' : 'Обработка диктовки…') : 'Диктовать в чат')
  return <div ref={root} className="chat-voice" onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false) } }}>
    <button className="chat-quiet" aria-label={label} title={label} data-recording={live && dict.phase === 'recording'}
      disabled={disabled || (dict.phase !== 'idle' && !(live && dict.phase === 'recording'))} onClick={() => void toggle()}>
      {live ? dict.phase === 'recording' ? <Square size={14}/> : <LoaderCircle size={15}/> : <Mic size={16}/>}</button>
    <button className="voice-options" title={tr('Настроить диктовку')} aria-label={tr('Настроить диктовку')} aria-expanded={open} disabled={dict.phase !== 'idle'} onClick={() => setOpen(!open)}><ChevronDown size={12}/></button>
    {open && <div className="chat-voice-panel" role="group" aria-label={tr('Голосовой ввод')}>
      <label>{tr('Распознавание речи')}<select value={engine} onChange={e => { setEngine(e.target.value); localStorage.setItem('stub-chat-asr',e.target.value) }}>
        <option value="local">{tr('Локальная модель STUB')}</option><option value="openai">OpenAI API</option></select></label>
      <label>{tr('Обработка текста')}<select value={selected?.id || ''} onChange={e => { setEditor(e.target.value); localStorage.setItem('stub-chat-voice-editor',e.target.value) }}>
        <option value="">{tr('Оставить расшифровку')}</option>{editing.map(a => <option key={a.id} value={a.id}>{a.name}{a.host && ' · ' + a.host}</option>)}</select></label>
      <small>{engine === 'openai' ? tr('Аудио отправляется в OpenAI. Нужен OPENAI_API_KEY.') : tr('Речь распознаётся на компьютере моделью из настроек STUB.')}</small>
    </div>}
  </div>
}
