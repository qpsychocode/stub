import { useRef, useState } from 'react'
import { Columns2, Ellipsis, Maximize2, Minimize2, X } from 'lucide-react'
import { tr } from '../lib/i18n'
import { Popover } from './Popover'

export function ChatLayoutMenu({split,closePane,expand,wide}:{
  split?:()=>void; closePane?:()=>void; expand:()=>void; wide:boolean
}):JSX.Element {
  const button=useRef<HTMLButtonElement>(null)
  const [open,setOpen]=useState(false)
  const act=(fn:()=>void)=>{setOpen(false);button.current?.focus();fn()}
  return <>
    <button ref={button} className="chat-quiet" aria-label={tr('Вид чата')} aria-expanded={open} onClick={()=>setOpen(!open)}><Ellipsis size={16}/></button>
    {open && <Popover anchor={button.current} placement="bottom-end" width={228} onClose={()=>setOpen(false)}>
      <div className="chat-layout-menu">
        <button onClick={()=>act(expand)}>{wide?<Minimize2 size={15}/>:<Maximize2 size={15}/>}{tr(wide?'Вернуть размер':'Развернуть чат')}</button>
        {split && <button onClick={()=>act(split)}><Columns2 size={15}/>{tr('Добавить панель чата')}</button>}
        {closePane && <button onClick={()=>act(closePane)}><X size={15}/>{tr('Закрыть панель')}</button>}
      </div>
    </Popover>}
  </>
}
