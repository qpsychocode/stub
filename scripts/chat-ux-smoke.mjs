// Run with node --experimental-vm-modules. Verifies streaming agent steps, AI titles, and editable dictation.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import vm from 'node:vm'
import * as shared from '../src/shared/chat.ts'
import { ChatStreamParser } from '../src/main/chat-stream.ts'

// 1. Antigravity stream-json parsing (thinking + tool + response + result)
{
  const p = new ChatStreamParser('antigravity')
  p.feedLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'thinking', state: 'ACTIVE', text_delta: 'Inspecting files' } }))
  p.feedLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'thinking', state: 'DONE', text_delta: ' now.' } }))
  p.feedLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 2, step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command', tool_info: { call_id: 'c1', command: 'npm test' } } }))
  p.feedLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 2, step_type: 'tool', state: 'DONE', tool_name: 'run_command', tool_info: { call_id: 'c1', output: 'All tests passed' } } }))
  p.feedLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 3, step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Done!' } }))
  p.feedLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Done!' } }))
  const snap = p.snapshot()
  assert.equal(snap.reply, 'Done!')
  assert.equal(snap.steps.length, 2)
  assert.equal(snap.steps[0].kind, 'thinking')
  assert.equal(snap.steps[0].detail, 'Inspecting files now.')
  assert.equal(snap.steps[0].status, 'done')
  assert.equal(snap.steps[1].kind, 'tool')
  assert.equal(snap.steps[1].title, 'Shell')
  assert.equal(snap.steps[1].detail, 'npm test')
  assert.equal(snap.steps[1].output, 'All tests passed')
  assert.equal(snap.steps[1].status, 'done')
}

// 2. Codex --json parsing + plain fallback
{
  const p = new ChatStreamParser('codex')
  p.feedLine(JSON.stringify({ type: 'thread.started', thread_id: 't1' }))
  p.feedLine(JSON.stringify({ type: 'item.completed', item: { id: 'r1', type: 'reasoning', text: 'Checking config' } }))
  p.feedLine(JSON.stringify({ type: 'item.started', item: { id: 'cmd1', type: 'command_execution', command: 'git status', status: 'in_progress' } }))
  p.feedLine(JSON.stringify({ type: 'item.completed', item: { id: 'cmd1', type: 'command_execution', command: 'git status', exit_code: 0, aggregated_output: 'clean', status: 'completed' } }))
  p.feedLine(JSON.stringify({ type: 'item.completed', item: { id: 'f1', type: 'file_change', changes: [{ kind: 'update', path: 'src/app.ts' }], status: 'completed' } }))
  p.feedLine(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Updated.' } }))
  const snap = p.snapshot()
  assert.equal(snap.reply, 'Updated.')
  assert.equal(snap.steps.length, 3)
  assert.equal(snap.steps[0].kind, 'thinking')
  assert.equal(snap.steps[1].title, 'Shell')
  assert.equal(snap.steps[1].output, 'clean')
  assert.equal(snap.steps[2].title, 'Edit')
  assert(snap.steps[2].detail.includes('src/app.ts'))

  // Fallback for non-JSONL fixture output
  const plain = new ChatStreamParser('codex')
  plain.feedLine(JSON.stringify({ name: 'test', args: ['--json'] }))
  assert.equal(JSON.parse(plain.snapshot().reply).name, 'test')
}

// 3. Claude stream-json parsing (thinking + tool_use + commentary archiving + tool_result + result)
{
  const p = new ChatStreamParser('claude')
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'message_start' } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me check' } } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Reading the file now.' } } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu1', name: 'Read', input: {} } } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"file_path":"README.md"}' } } }))
  p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_stop', index: 2 } }))
  p.feedLine(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'STUB docs', is_error: false }] } }))
  p.feedLine(JSON.stringify({ type: 'result', is_error: false, result: 'All set.' }))
  const snap = p.snapshot()
  assert.equal(snap.reply, 'All set.')
  assert(snap.steps.some(s => s.kind === 'thinking' && s.detail === 'Let me check'))
  assert(snap.steps.some(s => s.kind === 'thinking' && s.detail === 'Reading the file now.'))
  const tool = snap.steps.find(s => s.id === 'tu1')
  assert.equal(tool?.title, 'Read')
  assert.equal(tool?.detail, 'README.md')
  assert.equal(tool?.output, 'STUB docs')
  assert.equal(tool?.status, 'done')
}

// 4. Title helpers + ChatService AI title via STUB_TITLE and background fallback
{
  const context = vm.createContext({ Buffer, process, console, setTimeout, clearTimeout, queueMicrotask, AbortController, AbortSignal, Error, Date, JSON, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp, Promise })
  const cache = new Map()
  async function loadTs(fileUrl, overrides = {}) {
    if (cache.has(fileUrl)) return cache.get(fileUrl)
    const source = stripTypeScriptTypes(await readFile(new URL(fileUrl), 'utf8'), { mode: 'transform' })
    const mod = new vm.SourceTextModule(source, { context, identifier: fileUrl })
    await mod.link(async spec => {
      if (overrides[spec]) {
        const exp = overrides[spec]
        return new vm.SyntheticModule(Object.keys(exp), function () { for (const [k, v] of Object.entries(exp)) this.setExport(k, v) }, { context })
      }
      if (spec.startsWith('node:')) {
        const exp = await import(spec)
        return new vm.SyntheticModule(Object.keys(exp), function () { for (const [k, v] of Object.entries(exp)) this.setExport(k, v) }, { context })
      }
      const resolved = new URL(spec.endsWith('.ts') ? spec : spec + '.ts', fileUrl).href
      return loadTs(resolved, overrides)
    })
    await mod.evaluate()
    cache.set(fileUrl, mod)
    return mod
  }
  const chatServiceMod = await loadTs(new URL('../src/main/chat-service.ts', import.meta.url).href, {
    './chat-files': { removeChatFile: async () => {} },
    './chat-memory': { contextRejected: () => false, prepareContext: async (_p, _m, _i, _b, render) => render('', [], ''), tokens: async () => 100 }
  })
  const { ChatService, cleanTitle, fallbackTitle } = chatServiceMod.namespace

  assert.equal(cleanTitle('"Фикс диктовки и чата."\nextra line'), 'Фикс диктовки и чата')
  assert.equal(fallbackTitle('Short'), 'Short')
  assert(fallbackTitle('A '.repeat(40)).length <= 49)

  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT, position INTEGER); CREATE TABLE tickets(id TEXT PRIMARY KEY, data TEXT, deleted_at INTEGER)')
  db.prepare('INSERT INTO projects VALUES (?,?,?)').run('p1', 'Proj', 0)
  let threadRefresh = 0
  let mode = 'inline-title'
  const turns = []
  const service = new ChatService(
    db,
    () => ({ text: '', folder: process.cwd() }),
    async (_acc, _model, ctx, prompt, _sig, update) => {
      if (ctx.summarize) {
        update('Фоновый заголовок')
        return
      }
      const payload = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1))
      const token = payload.host.title?.token
      update('Working', [{ id: 's1', kind: 'thinking', title: '', detail: 'Checking', status: 'done' }])
      if (mode === 'inline-title') {
        update('Готово.\nSTUB_TITLE ' + JSON.stringify({ token, title: 'Исправление диктовки' }), [{ id: 's1', kind: 'thinking', title: '', detail: 'Checking', status: 'done' }])
      } else {
        update('Готово без тега.', [{ id: 's1', kind: 'thinking', title: '', detail: 'Checking', status: 'done' }])
      }
    },
    t => turns.push({ ...t }),
    async () => [],
    () => {},
    async () => undefined,
    async () => '',
    () => { threadRefresh++ }
  )
  const codexAccount = service.accounts().find(a => a.provider === 'codex')
  const t1 = service.createThread('p1')
  service.start({ id: 'turn-1', threadId: t1.id, ticketId: '', accountId: codexAccount.id, model: '', message: 'Очень длинное голосовое сообщение с кучей слов про диктовку и ошибки в интерфейсе STUB' })
  await new Promise(r => setTimeout(r, 40))
  assert.equal(service.thread(t1.id).title, 'Исправление диктовки')
  const saved1 = service.history(t1.id)[0]
  assert.equal(saved1.reply, 'Готово.')
  assert.equal(saved1.steps?.length, 1)

  mode = 'bg-title'
  const t2 = service.createThread('p1')
  service.start({ id: 'turn-2', threadId: t2.id, ticketId: '', accountId: codexAccount.id, model: '', message: 'Ещё один длинный вопрос пользователя без встроенного тега названия в ответе' })
  await new Promise(r => setTimeout(r, 60))
  assert.equal(service.thread(t2.id).title, 'Фоновый заголовок')
  assert(threadRefresh >= 2)
  service.close()
}

// 6. Editable chat dictation preserves existing text and mid-recording user edits
{
  const window = Object.assign(new EventTarget(), { setTimeout, clearTimeout })
  const storage = new Map([['stub-chat-asr', 'profile:voice-profile']])
  const localStorage = {
    get length() { return storage.size },
    key: i => [...storage.keys()][i],
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key)
  }
  const context = vm.createContext({ window, localStorage, CustomEvent, Float32Array, Error, Buffer, process, setTimeout, clearTimeout })
  async function load(path, imports = {}) {
    const file = new URL('../src/' + path + '.ts', import.meta.url)
    const source = stripTypeScriptTypes(await readFile(file, 'utf8'), { mode: 'transform' })
    const module = new vm.SourceTextModule(source, { context, identifier: file.href })
    await module.link(async name => {
      const exports = imports[name] ?? await import(name)
      return new vm.SyntheticModule(Object.keys(exports), function () {
        for (const [key, value] of Object.entries(exports)) this.setExport(key, value)
      }, { context })
    })
    await module.evaluate()
    return module.namespace
  }
  const account = { ...shared.defaultAccounts()[0], id: 'voice-profile' }
  const api = {
    chat: {
      accounts: async () => [account],
      transcribe: async () => 'вторая фраза'
    },
    asr: { onPartial: () => () => {} }
  }
  const { PhraseTranscription } = await load('renderer/src/audio/phrase-transcription')
  const slots = []
  let index = 0
  const react = {
    useState(initial) {
      const slot = index++
      if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial
      return [slots[slot], value => { slots[slot] = value }]
    },
    useRef(value) { return slots[index++] ??= { current: value } },
    useCallback: fn => fn,
    useEffect(effect) {
      const slot = index++
      if (!(slot in slots)) { slots[slot] = true; effect() }
    }
  }
  const { useDictation } = await load('renderer/src/store/useDictation', {
    react, '../api': { api }, '../audio/phrase-transcription': { PhraseTranscription },
    '../audio/recorder': {
      startRecorder: async ({ onBatch }) => {
        onBatch(Float32Array.of(0.3, 0.5))
        return { stop: async () => {} }
      }
    },
    '../components/ImageStrip': { uploadImages() {} }, '../lib/format': { deriveTitle: text => text },
    '../lib/replacements': { applyReplacements: text => text }, '../lib/layers': { useEscLayer() {} },
    '../lib/i18n': { tr: text => text }
  })
  const opts = { settings: { taskProcessor: 'off' }, asr: { state: 'no-model' }, toast: () => {} }
  const tick = () => new Promise(resolve => setImmediate(resolve))
  const render = () => { index = 0; return useDictation(opts) }
  render()
  await tick()
  let finalDraft = ''
  await render().startChat(async text => { finalDraft = text }, 'Начало')
  assert.equal(render().transcript, 'Начало')
  render().editTranscript('Исправленное начало')
  assert.equal(render().transcript, 'Исправленное начало')
  await render().stop()
  assert.equal(finalDraft, 'Исправленное начало вторая фраза')
}

console.log('PASS chat-ux-smoke: stream steps, AI titles, and editable dictation')
