import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { ChatAccount } from '../shared/chat'
import { launchSpec } from './chat-runner'
import { findChatCli, spawnTerminal, writeTerminal } from './terminals'

const sessions = new Map<string,string>()
type Output = Parameters<typeof spawnTerminal>[7]

/** Both native prompts support Ctrl+G to pass their unsent text to an external editor. */
export async function nativeDictation(account: ChatAccount, workspace: string, output: Output): Promise<string> {
  if ((account.provider !== 'claude' && account.provider !== 'antigravity') || account.host || account.container) throw Error('Выбери локальный голосовой профиль.')
  const dir = await mkdtemp(join(tmpdir(), 'stub-dictation-'))
  const clean = (): Promise<void> => rm(dir, {recursive:true,force:true}).catch(() => undefined)
  try {
    const windows = process.platform === 'win32'
    const editor = 'stub-voice-' + randomUUID()
    // The target stays inside a private per-session directory. No transcript is a shell argument.
    const helper = windows
      ? '@echo off\r\ncopy /b /y "%~1" "%~dp0pending" >nul && move /y "%~dp0pending" "%~dp0draft" >nul\r\n'
      : '#!/bin/sh\nfor file do :; done\ndir=$(dirname "$0")\ncat < "$file" > "$dir/pending" && mv "$dir/pending" "$dir/draft"\n'
    await writeFile(join(dir, editor + (windows ? '.cmd' : '')), helper, {mode:0o700})
    await mkdir(workspace,{recursive:true})
    if (account.provider === 'claude') {
      // Apply only to this CLI invocation. Keep the dictated text in the unsent prompt.
      const settings = join(workspace,'stub-voice-settings.json')
      const pending = settings + '.' + randomUUID()
      await writeFile(pending,JSON.stringify({voice:{enabled:true,mode:'hold',autoSubmit:false}}),{mode:0o600})
      try { await rename(pending,settings) }
      finally { await rm(pending,{force:true}) }
    }
    const spec = launchSpec(account, '', workspace, findChatCli, 'dictation')
    const pathKey = Object.keys(spec.env).find(k => k.toUpperCase() === 'PATH') || 'PATH'
    const env = {...spec.env, [pathKey]:dir + delimiter + (spec.env[pathKey] || ''), EDITOR:editor, VISUAL:editor}
    const id = spawnTerminal(account.provider,spec.file,spec.windowsVerbatimArguments ? spec.args.join(' ') : spec.args,workspace,env,100,24,(channel,term,payload) => {
      if (channel === 'exit') { sessions.delete(term); void clean() }
      output(channel,term,payload)
    })
    sessions.set(id,dir)
    return id
  } catch (e) { await clean(); throw e }
}

export async function readNativeDraft(id: string): Promise<string> {
  const dir = sessions.get(id)
  if (!dir) throw Error('Диктовка закрыта.')
  const draft = join(dir,'draft')
  await rm(draft,{force:true})
  writeTerminal(id,'\x07')
  for (let i=0; i<50 && sessions.has(id); i++) {
    await delay(100)
    const info = await stat(draft).catch(() => null)
    if (!info) continue
    if (info.size > 256000) throw Error('Текст слишком длинный.')
    const consumed = join(dir,randomUUID())
    await rename(draft,consumed)
    try { return (await readFile(consumed,'utf8')).trim() }
    finally { await rm(consumed,{force:true}) }
  }
  throw Error('Заверши диктовку в CLI или выдели расшифровку и нажми ещё раз.')
}
