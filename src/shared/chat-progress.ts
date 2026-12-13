import type { ChatStep } from './chat'

// Only these labels may be inferred from a tool call. Neither its arguments
// nor its output belong in the public activity feed.
const actions = {
  read: ['Чтение файлов', 'Читает файлы', 'Прочитал файлы'],
  search: ['Поиск по проекту', 'Ищет по проекту', 'Завершил поиск по проекту'],
  web: ['Поиск в интернете', 'Ищет в интернете', 'Завершил поиск в интернете'],
  edit: ['Правка файлов', 'Вносит правки', 'Внёс правки'],
  diff: ['Просмотр изменений', 'Сравнивает изменения', 'Сравнил изменения'],
  git: ['Проверка репозитория', 'Проверяет репозиторий', 'Проверил репозиторий'],
  test: ['Запуск тестов', 'Выполняет тесты', 'Завершил тестирование'],
  build: ['Сборка проекта', 'Собирает проект', 'Завершил сборку'],
  check: ['Проверка кода', 'Проверяет код', 'Завершил проверку кода'],
  checkEnv: ['Проверка окружения', 'Проверяет окружение', 'Проверил окружение'],
  install: ['Установка зависимостей', 'Устанавливает зависимости', 'Завершил установку зависимостей'],
  delegate: ['Работа субагента', 'Обращается к субагенту', 'Завершил обращение к субагенту'],
  script: ['Запуск скрипта', 'Выполняет скрипт', 'Выполнил скрипт'],
  shell: ['Запуск команды', 'Выполняет команду', 'Выполнил команду'],
  tool: ['Вызов инструмента', 'Использует инструмент', 'Завершил вызов инструмента']
} as const
type Action = keyof typeof actions
type ActionStatus = 'done' | 'running' | 'error' | 'unknown'
export type ProgressAction = { kind:'action'; id:string; action:Action; status:ActionStatus; count:number }
export type ProgressNote = { kind:'note'; id:string; text:string }
export type ProgressEntry = ProgressAction | ProgressNote
export type PlanStep = { text:string; status:'done'|'running'|'pending' }

function commandAction(detail: string): Action {
  // Match the executable at the start, never keywords in a prompt, an echo
  // argument or a test fixture. Ignore common CLI wrappers and UTF-8 setup.
  const command = detail.trim()
    .replace(/^(?:"[^"]*[\\/](?:powershell|pwsh|bash|zsh|sh)(?:\.exe)?"|(?:[^\s"]*[\\/])?(?:powershell|pwsh|bash|zsh|sh)(?:\.exe)?)\s+(?:-(?:noprofile|noninteractive)\s+)*-(?:command|lc|c)\s+['"]?/i, '')
    .replace(/^\s*\[Console\]::OutputEncoding\s*=\s*(?:\$OutputEncoding\s*=\s*)?\[System\.Text\.(?:Encoding\]::UTF8|UTF8Encoding\]::new\(\$false\))[ \t]*(?:;|\r?\n)\s*/i, '')
    // Codex can escape the first single quote in a PowerShell display string.
    .replace(/^\s*\$PSDefaultParameterValues\[['"]+Get-Content:Encoding['"]+\]\s*=\s*['"]+UTF8['"]+\s*;\s*/i, '')
    .trimStart().toLowerCase()
  if (/^(?:rg|grep|find|fd|ls|dir|tree|get-childitem|select-string|git\s+(?:grep|ls-files))\b/.test(command)) return 'search'
  if (/^(?:get-content|get-item|cat|head|tail|less|more|type|wc|sed\s+-n)\b/.test(command)) return 'read'
  if (/^(?:test-path|get-command|get-ciminstance|get-process)\b/.test(command)) return 'checkEnv'
  if (/^(?:apply_patch|set-content|add-content|out-file|new-item|touch|mkdir)\b/.test(command)) return 'edit'
  if (/^(?:git\s+(?:-c\s+\S+\s+)*diff|diff)\b/.test(command)) return 'diff'
  if (/^git\s+(?:-c\s+\S+\s+)*(?:log|status|show|branch|rev-parse|worktree\s+list)\b/.test(command)) return 'git'
  const task = command.replace(/^(?:npm|pnpm|yarn|bun|npx)(?:\.cmd)?\s+(?:run(?:-script)?\s+|exec\s+)?/, '')
  if (command===task && /^test\b/.test(command)) return 'shell'
  if (/^(?:tests?|vitest|jest|pytest|playwright\s+test|(?:cargo|go|dotnet)\s+test|python3?\s+-m\s+(?:unittest|pytest)|node\s+(?:--test\b|(?:--[\w-]+\s+)*[\w./\\-]+(?:smoke|test)\.[cm]?js\b))\b/.test(task) ||
      /^(?:[\w-]+:)+(?:test|smoke)\b/.test(task)) return 'test'
  if (/^(?:build|(?:cargo|go|dotnet|vite)\s+build|make|node\s+(?:[\w./\\-]+[\\/])?build\.[cm]?js)\b/.test(task)) return 'build'
  if (/^(?:check|lint|typecheck|type-check|tsc|eslint|cargo\s+(?:check|clippy)|node\s+--check|python3?\s+-m\s+py_compile)\b/.test(task)) return 'check'
  if (/^(?:(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:i|install|ci|add)|pip3?\s+install)\b/.test(command)) return 'install'
  if (/^(?:node|python3?|ruby|deno|bun)\s/.test(command) || /^@['"]+\r?\n[\s\S]*\n['"]+@\s*\|\s*(?:python3?|node)\b/.test(command)) return 'script'
  return 'shell'
}

function toolAction(step:ChatStep):Action {
  switch (step.title) {
    case 'Shell': return commandAction(step.detail || '')
    case 'Read': return 'read'
    case 'Search': return 'search'
    case 'Web': return 'web'
    case 'Edit': return 'edit'
    case 'Subagent': return 'delegate'
    default: return 'tool'
  }
}

export function actionLabel(entry: ProgressAction):string {
  return actions[entry.action][entry.status==='running' ? 1 : entry.status==='done' ? 2 : 0]
}

// A one-line summary for the cross-project agent list. Keep the arguments
// and the full progress messages in their original conversation.
export function activityLabel(steps:readonly ChatStep[] = []):string | undefined {
  let latest: ChatStep | undefined
  for (let i=steps.length-1;i>=0;i--) {
    const step=steps[i]
    if (step.kind!=='tool' || step.commentary) continue
    if (step.status==='running') return actions[toolAction(step)][1]
    latest ??= step
  }
  if (latest?.status==='done') return actions[toolAction(latest)][2]
}

export function chatProgress(steps: readonly ChatStep[], reply = '') {
  const entries: ProgressEntry[] = []
  let plan: PlanStep[] = []
  for (const step of steps) {
    if (step.commentary && step.detail) {
      const text = step.detail.split(/\r?\n/).filter(line=>!/^\s*STUB_(?:FORK|TITLE|BROWSER|TICKETS)\b/.test(line)).join('\n').trim()
      const last = entries.at(-1)
      if (text && text!==reply.trim() && !(last?.kind==='note' && last.text===text))
        entries.push({kind:'note',id:step.id,text})
    } else if (step.kind==='status' && step.title==='Plan' && step.detail) {
      plan = []
      for (const line of step.detail.split('\n')) {
        const row = /^([✓→○]) (.+)$/.exec(line)
        if (!row || /STUB_(?:FORK|TITLE|BROWSER|TICKETS)\b/.test(row[2])) continue
        plan.push({text:row[2],status:row[1]==='✓' ? 'done' : row[1]==='→' ? 'running' : 'pending'})
      }
    } else if (step.kind==='tool') {
      const action = toolAction(step)
      const status = step.status ?? 'unknown'
      const last = entries.at(-1)
      if (last?.kind==='action' && last.action===action && last.status===status) last.count++
      else entries.push({kind:'action',id:step.id,action,status,count:1})
    }
  }
  return {entries,plan}
}

// Preserve the last two explanations and an outstanding operation even
// when a long run of unrelated tools has pushed them out of the preview.
export function recentProgress(entries:ProgressEntry[], limit=5):ProgressEntry[] {
  const recent = [...entries].reverse()
  const notes = new Set(recent.filter(entry=>entry.kind==='note').slice(0,2))
  const ongoing = recent.find(entry=>entry.kind==='action' && entry.status==='running')
  return entries.filter((entry,index)=>index>=entries.length-limit || entry===ongoing || (entry.kind==='note' && notes.has(entry)))
}
