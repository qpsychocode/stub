import type { ChatProvider } from './chat'

// Only this specific Antigravity startup check is safe to replay. Generic EOFs
// can also happen after a command ran, when its result is being streamed back.
export function eligibilityDisconnect(provider: ChatProvider, message: string): boolean {
  if (provider !== 'antigravity' || !message) return false
  const text = message.replace(/\x1b\[[\d;]*[a-zA-Z]/g,'').replaceAll('\\"','"').replaceAll('\\/','/')
  return /Eligibility check failed:\s*Post\s+"https:\/\/(?:daily-)?cloudcode-pa\.googleapis\.com\/v1internal:loadCodeAssist":\s*(?:unexpected\s+)?EOF\b/i.test(text)
}

export function contextLengthExceeded(message: string): boolean {
  return /context_length_exceeded|maximum context length|context (?:window|length|limit) (?:was )?(?:exceeded|too (?:long|large))|prompt is too long|input exceeds.{0,30}context/i.test(message)
}

export function agentDiagnostic(value: unknown): string {
  let raw: string
  try {
    if (value && typeof value === 'object') {
      const { message, code } = value as { message?: unknown; code?: unknown }
      raw = typeof message === 'string' ? message : typeof code === 'string' ? code : 'Unknown agent error'
    } else raw = String(value ?? '')
  } catch { return 'Unknown agent error' }
  return raw.replace(/\x1b\[[\d;]*[a-zA-Z]/g,'')
    .replace(/((?:authorization:\s*)?bearer\s+)[^\s"']+/gi,'$1[redacted]')
    .replace(/((?:access_token|refresh_token|api[_-]?key|STUB_API_TOKEN|password|token)["']?\s*[:=]\s*["']?)[^\s"',&}]+/gi,'$1[redacted]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi,'$1[redacted]@')
    .trim().slice(-2000)
}
