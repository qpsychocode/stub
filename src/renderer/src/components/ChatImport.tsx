import {useEffect,useRef,useState} from 'react'
import {ArrowRight,FileUp,Import,Search,X} from 'lucide-react'
import {IMPORT_SOURCES,type ImportSource} from '@shared/chat-import'
import type {ImportAction,ImportItem} from '@shared/import-flow'
import type {ChatThread} from '@shared/chat'
import {api} from '../api'
import {getLanguage,tr} from '../lib/i18n'
import {HarnessLogo} from './HarnessLogo'

const t=(ru:string,en:string)=>getLanguage()==='en'?en:ru
const sourceName=(source:ImportSource)=>source==='auto'?t('Определить автоматически','Detect automatically'):IMPORT_SOURCES[source]

export function ChatImport({projectId,close,saved}:{projectId:string;close:()=>void;saved:(thread:ChatThread)=>void}):JSX.Element {
  const panel=useRef<HTMLDialogElement>(null)
  const [query,setQuery]=useState('')
  const [source,setSource]=useState<ImportSource>('auto')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [items,setItems]=useState<ImportItem[]>([])
  const [filter,setFilter]=useState('')
  const [selected,select]=useState('')
  const [limit,show]=useState(40)
  const alive=useRef(true)
  useEffect(()=>{
    alive.current=true
    panel.current?.showModal()
    panel.current?.querySelector('input')?.focus()
    return ()=>{
      alive.current=false
      void api.chat.importChat({op:'cancel'}).catch(()=>{})
    }
  },[])
  const reset=()=>{
    setError('');setItems([]);select('');setFilter('');show(40)
    void api.chat.importChat({op:'cancel'}).catch(()=>{})
  }
  async function run(req:ImportAction):Promise<void> {
    if (busy) return
    setBusy(true);setError('')
    try {
      const result=await api.chat.importChat(req)
      if (!alive.current) return
      if (result.state==='saved') {saved(result.thread);close()}
      else if (result.state==='pick') {
        setItems(result.items);select(result.items[0].token)
      }
      else if (result.state==='empty') setError(/^codex:\/\//i.test(query.trim()) && req.op==='lookup'
        ? t('На этом компьютере чат Codex не найден. Проверь профиль или выбери файл сессии JSONL.','Codex chat not found on this computer. Check the profile or select the session JSONL file.')
        : t('Чат не найден. Для облачного чата выбери сервис или вставь ссылку. Для поиска по всему экспорту очисти поле ID.','No match. For a cloud chat, select the service or paste its link. Clear the ID to browse the whole export.'))
      else if (result.state==='error') {
        const messages:Record<string,string>={
          IMPORT_QUERY:t('Проверь ID, ссылку и выбранный сервис.','Check the ID, link and selected service.'),
          IMPORT_FILE:t('Не удалось прочитать переписку. Выбери экспорт JSON, JSONL или ZIP.','Unable to read the conversation. Choose a JSON, JSONL or ZIP export.'),
          IMPORT_EXPIRED:t('Предпросмотр устарел. Открой источник ещё раз.','Preview expired. Open the source again.'),
          IMPORT_PAGE:t('Сообщений не видно. Проверь, что чат открыт и загружен, или выбери файл.','No visible messages. Check the chat is open and loaded or choose a file.'),
          IMPORT_LIMIT:t('Слишком большой экспорт. Выбери меньший файл или отдельную переписку.','Export too large. Choose a smaller file or a single chat.')
        }
        setError(messages[result.error] || messages.IMPORT_FILE)
      }
    } catch {setError(t('Не удалось импортировать чат.','Could not import chat.'))}
    finally {if (alive.current) setBusy(false)}
  }
  const matches=items.filter(i=>(i.title+' '+i.excerpt).toLowerCase().includes(filter.trim().toLowerCase()))
  const rows=matches.slice(0,limit)
  const current=rows.find(i=>i.token===selected) || rows[0]
  return <dialog ref={panel} className="chat-import" aria-labelledby="import-label" onCancel={e=>{e.preventDefault();close()}}>
    <header><Import size={18}/><h2 id="import-label">{tr('Импорт чата')}</h2><button aria-label={tr('Закрыть')} onClick={close}><X size={16}/></button></header>
    {items.length>0?<section>
      {items.length>1 && <input type="search" aria-label={tr('Поиск')} placeholder={t('Название или начало чата','Title or first message')} value={filter} onChange={e=>{setFilter(e.target.value);show(40)}}/>}
      <div className="import-list">
        {rows.map(item=><button key={item.token} aria-pressed={current===item} onClick={()=>select(item.token)}>
          <HarnessLogo targetId={item.source}/>
          <span><strong>{item.title || sourceName(item.source)}</strong>
            <small>{sourceName(item.source)} · {t('Пар сообщений','Turns')} · {item.count}</small>
            <p>{item.excerpt}</p></span>
        </button>)}
        {!rows.length && <p>{t('Совпадений нет','No matches')}</p>}
        {matches.length>limit && <button onClick={()=>show(n=>n+40)}>{t('Показать ещё','Show more')}</button>}
      </div>
      <p>{t('Сохранится копия текста в этом проекте. Если включена синхронизация, копия появится и на связанных устройствах.','Saves a text copy in this project. If sync is on, it also appears on linked devices.')}</p>
      <footer><button className="btn is-ghost" onClick={reset} disabled={busy}>{tr('Назад')}</button>
        <button className="btn is-primary" disabled={busy || !current} onClick={()=>void run({op:'commit',projectId,token:current.token})}>{t('Импортировать','Import')}<ArrowRight size={14}/></button></footer>
    </section>:<form onSubmit={e=>{e.preventDefault();if(query.trim())void run({op:'lookup',source,query})}}>
      <label>{t('Источник','Source')}<select value={source} disabled={busy} onChange={e=>{setSource(e.target.value as ImportSource);setError('')}}>
        {(Object.keys(IMPORT_SOURCES) as ImportSource[]).map(key=><option key={key} value={key}>{sourceName(key)}</option>)}
      </select></label>
      <label>{t('Ссылка или ID чата','Chat link or ID')}<input maxLength={2048} value={query} disabled={busy} onChange={e=>{setQuery(e.target.value);setError('')}} placeholder="https://chatgpt.com/c/…"/></label>
      <p>{t('Вставь ссылку codex://threads/… или ID локальной сессии. Для ID из облака выбери ChatGPT, Claude или Gemini. В браузере дождись загрузки истории и нажми «Прочитать сообщения». Для полной истории выбери файл экспорта.','Paste a codex://threads/… link or a local session ID. For a cloud ID, select ChatGPT, Claude or Gemini. In the browser, load the history and click Preview messages. Choose an export for the full history.')}</p>
      <footer><button type="button" className="btn is-ghost" disabled={busy} onClick={()=>void run({op:'file',source,query})}><FileUp size={15}/>JSON · JSONL · ZIP</button>
        <button type="submit" className="btn is-primary" disabled={busy || !query.trim()}><Search size={14}/>{t('Найти чат','Find chat')}</button></footer>
    </form>}
    {busy && <p role="status">{t('Загрузка…','Loading…')}</p>}
    {error && <p role="alert">{error}</p>}
  </dialog>
}
