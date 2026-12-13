import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject, type ChangeEvent } from 'react'

type Frame = { value:string; start:number; end:number }
function snapshot(value:string,start=value.length,end=start):Frame {
  return {value,start,end}
}

// React replaces the textarea value for dictated text, tickets and restored drafts.
// Chromium's native edit history loses those edits, so keep one stack per mounted pane.
export function useDraftUndo(ref:RefObject<HTMLTextAreaElement|null>,value:string,voice:boolean,write:(text:string)=>void) {
  const state=useRef({
    past:[] as Frame[],future:[] as Frame[],current:snapshot(value),
    kind:'',lastEnd:0,at:0,restore:false,voice
  })
  const s=state.current
  const select=()=>{
    const el=ref.current
    if(el && el.value===s.current.value) {
      s.current.start=el.selectionStart
      s.current.end=el.selectionEnd
    }
  }
  function record(next:Frame,kind:string) {
    if(next.value===s.current.value) return
    const now=Date.now()
    const adjacent=kind==='deleteContentBackward' ? next.start===s.current.start-1 :
      kind==='deleteContentForward' ? next.start===s.current.start :
      kind==='insertText' && next.start===s.current.start+1
    const merge=kind && kind===s.kind && (kind==='speech' || kind==='insertCompositionText' ||
      (now-s.at<750 && adjacent && s.current.start===s.current.end && s.current.start===s.lastEnd))
    if(!merge) {
      s.past.push(s.current)
      // Bound memory for long pasted documents as well as many small edits.
      let size=0
      for(let i=s.past.length-1;i>=0;i--) {
        size+=s.past[i].value.length
        if(s.past.length-i>100 || (size>1500000 && i!==s.past.length-1)) {
          s.past.splice(0,i+1)
          break
        }
      }
    }
    s.current=next
    s.lastEnd=next.end
    s.kind=kind
    s.at=now
    s.future.length=0
  }
  function step(redo:boolean) {
    if(ref.current?.readOnly) return
    const next=(redo?s.future:s.past).pop()
    if(!next) return
    select()
    ;(redo?s.past:s.future).push(s.current)
    s.current=next
    s.kind=''
    s.restore=true
    write(next.value)
  }
  useLayoutEffect(()=>{
    if(value!==s.current.value) record(snapshot(value),voice||s.voice?'speech':'')
    s.voice=voice
    if(!voice && s.kind==='speech') s.kind=''
    if(s.restore) {
      s.restore=false
      ref.current?.setSelectionRange(s.current.start,s.current.end)
    }
    const el=ref.current
    function before(e:InputEvent) {
      if(e.inputType==='historyUndo' || e.inputType==='historyRedo') {
        if(e.cancelable) {e.preventDefault();step(e.inputType==='historyRedo')}
      } else select()
    }
    el?.addEventListener('beforeinput',before)
    return ()=>el?.removeEventListener('beforeinput',before)
  })
  return {
    reset() {
      s.past.length=s.future.length=0
      s.current=snapshot('')
      s.kind=''
    },
    select,
    input(e:ChangeEvent<HTMLTextAreaElement>) {
      const t=e.currentTarget
      record(snapshot(t.value,t.selectionStart,t.selectionEnd),(e.nativeEvent as InputEvent).inputType || '')
      write(t.value)
    },
    key(e:KeyboardEvent<HTMLTextAreaElement>) {
      if(!(e.ctrlKey || e.metaKey) || e.altKey || e.nativeEvent.isComposing) return false
      const key=e.code || 'Key'+e.key.toUpperCase()
      if(key!=='KeyZ' && key!=='KeyY') return false
      e.preventDefault()
      e.stopPropagation()
      step(key==='KeyY' || e.shiftKey)
      return true
    }
  }
}
