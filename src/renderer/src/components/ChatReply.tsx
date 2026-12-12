import { Fragment, memo, useEffect, useRef, useState } from 'react'
import { FileText, Image as ImageIcon, Film, Music2, MoreHorizontal, Clipboard, Copy, FolderOpen, Save, Columns2, ExternalLink, X } from 'lucide-react'
import { visibleReply, type ChatTurn } from '@shared/chat'
import { projectPath } from '@shared/markdown'
import { ChatMarkdown } from './ChatMarkdown'
import { openSide } from './ChatSide'
import { replyName, previewable, mediaType, webAddress, type ChatFile, type ReplyLink } from '@shared/chat-files'
import { api } from '../api'
import { tr } from '../lib/i18n'
import '../styles/chat-files.css'

type Menu = {x:number; y:number}

// Recognize paths for explicit clicks only. No inline text is ever copied to
// attachment storage or synced by this renderer.
function inlineFiles(value:string,code:boolean,turn:ChatTurn) {
  if(value.length>16384 || !value.includes('.')) return
  const path=/(?:^|(?<=[\s("'«]))((?:file:\/\/\/|[a-z]:[\\/]|\.{0,2}\/|[\p{L}\d_@.-]+[\\/])[\p{L}\d_@./\\%+-]+\.[a-z\d]{1,10}(?:#L\d+|:\d+(?::\d+)?)?)(?=$|[\s)"'»,;!?.])/giu
  const file=(target:string)=><Resource turn={turn.id} link={{target,label:target,image:false}} file={turn.attachments?.find(f=>!f.origin && f.source===target)}/>
  if(code) {
    if(/^(?:file:\/\/\/|[a-z]:[\\/])?[^:<>|*?"\x00-\x1f]+\.[a-z\d]{1,10}(?:#L\d+|:\d+(?::\d+)?)?$/i.test(value) &&
       !/^[.\\/]{2}[\\/]|^[/\\]{2}/.test(value) && (/[\\/]/.test(value) || previewable(value) || mediaType(value))) return file(value)
    return
  }
  let end=0
  const out:React.ReactNode[]=[]
  for(const match of value.matchAll(path)) {
    if(out.length>=40) break
    const start=match.index!
    out.push(<Fragment key={start}>{value.slice(end,start)}{file(match[1])}</Fragment>)
    end=start+match[1].length
  }
  if(end) return <>{out}{value.slice(end)}</>
}

export function Resource({link,file,turn}: {link:ReplyLink; file?:ChatFile; turn:string}) {
  const url = webAddress(link.target)
  const name = file?.name || replyName(link.target) || link.label
  const id = file?.id || 'path:'+link.target
  const src = !url && file?.id ? 'stub-media://'+file.id+'/'+encodeURIComponent(name) : undefined
  const kind = url ? '' : mediaType(name)?.split('/')[0] || ''
  const [failed,setFailed] = useState(false)
  useEffect(() => { if (file?.id) setFailed(false) },[file])
  const [viewing,setViewing] = useState(false)
  const [error,setError] = useState('')
  const [copied,confirmCopy] = useState('')
  useEffect(()=>{if(copied){const timer=setTimeout(()=>confirmCopy(''),1800);return ()=>clearTimeout(timer)}},[copied])
  const [menu,setMenu] = useState<Menu>()
  const popup = useRef<HTMLDialogElement>(null)
  const photo = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el=popup.current
    if (!menu || !el) return
    el.showModal()
    el.style.left=Math.max(4,Math.min(menu.x,innerWidth-el.offsetWidth-6))+'px'
    el.style.top=Math.max(4,Math.min(menu.y,innerHeight-el.offsetHeight-6))+'px'
  },[menu])
  const action = async (choice:'open'|'save'|'reveal'|'copy'|'view'|'copyPath'|'copyFile') => {
    popup.current?.close()
    setError('')
    try {
      if (choice === 'copy') api.clipboard.write(url || link.target)
      else if (choice === 'view' && photo.current) { setViewing(true); photo.current.showModal() }
      else if (url && choice==='view') openSide({action:'web',url})
      else if (url) await api.chat.browse(url)
      else if (choice==='view') openSide({action:'file',turn,id})
      else await api.chat.fileAction(turn,id,choice)
      if(choice.startsWith('copy')) confirmCopy(tr(choice==='copyFile'?'Файл скопирован':choice==='copyPath'?'Путь скопирован':'Скопировано'))
    } catch { setError(tr('Не удалось выполнить действие с файлом')) }
  }
  const context = (e:React.MouseEvent) => { e.preventDefault(); setMenu({x:e.clientX,y:e.clientY}) }
  const Icon = kind === 'image' ? ImageIcon : kind === 'video' ? Film : kind === 'audio' ? Music2 : FileText
  const isMediaCard = Boolean(src && kind && (kind === 'image' || kind === 'video' || kind === 'audio'))
  const displayLabel = link.label === link.target ? name : link.label
  return <>
    {url && !kind ? (
      <a className="reply-link" title={url} href={url} onContextMenu={context} onClick={e => { e.preventDefault(); void action('view') }}>{link.label}{link.label!==link.target && <small> · {new URL(url).host}</small>}</a>
    ) : isMediaCard ? (
      <figure className="reply-file" onContextMenu={context}>
        {src && !failed && kind === 'image' && <button type="button" className="reply-image" aria-label={tr('Увеличить изображение')} onClick={() => void action('view')}><img src={src} alt={link.label} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)}/></button>}
        {src && !failed && kind === 'video' && <video controls playsInline preload="metadata" src={src} aria-label={name} onError={() => setFailed(true)}/>}
        {src && !failed && kind === 'audio' && <audio controls preload="metadata" src={src} aria-label={name} onError={() => setFailed(true)}/>}
        <figcaption><Icon size={18}/><button type="button" className="reply-name" title={name} disabled={!src} onClick={() => void action(kind === 'image' && !failed ? 'view' : 'open')}>{displayLabel}</button>
          <small>{!src ? tr('Файл недоступен') : failed ? tr('Просмотр недоступен') : formatSize(file?.bytes) || name.split('.').at(-1)?.toUpperCase()}</small>
          <button type="button" className="reply-more" aria-label={tr('Действия с вложением')} onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setMenu({x:r.left,y:r.bottom}) }}><MoreHorizontal size={17}/></button>
        </figcaption>
      </figure>
    ) : (
      <span className="reply-file-actions" onContextMenu={context}>
      <button type="button" className="reply-file-chip" title={link.target} onClick={() => void action(previewable(name) ? 'view' : 'open')}>
        <Icon size={12}/><span>{displayLabel}</span>
      </button>
      <button className="reply-options" type="button" title={tr('Действия с вложением')} aria-label={tr('Действия с вложением')} onClick={e=>{const r=e.currentTarget.getBoundingClientRect();setMenu({x:r.left,y:r.bottom})}}><MoreHorizontal size={13}/></button>
      </span>
    )}
    {copied && <small className="reply-copied" role="status">{copied}</small>}
    {error && <span className="chat-error" role="alert">{error}</span>}
    {menu && <dialog ref={popup} className="reply-menu" aria-label={tr('Действия')} style={{left:Math.max(4,Math.min(menu.x,innerWidth-245)),top:Math.max(4,Math.min(menu.y,innerHeight-200))}} onClose={() => setMenu(undefined)} onClick={e => { if(e.target === e.currentTarget) e.currentTarget.close() }}>
      {src && kind === 'image' && !failed && <button onClick={() => void action('view')}>{tr('Увеличить изображение')}</button>}
      {(url || previewable(name)) && <button onClick={()=>void action('view')}><Columns2 size={14}/>{tr('Открыть рядом с чатом')}</button>}
      <button onClick={() => void action('open')}><ExternalLink size={14}/>{tr(url ? 'Открыть в отдельном окне STUB' : 'Открыть файл')}</button>
      {url ? <button onClick={()=>void action('copy')}><Copy size={14}/>{tr('Копировать ссылку')}</button> : <>
        <button onClick={()=>void action('reveal')}><FolderOpen size={14}/>{tr('Показать в папке')}</button>
        <button onClick={()=>void action('copyFile')}><Clipboard size={14}/>{tr('Копировать файл')}</button>
        <button onClick={()=>void action('copyPath')}><Copy size={14}/>{tr('Копировать путь')}</button>
        <button onClick={()=>void action('copy')}><Copy size={14}/>{tr(file?.origin?'Копировать имя файла':'Копировать путь из ответа')}</button>
        <button onClick={()=>void action('save')}><Save size={14}/>{tr('Сохранить как…')}</button>
      </>}
    </dialog>}
    {kind === 'image' && src && <dialog ref={photo} className="reply-photo" onClose={() => setViewing(false)} aria-label={name} onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close() }}><header>{name}<button aria-label={tr('Закрыть')} onClick={() => photo.current?.close()}><X size={20}/></button></header>{viewing && <img src={src} alt={link.label} referrerPolicy="no-referrer"/>}</dialog>}
  </>
}
function formatSize(bytes?:number) {
  if (bytes === undefined) return ''
  return bytes >= 1048576 ? (bytes/1048576).toFixed(1)+' MB' : Math.max(1,Math.ceil(bytes/1024))+' KB'
}
export const ChatReply = memo(function ChatReply({turn}: {turn:ChatTurn}) {
  const shown = turn.status === 'done' ? turn.reply : visibleReply(turn.reply)
  if (!shown) return null
  return <div className="chat-reply"><ChatMarkdown text={shown} inline={(text,code)=>inlineFiles(text,code,turn)} link={token=>{
    const target = token.href
    const label = token.text || target
    if (!webAddress(target) && !projectPath(target) && !/^file:\/\/\//i.test(target)) return token.raw
    return <Resource link={{label,target,image:token.type==='image'}} file={turn.attachments?.find(f=>!f.origin && f.source===target)} turn={turn.id}/>
  }}/></div>
})
