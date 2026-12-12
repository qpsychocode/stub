import type { ChatProvider, ChatStep } from '../shared/chat'

const MAX_STEPS = 80
const MAX_DETAIL = 4000
const MAX_OUTPUT = 1500

function clip(value: string, max: number): string {
  const s = value.trim()
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

function textValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(item => (item && typeof item === 'object' && 'text' in item && typeof item.text === 'string' ? item.text : typeof item === 'string' ? item : '')).filter(Boolean).join('\n')
  return ''
}

function summarizeInput(input: unknown): string {
  if (!input) return ''
  if (typeof input === 'string') return clip(input, 240)
  if (typeof input !== 'object') return String(input)
  const o = input as Record<string, unknown>
  for (const key of ['summary', 'description', 'command', 'CommandLine', 'cmd', 'path', 'file_path', 'Path', 'TargetFile', 'query', 'Query', 'pattern', 'url', 'Url', 'task', 'Prompt']) {
    const val = o[key]
    if (typeof val === 'string' && val.trim()) return clip(val, 240)
  }
  try {
    const json = JSON.stringify(o)
    return json && json !== '{}' ? clip(json, 240) : ''
  } catch { return '' }
}

function summarizeOutput(output: unknown): string {
  if (!output) return ''
  if (typeof output === 'string') return clip(output, MAX_OUTPUT)
  if (Array.isArray(output)) return clip(textValue(output), MAX_OUTPUT)
  if (typeof output === 'object') {
    const o = output as Record<string, unknown>
    for (const key of ['error', 'message', 'output', 'stdout', 'text', 'content', 'result']) {
      const val = o[key]
      if (typeof val === 'string' && val.trim()) return clip(val, MAX_OUTPUT)
    }
    try {
      const json = JSON.stringify(o)
      return json && json !== '{}' ? clip(json, MAX_OUTPUT) : ''
    } catch { return '' }
  }
  return clip(String(output), MAX_OUTPUT)
}

function friendlyToolName(raw: string): string {
  const name = raw.trim()
  if (!name) return 'Tool'
  const lower = name.toLowerCase()
  if (['run_command', 'bash', 'shell', 'command_execution', 'exec_command', 'powershell'].includes(lower)) return 'Shell'
  if (['read_file', 'view_file', 'read'].includes(lower)) return 'Read'
  if (['edit_file', 'write_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'edit', 'write', 'file_change', 'apply_patch'].includes(lower)) return 'Edit'
  if (['grep_search', 'grep', 'glob', 'find_by_name', 'list_dir'].includes(lower)) return 'Search'
  if (['search_web', 'web_search', 'websearch', 'webfetch', 'read_url_content'].includes(lower)) return 'Web'
  return name.replace(/^default_api:/, '').slice(0, 48)
}

const CODEX_EVENTS = new Set(['thread.started', 'turn.started', 'turn.completed', 'turn.failed', 'item.started', 'item.updated', 'item.completed', 'error'])
const CLAUDE_EVENTS = new Set(['system', 'assistant', 'user', 'stream_event', 'result', 'error'])

export class ChatStreamParser {
  reply = ''
  failure = ''
  started = false
  private steps: ChatStep[] = []
  private byId = new Map<string, ChatStep>()
  private structured = false
  // Claude incremental streaming state
  private claudeMsg = 0
  private claudeBlocks = new Map<number, { type: string; stepId?: string; json?: string }>()
  private claudeCurrentText = ''
  private claudeSawDelta = false
  private agyResponse?: string
  private provider: ChatProvider
  // Codex message tracking
  private codexFailed = false
  private codexMessages = new Map<string, { text: string; commentary: boolean }>()

  constructor(provider: ChatProvider) {
    this.provider = provider
  }

  snapshot(): { reply: string; steps: ChatStep[] } {
    return { reply: this.reply, steps: this.steps.map(s => ({ ...s })) }
  }

  finishSteps(failed = false): void {
    for (const step of this.steps) {
      if (step.status === 'running') step.status = failed ? 'error' : 'done'
    }
  }

  private upsert(id: string, kind: ChatStep['kind'], title: string, patch?: Partial<Pick<ChatStep, 'detail' | 'output' | 'status'>>, appendDetail = false): ChatStep {
    let step = this.byId.get(id)
    if (!step) {
      step = { id, kind, title, status: patch?.status || 'running' }
      if (this.steps.length >= MAX_STEPS) {
        const dropped = this.steps.shift()
        if (dropped) this.byId.delete(dropped.id)
      }
      this.steps.push(step)
      this.byId.set(id, step)
    }
    if (title && !step.title) step.title = title
    if (patch?.detail !== undefined) {
      if (appendDetail) step.detail = ((step.detail || '') + patch.detail).slice(-MAX_DETAIL)
      else if (patch.detail) step.detail = clip(patch.detail, MAX_DETAIL)
    }
    if (patch?.output !== undefined && patch.output) step.output = clip(patch.output, MAX_OUTPUT)
    if (patch?.status) step.status = patch.status
    return step
  }

  private addCommentaryAsThinking(text: string, id: string): void {
    const clean = text.trim()
    if (!clean) return
    this.upsert(id, 'thinking', '', { detail: clean, status: 'done' }).commentary = true
  }

  private appendPlain(line: string): void {
    this.reply += (this.reply ? '\n' : '') + line
  }

  feedLine(rawLine: string): void {
    const trimmed = rawLine.trim()
    if (!trimmed) return
    let e: Record<string, any>
    try { e = JSON.parse(trimmed) } catch {
      if (this.provider === 'antigravity' && /Eligibility check failed:/i.test(trimmed)) {
        this.failure = trimmed
      } else if (this.provider === 'antigravity' || this.provider === 'opencode') {
        this.failure ||= 'Unexpected CLI output format'
      } else if (!this.structured) {
        this.appendPlain(rawLine)
      }
      return
    }
    if (!e || typeof e !== 'object') return

    if (this.provider === 'antigravity') {
      this.structured = true
      this.handleAntigravity(e)
      return
    }
    if (this.provider === 'opencode') {
      this.structured = true
      this.handleOpenCode(e)
      return
    }
    if (this.provider === 'codex') {
      if (typeof e.type === 'string' && CODEX_EVENTS.has(e.type)) {
        this.structured = true
        this.handleCodex(e)
      } else if (!this.structured) {
        this.appendPlain(rawLine)
      }
      return
    }
    if (this.provider === 'claude') {
      if (typeof e.type === 'string' && CLAUDE_EVENTS.has(e.type)) {
        this.structured = true
        this.handleClaude(e)
      } else if (!this.structured) {
        this.appendPlain(rawLine)
      }
      return
    }
    this.appendPlain(rawLine)
  }

  private handleAntigravity(e: Record<string, any>): void {
    if (e.event === 'error' || e.event === 'result' || (!e.event && (e.error || /^(failure|failed|error)$/i.test(e.status)))) {
      if (e.result?.status !== 'SUCCESS') {
        const detail = summarizeOutput(e.result?.error || e.error || e.result?.message || e.message || e.result?.response)
        this.failure = detail || this.failure || 'Antigravity failed'
        this.finishSteps(true)
      } else {
        this.started = true
        if (typeof e.result.response === 'string') this.reply = e.result.response
        this.finishSteps(false)
      }
      return
    }
    const s = e.step_update
    if (!s || typeof s !== 'object') return
    const idx = s.step_index ?? this.steps.length
    const type = String(s.step_type || '').toLowerCase()
    if (type !== 'user_input' && type !== 'checkpoint') this.started = true
    const state = String(s.state || '').toUpperCase()
    const status: ChatStep['status'] = state === 'ERROR' || state === 'FAILED' ? 'error' : state === 'DONE' || state === 'COMPLETED' ? 'done' : 'running'
    const thoughtDelta = s.thought_delta || s.thinking_delta || (typeof s.thought === 'string' ? s.thought : '')

    // Text before a tool or a new answer is progress. Keep deltas belonging
    // to the same response together, separate from private thought updates.
    const responseId = 'agy-note-' + (s.step_index ?? 'current')
    if (this.agyResponse && (type === 'tool' || s.tool_name || s.tool_info ||
        (type === 'agent_response' && s.text_delta && responseId !== this.agyResponse))) {
      this.addCommentaryAsThinking(this.reply,this.agyResponse)
      this.reply = ''
      this.agyResponse = undefined
    }
    if (type === 'agent_response') {
      if (thoughtDelta) this.upsert('agy-think-' + idx, 'thinking', '', { detail: thoughtDelta, status }, true)
      if (typeof s.text_delta === 'string' && s.text_delta) {
        this.agyResponse = responseId
        this.reply += s.text_delta
      }
      if (status === 'done' && this.byId.has('agy-think-' + idx)) this.byId.get('agy-think-' + idx)!.status = 'done'
      return
    }
    if (/think|thought|reason|plan/.test(type)) {
      const delta = s.text_delta || thoughtDelta || (typeof s.text === 'string' ? s.text : '')
      this.upsert('agy-think-' + idx, 'thinking', '', { detail: delta, status }, Boolean(s.text_delta || s.thought_delta || s.thinking_delta))
      return
    }
    if (type === 'tool' || s.tool_name || s.tool_info) {
      const info = (s.tool_info && typeof s.tool_info === 'object' ? s.tool_info : {}) as Record<string, any>
      const id = String(info.call_id || info.id || ('agy-tool-' + idx))
      const name = friendlyToolName(String(s.tool_name || info.tool_name || info.name || 'Tool'))
      const detail = summarizeInput(info.summary || info.command || info.path || info.file_path || info.query || info.args || info.arguments || info.input || s.text_delta)
      const errText = info.error ? summarizeOutput(info.error) : ''
      const outText = errText || summarizeOutput(info.output ?? info.result)
      this.upsert(id, 'tool', name, {
        ...(detail ? { detail } : {}),
        ...(outText ? { output: outText } : {}),
        status: errText ? 'error' : status
      })
      return
    }
    if (type === 'subagent' || s.subagent_info) {
      const info = (s.subagent_info && typeof s.subagent_info === 'object' ? s.subagent_info : {}) as Record<string, any>
      const id = String(info.conversation_id || info.id || ('agy-sub-' + idx))
      const name = String(info.role || info.name || 'Subagent').slice(0, 48)
      const detail = summarizeInput(info.task || info.prompt || info.summary || s.text_delta)
      this.upsert(id, 'tool', name, { ...(detail ? { detail } : {}), status })
      return
    }
    if (type && type !== 'user_input' && type !== 'checkpoint') {
      const delta = s.text_delta || thoughtDelta || (typeof s.text === 'string' ? s.text : '')
      if (delta) this.upsert('agy-step-' + idx, 'status', type.replace(/_/g, ' '), { detail: delta, status }, Boolean(s.text_delta))
    }
  }

  private handleCodex(e: Record<string, any>): void {
    if (e.type === 'turn.failed' || e.type === 'error') {
      if (this.codexFailed) return
      this.codexFailed = e.type === 'turn.failed'
      this.failure = summarizeOutput(e.error?.message || e.message || e.error) || 'Codex failed'
      if (this.codexFailed) this.finishSteps(true)
      return
    }
    if (e.type === 'turn.completed') {
      // The CLI can emit a transient connection error and recover on its own.
      if (!this.codexFailed) this.failure = ''
      this.finishSteps(false)
      return
    }
    if (!['item.started', 'item.updated', 'item.completed'].includes(e.type)) return
    const item = e.item
    if (!item || typeof item !== 'object') return
    const id = String(item.id || ('codex-' + this.steps.length))
    const done = e.type === 'item.completed' || item.status === 'completed'
    const failed = item.status === 'failed' || (typeof item.exit_code === 'number' && item.exit_code !== 0)
    const status: ChatStep['status'] = failed ? 'error' : done ? 'done' : 'running'

    if (item.type === 'reasoning') {
      const detail = textValue(item.text || item.summary || item.content)
      this.upsert(id, 'thinking', '', { detail, status })
      return
    }
    if (item.type === 'command_execution') {
      this.upsert(id, 'tool', 'Shell', {
        detail: typeof item.command === 'string' ? item.command : summarizeInput(item.command),
        output: summarizeOutput(item.aggregated_output ?? item.output),
        status
      })
      return
    }
    if (item.type === 'file_change') {
      const paths = Array.isArray(item.changes)
        ? item.changes.map((c: any) => (c?.kind ? c.kind + ' ' : '') + (c?.path || '')).filter(Boolean).join(', ')
        : String(item.path || '')
      this.upsert(id, 'tool', 'Edit', { detail: paths, status })
      return
    }
    if (item.type === 'mcp_tool_call') {
      const title = friendlyToolName(String(item.tool || item.server || 'MCP'))
      const errText = item.error ? summarizeOutput(item.error) : ''
      this.upsert(id, 'tool', title, {
        detail: summarizeInput(item.arguments),
        output: errText || summarizeOutput(item.result),
        status: errText ? 'error' : status
      })
      return
    }
    if (item.type === 'web_search') {
      this.upsert(id, 'tool', 'Web', { detail: String(item.query || ''), status })
      return
    }
    if (item.type === 'todo_list') {
      const detail = Array.isArray(item.items)
        ? item.items.map((x: any) => (x?.completed ? '✓ ' : '○ ') + String(x?.text || '')).join('\n')
        : ''
      this.upsert(id, 'status', 'Plan', { detail, status })
      return
    }
    if (item.type === 'agent_message') {
      const text = textValue(item.text ?? item.content)
      const commentary = item.phase === 'commentary'
      if (commentary) {
        this.upsert(id, 'thinking', '', { detail: text, status }).commentary = true
      } else if (text) {
        // If an earlier non-commentary message existed before tools ran, archive it into thinking.
        for (const [prevId, prev] of this.codexMessages) {
          if (prevId !== id && !prev.commentary && prev.text) {
            this.addCommentaryAsThinking(prev.text, 'codex-note-' + prevId)
            prev.commentary = true
          }
        }
        this.codexMessages.set(id, { text, commentary: false })
        this.reply = text
      }
    }
  }

  private handleClaude(e: Record<string, any>): void {
    const event = e.type === 'stream_event' ? e.event : e
    if (event?.type === 'error') {
      this.failure = summarizeOutput(event.error || event.message) || 'Claude failed'
      this.finishSteps(true)
      return
    }
    if (e.type === 'result') {
      if (e.is_error || (typeof e.subtype === 'string' && /^error(?:_|$)/.test(e.subtype))) {
        const error = Array.isArray(e.errors) ? e.errors[0] : e.errors
        this.failure = summarizeOutput(e.result || error || e.error || e.message) || this.failure || 'Claude failed'
        this.finishSteps(true)
      } else {
        if (typeof e.result === 'string' && e.result.trim()) this.reply = e.result
        this.finishSteps(false)
      }
      return
    }
    if (e.type === 'stream_event') {
      const ev = e.event
      if (!ev || typeof ev !== 'object') return
      if (ev.type === 'message_start') {
        this.claudeMsg++
        this.claudeBlocks.clear()
        this.claudeCurrentText = ''
        this.claudeSawDelta = false
        return
      }
      if (ev.type === 'content_block_start') {
        const idx = Number(ev.index ?? 0)
        const cb = ev.content_block || {}
        if (cb.type === 'thinking') {
          const stepId = 'claude-think-' + this.claudeMsg + '-' + idx
          this.claudeBlocks.set(idx, { type: 'thinking', stepId })
          this.upsert(stepId, 'thinking', '', { detail: cb.thinking || '', status: 'running' })
        } else if (cb.type === 'tool_use') {
          if (this.claudeCurrentText.trim()) {
            this.addCommentaryAsThinking(this.claudeCurrentText, 'claude-pre-' + this.claudeMsg)
            this.claudeCurrentText = ''
            this.reply = ''
          }
          const stepId = String(cb.id || ('claude-tool-' + this.claudeMsg + '-' + idx))
          this.claudeBlocks.set(idx, { type: 'tool_use', stepId, json: '' })
          this.upsert(stepId, 'tool', friendlyToolName(String(cb.name || 'Tool')), { detail: summarizeInput(cb.input), status: 'running' })
        } else if (cb.type === 'text') {
          this.claudeBlocks.set(idx, { type: 'text' })
        }
        return
      }
      if (ev.type === 'content_block_delta') {
        const idx = Number(ev.index ?? 0)
        const block = this.claudeBlocks.get(idx)
        const d = ev.delta || {}
        if (d.type === 'thinking_delta' && block?.stepId && typeof d.thinking === 'string') {
          this.upsert(block.stepId, 'thinking', '', { detail: d.thinking, status: 'running' }, true)
        } else if (d.type === 'input_json_delta' && block?.stepId && typeof d.partial_json === 'string') {
          block.json = (block.json || '') + d.partial_json
          try {
            const parsed = JSON.parse(block.json)
            const detail = summarizeInput(parsed)
            if (detail) this.upsert(block.stepId, 'tool', '', { detail })
          } catch { /* Incomplete JSON while streaming args. */ }
        } else if (d.type === 'text_delta' && typeof d.text === 'string') {
          this.claudeSawDelta = true
          this.claudeCurrentText += d.text
          this.reply = this.claudeCurrentText
        }
        return
      }
      if (ev.type === 'content_block_stop') {
        const idx = Number(ev.index ?? 0)
        const block = this.claudeBlocks.get(idx)
        if (block?.type === 'thinking' && block.stepId) {
          this.upsert(block.stepId, 'thinking', '', { status: 'done' })
        } else if (block?.type === 'tool_use' && block.stepId && block.json) {
          try {
            const detail = summarizeInput(JSON.parse(block.json))
            if (detail) this.upsert(block.stepId, 'tool', '', { detail })
          } catch { /* Ignore partial JSON. */ }
        }
      }
      return
    }
    if (e.type === 'assistant') {
      const parts = Array.isArray(e.message?.content) ? e.message.content : []
      const hasTool = parts.some((p: any) => p?.type === 'tool_use')
      let text = ''
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i]
        if (!p || typeof p !== 'object') continue
        if (p.type === 'thinking' && typeof p.thinking === 'string') {
          const id = 'claude-think-' + this.claudeMsg + '-' + i
          this.upsert(id, 'thinking', '', { detail: p.thinking, status: 'done' })
        } else if (p.type === 'tool_use') {
          const id = String(p.id || ('claude-tool-' + this.claudeMsg + '-' + i))
          this.upsert(id, 'tool', friendlyToolName(String(p.name || 'Tool')), { detail: summarizeInput(p.input), status: 'running' })
        } else if (p.type === 'text' && typeof p.text === 'string') {
          text += (text ? '\n' : '') + p.text
        }
      }
      if (hasTool && text.trim()) {
        this.addCommentaryAsThinking(text, 'claude-pre-' + this.claudeMsg)
        if (!this.claudeSawDelta || this.reply === text) this.reply = ''
      } else if (text && !this.claudeSawDelta) {
        this.reply = text
      }
      return
    }
    if (e.type === 'user') {
      const parts = Array.isArray(e.message?.content) ? e.message.content : []
      for (const p of parts) {
        if (p?.type !== 'tool_result' || !p.tool_use_id) continue
        const step = this.byId.get(String(p.tool_use_id))
        if (!step) continue
        step.status = p.is_error ? 'error' : 'done'
        const out = summarizeOutput(p.content)
        if (out) step.output = out
      }
    }
  }

  private handleOpenCode(e: Record<string, any>): void {
    if (e.type === 'error') {
      this.failure = summarizeOutput(e.error?.data?.message || e.error?.message || e.message || e.error) || 'OpenCode failed'
      this.finishSteps(true)
      return
    }
    if (e.type === 'text' && typeof e.part?.text === 'string') {
      this.reply += (this.reply ? '\n\n' : '') + e.part.text
      return
    }
    if (e.type === 'reasoning') {
      const text = textValue(e.part?.text ?? e.text)
      if (text) this.upsert(String(e.part?.id || ('oc-think-' + this.steps.length)), 'thinking', '', { detail: text, status: 'done' })
      return
    }
    if (e.type === 'tool_use' && e.part) {
      const id = String(e.part.callID || e.part.id || ('oc-tool-' + this.steps.length))
      const state = e.part.state || {}
      const detail = summarizeInput(state.title || state.input)
      const output = summarizeOutput(state.error || state.output)
      const status: ChatStep['status'] = state.status === 'error' ? 'error' : state.status === 'running' || state.status === 'pending' ? 'running' : 'done'
      this.upsert(id, 'tool', friendlyToolName(String(e.part.tool || 'Tool')), { detail, output, status })
    }
  }
}
