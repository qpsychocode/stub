import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'

// Draw above native drag regions and chat panels, independently of their overflow.
export function ToolbarHint():JSX.Element | null {
  const [target,setTarget]=useState<HTMLElement>()
  const hint=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    let timer:number | undefined
    let current:HTMLElement | null=null
    const hide=()=>{
      window.clearTimeout(timer)
      current=null
      setTarget(undefined)
    }
    const show=(event:Event)=>{
      const el=event.target instanceof Element && event.target.closest<HTMLElement>(
        '.titlebar [data-tip], .titlebar .tb-btn[aria-label], .conversation-head button[aria-label], .chat-import-button'
      )
      if (!el || el===current || el.closest('dialog') || el.title) return
      hide()
      current=el
      timer=window.setTimeout(()=>{if(el.isConnected)setTarget(el)},event.type==='focusin'?80:260)
    }
    const leave=(event:MouseEvent|FocusEvent)=>{
      if (!current?.contains(event.relatedTarget as Node | null)) hide()
    }
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')hide()}
    document.addEventListener('pointerover',show)
    document.addEventListener('pointerout',leave)
    document.addEventListener('focusin',show)
    document.addEventListener('focusout',leave)
    document.addEventListener('pointerdown',hide,true)
    document.addEventListener('keydown',escape)
    document.addEventListener('scroll',hide,true)
    window.addEventListener('blur',hide)
    window.addEventListener('resize',hide)
    return ()=>{
      window.clearTimeout(timer)
      document.removeEventListener('pointerover',show)
      document.removeEventListener('pointerout',leave)
      document.removeEventListener('focusin',show)
      document.removeEventListener('focusout',leave)
      document.removeEventListener('pointerdown',hide,true)
      document.removeEventListener('keydown',escape)
      document.removeEventListener('scroll',hide,true)
      window.removeEventListener('blur',hide)
      window.removeEventListener('resize',hide)
    }
  },[])
  useLayoutEffect(()=>{
    const box=hint.current
    if (!target || !box) return
    const rect=target.getBoundingClientRect()
    box.style.left=Math.max(8,Math.min(innerWidth-box.offsetWidth-8,rect.left+(rect.width-box.offsetWidth)/2))+'px'
    box.style.top=Math.max(4,Math.min(rect.bottom+8,innerHeight-box.offsetHeight-8))+'px'
  },[target])
  const text=target?.dataset.tip || target?.ariaLabel
  return text?createPortal(<div role="tooltip" className="toolbar-hint" ref={hint}>{text}</div>,document.body):null
}
