import { useEffect, useRef, useState } from 'react'
import type { PhoneBoard, PhoneReply, PhoneRequest } from '@shared/remote'

type Command =
  | { action: 'bootstrap' | 'scan' | 'confirm' | 'cancel' | 'forget' }
  | { action: 'prepare'; text: string }
  | { action: 'request'; request: PhoneRequest }

declare global {
  interface Window {
    webkit?: { messageHandlers: { stub: { postMessage(event: Command): Promise<unknown> } } }
  }
}

export interface Session {
  paired: boolean
  address?: string
  cache?: {board:PhoneBoard; time:number}
}

export async function native<T>(event: Command): Promise<T> {
  const bridge = window.webkit?.messageHandlers.stub
  if (!bridge) throw Error('native')
  // WebKit's property-list bridge cannot represent undefined optional fields.
  return await bridge.postMessage(JSON.parse(JSON.stringify(event))) as T
}

export function message(e: unknown) {
  const code = e instanceof Error ? e.message : String(e)
  const messages: Record<string,string> = {
    native:'Откройте приложение STUB на iPhone.',
    camera:'Камера недоступна. Разрешите доступ в настройках iPhone или вставьте код вручную.',
    invalid:'Данные не подошли. Проверьте ввод и повторите.',
    storage:'Нет доступа к связке ключей. Разблокируйте iPhone и повторите.',
    offline:'Компьютер недоступен. Проверьте сеть и Remote Control на ПК.',
    unauthorized:'Нет доступа. Проверьте привязку в STUB на компьютере.',
    large:'Слишком много данных. Сократите текст или откройте проект на компьютере.',
    denied:'Доступ к агенту изменился. Проверьте выбранный профиль на компьютере.',
    missing:'Запись больше недоступна. Обновите проект.',
    conflict:'Тикет изменился на компьютере. Сверьте обе версии.',
    queueChanged:'Очередь изменилась. Проверьте текущую задачу и текст сообщения.',
    deliveryUnknown:'Нет подтверждения доставки. Проверьте задачу на компьютере перед повтором.',
    busy:'Агент уже работает в этом чате.',
    failed:'Команда не выполнена. Проверьте STUB на компьютере.',
    cancelled:''
  }
  return messages[code] ?? messages.offline
}

export function uuid() {
  // randomUUID is not exposed on every local WebKit file origin.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  return Array.from(bytes,(b,i)=>([4,6,8,10].includes(i)?'-':'') + b.toString(16).padStart(2,'0')).join('')
}

export type Link = 'checking'|'online'|'offline'|'unauthorized'|'large'
export interface Selection { project:string; thread:string; limit:number }
export const emptySelection = (project=''):Selection=>({project,thread:'',limit:20})

export function useWorkspace(session:Session) {
  const [board,setBoard] = useState(session.cache?.board)
  const [time,setTime] = useState(session.cache?.time || 0)
  const [link,setLink] = useState<Link>('checking')
  const [selection,select] = useState<Selection>(()=>emptySelection(session.cache?.board.project))
  const [reload,setReload] = useState(0)
  const [saving,setSaving] = useState(false)
  const lock = useRef(false)
  const latest = useRef(board)
  const epoch = useRef(0)
  const refresh = () => setReload(n=>n+1)
  const unavailable = (code:string) => {
    if (code === 'unauthorized') {
      latest.current = undefined
      setBoard(undefined)
      setTime(0)
    }
    setLink(code === 'unauthorized' || code === 'large' ? code : 'offline')
  }
  const write = async (request:PhoneRequest) => {
    if (lock.current) throw Error('busy')
    if (link !== 'online') throw Error('offline')
    lock.current = true
    // A snapshot started before the edit must not overwrite it or its error.
    epoch.current++
    setSaving(true)
    try {
      const result = await native<PhoneReply>({action:'request',request})
      if ('error' in result) throw Error(result.error)
      if (!('ok' in result)) throw Error('failed')
      return result
    } catch (e) {
      const code = e instanceof Error ? e.message : String(e)
      if (code === 'unauthorized' || code === 'offline') unavailable(code)
      throw e
    } finally {
      lock.current = false
      setSaving(false)
      // Retire any older snapshot that may still be in flight.
      epoch.current++
      refresh()
    }
  }

  useEffect(()=>{
    let timer:number|undefined
    let failures = 0
    const poll = async () => {
      clearTimeout(timer)
      if (document.hidden || lock.current) return
      const token = ++epoch.current
      const previous = latest.current
      const {project,thread,limit} = selection
      let delay = 2800
      try {
        const response = await native<PhoneReply>({action:'request',request:{kind:'sync',project,thread,limit,revision:previous?.revision}})
        if (token !== epoch.current) return
        if ('error' in response) throw Error(response.error)
        if ('board' in response) {
          const next = response.board
          latest.current = next
          setBoard(next)
          if (project !== next.project) select(emptySelection(next.project))
        } else if (!('unchanged' in response) || !previous) throw Error('offline')
        setTime(Date.now())
        setLink('online')
        failures = 0
        if (latest.current?.threads.some(t=>t.running)) delay = 900
      } catch (e) {
        if (token !== epoch.current) return
        const code = e instanceof Error ? e.message : String(e)
        unavailable(code)
        // A failed project switch must leave the last cached board accessible.
        if (previous && project !== previous.project && code !== 'unauthorized') select(emptySelection(previous.project))
        delay = Math.min(15000,2000 * (2**failures++))
      }
      if (token === epoch.current) timer = window.setTimeout(poll,delay)
    }
    const resume = () => { void poll() }
    resume()
    document.addEventListener('visibilitychange',resume)
    window.addEventListener('online',resume)
    return ()=>{
      epoch.current++
      clearTimeout(timer)
      document.removeEventListener('visibilitychange',resume)
      window.removeEventListener('online',resume)
    }
  },[selection,reload])
  return {board,time,selection,select,link,refresh,saving,write}
}

export type Workspace = ReturnType<typeof useWorkspace>
