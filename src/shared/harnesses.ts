/** Interactive AI commands. Desktop editor launchers such as "cursor" open a different surface. */
export const CLI_PROGRAMS = {
  claude: ['Claude Code', 'claude'],
  codex: ['Codex', 'codex'],
  opencode: ['OpenCode', 'opencode'],
  antigravity: ['Antigravity', 'agy'],
  droid: ['Factory Droid', 'droid'],
  gemini: ['Gemini CLI', 'gemini'],
  copilot: ['GitHub Copilot CLI', 'copilot'],
  aider: ['Aider', 'aider'],
  goose: ['Goose', 'goose'],
  kiro: ['Kiro CLI', 'kiro-cli'],
  cursor: ['Cursor Agent', 'cursor-agent'],
  qwen: ['Qwen Code', 'qwen'],
  amp: ['Amp', 'amp'],
  qoder: ['Qoder CLI', 'qodercli']
} as const
export type CliKind = keyof typeof CLI_PROGRAMS
export const cliKinds = Object.keys(CLI_PROGRAMS) as CliKind[]

/** App names also identify the process owning its window. Keep the two Antigravity apps distinct. */
export const EDITORS = [
  ['antigravity', 'Antigravity', 'AG'],
  ['antigravity-ide', 'Antigravity IDE', 'AI'],
  ['cursor', 'Cursor', 'CU'],
  ['windsurf', 'Windsurf', 'WS'],
  ['kiro', 'Kiro', 'KI'],
  ['qoder', 'Qoder', 'QO'],
  ['trae', 'Trae', 'TR'],
  ['zed', 'Zed', 'ZE'],
  ['goose', 'Goose', 'GO']
] as const
