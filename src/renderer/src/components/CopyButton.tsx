import { Check, Copy } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../api'
import { tr } from '../lib/i18n'

export function CopyButton({text,label,showLabel = false}:{text:string;label:string;showLabel?:boolean}) {
  const [copied,setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timeout = setTimeout(()=>setCopied(false),1500)
    return () => clearTimeout(timeout)
  },[copied])
  const name = copied ? tr('Скопировано') : label
  return <button type="button" className="chat-quiet copy-button" title={name} aria-label={name}
    onClick={()=>{ api.clipboard.write(text); setCopied(true) }}>
    {copied ? <Check size={14}/> : <Copy size={14}/>}{showLabel && name}
  </button>
}
