import { safeStorage } from 'electron'
import type { DatabaseSync } from 'node:sqlite'
import type { RemoteStatus } from '../shared/remote'
import type { ChatService } from './chat-service'
import type { TicketApi } from './ticket-api'
import { readBoard } from './store'
import { RemoteHost, type PhoneGrant } from './remote-host'
import { remoteWorkspace } from './remote-workspace'

async function checkStorage() {
  if (!await safeStorage.isAsyncEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))
    throw Error('Secure storage unavailable')
}

export function desktopRemote(db:DatabaseSync,chat:ChatService,tickets:TicketApi,changed:()=>void,notify:(s:RemoteStatus)=>void) {
  return new RemoteHost({
    async load() {
      const row = db.prepare("SELECT value FROM meta WHERE key='remotePhone'").get()
      if (!row) return
      await checkStorage()
      const {result} = await safeStorage.decryptStringAsync(Buffer.from(String(row.value),'base64'))
      return JSON.parse(result) as PhoneGrant
    },
    async save(grant) {
      if (!grant) { db.prepare("DELETE FROM meta WHERE key='remotePhone'").run(); return }
      await checkStorage()
      const encrypted = (await safeStorage.encryptStringAsync(JSON.stringify(grant))).toString('base64')
      db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES ('remotePhone',?)").run(encrypted)
    },
    profile(id) {
      const account = chat.accounts().find(a=>a.id === id)
      return account && JSON.stringify(account)
    },
    changed:notify,
    handle:remoteWorkspace({db,chat,tickets,readBoard,changed})
  })
}
