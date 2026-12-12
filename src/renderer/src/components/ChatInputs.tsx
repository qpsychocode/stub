import { useEffect, useRef, useState } from 'react'
import { FileText, Paperclip, X } from 'lucide-react'
import type { Ticket, TicketImage } from '@shared/contract'
import type { ChatTurn } from '@shared/chat'
import { MAX_INPUT_BYTES, MAX_INPUTS, MAX_TURN_BYTES, type ChatInput, type ChatFile } from '@shared/chat-files'
import { tr } from '../lib/i18n'
import '../styles/chat-inputs.css'

type DraftInput =
  | {type:'file'; file:File}
  | {type:'ticket'; image:TicketImage; ticketId:string}
  | {type:'saved'; file:ChatFile; turn:string}

// File objects stay in memory while switching threads. Never put bytes or
// filesystem paths in localStorage, sessionStorage or chat text.
const drafts = new Map<string,DraftInput[]>()
export const forgetChatInputs = (thread:string) => drafts.delete(thread)
const fromTicket = (ticket?:Ticket):DraftInput[] => (ticket?.images || []).map(image=>({type:'ticket',ticketId:ticket!.id,image}))

export function clipboardFiles(data:DataTransfer):File[] {
  if (data.files.length) return Array.from(data.files)
  return Array.from(data.items).flatMap(item=>item.kind==='file' ? item.getAsFile() || [] : [])
}

export function inputError(message: string): string {
  if (message.includes('STUB_ALREADY_RUNNING')) return tr('Задача уже выполняется. Для переноса нажмите «В фон».')
  if (message.includes('STUB_ALREADY_BACKGROUND')) return tr('Задача уже выполняется в фоновой подсессии.')
  if (message.includes('STUB_ALREADY_QUEUED')) return tr('Задача уже в очереди. Уберите её из очереди перед отправкой в фон.')
  if (message.includes('STUB_PROFILE_CHANGED')) return tr('Профиль или папка проекта изменились. Проверьте их перед повторной отправкой.')
  if (message.includes('STUB_MOVED_DELEGATION')) return tr('Задача уже в фоне. Запустить ещё одну подсессию из неё нельзя.')
  if (message.includes('STUB_TASK_ENDED')) return tr('Задача уже завершилась или перенесена.')
  if (message.includes('STUB_INPUT_REMOTE')) return tr('Для вложений выберите локальный профиль или уберите файлы.')
  if (message.includes('STUB_INPUT_READ')) return tr('Не удалось прочитать файл. Прикрепите его заново.')
  if (message.includes('STUB_INPUT_WORKSPACE')) return tr('Не удалось подготовить файлы. Проверьте доступ к папке проекта и свободное место.')
  if (message.includes('STUB_INPUT_MISSING')) return tr('Вложение недоступно. Уберите его или прикрепите заново.')
  if (message.includes('STUB_INPUT_EMPTY')) return tr('Пустой файл нельзя прикрепить.')
  if (message.includes('STUB_INPUT_INVALID')) return tr('Проверьте имя и формат файла.')
  if (message.includes('STUB_INPUT_LIMIT')) return tr('До 8 файлов, по 30 МБ каждый и 64 МБ суммарно.')
  return message
}

function validate(items:DraftInput[]) {
  let total = 0
  if (items.length > MAX_INPUTS) throw Error('STUB_INPUT_LIMIT')
  for (const item of items) {
    if (item.type === 'ticket') continue
    const bytes = item.type === 'file' ? item.file.size : item.file.bytes ?? 0
    if (!bytes) throw Error('STUB_INPUT_EMPTY')
    total += bytes
    if (bytes > MAX_INPUT_BYTES || total > MAX_TURN_BYTES) throw Error('STUB_INPUT_LIMIT')
  }
}

export function useChatInputs(thread:string, ticket:Ticket|undefined, persisted:boolean, setError:(v:string)=>void) {
  const [items,setItems] = useState<DraftInput[]>(()=>drafts.get(thread) ?? (persisted ? [] : fromTicket(ticket)))
  const replace = (next:DraftInput[]) => {
    drafts.set(thread,next)
    setItems(next)
    setError('')
  }
  const add = (extra:DraftInput[]) => {
    const next = [...items,...extra.filter(row=>row.type !== 'ticket' || !items.some(t=>t.type === 'ticket' && t.image.id === row.image.id))]
    try { validate(next); replace(next) }
    catch (e) { setError(inputError((e as Error).message)) }
  }
  const collect = async ():Promise<ChatInput[] | undefined> => {
    validate(items)
    if (!items.length) return
    return Promise.all(items.map(async (item):Promise<ChatInput>=>{
      if (item.type === 'ticket') return {type:'ticket',ticketId:item.ticketId,id:item.image.id}
      if (item.type === 'saved') return {type:'saved',turn:item.turn,id:item.file.id!}
      const buffer = await item.file.arrayBuffer().catch(()=>{ throw Error('STUB_INPUT_READ') })
      return {type:'file',name:item.file.name,data:new Uint8Array(buffer)}
    }))
  }
  return {
    items, collect,
    addFiles:(files:FileList | File[])=>add(Array.from(files,file=>({type:'file',file}))),
    addTicket:(t:Ticket)=>add(fromTicket(t)),
    edit:(turn:ChatTurn)=>replace((turn.attachments || []).filter(file=>file.origin && file.id).map(file=>({type:'saved',turn:turn.id,file}))),
    remove:(index:number)=>replace(items.filter((_,i)=>i!==index)),
    clear:()=>{ drafts.delete(thread); setItems([]) }
  }
}

type InputState = ReturnType<typeof useChatInputs>
function Preview({item}:{item:DraftInput}) {
  const [url,setUrl] = useState('')
  useEffect(()=>{
    if (item.type !== 'file' || !/^image\/(?:png|jpeg|webp|gif)$/.test(item.file.type)) return
    const src = URL.createObjectURL(item.file)
    setUrl(src)
    return () => URL.revokeObjectURL(src)
  },[item])
  const src = item.type === 'ticket' ? item.image.thumb : item.type === 'file' ? url : ''
  return src ? <img src={src} alt=""/> : <FileText size={16}/>
}

export function InputList({inputs,disabled,remote,ticket}:{inputs:InputState;disabled:boolean;remote:boolean;ticket?:Ticket}) {
  const available = ticket?.images?.some(image=>!inputs.items.some(item=>item.type==='ticket' && item.image.id===image.id))
  if (!inputs.items.length && !available) return null
  return <>
    <div className="chat-input-list">
      {inputs.items.map((item,i)=>{
        const name = item.type === 'ticket' ? tr('Картинка из тикета {0}',i+1) : item.file.name
        return <span className="chat-input" key={i+name} title={name}>
          <Preview item={item}/><span>{name}</span>
          <button type="button" aria-label={tr('Убрать {0}',name)} disabled={disabled} onClick={()=>inputs.remove(i)}><X size={14}/></button>
        </span>
      })}
      {ticket && available && <button type="button" className="chat-quiet" disabled={disabled} onClick={()=>inputs.addTicket(ticket)}>{tr('Прикрепить картинки тикета')}</button>}
    </div>
    {!!inputs.items.length && remote && <small role="status">{inputError('STUB_INPUT_REMOTE')}</small>}
  </>
}

export function AttachButton({inputs,disabled}:{inputs:InputState;disabled:boolean}) {
  const picker = useRef<HTMLInputElement>(null)
  const label = tr('Прикрепить файлы')
  return <>
    <input ref={picker} type="file" multiple hidden onChange={e=>{
      if (e.target.files?.length) inputs.addFiles(e.target.files)
      e.target.value = ''
    }}/>
    <button type="button" className="chat-quiet attach-button" aria-label={label} title={label} disabled={disabled} onClick={()=>picker.current?.click()}><Paperclip size={16}/>{label}</button>
  </>
}
