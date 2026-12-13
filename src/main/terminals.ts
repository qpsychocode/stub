// Terminals inside STUB: one PowerShell per tab through ConPTY, optionally starting an AI CLI in the project's folder.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, isAbsolute, join } from 'node:path'
import { app, dialog, type BrowserWindow } from 'electron'
import type * as pty from 'node-pty'
import type { TerminalKind, TerminalPasteResult } from '@shared/contract'
import { cliKinds, CLI_PROGRAMS } from '@shared/harnesses'
import { getImage } from './store'

interface Live {
  proc: pty.IPty
  kind: TerminalKind
  buffer: string
  watch: ((data: string) => void) | null
  timer: NodeJS.Timeout | null
}

const live = new Map<string, Live>()
const ECHO_WAIT_MS = 2000
const SETTLE_MS = 250
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-9;?<>=!]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][\w]|\x1b./g
/** What a CLI shows instead of a long paste. */
const PASTE_PLACEHOLDER = /\[\s*pasted/i
const squeeze = (s: string): string => s.replace(ESCAPES, '').replace(/\s+/g, '')
const IS_MAC = process.platform === 'darwin'
const macShell = (): string => process.env.SHELL || '/bin/zsh'

/** An app started from Finder gets a bare PATH, without Homebrew or npm's folders: take the user's real one from their login shell. */
export function loadLoginPath(): Promise<void> {
  if (!IS_MAC) return Promise.resolve()
  return new Promise((resolve) => {
    execFile(macShell(), ['-ilc', 'printf "%s" "$PATH"'], { timeout: 2500 }, (e, out) => {
      if (!e && out.includes('/')) process.env.PATH = out.split('\n').pop() || process.env.PATH
      resolve()
    })
  })
}

function executable(file: string): boolean {
  try {
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return false
    if (process.platform !== 'win32') accessSync(file, constants.X_OK)
    return true
  } catch { return false }
}

function commandDirs(): string[] {
  const home = homedir()
  const dirs = [...(process.env.PATH || '').split(delimiter).map(dir => dir.replace(/^"|"$/g, '')),
    ...['.local/bin', 'bin', '.opencode/bin', '.bun/bin', '.cargo/bin', '.npm-global/bin', '.factory/bin'].map(dir => join(home, dir))]
  if (process.platform === 'win32') {
    dirs.push(join(home, 'scoop', 'shims'))
    if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, 'npm'))
    if (process.env.LOCALAPPDATA) dirs.push(join(process.env.LOCALAPPDATA, 'agy', 'bin'))
  }
  return [...new Set(dirs.filter(isAbsolute))]
}

/** The newest file called `name` somewhere below `root`, down to `depth` levels. */
function newestBelow(root: string, name: string, depth: number): string | null {
  let best: { file: string; at: number } | null = null
  const walk = (dir: string, left: number): void => {
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const e of entries) {
      const p = join(dir, e)
      try {
        const s = statSync(p)
        if (s.isDirectory()) {
          if (left > 0) walk(p, left - 1)
        } else if (e.toLowerCase() === name && executable(p) && (!best || s.mtimeMs > best.at)) {
          best = { file: p, at: s.mtimeMs }
        }
      } catch {
        /* unreadable entry */
      }
    }
  }
  walk(root, depth)
  return (best as { file: string; at: number } | null)?.file ?? null
}

/** Where a CLI lives: on PATH, or the copy its desktop app keeps. */
export function findCli(kind: TerminalKind): string | null {
  if (kind === 'shell') return IS_MAC ? macShell() : 'powershell.exe'
  if (!Object.hasOwn(CLI_PROGRAMS, kind)) return null
  const command = CLI_PROGRAMS[kind][1]
  const names = process.platform === 'win32' ? [command + '.exe', command + '.cmd'] : [command]
  for (const dir of commandDirs()) {
    for (const name of names) {
      const file = join(dir, name)
      if (executable(file)) return file
    }
  }
  if (IS_MAC && kind === 'claude') {
    const local = join(homedir(), '.claude', 'local', 'claude')
    return executable(local) ? local : newestBelow(join(homedir(), 'Library', 'Application Support', 'Claude', 'claude-code'), 'claude', 4)
  }
  if (process.platform === 'win32') {
    if (kind === 'opencode' && process.env.APPDATA) return newestBelow(join(process.env.APPDATA, 'ai.opencode.desktop', 'cli'), 'opencode-cli.exe', 2)
    if (kind === 'claude' && process.env.LOCALAPPDATA) return newestBelow(join(process.env.LOCALAPPDATA, 'Claude-Data'), 'claude.exe', 4)
  }
  return null
}

export function findChatCli(kind: Exclude<TerminalKind, 'shell'> | 'docker'): string | null {
  if (kind !== 'docker') return findCli(kind)
  const name = process.platform === 'win32' ? 'docker.exe' : 'docker'
  return commandDirs().map(dir => join(dir, name)).find(executable) ?? null
}

let availability: { at: number; values: Record<TerminalKind, boolean> } | undefined
export function availableTerminals(): Record<TerminalKind, boolean> {
  if (availability && Date.now() - availability.at < 10000) return availability.values
  const values = { shell: true } as Record<TerminalKind, boolean>
  for (const kind of cliKinds) values[kind] = findCli(kind) !== null
  availability = { at: Date.now(), values }
  return values
}

export function createTerminal(kind: TerminalKind, cwd: string, cols: number, rows: number, send: (channel: 'data' | 'exit', id: string, payload: string | number) => void, extra: Record<string,string>): string {
  if (!existsSync(cwd)) throw new Error(`Папки нет: ${cwd}`)
  const cli = findCli(kind)
  if (!cli) throw new Error(`Программа не найдена: ${kind}`)
  const env = { ...process.env, ...extra, STUB_HOST: 'STUB' } as Record<string, string>
  delete env.ELECTRON_RUN_AS_NODE
  let shell: string
  let args: string[]
  if (IS_MAC) {
    // A GUI app has no locale, and without one Cyrillic comes out broken. Returning to a shell leaves a working prompt when the CLI quits.
    env.LANG ||= 'en_US.UTF-8'
    shell = macShell()
    args = kind === 'shell' ? ['-l'] : ['-lc', `'${cli.replace(/'/g, `'\\''`)}'; exec "${shell}" -l`]
  } else {
    // -NoExit leaves a working prompt behind when the CLI quits. npm's shims are unsigned local scripts, hence RemoteSigned for this process only.
    shell = 'powershell.exe'
    args = kind === 'shell' ? ['-NoLogo'] : ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'RemoteSigned', '-Command', `& '${cli.replace(/'/g, "''")}'`]
  }
  return spawnTerminal(kind, shell, args, cwd, env, cols, rows, send)
}

export function spawnTerminal(kind: TerminalKind, file: string, args: string[] | string, cwd: string | undefined, env: NodeJS.ProcessEnv,
  cols: number, rows: number, send: (channel: 'data' | 'exit', id: string, payload: string | number) => void): string {
  const pty = require('node-pty') as typeof import('node-pty')
  const proc = pty.spawn(file, args, { name: 'xterm-256color', cols, rows, cwd, env, useConptyDll: false })
  const id = randomUUID()
  const entry: Live = { proc, kind, buffer: '', timer: null, watch: null }
  live.set(id, entry)
  proc.onData((d) => {
    entry.watch?.(d)
    // One message per frame: a CLI redrawing its screen would otherwise flood the window.
    entry.buffer += d
    entry.timer ??= setTimeout(() => {
      entry.timer = null
      const chunk = entry.buffer
      entry.buffer = ''
      send('data', id, chunk)
    }, 16)
  })
  proc.onExit(({ exitCode }) => {
    live.delete(id)
    if (entry.timer) clearTimeout(entry.timer)
    if (entry.buffer) send('data', id, entry.buffer)
    send('exit', id, exitCode)
  })
  return id
}

export function writeTerminal(id: string, data: string): void {
  live.get(id)?.proc.write(data)
}

export function resizeTerminal(id: string, cols: number, rows: number): void {
  if (cols > 0 && rows > 0) live.get(id)?.proc.resize(cols, rows)
}

export function killTerminal(id: string): void {
  live.get(id)?.proc.kill()
}

export const hasLiveTerminals = (): boolean => live.size > 0

export function killAllTerminals(): void {
  for (const t of live.values()) {
    try {
      t.proc.kill()
    } catch {
      /* already gone */
    }
  }
  live.clear()
}

/**
 * Types a ticket into a terminal. A program in bracketed paste mode (the AI CLIs) gets one block.
 * Anything else (a bare PowerShell) gets one line: there a line break either runs the text or reorders it.
 * An AI CLI also gets Enter, so the ticket goes off at once, but only once the text shows up in its input: an Enter into a menu
 * or a permission question would answer it. A plain shell never gets Enter, since there the ticket would run as a command.
 * A terminal cannot take a picture, so each one becomes a file whose path goes into the text; the CLIs can open those.
 */
export async function pasteToTerminal(id: string, text: string, images: string[], bracketed: boolean): Promise<TerminalPasteResult> {
  const t = live.get(id)
  if (!t) return 'gone'
  const dir = join(app.getPath('userData'), 'term-images')
  const paths: string[] = []
  for (const image of images) {
    const png = getImage(image)
    if (!png) continue
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${image}.png`)
    if (!existsSync(file)) writeFileSync(file, png)
    paths.push(file)
  }
  // eslint-disable-next-line no-control-regex
  // Tickets can come from another device. Only plain text and line breaks belong in a paste.
  const body = [text, ...paths].join('\n').replace(/\r\n?/g,'\n').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, ' ')
  const echoed = t.kind === 'shell' ? null : waitForEcho(t, body)
  t.proc.write(bracketed && t.kind!=='shell' ? `\x1b[200~${body}\x1b[201~` : body.replace(/\s*[\r\n]+\s*/g, ' '))
  if (!echoed || !(await echoed)) return 'pasted'
  // Right after the paste the CLI is still taking the block in, and an Enter in the same breath lands as a new line inside it.
  await new Promise((r) => setTimeout(r, SETTLE_MS))
  const still = live.get(id)
  if (!still) return 'gone'
  still.proc.write('\r')
  return 'submitted'
}

/** Resolves true once the start of the text, or a CLI's "[Pasted text]" stand-in, comes back on screen. */
function waitForEcho(t: Live, body: string): Promise<boolean> {
  const needle = squeeze(body).slice(0, 12)
  return new Promise((resolve) => {
    let seen = ''
    const done = (ok: boolean): void => {
      clearTimeout(timer)
      if (t.watch === watch) t.watch = null
      resolve(ok)
    }
    const watch = (data: string): void => {
      seen = (seen + data).slice(-200_000)
      const flat = squeeze(seen)
      if ((needle && flat.includes(needle)) || PASTE_PLACEHOLDER.test(seen.replace(ESCAPES, ''))) done(true)
    }
    const timer = setTimeout(() => done(false), ECHO_WAIT_MS)
    t.watch = watch
  })
}

export async function pickFolder(parent: BrowserWindow | null, title: string): Promise<string | null> {
  const opts = { title, properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] }
  const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts)
  return r.canceled ? null : r.filePaths[0] ?? null
}

/** Clones next to nothing else: into a new folder named after the repository, inside `parent`. Never overwrites. */
export function cloneRepo(url: string, parent: string): Promise<string> {
  const clean = url.trim()
  if (!/^(https:\/\/|git@)[\w.@:/~-]+$/.test(clean)) return Promise.reject(new Error('Нужна ссылка на репозиторий: https://… или git@…'))
  const name = basename(clean.replace(/[/]+$/, '').replace(/\.git$/, '').replace(/:/g, '/'))
  if (!name || name === '.' || name === '..') return Promise.reject(new Error('Не понял название репозитория по ссылке'))
  const dest = join(parent, name)
  if (existsSync(dest)) return Promise.reject(new Error(`Папка уже есть: ${dest}`))
  return new Promise((resolve, reject) => {
    // "--" keeps a crafted link from being read as an option; no prompt, or a private repository would hang forever.
    execFile('git', ['clone', '--', clean, dest], { windowsHide: true, timeout: 600_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (e, _out, err) => {
      if (e) reject(new Error(String(err).trim().split('\n').pop() || e.message))
      else resolve(dest)
    })
  })
}
