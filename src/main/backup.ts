import { chmodSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// Publish only a scrubbed, standalone database. Never change the live account or its queue.
export function writeBackup(db: DatabaseSync, destination: string): void {
  const stage = mkdtempSync(join(dirname(destination),'.backup-'))
  const file = join(stage,'snapshot.sqlite')
  try {
    db.prepare('VACUUM INTO ?').run(file)
    chmodSync(file,0o600)
    const copy = new DatabaseSync(file)
    try {
      copy.exec("PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; DELETE FROM meta WHERE key IN ('syncAccount','remotePhone')")
      if (copy.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='chat_wakeups'").get()) {
        copy.exec('DELETE FROM chat_wakeups')
      }
    } finally { copy.close() }
    renameSync(file,destination)
  } finally { rmSync(stage,{recursive:true,force:true}) }
}
