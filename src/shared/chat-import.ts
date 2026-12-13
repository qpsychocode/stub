export const IMPORT_SOURCES = {
  auto:'Auto', chatgpt:'ChatGPT', claude:'Claude / Claude Code', gemini:'Gemini',
  codex:'Codex', opencode:'OpenCode', other:'JSON / JSONL'
} as const

export type ImportSource = keyof typeof IMPORT_SOURCES
export interface ImportedTurn {
  message:string
  reply:string
  model:string
  created:number
}
export interface ImportedChat {
  source:Exclude<ImportSource,'auto'>
  id:string
  title:string
  turns:ImportedTurn[]
}
