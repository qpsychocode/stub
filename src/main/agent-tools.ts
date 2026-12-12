import { dialog, type BrowserWindow } from 'electron'
import { browseChat } from './chat-browser'
import { pageScript } from './agent-page'
import { ApiError, type AgentTools } from './ticket-api'
import { webAddress, searchUrl } from '../shared/chat-files'
import type { Harness } from './harness'
import type { DesktopView } from './winhelper'

type Control = {label:string;kind:string;href:string;ref:number}
type Snapshot = {url:string;controls:Control[]}
const clean = (s:string) => s.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ')
function value(input:unknown,max:number) {
  if(typeof input!=='string' || !input.trim() || clean(input)!==input || input.length>max)
    throw new ApiError(400,'Missing or invalid argument')
  return input
}

async function bounded<T>(pending:Promise<T>,limit=15000) {
  let timer:NodeJS.Timeout|undefined
  try {
    return await Promise.race([pending,new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(new ApiError(408,'Page timeout. Try read again.')),limit)
    })])
  } finally { clearTimeout(timer) }
}

// Each chat invocation gets its own tab and grant. No access to existing tabs,
// OS input events, screenshots, scripts or browser profiles.
export function agentTools(parent:BrowserWindow,name:string,signal:AbortSignal,en:boolean,harness:Pick<Harness,'buttons'>):AgentTools {
  let tab:ReturnType<typeof browseChat>|undefined
  let snapshot:Snapshot|undefined, desktop:(DesktopView & {app:string})|undefined
  let allowed='',closed=false,busy=false,calls=0
  const agent=clean(name).slice(0,60)
  const close=()=>{
    closed=true
    if(tab && !tab.win.isDestroyed()) tab.win.destroy()
  }
  return {
    close,
    async run(input,live) {
      function check() {
        if(closed || signal.aborted || parent.isDestroyed() || !live()) throw new ApiError(403,'Control ended')
      }
      async function permit(message:string,detail:string) {
        check()
        const result=await dialog.showMessageBox(tab?.win ?? parent,{
          title:'STUB · '+agent, type:'question',message:agent+' · '+message,detail,
          buttons:en ? ['Deny','Allow once'] : ['Отклонить','Разрешить один раз'],defaultId:0,cancelId:0
        })
        if(result.response!==1) { close(); throw new ApiError(403,'Denied. Stop using computer tools.') }
        check()
      }
      check()
      if(busy || ++calls>80) throw new ApiError(429,'Control busy or turn limit reached')
      busy=true
      try {
        const action=input.action
        if(action==='desktop' || action==='press') {
          const app=value(input.app,80)
          if(!/^[\p{L}\d][\p{L}\d ._-]*$/u.test(app) || /^(stub|electron)(\.exe|\.app)?$/i.test(app))
            throw new ApiError(400,'Use a visible application name')
          const button=action==='press' ? value(input.button,120) : undefined
          const last=desktop
          desktop=undefined
          if(button && (!last || app!==last.app || last.buttons.filter(b=>b===button).length!==1))
            throw new ApiError(409,'Call desktop first and choose a unique button')
          await permit(button ? (en?'Press button?':'Нажать кнопку?') :
            (en?'Read window title and button names?':'Прочитать заголовок окна и названия кнопок?'),
            button && last ? app+'\n'+clean(last.title).slice(0,180)+'\n“'+button+'”' : app)
          check()
          const target=button && last ? {pid:last.pid,hwnd:last.hwnd,title:last.title} : undefined
          const result=await harness.buttons({app,button,target,owner:process.pid,expires:Date.now()+9000})
            .catch(()=>{throw new ApiError(409,'Window or control unavailable. Check accessibility permissions and refresh.')})
          check()
          if(button) return {done:true}
          desktop={...result,app}
          return {title:result.title.slice(0,300),buttons:result.buttons}
        }
        if(typeof action!=='string' || !['open','search','read','scroll','click','fill'].includes(String(action))) throw new ApiError(400,'Unknown action')
        if(action==='open' || action==='search') {
          const query=action==='search' ? value(input.query,500) : ''
          const address=query ? searchUrl(query) : webAddress(value(input.url,2048))
          if(!address || address.length>4096) throw new ApiError(400,'Expected HTTP(S) URL')
          await permit(en?'Open and read this site in an isolated window?':'Открыть и читать этот сайт в отдельном окне?',
            query ? 'DuckDuckGo\n'+query : address)
          check()
          snapshot=undefined
          allowed=new URL(address).origin
          if(!tab) {
            tab=browseChat(parent,address,agent || 'Agent')
            tab.win.once('closed',()=>{ closed=true })
            if('ready' in tab) await bounded(tab.ready)
          } else await bounded(tab.page.webContents.loadURL(address))
          check()
        }
        if(!tab) throw new ApiError(409,'Use open or search first')
        const wc=tab.page.webContents
        const url=webAddress(wc.getURL())
        if(!url || url.length>4096) throw new ApiError(409,'Page not available')
        const origin=new URL(url).origin
        if(allowed!==origin) {
          await permit(en?'Read pages on this site?':'Читать страницы этого сайта?',origin)
          check()
          allowed=origin
        }
        const req:Record<string,unknown>={url,action}
        const writing=action==='click'||action==='fill'
        if(writing) {
          const item=snapshot?.controls.find(c=>c.ref===input.ref)
          if(!item || snapshot?.url!==url || (action==='fill')!==(item.kind==='field'))
            throw new ApiError(409,'Read again and select a valid control')
          const {ref,...control}=item
          if(action==='fill') req.text=value(input.text,500)
          req.ref=ref
          req.signature=JSON.stringify(control)
          await permit(action==='fill' ? (en?'Fill this field?':'Заполнить поле?') : (en?'Click this control?':'Нажать элемент?'),
            [origin,clean(item.label) || '#'+ref,req.text || clean(item.href)].filter(Boolean).join('\n'))
        }
        if(action==='scroll') {
          if(input.direction!=='up' && input.direction!=='down') throw new ApiError(400,'Expected up or down')
          req.direction=input.direction
        }
        check()
        snapshot=undefined
        if(wc.getURL()!==url) throw new ApiError(409,'Page changed. Read again.')
        const result=await bounded(wc.executeJavaScriptInIsolatedWorld(1001,[{code:pageScript({...req,expires:Date.now()+10000})}]))
        check()
        if(!result) throw new ApiError(409,'Control changed. Read again.')
        if(!writing) snapshot=result
        return result
      } finally { busy=false }
    }
  }
}
