import { useRef, useState } from 'react'
import { Globe, SlidersHorizontal, Columns2, Ellipsis, Maximize2, Minimize2, X } from 'lucide-react'
import { tr } from '../lib/i18n'
import { Popover } from './Popover'

export function ChatLayoutMenu({split,closePane,expand,wide,browser,manage}:{
  split?:()=>void; closePane?:()=>void; expand:()=>void; wide:boolean; browser:()=>void; manage:()=>void
}):JSX.Element {
  const button=useRef<HTMLButtonElement>(null)
  const [open,setOpen]=useState(false)
  const act=(fn:()=>void)=>{setOpen(false);button.current?.focus();fn()}
  return <>
    {closePane && <button className="chat-quiet pane-expand" aria-label={tr(wide?'Вернуть размер':'Развернуть чат')} title={tr(wide?'Вернуть размер':'Развернуть чат')} onClick={expand}>
      {wide?<Minimize2 size={15}/>:<Maximize2 size={15}/>}
    </button>}
    <button ref={button} className="chat-quiet" aria-label={tr('Вид чата')} aria-expanded={open} onClick={()=>setOpen(!open)}><Ellipsis size={16}/></button>
    {open && <Popover anchor={button.current} placement="bottom-end" width={228} onClose={()=>setOpen(false)}>
      <div className="chat-layout-menu">
        <button className="open-browser" onClick={()=>act(browser)}><Globe size={15}/>{tr('Внутренний браузер')}</button>
        <button className="manage-connections" onClick={()=>act(manage)}><SlidersHorizontal size={15}/>{tr('Подключения')}</button>
        {!closePane && <button onClick={()=>act(expand)}>{wide?<Minimize2 size={15}/>:<Maximize2 size={15}/>}{tr(wide?'Вернуть размер':'Развернуть чат')}</button>}
        {split && <button onClick={()=>act(split)}><Columns2 size={15}/>{tr('Добавить панель чата')}</button>}
        {closePane && <button onClick={()=>act(closePane)}><X size={15}/>{tr('Закрыть панель')}</button>}
      </div>
    </Popover>}
  </>
}
