import { session, WebContentsView, type BrowserWindow } from 'electron'
import { stat, readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { previewPath, type ReplyFile } from './chat-files'
import { previewable, webAddress } from '../shared/chat-files'
import type { SideRequest } from '../shared/chat'

type Panel = { web:boolean; view:WebContentsView; close:()=>void }
const panels=new WeakMap<BrowserWindow,Panel>()

// The guest never inherits the application preload, cookies or IPC privileges.
export async function sideView(win:BrowserWindow, request:SideRequest, attachment:(turn:string,id:string)=>ReplyFile|undefined,
  report:(state:{url:string;failed:boolean})=>void):Promise<void> {
  const panel=panels.get(win)
  const guest=panel?.view.webContents
  if (request.action==='close') return panel?.close()
  if (request.action==='hide') return panel?.view.setVisible(false)
  if (request.action==='layout') {
    if (!panel) return
    const scale=win.webContents.getZoomFactor()
    const [w,h]=win.getContentSize()
    const [x,y,width,height]=[request.x,request.y,request.width,request.height].map(v=>Math.round(v*scale))
    if (![x,y,width,height].every(Number.isFinite) || x<w*.3 || y<60 || width<40 || height<40 || x+width>w+2 || y+height>h+2)
      return panel.view.setVisible(false)
    panel.view.setBounds({x,y,width,height})
    panel.view.setVisible(true)
    return
  }
  if(request.action==='reload') return guest?.reload()
  if(request.action==='back') return guest?.navigationHistory.goBack()
  if(request.action==='forward') return guest?.navigationHistory.goForward()
  if(request.action==='navigate') {
    const target=webAddress(request.url)
    if(!target || !panel?.web || !guest) throw Error('Invalid address')
    void guest.loadURL(target).catch(()=>{})
    return
  }
  const resource=request.action==='file' ? attachment(request.turn,request.id) : undefined
  const file=resource?.file
  const url=request.action==='web' ? webAddress(request.url) : file && previewable(file.name) ? 'stub-media://'+randomUUID()+'/file' : undefined
  if (!url) throw Error('Invalid preview')
  panel?.close()
  const isolated=session.fromPartition(file?'stub-document':'stub-side')
  isolated.setPermissionCheckHandler(()=>false)
  isolated.setPermissionRequestHandler((_wc,_permission,answer)=>answer(false))
  isolated.setDevicePermissionHandler(()=>false)
  if (!isolated.listenerCount('will-download')) isolated.on('will-download',e=>e.preventDefault())
  if(file) {
    // Serve one validated attachment. Source files are always inert plain text.
    isolated.protocol.handle('stub-media',async req=>{
      if(req.url!==url || req.method!=='GET') return new Response(null,{status:403})
      const pdf=/\.pdf$/i.test(file.name)
      const path=await previewPath(resource!).catch(()=>undefined)
      if(!path) {
        update(true)
        return new Response(null,{status:404})
      }
      if((await stat(path)).size>(pdf?32:2)*1024*1024) return new Response('Preview too large',{headers:{'Content-Type':'text/plain'}})
      const body=await readFile(path)
      return new Response(new Uint8Array(body),{headers:{'Content-Type':pdf?'application/pdf':'text/plain; charset=utf-8','X-Content-Type-Options':'nosniff'}})
    })
    isolated.webRequest.onBeforeRequest((details,cb)=>cb({cancel:details.url!==url && !details.url.startsWith('chrome-extension://')}))
  }
  const owner=win.webContents
  const view=new WebContentsView({webPreferences:{session:isolated,contextIsolation:true,sandbox:true,nodeIntegration:false,webSecurity:true,plugins:!!file}})
  const wc=view.webContents
  const close=()=>{
    if(panels.get(win)?.view!==view) return
    panels.delete(win)
    win.off('closed',close)
    owner.off('did-start-loading',close)
    owner.off('render-process-gone',close)
    if(!win.isDestroyed()) win.contentView.removeChildView(view)
    if(!wc.isDestroyed()) wc.close()
    if(file) isolated.protocol.unhandle('stub-media')
  }
  panels.set(win,{view,close,web:!file})
  win.once('closed',close)
  owner.once('did-start-loading',close)
  owner.once('render-process-gone',close)
  view.setVisible(false)
  win.contentView.addChildView(view)
  wc.setWindowOpenHandler(({url:target})=>{
    if(!file && webAddress(target)) void wc.loadURL(target).catch(()=>update(true))
    return {action:'deny'}
  })
  const guard=(e:Electron.Event & {url:string;isMainFrame:boolean})=>{
    if(file ? e.url!==url && !e.url.startsWith('chrome-extension://') : !webAddress(e.url) && (e.isMainFrame || e.url!=='about:blank')) e.preventDefault()
  }
  wc.on('will-frame-navigate',guard)
  wc.on('will-redirect',guard)
  const update=(failed=false)=>{
    if(panels.get(win)?.view===view) report({url:file?.name || wc.getURL() || url,failed})
  }
  wc.on('did-navigate',(_e,_url,status)=>update(status>=400 && !!file))
  wc.on('did-navigate-in-page',()=>update())
  wc.on('did-fail-load',(_e,code,_desc,_url,main)=>{ if(main && code!==-3) update(true) })
  wc.on('render-process-gone',()=>update(true))
  void wc.loadURL(url).catch(()=>update(true))
}
