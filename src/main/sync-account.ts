import { app, clipboard, dialog, safeStorage, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { SyncAction, SyncStatus } from '../shared/chat'
import { connect, FolderSync, parseAccount, type Connection } from './sync-folder'
import { initMerge } from './sync-merge'
import { PeerSync, addresses, privateIP } from './sync-peer'

function requireKeyStore(): void {
  if (!safeStorage.isEncryptionAvailable() || (process.platform==='linux' && safeStorage.getSelectedStorageBackend()==='basic_text')) {
    throw Error('Недоступно системное хранилище ключей.')
  }
}

export class SyncAccount {
  private clipboardTimer?: ReturnType<typeof setTimeout>
  private copiedCode?: string
  private async clearCopiedKey(): Promise<void> {
    if (!this.clipboardTimer) return
    clearTimeout(this.clipboardTimer)
    this.clipboardTimer = undefined
    const code = this.copiedCode
    this.copiedCode = undefined
    try {
      if (code && await clipboard.readText()===code && !this.clipboardTimer) await clipboard.clear()
    } catch { /* Clipboard may be locked by another app. */ }
  }

  private config?: Connection
  private folder?: FolderSync
  private peer?: PeerSync
  private wake?: ReturnType<typeof setTimeout>
  private queued = false
  private status: SyncStatus = {}
  private timer?: ReturnType<typeof setInterval>
  private choosing = false
  private closed = false

  constructor(private db: DatabaseSync, private notify: ()=>void) {
    initMerge(db)
    const saved = db.prepare("SELECT value FROM meta WHERE key='syncAccount'").get()
    if (saved) {
      try {
        requireKeyStore()
        this.start(JSON.parse(safeStorage.decryptString(Buffer.from(String(saved.value),'base64'))))
      } catch {
        this.status = {locked:true,error:'Система не открыла ключ. Перезапустите STUB или войдите заново с сохранённым ключом.'}
      }
    }
  }

  private start(config: Connection): void {
    this.status = {id:parseAccount(config.code).id,folder:config.folder,address:config.address,addresses:addresses()}
    this.config = config
    const files=join(app.getPath('userData'),'chat-attachments')
    if (config.folder) this.folder = new FolderSync(this.db,files,config,this.notify)
    this.peer = new PeerSync(this.db,files,config,this.notify,()=>{
      clearTimeout(this.wake)
      this.wake=setTimeout(()=>void this.refresh(),500)
    })
    if (config.internet===true) this.peer.setInternet(true)
    this.timer = setInterval(()=>void this.refresh(),15000)
    void this.refresh()
  }

  private async refresh(force=false): Promise<void> {
    const peer = this.peer
    if (!peer) return
    if (this.status.busy) { this.queued=true; return }
    this.status.busy = true
    try {
      this.status.addresses=addresses()
      const result = await peer.sync(force)
      if (this.peer!==peer) return
      Object.assign(this.status,result,{error:undefined})
      if (result.devices>1) this.status.last=Date.now()
      if (this.folder) {
        const copy=await this.folder.sync(force)
        if (this.peer===peer) Object.assign(this.status,{copies:copy.devices,last:Date.now(),missing:copy.missing})
      }
    } catch (e) {
      if (this.peer!==peer) return
      const code = (e as NodeJS.ErrnoException).code
      this.status.error = code ? 'Папка недоступна. STUB повторит попытку автоматически.' :
        /authenticate|auth tag|decrypt/i.test(String(e)) ? 'Повреждён файл синхронизации. Проверьте копии в общей папке.' : (e as Error).message
    } finally {
      if (this.peer===peer) {
        this.status.busy=false
        if (this.queued) {
          this.queued=false
          clearTimeout(this.wake)
          this.wake=setTimeout(()=>void this.refresh(),100)
        }
      }
    }
  }

  private current(): SyncStatus {
    if (!this.peer) return this.status
    const deviceList=this.peer.deviceList
    return {...this.status,internet:this.peer.internetState,deviceList,devices:deviceList.length,
      remote:deviceList.filter(d=>d.via==='internet').length}
  }

  async action(win: BrowserWindow, action: SyncAction, invite?: string, folder=false, internet=false): Promise<SyncStatus> {
    if (this.closed || action==='status' || this.choosing) return this.current()
    if (action==='leave') {
      this.db.prepare("DELETE FROM meta WHERE key='syncAccount'").run()
      this.stop()
    } else if (action==='copy' && this.config) {
      this.choosing = true
      try {
        const code = this.config.code
        await clipboard.writeText(code)
        this.copiedCode = code
        clearTimeout(this.clipboardTimer)
        this.clipboardTimer = setTimeout(()=>void this.clearCopiedKey(),60_000)
        if (this.closed) await this.clearCopiedKey()
      } finally { this.choosing = false }
    } else if (action==='internet' && this.config && this.peer) {
      const enabled=internet===true
      const encrypted=safeStorage.encryptString(JSON.stringify({...this.config,internet:enabled})).toString('base64')
      this.db.prepare("UPDATE meta SET value=? WHERE key='syncAccount'").run(encrypted)
      this.config.internet = enabled
      this.peer.setInternet(enabled)
      void this.refresh()
    } else if (action==='address' && this.config) {
      const address=String(invite || '').trim()
      if (address && !privateIP(address)) throw Error('Укажите локальный IPv4 второго устройства.')
      const next={...this.config,address}
      const encrypted=safeStorage.encryptString(JSON.stringify(next)).toString('base64')
      this.db.prepare("UPDATE meta SET value=? WHERE key='syncAccount'").run(encrypted)
      this.config.address=this.status.address=address
      await this.refresh(true)
    } else if (action==='refresh') await this.refresh(true)
    else if (!this.config && (action==='create' || action==='join')) {
      requireKeyStore()
      if (action==='join' && typeof invite!=='string') throw Error('Укажите ключ аккаунта STUB.')
      const joining = action==='join' ? parseAccount(invite!.trim()).id : undefined
      const previous = this.db.prepare("SELECT value FROM meta WHERE key='syncDevice'").get()
      const [id,device] = String(previous?.value || '').split('/')
      this.choosing = true
      try {
        if (id && id!==joining) {
          const answer = await dialog.showMessageBox(win,{
            type:'warning', buttons:['Отмена','Объединить данные'], cancelId:0, defaultId:0,
            message:'Подключить другой аккаунт STUB?',
            detail:'Все локальные чаты, проекты, тикеты и их вложения, включая данные предыдущего аккаунта, станут доступны всем устройствам нового аккаунта.'
          })
          if (answer.response!==1 || this.closed) return this.status
        }
        let path=''
        if (folder===true) {
          const result = await dialog.showOpenDialog(win,{properties:['openDirectory','createDirectory'],title:'STUB · Общая папка для зашифрованных данных'})
          if (result.canceled || this.closed) return this.status
          path=result.filePaths[0]
        }
        const config = await connect(path,action==='join' ? invite : undefined)
        config.internet=internet===true
        if (this.closed) return this.status
        const account = parseAccount(config.code).id
        if (id===account && /^[a-f0-9-]{36}$/.test(device)) config.device = device
        const encrypted = safeStorage.encryptString(JSON.stringify(config)).toString('base64')
        this.db.exec('BEGIN IMMEDIATE')
        try {
          if (id!==account) this.db.exec('DELETE FROM sync_removed; DELETE FROM sync_deleted; DELETE FROM sync_fields; DELETE FROM sync_order; DELETE FROM meta WHERE key=\'syncBoard\'')
          const save = this.db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)')
          save.run('syncAccount',encrypted)
          save.run('syncDevice',account+'/'+config.device)
          this.db.exec('COMMIT')
        } catch (e) { this.db.exec('ROLLBACK'); throw e }
        this.start(config)
      } finally { this.choosing = false }
    }
    return this.current()
  }

  private stop(): void {
    void this.clearCopiedKey()
    this.queued=false
    clearInterval(this.timer)
    clearTimeout(this.wake)
    this.peer?.close()
    this.peer=undefined
    this.folder?.close()
    this.folder = undefined
    this.config = undefined
    this.status = {}
  }
  close(): void { this.closed = true; this.stop() }
}
