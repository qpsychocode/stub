import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppSettings, AsrStatus, TicketImage, TicketStatus } from '@shared/contract'
import type { ChatAccount } from '@shared/chat'
import { api } from '../api'
import { startRecorder, type Recorder } from '../audio/recorder'
import { PhraseTranscription } from '../audio/phrase-transcription'
import { uploadImages } from '../components/ImageStrip'
import { deriveTitle } from '../lib/format'
import { applyReplacements } from '../lib/replacements'
import { useEscLayer } from '../lib/layers'
import type { ToastInput } from '../components/Toasts'

import { tr } from '../lib/i18n'

export type Phase = 'idle' | 'starting' | 'recording' | 'finishing' | 'review' | 'processing' | 'command' | 'recovery'

export interface Draft {
  title: string
  body: string
  status: Extract<TicketStatus, 'todo' | 'doing'>
  source: 'voice' | 'manual'
  images: TicketImage[]
}

type Provider = Exclude<AppSettings['taskProcessor'], 'off'>
interface Options {
  projectId: string
  onCommand: (project: string, provider: Provider, draft: Draft, previous: string) => Promise<{ question?: string; result?: string }>
  settings: AppSettings
  asr: AsrStatus
  onCreate: (d: Draft) => void
  toast: (t: ToastInput) => void
}

export interface Dictation {
  chatVoice: boolean
  voiceThread: string
  engineLabel: string
  retryWith: (target:string) => void
  keepTranscript: () => void
  modelName: string
  engine: string
  setEngine: (engine: string) => void
  voiceProfiles: ChatAccount[]
  engineHint?: string
  startChat: (finish: (text: string) => Promise<void>, initialText?: string, threadId?: string) => Promise<void>
  registerChatShortcut: (run: () => void) => () => void
  beta: boolean
  cloud: boolean
  remote: boolean
  message: string
  canReply: boolean
  openCommand: () => void
  submitCommand: () => void
  continueVoice: () => void
  phase: Phase
  transcript: string
  /** The user changed the text while recording; further speech is appended after it. */
  editTranscript: (text: string) => void
  startedAt: number
  levelRef: React.MutableRefObject<number>
  draft: Draft
  setDraft: (d: Draft) => void
  addImages: (files: File[]) => void
  removeImage: (id: string) => void
  start: () => Promise<void>
  stop: () => Promise<string | undefined>
  cancel: () => void
  toggle: () => void
  openManual: () => void
  create: () => void
}

const EMPTY: Draft = { title: '', body: '', status: 'todo', source: 'manual', images: [] }

const TYPING_PAUSE_MS = 1200
const ENGINE_KEY = 'stub-chat-asr'

/** The user's text, plus whatever the recognizer has produced since their last edit. */
function mergeSpeech(edited: string | null, absorbed: number, raw: string): string {
  if (edited === null) return raw
  const tail = raw.slice(absorbed)
  if (!tail.trim()) return edited
  if (!edited) return tail.trimStart()
  // No space at the seam means the recognizer is still finishing the word it was on, so it joins up.
  if (/\s$/.test(edited)) return edited + tail.trimStart()
  if (absorbed === 0 && !/^\s/.test(tail)) return edited + ' ' + tail
  return edited + tail
}

function describe(e: unknown): string {
  const name = (e as { name?: string } | null)?.name
  if (name === 'NotAllowedError') return tr('Нет доступа к микрофону')
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return tr('Микрофон не найден — проверь выбор в настройках')
  const m = (e as { message?: string } | null)?.message
  const detail = m?.replace(/^Error invoking remote method '[^']+': /, '').replace(/^(?:Type)?Error: /, '')
  if (/fetch failed|ECONNRESET|ETIMEDOUT|terminated|timeout|timed out|HTTP (408|50\d)/i.test(detail || '')) return tr('Нет связи с сервисом распознавания.')
  if (/HTTP (401|403)/.test(detail || '')) return tr('Проверь вход в профиль диктовки.')
  if (/HTTP 429/.test(detail || '')) return tr('Достигнут лимит распознавания. Попробуй позже.')
  return detail ? tr(detail) : tr('Не удалось начать запись')
}

export function useDictation(opts: Options): Dictation {
  const [storedEngine, saveEngine] = useState(() => localStorage.getItem(ENGINE_KEY))
  const [voiceProfiles, setVoiceProfiles] = useState<ChatAccount[]>()
  const engine = storedEngine ?? (opts.settings.taskProcessor !== 'off' && opts.settings.taskVoice === 'openai' ? 'openai' : 'local')
  const selected = voiceProfiles?.find(a => 'profile:' + a.id === engine)
  const engineHint = engine !== 'local' && engine !== 'openai' && !selected
    ? tr(voiceProfiles ? 'Выбранный профиль диктовки недоступен. Выбери профиль в настройках голоса.' : 'Загружаем профили диктовки…')
    : undefined
  useEffect(() => {
    let revision = 0
    const load = () => {
      const current = ++revision
      void api.chat.accounts().then(rows => {
        if (current === revision) setVoiceProfiles(rows.filter(a => !a.host && !a.container && ['codex', 'claude', 'antigravity'].includes(a.provider)))
      }, () => { if (current === revision) setVoiceProfiles([]) })
    }
    load()
    window.addEventListener('stub-connections', load)
    window.addEventListener('focus', load)
    return () => { revision++; window.removeEventListener('stub-connections', load); window.removeEventListener('focus', load) }
  }, [])
  const setEngine = (value: string): void => {
    saveEngine(value)
    localStorage.setItem(ENGINE_KEY, value)
  }
  const [phase, setPhaseState] = useState<Phase>('idle')
  const phaseRef = useRef<Phase>('idle')
  const [transcript, setTranscript] = useState('')
  const transcriptRef = useRef('')
  const rawRef = useRef('') // recognizer's own text; it resends all of it with every update
  const editedRef = useRef<string | null>(null) // text as of the user's last edit
  const absorbedRef = useRef(0) // how much of rawRef that edit already covers
  const shownRef = useRef(0) // how much of rawRef is on screen
  const lastEditRef = useRef(0)
  const speechTimer = useRef<number | undefined>(undefined)
  const [startedAt, setStartedAt] = useState(0)
  const [draft, setDraftState] = useState<Draft>(EMPTY)
  const draftRef = useRef<Draft>(EMPTY)
  const setDraft = useCallback((d: Draft) => {
    draftRef.current = d
    setDraftState(d)
  }, [])
  const addImages = useCallback((files: File[]) => {
    uploadImages(files)
      .then((added) => setDraft({ ...draftRef.current, images: [...draftRef.current.images, ...added] }))
      .catch((e: Error) => optsRef.current.toast({ kind: 'err', label: tr('КАРТИНКА'), text: e.message }))
  }, [])
  const removeImage = useCallback((id: string) => {
    setDraft({ ...draftRef.current, images: draftRef.current.images.filter((i) => i.id !== id) })
  }, [])
  const levelRef = useRef(0)
  const recRef = useRef<Recorder | null>(null)
  const localReady = useRef<Promise<void> | null>(null)
  const abortStart = useRef<(() => void) | null>(null)
  const command = useRef<{ project: string; provider: Provider; previous: string } | null>(null)
  const voiceThread = useRef('')
  const activeLabel = useRef('')
  const chatCapture = useRef<((text: string) => Promise<void>) | null>(null)
  const chatShortcut = useRef<(() => void) | null>(null)
  const registerChatShortcut = useCallback((run: () => void) => {
    chatShortcut.current = run
    return () => { if (chatShortcut.current === run) chatShortcut.current = null }
  }, [])
  const native = useRef<{id:string; timer?:number} | null>(null)
  const phrases = useRef<PhraseTranscription | null>(null)
  const cloudAudio = useRef<Float32Array[] | null>(null)
  const [message, setMessage] = useState('')
  const engineLabel = engine === 'openai' ? 'OpenAI API' : selected?.provider === 'codex' ? selected.name+' · ChatGPT Dictation'
    : selected?.provider === 'claude' ? 'Claude Code' : selected?.provider === 'antigravity' ? 'Antigravity'
    : engine === 'local' ? '' : tr('Голосовой ввод')
  const optsRef = useRef({ ...opts, engine, selected, engineHint, engineLabel })
  optsRef.current = { ...opts, engine, selected, engineHint, engineLabel }

  const setPhase = useCallback((p: Phase) => {
    phaseRef.current = p
    setPhaseState(p)
  }, [])

  const showSpeech = useCallback((): void => {
    shownRef.current = rawRef.current.length
    const merged = mergeSpeech(editedRef.current, absorbedRef.current, rawRef.current)
    transcriptRef.current = merged
    setTranscript(merged)
  }, [])

  const scheduleSpeech = useCallback((text: string): void => {
    rawRef.current = text.trimStart()
    // Speech landing between keystrokes would splice into the word being typed: hold it until the typing pauses.
    const typing = Date.now() - lastEditRef.current
    window.clearTimeout(speechTimer.current)
    if (typing < TYPING_PAUSE_MS) speechTimer.current = window.setTimeout(showSpeech, TYPING_PAUSE_MS - typing)
    else showSpeech()
  }, [showSpeech])

  useEffect(
    () =>
      api.asr.onPartial((text) => {
        if (localReady.current && (phaseRef.current === 'recording' || phaseRef.current === 'finishing')) {
          scheduleSpeech(text)
        }
      }),
    [scheduleSpeech]
  )

  const editTranscript = useCallback((text: string) => {
    editedRef.current = text
    absorbedRef.current = shownRef.current // speech held back while typing is not part of this edit
    lastEditRef.current = Date.now()
    transcriptRef.current = text
    setTranscript(text)
  }, [])

  const processCommand = useCallback(async (draft: Draft) => {
    const session = command.current
    if (!session || !draft.body.trim() || phaseRef.current === 'processing') return
    setDraft(draft)
    setPhase('processing')
    try {
      const reply = await optsRef.current.onCommand(session.project, session.provider, draft, session.previous)
      if (reply.question) {
        session.previous = (session.previous + '\n' + draft.body + '\n' + reply.question).slice(-8000)
        setMessage(reply.question)
        setDraft({ ...draft, body: '' })
        setPhase('command')
      } else if (reply.result) {
        command.current = null
        setMessage(reply.result)
        setPhase('command')
      } else {
        command.current = null
        setPhase('idle')
      }
    } catch (error) {
      setMessage(describe(error))
      setPhase('command')
    }
  }, [setDraft, setPhase])

  const complete = useCallback(async (final: string, refined = '', recognitionFailed = false) => {
    // Text the user fixed while speaking stays theirs: the second pass cannot know what they changed.
    const heard = editedRef.current === null && refined ? refined : final ? mergeSpeech(editedRef.current, absorbedRef.current, final) : transcriptRef.current
    const text = applyReplacements(heard, optsRef.current.settings.replacements).trim()
    const images = draftRef.current.images
    if (!text && images.length === 0) {
      if (chatCapture.current && editedRef.current !== null) {
        const capture = chatCapture.current
        setPhase('processing')
        try { await capture('') }
        catch (e) { optsRef.current.toast({kind:'err',label:tr('РАСПОЗНАВАНИЕ'),text:describe(e)}) }
        finally { chatCapture.current = null; setPhase('idle') }
        return
      }
      if (!recognitionFailed) optsRef.current.toast({ kind: 'warn', label: tr('ТИШИНА'), text: tr('Ничего не расслышал — попробуй ещё раз') })
      chatCapture.current = null
      setPhase(command.current?.previous ? 'command' : 'idle')
      return
    }
    const next: Draft = { title: deriveTitle(text), body: text, status: 'todo', source: 'voice', images }
    if (chatCapture.current) {
      const capture = chatCapture.current
      setPhase('processing')
      try {
        if (text) await capture(text)
        if (!recognitionFailed && (final || refined) && text) return text
      }
      catch (e) { optsRef.current.toast({kind:'err',label:tr('РАСПОЗНАВАНИЕ'),text:describe(e)}) }
      finally { chatCapture.current = null; setPhase('idle') }
      return
    }
    if (command.current && text) {
      if (recognitionFailed) {
        setDraft(next)
        setMessage(tr('Запись прервалась. Проверь текст команды'))
        setPhase('command')
      } else {
        await processCommand(next)
      }
      return
    }
    setDraft(next)
    setPhase('review')
  }, [setPhase, processCommand, setDraft])

  const stop = useCallback(async () => {
    const retry = phaseRef.current === 'recovery'
    if (!retry && phaseRef.current !== 'recording') return
    setPhase('finishing')
    window.clearTimeout(speechTimer.current)
    let final = ''
    let refined = ''
    let recognitionFailed = false
    const session = native.current
    try {
      if (session) {
        window.clearTimeout(session.timer)
        final = await api.chat.nativeDraft(session.id)
      } else {
        // A microphone teardown error should not discard audio already sent to the recognizer.
        await recRef.current?.stop().catch(() => undefined)
        if (phrases.current) {
          final = await phrases.current.finish(retry)
        } else if (cloudAudio.current) {
          const chunks = cloudAudio.current
          const samples = new Float32Array(chunks.reduce((total, c) => total + c.length, 0))
          let offset = 0
          for (const c of chunks) { samples.set(c, offset); offset += c.length }
          final = (await api.tasks.transcribe(samples, optsRef.current.settings.language)).trim()
        } else if (localReady.current) {
          await localReady.current
          const r = await api.asr.stop()
          final = r.text.trim()
          refined = r.refined.trim()
        }
      }
    } catch (e) {
      recognitionFailed = true
      if (!session || native.current === session) optsRef.current.toast({ kind: 'err', label: tr('РАСПОЗНАВАНИЕ'), text: describe(e) })
    } finally {
      recRef.current = null
      localReady.current = null
      window.clearTimeout(speechTimer.current)
    }
    if (session && native.current !== session) return
    native.current = null
    if (recognitionFailed && (phrases.current || cloudAudio.current)) {
      showSpeech()
      setPhase('recovery')
      return
    }
    phrases.current = null
    cloudAudio.current = null
    return complete(final, refined, recognitionFailed)
  }, [setPhase, complete, showSpeech])

  const retryWith = useCallback((target:string)=>{
    if(phaseRef.current!=='recovery')return
    const {settings,asr}=optsRef.current
    const account=voiceProfiles?.find(a=>a.provider==='codex' && a.id===target)
    if(!account && target!=='openai' && !(target==='local' && asr.state==='ready'))return
    const retry=async(audio:Float32Array)=>{
      if(account)return api.chat.transcribe(account.id,audio)
      if(target==='openai')return api.tasks.transcribe(audio,settings.language)
      await api.asr.start(settings.language)
      try{
        for(let i=0;i<audio.length;i+=16000)api.asr.push(audio.subarray(i,i+16000))
        return (await api.asr.stop()).text
      }catch(e){api.asr.cancel();throw e}
    }
    activeLabel.current=account?.name || (target==='openai'?'OpenAI API':asr.modelName || 'STUB')
    if(phrases.current)phrases.current.retryWith(retry)
    else if(cloudAudio.current){
      const stream=new PhraseTranscription(retry,scheduleSpeech)
      for(const batch of cloudAudio.current)stream.push(batch)
      phrases.current=stream
      cloudAudio.current=null
    }
    void stop()
  },[voiceProfiles,stop,scheduleSpeech])
  const keepTranscript = useCallback(() => {
    if (phaseRef.current !== 'recovery') return
    phrases.current?.cancel()
    phrases.current = null
    cloudAudio.current = null
    void complete('', '', true)
  }, [complete])

  const startNative = useCallback(async (accountId: string) => {
    const session: {id:string; timer?:number} = {id:''}
    native.current = session
    async function fail(e:unknown):Promise<void> {
      if (native.current !== session) return
      native.current = null
      if (session.id) void api.chat.nativeCancel(session.id)
      optsRef.current.toast({kind:'err',label:tr('РАСПОЗНАВАНИЕ'),text:describe(e)})
      await complete('', '', true)
    }
    async function poll():Promise<void> {
      try {
        const status = await api.chat.nativeStatus(session.id)
        if (native.current !== session || phaseRef.current === 'finishing') return
        scheduleSpeech(status.text)
        if ((status.recording || status.ended) && phaseRef.current === 'starting') {
          setStartedAt(Date.now())
          setPhase('recording')
        }
        if (status.ended) { await stop(); return }
        session.timer = window.setTimeout(() => void poll(),100)
      } catch (e) { await fail(e) }
    }
    try {
      session.id = await api.chat.nativeVoice(accountId)
      if (native.current !== session) { await api.chat.nativeCancel(session.id); return }
      await poll()
    } catch (e) { await fail(e) }
  },[complete,setPhase,scheduleSpeech,stop])

  const start = useCallback(async (continuation = false, capture: typeof chatCapture.current = null, initialText = '', threadId = '') => {
    if (phaseRef.current !== 'idle') return
    const { asr, settings, toast, engine, selected, engineHint } = optsRef.current
    if (engineHint) {
      toast({ kind: 'warn', label: tr('МИКРОФОН'), text: engineHint })
      if (continuation) setPhase('command')
      return
    }
    const local = engine === 'local'
    if (local && asr.state !== 'ready') {
      const msg =
        (asr.message && tr(asr.message)) ??
        (asr.state === 'loading' ? tr('Модель ещё загружается…') : asr.state === 'no-model' ? tr('Скачай модель в настройках') : tr('Распознавание сейчас недоступно'))
      toast({ kind: 'warn', label: tr('МИКРОФОН'), text: msg })
      if (continuation) setPhase('command')
      return
    }
    activeLabel.current = optsRef.current.engineLabel
    voiceThread.current = threadId
    chatCapture.current = capture
    const recognize = selected?.provider === 'codex' ? (samples: Float32Array) => api.chat.transcribe(selected.id, samples)
      : capture && engine === 'openai' ? (samples: Float32Array) => api.tasks.transcribe(samples, settings.language) : null
    if (!continuation) command.current = capture || settings.taskProcessor === 'off' ? null : { project: optsRef.current.projectId, provider: settings.taskProcessor, previous: '' }
    phrases.current = recognize ? new PhraseTranscription(recognize, text => scheduleSpeech(text)) : null
    cloudAudio.current = engine === 'openai' && !recognize ? [] : null
    let aborted = false
    const seeded = capture && initialText ? initialText : ''
    transcriptRef.current = seeded
    rawRef.current = ''
    editedRef.current = seeded ? seeded : null
    absorbedRef.current = 0
    shownRef.current = 0
    lastEditRef.current = 0
    window.clearTimeout(speechTimer.current)
    setDraft({ ...EMPTY, images: continuation ? draftRef.current.images : [] })
    setTranscript(seeded)
    levelRef.current = 0
    setPhase('starting')
    if (selected && selected.provider !== 'codex') {
      await startNative(selected.id)
      return
    }
    try {
      // Capture immediately. Audio is queued behind start in the ASR process.
      const warmup = local ? api.asr.start(settings.language) : null
      localReady.current = warmup
      const microphone = startRecorder({
        deviceId: settings.micDeviceId,
        onBatch: (s) => {
          if (aborted) return
          if (recognize) phrases.current?.push(s)
          else if (!local) cloudAudio.current?.push(s)
          else api.asr.push(s)
        },
        onLevel: (v) => { if (!aborted) levelRef.current = v },
        onLimit: () => void stop()
      })
      abortStart.current = () => {
        if (aborted) return
        aborted = true
        // A permission prompt can finish after cancellation or a failed model load.
        void microphone.then(r => r.stop()).catch(() => undefined)
        if (local) api.asr.cancel()
        localReady.current = null
        phrases.current?.cancel()
        phrases.current = null
        cloudAudio.current = null
      }
      // Make Stop available as soon as the microphone is live, even on a cold model.
      // During finishing the stop path observes the same promise and handles errors.
      const abort = abortStart.current
      warmup?.catch(error => {
        if (aborted || localReady.current !== warmup || phaseRef.current === 'finishing') return
        abort()
        recRef.current = null
        toast({ kind: 'err', label: tr('РАСПОЗНАВАНИЕ'), text: describe(error) })
        if (phaseRef.current === 'recording') setPhase(continuation ? 'command' : 'idle')
      })
      const rec = await microphone
      if (aborted) {
        setPhase('idle')
        return
      }
      recRef.current = rec
      setStartedAt(Date.now())
      setPhase('recording')
    } catch (e) {
      if (!aborted) toast({ kind: 'err', label: tr('МИКРОФОН'), text: describe(e) })
      abortStart.current?.()
      setPhase(continuation ? 'command' : 'idle')
    } finally {
      abortStart.current = null
    }
  }, [setPhase, stop, setDraft, startNative, scheduleSpeech])

  const cancel = useCallback(() => {
    window.clearTimeout(speechTimer.current)
    if (native.current) {
      if (phaseRef.current === 'finishing') return
      const session = native.current
      native.current = null
      window.clearTimeout(session.timer)
      if (session.id) void api.chat.nativeCancel(session.id)
      chatCapture.current = null
      setPhase('idle')
      return
    }
    switch (phaseRef.current) {
      case 'starting':
        abortStart.current?.()
        break
      case 'recovery':
      case 'recording':
        if (localReady.current) api.asr.cancel()
        localReady.current = null
        void recRef.current?.stop().catch(() => undefined)
        recRef.current = null
        phrases.current?.cancel()
        phrases.current = null
        cloudAudio.current = null
        chatCapture.current = null
        setPhase('idle')
        break
      case 'command':
      case 'review':
        command.current = null
        setPhase('idle')
        break
      default:
        break
    }
  }, [setPhase])

  const toggle = useCallback(() => {
    if (phaseRef.current === 'idle') {
      if (chatShortcut.current) chatShortcut.current()
      else void start()
    }
    else if (phaseRef.current === 'recording') void stop()
  }, [start, stop])

  const openManual = useCallback(() => {
    if (phaseRef.current !== 'idle') return
    chatCapture.current = null
    setDraft({ ...EMPTY })
    setPhase('review')
  }, [setPhase])

  const create = useCallback(() => {
    if (phaseRef.current !== 'review') return
    const d = draftRef.current
    const title = d.title.trim() || deriveTitle(d.body) || (d.images.length > 0 ? tr('Картинка') : '')
    if (!title) {
      optsRef.current.toast({ kind: 'warn', label: tr('ПУСТО'), text: tr('Нужен хотя бы заголовок') })
      return
    }
    setPhase('idle')
    optsRef.current.onCreate({ ...d, title, body: d.body.trim() })
  }, [setPhase])

  useEscLayer(phase === 'starting' || phase === 'recording' || phase === 'review' || phase === 'command', cancel)
  const continueVoice = (): void => {
    if (phaseRef.current !== 'command' || !command.current) return
    setPhase('idle')
    void start(true)
  }
  const openCommand = (): void => {
    const { settings, projectId } = optsRef.current
    if (phaseRef.current !== 'idle' || settings.taskProcessor === 'off') return
    chatCapture.current = null
    command.current = { project: projectId, provider: settings.taskProcessor, previous: '' }
    setDraft({ ...EMPTY })
    setMessage('')
    setPhase('command')
  }
  const submitCommand = (): void => {
    if (phaseRef.current === 'command') void processCommand(draftRef.current)
  }

  return { phase, retryWith, voiceThread: voiceThread.current, engineLabel: phase === 'idle' ? engineLabel : activeLabel.current, keepTranscript,
    chatVoice: !!chatCapture.current && phase !== 'idle', modelName: opts.asr.modelName,
    engine, setEngine, voiceProfiles: voiceProfiles ?? [], engineHint, startChat: (finish, initialText, threadId) => start(false, finish, initialText, threadId), registerChatShortcut,
    beta: opts.settings.taskProcessor !== 'off', cloud: !!cloudAudio.current, remote: engine !== 'local', message,
    canReply: !!command.current, openCommand, submitCommand, continueVoice, transcript, editTranscript, startedAt,
    levelRef, draft, setDraft, addImages, removeImage, start, stop, cancel, toggle, openManual, create }
}
