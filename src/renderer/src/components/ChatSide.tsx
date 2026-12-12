import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, RefreshCw, ArrowUpRight, Globe, Copy, FolderOpen, X } from 'lucide-react'
import type { SideRequest } from '@shared/chat'
import { browserAddress } from '@shared/chat-files'
import { api } from '../api'
import { tr } from '../lib/i18n'

type Open = Extract<SideRequest,{action:'web'|'file'}>
export function openSide(request:Open) {
  window.dispatchEvent(new CustomEvent('stub-open-side',{detail:request}))
}

export function ChatSide({children}:{children:ReactNode}) {
  const [request,setRequest]=useState<Open>()
  const [label,setLabel]=useState('')
  const [address,setAddress]=useState('')
  const [badAddress,invalid]=useState(false)
  const input=useRef<HTMLInputElement>(null)
  const blank=request?.action==='web' && !request.url
  const visit=()=>{
    const url=browserAddress(address)
    if(!url) return invalid(true)
    invalid(false);setFailed(false);setAddress(url);setLabel(url)
    input.current?.blur()
    if(blank) setRequest({action:'web',url})
    else void api.chat.sideView({action:'navigate',url}).catch(()=>setFailed(true))
  }
  const [failed,setFailed]=useState(false)
  const slot=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    const show=(event:Event)=>{
      const next=(event as CustomEvent<Open>).detail
      if(next.action==='web' && !next.url && input.current) {input.current.select();return}
      setFailed(false);invalid(false)
      setAddress(next.action==='web'?next.url:'')
      setLabel(next.action==='web'?next.url:'')
      setRequest(next)
    }
    window.addEventListener('stub-open-side',show)
    return ()=>window.removeEventListener('stub-open-side',show)
  },[])
  useEffect(()=>{
    if(blank) { input.current?.focus();return }
    if(!request || !slot.current) return
    const off=api.chat.onSideState(state=>{setLabel(state.url);setFailed(state.failed)
      if(document.activeElement!==input.current) setAddress(state.url)})
    let last='', live=true
    const place=()=>{
      if(!live || !slot.current) return
      const {x,y,width,height}=slot.current.getBoundingClientRect()
      const hide=!!document.querySelector('dialog[open],[aria-modal=true],.voice-recovery,.side-canvas [role=alert],.address-error')
      const key=hide?'hide':[x,y,width,height].join(',')
      if(key===last) return
      last=key
      void api.chat.sideView(hide?{action:'hide'}:{action:'layout',x,y,width,height}).catch(()=>{if(live) setFailed(true)})
    }
    const observer=new ResizeObserver(place)
    const overlay=new MutationObserver(place)
    observer.observe(slot.current)
    overlay.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open','aria-modal']})
    window.addEventListener('resize',place)
    void api.chat.sideView(request).then(()=>{last='';place()},()=>{if(live) setFailed(true)})
    return ()=>{
      live=false
      off();observer.disconnect();overlay.disconnect();window.removeEventListener('resize',place)
      void api.chat.sideView({action:'close'}).catch(()=>{})
    }
  },[request])
  const invoke=(action:'back'|'forward'|'reload')=>void api.chat.sideView({action}).catch(()=>setFailed(true))
  return <div className="chat-split" data-side={!!request}>
    {children}
    {request && <aside className="side-preview">
      <header>
        {request.action==='web' && !blank && <>
          <button aria-label={tr('Назад')} onClick={()=>invoke('back')}><ArrowLeft size={15}/></button>
          <button aria-label={tr('Вперёд')} onClick={()=>invoke('forward')}><ArrowRight size={15}/></button>
        </>}
        {!blank && <button aria-label={tr('Обновить')} onClick={()=>invoke('reload')}><RefreshCw size={14}/></button>}
        {request.action==='web'?<>
          <form onSubmit={e=>{e.preventDefault();visit()}}>
            <input ref={input} value={address} aria-label={tr('Адрес сайта')} placeholder={tr('Поиск или адрес сайта')} title={label}
              spellCheck={false} autoComplete="off" aria-invalid={badAddress}
              onChange={e=>{invalid(false);setAddress(e.target.value)}} onFocus={e=>e.target.select()}
              onBlur={e=>{if(!e.relatedTarget?.closest('.side-preview form')) {setAddress(label);invalid(false)}}}
              onKeyDown={e=>{if(e.key==='Escape') e.currentTarget.blur()}}/>
            <button type="submit" title={tr('Перейти')} aria-label={tr('Перейти')}><ArrowUpRight size={14}/></button>
          </form>
          {!!label && <button title={tr('Копировать ссылку')} aria-label={tr('Копировать ссылку')} onClick={()=>api.clipboard.write(label)}><Copy size={14}/></button>}
        </>:<>
          <span title={label}>{label}</span>
          <button title={tr('Показать в папке')} aria-label={tr('Показать в папке')} onClick={()=>void api.chat.fileAction(request.turn,request.id,'reveal').catch(()=>setFailed(true))}><FolderOpen size={15}/></button>
        </>}
        <button aria-label={tr('Закрыть')} onClick={()=>setRequest(undefined)}><X size={16}/></button>
      </header>
      <div ref={slot} className="side-canvas">
        {blank && <button onClick={()=>input.current?.focus()}><Globe size={28}/>{tr('Внутренний браузер')}<small>DuckDuckGo · example.com · localhost:3000</small></button>}
        {failed && <span role="alert">{tr('Просмотр недоступен')}</span>}
      </div>
      {badAddress && <small className="address-error" role="alert">{tr('Введи адрес HTTP или HTTPS')}</small>}
    </aside>}
  </div>
}
