import { Fragment, memo, useEffect, useRef, useState } from 'react'
import { FileText, Image as ImageIcon, Film, Music2, MoreHorizontal, X } from 'lucide-react'
import type { ChatTurn } from '@shared/chat'
import { mediaType, replyParts, webAddress, type ChatFile, type ReplyLink } from '@shared/chat-files'
import { api } from '../api'
import { tr } from '../lib/i18n'
import '../styles/chat-files.css'

type Menu = {x:number; y:number}

const PROTOCOL_LINE = /(?:\r?\n|^)STUB_(?:TITLE|FORK|TICKETS|BROWSER)(?:\s[^\r\n]*)?$/

function displayReply(text: string, running: boolean): string {
  if (!running) return text
  let out = text
  for (let i = 0; i < 4; i++) {
    const next = out.replace(PROTOCOL_LINE, '')
    if (next === out) break
    out = next
  }
  return out
}

function cleanFilePath(url: string): string {
  try {
    const parsed = new URL(url)
    let path = decodeURIComponent(parsed.pathname)
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1)
    return path + (parsed.hash || '')
  } catch {
    return url.replace(/^file:\/\//i, '')
  }
}

function TextWithFileUrls({ text }: { text: string }) {
  const token = /(?:\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\x60\n]*\x60)|\[([^\]\n]{1,512})\]\((file:\/\/\/[^)\s]+)\)/gi
  const nodes: (string | JSX.Element)[] = []
  let last = 0
  let key = 0
  for (const m of text.matchAll(token)) {
    if (m[0].startsWith('\x60')) continue
    const idx = m.index!
    if (idx > last) nodes.push(text.slice(last, idx))
    const label = m[1]
    const rawPath = cleanFilePath(m[2])
    nodes.push(
      <button
        key={'f-' + key++}
        type="button"
        className="reply-file-chip"
        title={rawPath}
        onClick={() => api.clipboard.write(rawPath)}
      >
        <FileText size={12} />
        <span>{label}</span>
      </button>
    )
    last = idx + m[0].length
  }
  if (!nodes.length) return <>{text}</>
  if (last < text.length) nodes.push(text.slice(last))
  return <>{nodes.map((n, i) => <Fragment key={i}>{n}</Fragment>)}</>
}

function Resource({link,file,turn}: {link:ReplyLink; file?:ChatFile; turn:string}) {
  const url = webAddress(link.target)
  const name = file?.name || (url && new URL(url).pathname.split('/').pop()) || link.label
  const src = !url && file?.id ? 'stub-media://'+file.id+'/'+encodeURIComponent(name) : undefined
  const kind = url ? '' : mediaType(name)?.split('/')[0] || ''
  const [failed,setFailed] = useState(false)
  useEffect(() => { if (file?.id) setFailed(false) },[file])
  const [viewing,setViewing] = useState(false)
  const [error,setError] = useState('')
  const [menu,setMenu] = useState<Menu>()
  const popup = useRef<HTMLDialogElement>(null)
  const photo = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (menu) popup.current?.showModal() },[menu])
  const action = async (choice:'open'|'save'|'reveal'|'copy'|'view') => {
    popup.current?.close()
    setError('')
    try {
      if (choice === 'copy') api.clipboard.write(url || link.target)
      else if (choice === 'view' && photo.current) { setViewing(true); photo.current.showModal() }
      else if (url) await api.chat.browse(url)
      else if (file?.id) await api.chat.fileAction(turn,file.id,choice === 'view' ? 'open' : choice)
    } catch (e) { setError((e as Error).message) }
  }
  const context = (e:React.MouseEvent) => { e.preventDefault(); setMenu({x:e.clientX,y:e.clientY}) }
  const Icon = kind === 'image' ? ImageIcon : kind === 'video' ? Film : kind === 'audio' ? Music2 : FileText
  const isMediaCard = Boolean(src && kind && (kind === 'image' || kind === 'video' || kind === 'audio'))
  const displayLabel = link.label === link.target ? name : link.label
  return <>
    {url && !kind ? (
      <a className="reply-link" title={url} href={url} onContextMenu={context} onClick={e => { e.preventDefault(); void action('open') }}>{link.label}{link.label!==link.target && <small> · {new URL(url).host}</small>}</a>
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
      <button type="button" className="reply-file-chip" title={link.target} onContextMenu={context} onClick={() => void action(src ? 'open' : 'copy')}>
        <Icon size={12}/><span>{displayLabel}</span>
      </button>
    )}
    {error && <span className="chat-error" role="alert">{error}</span>}
    {menu && <dialog ref={popup} className="reply-menu" aria-label={tr('Действия')} style={{left:Math.max(4,Math.min(menu.x,innerWidth-245)),top:Math.max(4,Math.min(menu.y,innerHeight-200))}} onClose={() => setMenu(undefined)} onClick={e => { if(e.target === e.currentTarget) e.currentTarget.close() }}>
      {src && kind === 'image' && !failed && <button onClick={() => void action('view')}>{tr('Увеличить изображение')}</button>}
      {(url || src) && <button onClick={() => void action('open')}>{tr(url ? 'Открыть в STUB' : 'Открыть файл')}</button>}
      {file?.id && <><button onClick={() => void action('reveal')}>{tr('Показать в папке')}</button><button onClick={() => void action('save')}>{tr('Сохранить как…')}</button></>}
      <button onClick={() => void action('copy')}>{tr(url ? 'Копировать ссылку' : 'Копировать путь в проекте')}</button>
    </dialog>}
    {kind === 'image' && src && <dialog ref={photo} className="reply-photo" onClose={() => setViewing(false)} aria-label={name} onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close() }}><header>{name}<button aria-label={tr('Закрыть')} onClick={() => photo.current?.close()}><X size={20}/></button></header>{viewing && <img src={src} alt={link.label} referrerPolicy="no-referrer"/>}</dialog>}
  </>
}
function formatSize(bytes?:number) {
  if (bytes === undefined) return ''
  return bytes >= 1048576 ? (bytes/1048576).toFixed(1)+' MB' : Math.max(1,Math.ceil(bytes/1024))+' KB'
}
export const ChatReply = memo(function ChatReply({turn}: {turn:ChatTurn}) {
  const shown = displayReply(turn.reply, turn.status === 'running')
  if (!shown) return null
  return <div className="chat-reply">{turn.status === 'running' ? <TextWithFileUrls text={shown}/> : replyParts(shown).map((part,i) =>
    typeof part === 'string' ? <TextWithFileUrls key={'t-'+i} text={part}/> : <Resource key={i+'-'+part.target} link={part} file={turn.attachments?.find(f=>f.source===part.target)} turn={turn.id}/>)}</div>
})
