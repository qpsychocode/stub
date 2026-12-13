import type { WebContents } from 'electron'
import { IMPORT_SOURCES, type ImportSource, type ImportedChat } from '../shared/chat-import.ts'
import { parseChats } from './chat-import-parse.ts'

const sites = {
  chatgpt:{host:'chatgpt.com',path:'c', route:/^\/(?:g\/[\w-]+\/)?(c|share)\/([\w-]+)\/?$/},
  claude:{host:'claude.ai',path:'chat',route:/^\/(?:org\/[\w-]+\/)?(chat|share)\/([\w-]+)\/?$/},
  gemini:{host:'gemini.google.com',path:'app',route:/^\/(?:u\/\d{1,2}\/)?(app|share)\/([\w-]+)\/?$/}
} as const

type WebSource = keyof typeof sites
type Target = {source:WebSource; id:string; url:string}

function address(text:string):Target|undefined {
  if (!/^https:\/\//i.test(text) || text.length>2048 || /[\\\s\x00-\x1f]/.test(text)) return
  const url=URL.parse(text)
  if (!url || url.port || url.username || url.password) return
  const short=url.hostname==='g.co' && /^\/gemini\/share\/([\w-]{4,128})\/?$/.exec(url.pathname)
  if (short) return {source:'gemini',id:short[1],url:url.origin+url.pathname}
  for (const [source,site] of Object.entries(sites)) {
    const m=site.route.exec(url.pathname)
    if (!m || m[2].length<4 || m[2].length>128) continue
    const old=source==='chatgpt' && url.hostname==='chat.openai.com'
    if (url.hostname===site.host || old)
      return {source:source as WebSource,id:m[2],url:'https://'+site.host+url.pathname}
  }
}

export function importQuery(text:string, source:ImportSource) {
  if (typeof text!=='string' || typeof source!=='string' || !Object.hasOwn(IMPORT_SOURCES,source))
    throw Error('IMPORT_QUERY')
  const id=text.trim()
  if (!id || /^[\w-]{4,128}$/.test(id)) return {id,source,url:''}
  const thread=/^codex:\/\/threads\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\/?(?:[?#][^\s\\]*)?$/i.exec(id)
  if (thread && (source==='auto' || source==='codex'))
    return {id:thread[1].toLowerCase(),source:'codex' as const,url:''}
  const parsed=address(id)
  if (!parsed || (source!=='auto' && source!==parsed.source)) throw Error('IMPORT_QUERY')
  return parsed
}

export function importWebAddress(query:string, source:ImportSource='auto'):string {
  try {
    const target=importQuery(query,source)
    if (target.url) return target.url
    if (!target.id || !Object.hasOwn(sites,target.source)) return ''
    const site=sites[target.source as WebSource]
    return 'https://'+site.host+'/'+site.path+'/'+target.id
  } catch { return '' }
}

// Read only rendered message nodes after an explicit user action. No requests to
// provider APIs, no session/cookie access and no fetching links found in text.
export async function readWebChat(contents:WebContents):Promise<ImportedChat[]> {
  if (contents.isDestroyed()) throw Error('IMPORT_PAGE')
  const url=contents.getURL(), target=address(url)
  if (!target || new URL(url).hostname==='g.co') throw Error('IMPORT_PAGE')
  const arg=JSON.stringify({url,provider:target.source})
  const result=await contents.executeJavaScriptInIsolatedWorld(1002,[{code:'('+extract+')('+arg+')'}])
    .catch(()=>null)
  if (!result || contents.isDestroyed() || contents.getURL()!==url) throw Error('IMPORT_PAGE')
  if (result.limit) throw Error('IMPORT_LIMIT')
  if (!Array.isArray(result.messages)) throw Error('IMPORT_PAGE')
  return parseChats({title:result.title,id:target.id,messages:result.messages},target.source,'')
}

const extract=String.raw`function ({url,provider}) {
  if (url!==location.href) return null
  const selectors={
    chatgpt:['[data-message-author-role=user]','[data-message-author-role=assistant]'],
    claude:['[data-testid=user-message]','[data-testid=assistant-message], .font-claude-response'],
    gemini:['user-query, user-query-content','model-response, response-content']
  }
  const [user,assistant]=selectors[provider], both=user+','+assistant
  const messages=[]
  let size=0
  for (const el of document.querySelectorAll(both)) {
    if (el.parentElement?.closest(both) || el.closest('[hidden],[aria-hidden=true],nav,aside,form,pre,code,[inert],[contenteditable]') ||
      !el.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue
    const role=el.matches(user) ? 'user':'assistant'
    const selector=provider==='gemini' ? (role==='user' ? '.query-text, .query-content' : '.markdown, message-content') :
      (role==='assistant' ? '.markdown, .standard-markdown, .font-claude-response' : '')
    const parts=selector ? Array.from(el.querySelectorAll(selector)).filter(p=>{
      const parent=p.parentElement?.closest(selector)
      return (!parent || parent===el || !el.contains(parent)) && p.checkVisibility({opacityProperty:true,visibilityProperty:true})
    }) : []
    const text=(parts.length ? parts:[el]).map(p=>p.innerText || '').join('\n\n').trim()
    if (!text) continue
    size+=text.length
    if (size>4000000 || messages.length>=10000) return {limit:true}
    messages.push({role,content:text,model:el.getAttribute('data-message-model-slug')?.slice(0,100)})
  }
  return {title:document.title.slice(0,140),messages}
}`
