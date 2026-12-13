import { core } from './native-core'
import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_TARGETS, type HarnessTarget } from '@shared/contract'

function candidates(target: HarnessTarget): string[] {
  const name = target.id === 'claude' ? 'Claude' : target.name
  if (process.platform === 'darwin') {
    return ['/Applications', join(homedir(), 'Applications')].map(root => join(root, name + '.app', 'Contents', 'Info.plist'))
  }
  if (process.platform !== 'win32') return []
  const local = process.env.LOCALAPPDATA
  const roots = [local && join(local, 'Programs'), process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter((r): r is string => !!r)
  const folders = target.id === 'opencode' ? [name, 'ai.opencode.desktop'] : [name]
  return roots.flatMap(root => folders.map(folder => join(root, folder, name + '.exe')))
}

// Registered installations can be outside the usual folders. Ignore stale uninstaller entries.
const readRegistry = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$roots = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
Get-ItemProperty $roots | ForEach-Object {
  $icon = ([string]$_.DisplayIcon -replace ',\s*-?\d+$', '').Trim('"')
  if ($icon -and (Test-Path -LiteralPath $icon -PathType Leaf) -and ([IO.Path]::GetExtension($icon) -eq '.exe')) {
    [IO.Path]::GetFileNameWithoutExtension($icon)
  }
}
foreach ($name in 'OpenAI.Codex', 'Claude') {
  if (Get-AppxPackage -Name $name) { if ($name -eq 'OpenAI.Codex') { 'Codex' } else { 'Claude' } }
}
`

async function registeredApps(): Promise<string[]> {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return []
  try { return await core().registeredApps() } catch { /* Older Windows builds may require Get-AppxPackage. */ }
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return new Promise(resolve => {
    execFile(shell, ['-NoProfile', '-NonInteractive', '-Command', readRegistry], { windowsHide: true, timeout: 10000 }, (_error, output) => {
      resolve(output.toLowerCase().split(/\r?\n/).map(line => line.trim()))
    })
  })
}

async function scan(): Promise<string[]> {
  const [registered, files] = await Promise.all([registeredApps(), Promise.all(DEFAULT_TARGETS.map(async target => {
    const matches = await Promise.all(candidates(target).map(file => stat(file).then(s => s.isFile()).catch(() => false)))
    return matches.some(Boolean)
  }))])
  return DEFAULT_TARGETS.filter((target, i) => files[i] || registered.includes(target.id === 'claude' ? 'claude' : target.name.toLowerCase())).map(t => t.id)
}

let discovery: { at: number; result: Promise<string[]> } | undefined
export function installedHarnesses(): Promise<string[]> {
  if (!discovery || Date.now() - discovery.at >= 30000) discovery = { at: Date.now(), result: scan() }
  return discovery.result
}
