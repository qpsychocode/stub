import aider from '../assets/harnesses/aider.png'
import amp from '../assets/harnesses/amp.svg'
import antigravityIde from '../assets/harnesses/antigravity-ide.png'
import antigravity from '../assets/harnesses/antigravity.png'
import chatgpt from '../assets/harnesses/chatgpt.svg'
import claude from '../assets/harnesses/claude.svg'
import codex from '../assets/harnesses/codex.svg'
import copilot from '../assets/harnesses/copilot.svg'
import cursor from '../assets/harnesses/cursor.svg'
import droid from '../assets/harnesses/droid.svg'
import gemini from '../assets/harnesses/gemini.svg'
import goose from '../assets/harnesses/goose.svg'
import kiro from '../assets/harnesses/kiro.svg'
import opencode from '../assets/harnesses/opencode.svg'
import qoder from '../assets/harnesses/qoder.svg'
import qwen from '../assets/harnesses/qwen.svg'
import trae from '../assets/harnesses/trae.svg'
import windsurf from '../assets/harnesses/windsurf.svg'
import zed from '../assets/harnesses/zed.png'

// The same provider id is used by ticket history, account profiles and the terminal.
const marks = new Map<string, string>([
  ['aider', aider],
  ['amp', amp],
  ['antigravity-ide', antigravityIde],
  ['antigravity', antigravity],
  ['chatgpt', chatgpt],
  ['claude', claude],
  ['codex', codex],
  ['copilot', copilot],
  ['cursor', cursor],
  ['droid', droid],
  ['gemini', gemini],
  ['goose', goose],
  ['kiro', kiro],
  ['opencode', opencode],
  ['qoder', qoder],
  ['qwen', qwen],
  ['trae', trae],
  ['windsurf', windsurf],
  ['zed', zed],
])

const monochrome = new Set(['chatgpt', 'copilot', 'cursor', 'goose', 'opencode', 'windsurf'])
export const hasLogo = (targetId: string): boolean => marks.has(targetId)

export function HarnessLogo({ targetId, glyph = '' }: { targetId: string; glyph?: string }): JSX.Element {
  const url = marks.get(targetId)
  if (targetId === 'custom') return <svg className="socket-logo" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="2.5" y="4.5" width="19" height="15" rx="3"/><path d="m6 9 3 3-3 3m6 0h5"/></svg>
  if (!url) return <>{glyph}</>
  if (monochrome.has(targetId)) {
    return <span aria-hidden="true" className="socket-logo monochrome-logo" style={{ maskImage: `url("${url}")` }} />
  }
  return <img className="socket-logo" src={url} alt="" draggable={false} />
}
