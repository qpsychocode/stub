import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { ChatAccount } from '@shared/chat'
import { api } from '../api'
import { tr } from '../lib/i18n'
import { attachTerminal, closeTerminal, fitTerminal, openTerminal, selectedTerminalText } from '../lib/terminals'

export function NativeDictation({account,append,close}:{account:ChatAccount;append:(s:string)=>void;close:()=>void}): JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const [id,setId] = useState('')
  const [error,setError] = useState('')
  const [reading,setReading] = useState(false)
  const alive = useRef(false)
  useEffect(() => {
    let active = true
    let terminal = ''
    alive.current = true
    const observer = new ResizeObserver(() => { if (terminal) fitTerminal(terminal) })
    if (host.current) observer.observe(host.current)
    if (account.provider === 'claude' || account.provider === 'antigravity') {
      void openTerminal(account.provider,'','',undefined,account.id).then(result => {
        if (!active || !host.current) { closeTerminal(result); return }
        terminal = result
        attachTerminal(result,host.current)
        setId(result)
      }).catch(e => active && setError(e.message))
    }
    return () => { active = false; alive.current = false; observer.disconnect(); if (terminal) closeTerminal(terminal) }
  },[account.id])
  async function insert(): Promise<void> {
    setReading(true)
    setError('')
    try {
      const text = selectedTerminalText(id) || await api.chat.nativeDraft(id)
      if (!alive.current) return
      if (!text) { setError(tr('Пока нет расшифровки')); return }
      append(text)
      close()
    } catch (e) { if (alive.current) setError((e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /,'')) }
    finally { if (alive.current) setReading(false) }
  }
  return <section className="native-dictation" aria-label={tr('Распознавание речи')}>
    <header><strong>{account.name}</strong><button className="chat-quiet" onClick={close} aria-label={tr('Закрыть')}><X size={15}/></button></header>
    <small>{tr(account.provider === 'claude' ? 'Удерживай пробел в панели Claude во время диктовки. Отпусти, чтобы закончить.' : 'Нажми F5 для диктовки в Antigravity.')}</small>
    <div className="native-voice-terminal" ref={host}/>
    {error && <small role="alert">{error}</small>}
    <button className="chat-quiet" disabled={!id || reading} onClick={() => void insert()}>{tr(reading ? 'Читаю расшифровку…' : 'Вставить в черновик')}</button>
  </section>
}
