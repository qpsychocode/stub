import { BrowserWindow, WebContentsView, clipboard, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { webAddress } from '../shared/chat-files'

let current: {win: BrowserWindow; page: WebContentsView} | undefined

const configured = new WeakSet<Electron.Session>()

export function browseChat(parent: BrowserWindow, address: string, agent = '', importing?:{english:boolean;preview:()=>void}) {
  const url = webAddress(address)
  if (!url) throw Error('Нужна ссылка HTTP или HTTPS')
  if (!agent && !importing && current && !current.win.isDestroyed()) {
    void current.page.webContents.loadURL(url).catch(() => {})
    current.win.show()
    current.win.focus()
    return current
  }
  const isolated = session.fromPartition(agent ? 'stub-agent-'+randomUUID() : importing ? 'stub-chat-import' : 'stub-chat-browser')
  isolated.setPermissionRequestHandler((_contents,_permission,answer) => answer(false))
  isolated.setPermissionCheckHandler(() => false)
  if (!configured.has(isolated)) {
    isolated.setDevicePermissionHandler(() => false)
    isolated.on('will-download', event => event.preventDefault())
    configured.add(isolated)
  }
  const win = new BrowserWindow({parent,width:1040,height:740,minWidth:450,minHeight:320,autoHideMenuBar:true,title:'STUB · '+new URL(url).host,
    webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,partition:'stub-browser-toolbar'}})
  const page = new WebContentsView({webPreferences:{session:isolated,sandbox:true,nodeIntegration:false,contextIsolation:true,webSecurity:true}})
  if (!agent && !importing) current = {win,page}
  win.contentView.addChildView(page)
  const resize = () => {
    const [width,height] = win.getContentSize()
    page.setBounds({x:0,y:48,width,height:Math.max(1,height-48)})
  }
  resize()
  win.on('resize',resize)
  const contents = page.webContents
  const history = contents.navigationHistory
  const update = (error = '') => {
    if (win.isDestroyed() || contents.isDestroyed()) return
    const address = contents.getURL() || url
    win.setTitle('STUB · '+ (webAddress(address) ? new URL(address).host : 'Browser'))
    const state = JSON.stringify({address,error,agent,back:history.canGoBack(),forward:history.canGoForward()})
    void win.webContents.executeJavaScript('window.update?.('+state+')').catch(() => {})
  }
  contents.on('did-navigate',() => update())
  contents.on('did-navigate-in-page',() => update())
  contents.on('did-fail-load',(_e,code,description,_target,main) => { if (main && code !== -3) update(description) })
  contents.on('will-frame-navigate',event => { if (!webAddress(event.url) && (event.isMainFrame || event.url!=='about:blank')) event.preventDefault() })
  contents.on('will-redirect',event => { if (!webAddress(event.url) && (event.isMainFrame || event.url!=='about:blank')) event.preventDefault() })
  contents.setWindowOpenHandler(({url}) => {
    if (webAddress(url)) void contents.loadURL(url).catch(() => {})
    return {action:'deny'}
  })
  win.on('page-title-updated',e=>e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({action:'deny'}))
  win.webContents.on('will-navigate',(e,target) => {
    e.preventDefault()
    if (target === 'https://stub-browser.invalid/back' && history.canGoBack()) history.goBack()
    if (target === 'https://stub-browser.invalid/forward' && history.canGoForward()) history.goForward()
    if (target === 'https://stub-browser.invalid/reload') contents.reload()
    if (target === 'https://stub-browser.invalid/preview') importing?.preview()
    if (target === 'https://stub-browser.invalid/copy') clipboard.writeText(contents.getURL() || url)
  })
  const toolbar = '<meta charset=utf-8><style>*{box-sizing:border-box}body{display:flex;align-items:center;gap:6px;height:48px;margin:0;padding:0 12px;background:#eeece7;font:14px system-ui;color:#322f29}a{font-size:20px;text-decoration:none;color:inherit;padding:1px 7px;border-radius:4px}a:hover{background:#ddd9cf}a[aria-disabled=true]{opacity:.35}output{flex:1;background:#fff9;border:1px solid #ccc9;border-radius:5px;padding:4px 10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}strong{max-width:22%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}small{color:#96421f}</style>' +
    '<a id=b href="https://stub-browser.invalid/back" aria-label="Back" title="←">←</a><a id=f href="https://stub-browser.invalid/forward" aria-label="Forward" title="→">→</a><a href="https://stub-browser.invalid/reload" aria-label="Reload">↻</a><strong></strong><output></output><small></small><a href="https://stub-browser.invalid/copy" aria-label="Copy URL" title="Copy URL">⧉</a>' +
    (importing ? '<a style="font:600 13px system-ui;padding:7px 10px;background:#ff7848;color:#211d19;white-space:nowrap" href="https://stub-browser.invalid/preview">'+
      (importing.english ? 'Preview messages' : 'Прочитать сообщения')+'</a>' : '') +
    '<script>window.update=s=>{document.querySelector("strong").textContent=s.agent;document.querySelector("output").textContent=s.address;document.querySelector("small").textContent=s.error;b.setAttribute("aria-disabled",!s.back);f.setAttribute("aria-disabled",!s.forward)}</script>'
  const ready = win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(toolbar)).then(() => {
    update()
    return contents.loadURL(url)
  }).catch(() => {})
  win.on('closed',() => { if (current?.win===win) current = undefined; if (!contents.isDestroyed()) contents.close() })
  return {win,page,ready}
}

