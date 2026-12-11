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
  const [owner,setOwner] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const own = useRef(false)
  const latest = useRef(dict)
  latest.current = dict
  const profiles = accounts.filter(a => !a.host && !a.container && ['codex','claude','antigravity'].includes(a.provider))
  const selected = profiles.find(a => 'profile:' + a.id === engine)
  const unavailable = engine.startsWith('profile:') && !selected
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
    if (live && dict.phase === 'starting') { dict.cancel(); return }
    if (dict.phase !== 'idle') return
    if (unavailable) { setOpen(true); return }
    own.current = true; setOwner(true); setOpen(false)
    if (selected && selected.provider !== 'codex') { await dict.startNativeChat(selected.id,async text => append(text)); return }
    await dict.startChat(async text => append(text), selected ? samples => api.chat.transcribe(selected.id,samples) : engine === 'openai' ? api.tasks.transcribe : undefined)
  }
  const label = tr(live ? (dict.phase === 'recording' ? 'Завершить диктовку' : 'Обработка диктовки…') : 'Диктовать в чат')
  return <div ref={root} className="chat-voice" onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false) } }}>
    <button className="chat-quiet" aria-label={label} title={label} data-recording={live && dict.phase === 'recording'}
      disabled={disabled || (dict.phase !== 'idle' && !(live && (dict.phase === 'recording' || dict.phase === 'starting')))} onClick={() => void toggle()}>
      {live ? dict.phase === 'recording' ? <Square size={14}/> : <LoaderCircle size={15}/> : <Mic size={16}/>}</button>
    <button className="voice-options" title={tr('Настроить диктовку')} aria-label={tr('Настроить диктовку')} aria-expanded={open} disabled={dict.phase !== 'idle'} onClick={() => setOpen(!open)}><ChevronDown size={12}/></button>
    {open && <div className="chat-voice-panel" role="group" aria-label={tr('Голосовой ввод')}>
      <label>{tr('Распознавание речи')}<select value={engine} onChange={e => { setEngine(e.target.value); localStorage.setItem('stub-chat-asr',e.target.value) }}>
        <option value="local">STUB ({dict.modelName || tr('выбери локальную модель')})</option>
        {profiles.map(a => <option key={a.id} value={'profile:' + a.id}>{a.name} ({a.provider === 'codex' ? 'ChatGPT Dictation' : a.provider === 'claude' ? 'Claude Code /voice' : 'Antigravity Dictation'})</option>)}
        <option value="openai">OpenAI API (gpt-transcribe)</option>
        {unavailable && <option value={engine} disabled>{tr('Профиль недоступен')}</option>}
      </select></label>
      <small>{tr(unavailable ? 'Выбери доступный профиль.' : selected?.provider === 'codex' ? 'Codex распознаёт фразы через выбранный аккаунт ChatGPT.' : selected ? 'Речь появляется в черновике, пока ты говоришь.' : engine === 'openai' ? 'Аудио отправляется в OpenAI. Нужен OPENAI_API_KEY.' : 'Речь распознаётся на компьютере моделью из настроек STUB.')}</small>
    </div>}
  </div>
}
