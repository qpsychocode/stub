import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { ChatAccount } from '../shared/chat'
import { launchSpec } from './chat-runner'
import { findChatCli, killTerminal, spawnTerminal, writeTerminal } from './terminals'

const F5 = '\x1b[15~'
type Confirm = (name:string, folder:string) => Promise<boolean>
type Stage = 'boot' | 'anchor' | 'starting' | 'recording' | 'finishing'

class VoiceSession {
  readonly terminal = new (require('@xterm/headless') as typeof import('@xterm/headless')).Terminal({cols:180,rows:48,scrollback:0,allowProposedApi:true})
  readonly anchor = 'stubvoice' + randomUUID().replace(/-/g,'')
  stage: Stage = 'boot'
  id = ''
  text = ''
  failure = ''
  closed = false
  lastPoll = Date.now()
  inactiveSince = 0
  deadline = Date.now() + 45000
  hold?: NodeJS.Timeout
  watchdog?: NodeJS.Timeout
  constructor(readonly claude:boolean, readonly dir:string) {}

  screen() {
    const b = this.terminal.buffer.active
    const lines = Array.from({length:this.terminal.rows},(_,i) => b.getLine(b.viewportY+i)?.translateToString(true).replace(/\u00a0/g,' ') || '')
    const border = /^\s*[─━]{8,}\s*$/
    const borders = lines.flatMap((line,index) => border.test(line) ? [index] : [])
    const end = borders.at(-1) ?? -1
    const start = borders.at(-2) ?? -1
    const input = start >= 0 && /^[\s]*[>❯›]/.test(lines[start+1]) ? lines.slice(start+1,end).map(l => l.trim()).join(' ').replace(/^[>❯›]\s*/,'') : null
    const footer = end >= 0 ? lines.slice(end+1).join(' ') : ''
    return { lines, input, active:this.claude ? /listening/i.test(footer) : /●?\s*Recording\s+\d/i.test(footer), busy:/transcrib|processing audio/i.test(footer) }
  }
  updateText(input:string | null):void {
    if (input?.startsWith(this.anchor)) this.text = input.slice(this.anchor.length).replace(/[ ▮▯▏▎▍▌▋▊▉█]+$/u,'').trim()
  }
  release():void { clearInterval(this.hold); this.hold = undefined }
}

const sessions = new Map<string,VoiceSession>()

export function closeNativeSessions():void { for (const id of sessions.keys()) cancelNative(id) }

export function cancelNative(id:string):void {
  const s = sessions.get(id)
  if (!s) return
  sessions.delete(id)
  s.closed = true
  s.release()
  clearInterval(s.watchdog)
  killTerminal(id)
  s.terminal.dispose()
  void rm(s.dir,{recursive:true,force:true,maxRetries:5,retryDelay:200}).catch(() => undefined)
}

export async function nativeDictation(account:ChatAccount, workspace:string, language?:string):Promise<string> {
  if ((account.provider !== 'claude' && account.provider !== 'antigravity') || account.host || account.container) throw Error('Выбери локальный голосовой профиль.')
  const dir = await mkdtemp(join(tmpdir(), 'stub-dictation-'))
  const s = new VoiceSession(account.provider === 'claude',dir)
  try {
    const windows = process.platform === 'win32'
    const editor = 'stub-voice-' + randomUUID()
    const helper = windows
      ? '@echo off\r\ncopy /b /y "%~1" "%~dp0pending" >nul && move /y "%~dp0pending" "%~dp0draft" >nul\r\n'
      : '#!/bin/sh\nfor file do :; done\ndir=$(dirname "$0")\ncat < "$file" > "$dir/pending" && mv "$dir/pending" "$dir/draft"\n'
    await writeFile(join(dir, editor + (windows ? '.cmd' : '')), helper, {mode:0o700})
    await mkdir(workspace,{recursive:true})
    if (s.claude) {
      const settings = join(workspace,'stub-voice-settings.json')
      const pending = settings + '.' + randomUUID()
      const options = {voice:{enabled:true,mode:'hold',autoSubmit:false},
        language: language === 'ru' || language === 'en' ? language : undefined}
      await writeFile(pending,JSON.stringify(options),{mode:0o600})
      try { await rename(pending,settings) }
      finally { await rm(pending,{force:true}) }
    }
    const spec = launchSpec(account, '', workspace, findChatCli, 'dictation')
    const pathKey = Object.keys(spec.env).find(k => k.toUpperCase() === 'PATH') || 'PATH'
    const env = {...spec.env, [pathKey]:dir + delimiter + (spec.env[pathKey] || ''), EDITOR:editor, VISUAL:editor}
    s.id = spawnTerminal(account.provider,spec.file,spec.windowsVerbatimArguments ? spec.args.join(' ') : spec.args,workspace,env,s.terminal.cols,s.terminal.rows,(channel,_id,payload) => {
      if (s.closed) return
      if (channel === 'data') s.terminal.write(String(payload))
      else { s.failure = 'CLI завершил диктовку. Проверь вход в выбранный профиль и доступ к микрофону.'; s.release() }
    })
    s.terminal.onData(data => writeTerminal(s.id,data))
    sessions.set(s.id,s)
    s.watchdog = setInterval(() => { if (Date.now()-s.lastPoll > 60000) cancelNative(s.id) },5000)
    return s.id
  } catch (e) { s.terminal.dispose(); await rm(dir,{recursive:true,force:true}); throw e }
}

export async function nativeStatus(id:string, workspace:string, confirm:Confirm) {
  const s = sessions.get(id)
  if (!s || s.closed) throw Error('Диктовка закрыта.')
  s.lastPoll = Date.now()
  try {
    if (s.failure) throw Error(s.failure)
    const {lines,input,active,busy} = s.screen()
    const trust = (rows:string[]) => rows.some(l => /Accessing workspace/i.test(l)) && rows.some(l => /Yes, I trust this folder/i.test(l)) && rows.some(l => /No, exit/i.test(l))
    if (s.stage === 'boot' && trust(lines)) {
      if (!await confirm(s.claude ? 'Claude Code' : 'Antigravity',workspace)) throw Error('Запуск диктовки отменён.')
      if (s.closed || !trust(s.screen().lines)) throw Error('Окно подтверждения CLI изменилось.')
      const selected = (pattern:RegExp) => s.screen().lines.some(l => /^\s*[>❯›]/.test(l) && pattern.test(l))
      if (selected(/No, exit/i)) {
        const down = lines.findIndex(l=>/Yes, I trust/i.test(l)) > lines.findIndex(l=>/No, exit/i.test(l))
        writeTerminal(id,down ? '\x1b[B' : '\x1b[A')
        for (let i=0;i<20 && !s.closed && !selected(/Yes, I trust/i);i++) await delay(50)
      }
      if (s.closed || !trust(s.screen().lines) || !selected(/Yes, I trust/i)) throw Error('Открой CLI выбранного профиля и подтверди доверие к папке диктовки.')
      writeTerminal(id,'\r')
      await delay(400)
      s.deadline = Date.now()+30000
    } else if (s.stage === 'boot' && lines.some(l=>/Not logged in.{0,15}run \/login/i.test(l))) {
      throw Error('Войди в выбранный профиль Claude и включи /voice.')
    } else if (s.stage === 'boot' && input !== null) {
      writeTerminal(id,s.anchor+' ')
      s.stage = 'anchor'
    } else if (s.stage === 'anchor' && input?.startsWith(s.anchor)) {
      if (s.claude) s.hold = setInterval(()=>writeTerminal(id,' '),35)
      else writeTerminal(id,F5)
      s.stage = 'starting'
      s.deadline = Date.now()+12000
    } else if (s.stage === 'starting' && active) {
      s.stage = 'recording'
    }
    if (s.stage === 'recording') {
      s.updateText(input)
      // A CLI redraw can temporarily remove its recording indicator.
      if (active) s.inactiveSince = 0
      else if (!s.inactiveSince) s.inactiveSince = Date.now()
    }
    if (s.stage !== 'recording' && s.stage !== 'finishing' && Date.now()>s.deadline) throw Error('CLI не начал запись. Проверь голосовой режим профиля и разрешение на микрофон.')
    return {recording:s.stage === 'recording', ended:s.stage === 'recording' && !active && (busy || Date.now()-s.inactiveSince >= 400), text:s.text}
  } catch (e) { cancelNative(id); throw e }
}

export async function readNativeDraft(id:string):Promise<string> {
  const s = sessions.get(id)
  if (!s || s.stage !== 'recording') throw Error('Диктовка закрыта.')
  s.lastPoll = Date.now()
  s.stage = 'finishing'
  s.release()
  if (!s.claude && s.screen().active) writeTerminal(id,F5)
  try {
    const draft = join(s.dir,'draft')
    let stable = 0
    for (let i=0;i<200 && !s.closed;i++) {
      await delay(100)
      if (s.closed || s.failure) break
      const {active,busy,input} = s.screen()
      const previous = s.text
      s.updateText(input)
      const info = await stat(draft).catch(()=>null)
      if (info) {
        if (info.size > 256000) throw Error('Текст слишком длинный.')
        const result = (await readFile(draft,'utf8')).trimStart()
        if (!result.startsWith(s.anchor)) throw Error('Не удалось прочитать черновик диктовки.')
        return result.slice(s.anchor.length).trim()
      }
      // The final words can arrive after the recording indicator disappears.
      // Count stable polls from the last change, not from the Stop click.
      if (active || busy || previous !== s.text || !(input?.startsWith(s.anchor) || s.text)) stable = 0
      else if (++stable === 6 || (stable > 6 && (stable-6)%10 === 0)) writeTerminal(id,'\x07')
    }
    throw Error(s.failure || 'CLI не вернул окончательную расшифровку.')
  } finally { cancelNative(id) }
}
