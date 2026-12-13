import {dialog,type BrowserWindow} from 'electron'
import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {ImportAction,ImportResult} from '../shared/import-flow'
import {IMPORT_SOURCES,type ImportedChat} from '../shared/chat-import'
import {importFile,importLocal,importWebAddress,readWebChat} from './chat-import'
import type {ChatService} from './chat-service'
import {browseChat} from './chat-browser'
import {storeImport} from './import-store'

export class ImportFlow {
  private results = new Map<string,ImportedChat>()
  private tab?:ReturnType<typeof browseChat>
  private revision = 0
  private expiry?:NodeJS.Timeout

  constructor(private db:DatabaseSync, private chat:ChatService, private notify:()=>void, private english:()=>boolean) {}

  private async fromPage(parent:BrowserWindow,address:string):Promise<ImportedChat[]> {
    // Only the STUB toolbar can trigger reading. The external page has no preload or IPC.
    const tab=await new Promise<ReturnType<typeof browseChat> | undefined>(resolve=>{
      const opened=browseChat(parent,address,'',{english:this.english(),preview:()=>resolve(opened)})
      this.tab=opened
      opened.win.once('closed',()=>resolve(undefined))
    })
    if (!tab || tab!==this.tab) return []
    try {
      const chats=await readWebChat(tab.page.webContents)
      if (!chats.length) throw Error('IMPORT_PAGE')
      return chats
    } finally {
      if (!tab.win.isDestroyed()) tab.win.destroy()
      if (tab===this.tab) this.tab=undefined
    }
  }

  clear():void {
    this.revision++
    clearTimeout(this.expiry)
    this.results.clear()
    if (this.tab && !this.tab.win.isDestroyed()) this.tab.win.destroy()
    this.tab = undefined
  }

  async handle(parent:BrowserWindow,req:ImportAction):Promise<ImportResult> {
    if (!parent || parent.isDestroyed() || !req) return {state:'cancel'}
    let revision=this.revision
    try {
      if (req.op==='cancel') {
        this.clear()
        return {state:'cancel'}
      }
      if (req.op==='commit') {
        const item=this.results.get(req.token)
        if (!item || typeof req.projectId!=='string') throw Error('IMPORT_EXPIRED')
        const thread=storeImport(this.db,()=>this.chat.createThread(req.projectId),item)
        this.clear()
        this.notify()
        return {state:'saved',thread}
      }
      let chats:ImportedChat[]
      this.clear()
      revision=this.revision
      if ((req.op!=='lookup' && req.op!=='file') || typeof req.query!=='string' || req.query.length>2048 ||
          typeof req.source!=='string' || !Object.hasOwn(IMPORT_SOURCES,req.source)) throw Error('IMPORT_QUERY')
      const {source,query}=req
      if (req.op==='file') {
        const {canceled,filePaths}=await dialog.showOpenDialog(parent,{
          properties:['openFile'],filters:[{name:'JSON / JSONL / ZIP',extensions:['json','jsonl','zip']}]
        })
        if (canceled || !filePaths[0] || revision!==this.revision) return {state:'cancel'}
        chats=await importFile(filePaths[0],query,source)
      } else {
        if (!query.trim()) throw Error('IMPORT_QUERY')
        chats=await importLocal(query,source,this.chat.accounts())
        if (revision!==this.revision) return {state:'cancel'}
        const address=importWebAddress(query,source)
        if (!chats.length && address) {
          chats=await this.fromPage(parent,address)
          if (!chats.length) return {state:'cancel'}
        }
      }
      if (revision!==this.revision) return {state:'cancel'}
      if (!chats.length) return {state:'empty'}
      this.clear()
      this.expiry=setTimeout(()=>this.clear(),10*60*1000)
      return {state:'pick',items:chats.map(item=>{
        const token=randomUUID()
        this.results.set(token,item)
        const first=item.turns[0]
        return {token,source:item.source,title:item.title.slice(0,120),count:item.turns.length,
          excerpt:(first.message || first.reply).slice(0,160)}
      })}
    } catch (e) {
      if (revision!==this.revision) return {state:'cancel'}
      const error=e instanceof Error && /^IMPORT_[A-Z]+$/.test(e.message) ? e.message : 'IMPORT_FILE'
      return {state:'error',error}
    }
  }
}
