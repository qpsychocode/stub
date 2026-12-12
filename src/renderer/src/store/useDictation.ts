import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppSettings, AsrStatus, TicketImage, TicketStatus } from '@shared/contract'
import { api } from '../api'
import { startRecorder, type Recorder } from '../audio/recorder'
import { PhraseTranscription } from '../audio/phrase-transcription'
import { uploadImages } from '../components/ImageStrip'
import { deriveTitle } from '../lib/format'
import { applyReplacements } from '../lib/replacements'
import { useEscLayer } from '../lib/layers'
import type { ToastInput } from '../components/Toasts'

import { tr } from '../lib/i18n'

export type Phase = 'idle' | 'starting' | 'recording' | 'finishing' | 'review' | 'processing' | 'command'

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
  modelName: string
  startNativeChat: (accountId:string, finish:(text:string)=>Promise<void>) => Promise<void>
  startChat: (finish: (text: string) => Promise<void>, recognize?: (samples:Float32Array,language:string) => Promise<string>) => Promise<void>
  beta: boolean
  cloud: boolean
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
  stop: () => Promise<void>
  cancel: () => void
  toggle: () => void
  openManual: () => void
  create: () => void
}

const EMPTY: Draft = { title: '', body: '', status: 'todo', source: 'manual', images: [] }

const TYPING_PAUSE_MS = 1200

/** The user's text, plus whatever the recognizer has produced since their last edit. */
function mergeSpeech(edited: string | null, absorbed: number, raw: string): string {
  if (edited === null) return raw
  const tail = raw.slice(absorbed)
  if (!tail.trim()) return edited
  if (!edited) return tail.trimStart()
  // No space at the seam means the recognizer is still finishing the word it was on, so it joins up.
  return /\s$/.test(edited) ? edited + tail.trimStart() : edited + tail
}

function describe(e: unknown): string {
  const name = (e as { name?: string } | null)?.name
  if (name === 'NotAllowedError') return tr('Нет доступа к микрофону')
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return tr('Микрофон не найден — проверь выбор в настройках')
  const m = (e as { message?: string } | null)?.message
  return m ? m.replace(/^Error invoking remote method '[^']+': Error: /, '') : tr('Не удалось начать запись')
}

export function useDictation(opts: Options): Dictation {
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
  const chatCapture = useRef<{finish:(text:string)=>Promise<void>; recognize?: (samples:Float32Array,language:string)=>Promise<string>} | null>(null)
  const native = useRef<{id:string; timer?:number} | null>(null)
  const phrases = useRef<PhraseTranscription | null>(null)
  const cloudAudio = useRef<Float32Array[] | null>(null)
  const [message, setMessage] = useState('')
  const optsRef = useRef(opts)
  optsRef.current = opts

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

  useEffect(
    () =>
      api.asr.onPartial((text) => {
        if (phaseRef.current === 'recording' || phaseRef.current === 'finishing') {
          rawRef.current = text.trimStart()
          // Speech landing between keystrokes would splice into the word being typed: hold it until the typing pauses.
          const typing = Date.now() - lastEditRef.current
          window.clearTimeout(speechTimer.current)
          if (typing < TYPING_PAUSE_MS) speechTimer.current = window.setTimeout(showSpeech, TYPING_PAUSE_MS - typing)
          else showSpeech()
        }
      }),
    []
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

  const stop = useCallback(async () => {
    if (phaseRef.current !== 'recording') return
    setPhase('finishing')
    const session = native.current
    if (session) {
      window.clearTimeout(session.timer)
      let final = transcriptRef.current
      try { final = await api.chat.nativeDraft(session.id) }
      catch (e) {
        if (native.current === session) optsRef.current.toast({kind:'err',label:tr('РАСПОЗНАВАНИЕ'),text:describe(e)})
      }
      if (native.current !== session) return
      try { await chatCapture.current?.finish(applyReplacements(final,optsRef.current.settings.replacements).trim()) }
      finally { if (native.current === session) { native.current = null; chatCapture.current = null; setPhase('idle') } }
      return
    }
    try {
      await recRef.current?.stop()
    } catch {
      /* ignore */
    }
    recRef.current = null
    window.clearTimeout(speechTimer.current)
    let final = ''
    let refined = ''
    let recognitionFailed = false
    try {
      const chunks = cloudAudio.current
      cloudAudio.current = null
      if (phrases.current) {
        try { final = await phrases.current.finish() }
        finally { phrases.current = null }
      } else if (chunks) {
        const samples = new Float32Array(chunks.reduce((total, c) => total + c.length, 0))
        let offset = 0
        for (const c of chunks) { samples.set(c, offset); offset += c.length }
        final = (await api.tasks.transcribe(samples, optsRef.current.settings.language)).trim()
      } else {
        await localReady.current
        const r = await api.asr.stop()
        final = r.text.trim()
        refined = r.refined.trim()
      }
    } catch (e) {
      recognitionFailed = true
      optsRef.current.toast({ kind: 'err', label: tr('РАСПОЗНАВАНИЕ'), text: describe(e) })
      if (!transcriptRef.current && !draftRef.current.images.length) { setPhase('idle'); return }
    }
    // Text the user fixed while speaking stays theirs: the second pass cannot know what they changed.
    const heard = editedRef.current === null && refined ? refined : final ? mergeSpeech(editedRef.current, absorbedRef.current, final) : transcriptRef.current
    const text = applyReplacements(heard, optsRef.current.settings.replacements).trim()
    const images = draftRef.current.images
    if (!text && images.length === 0) {
      optsRef.current.toast({ kind: 'warn', label: tr('ТИШИНА'), text: tr('Ничего не расслышал — попробуй ещё раз') })
      setPhase('idle')
      return
    }
    const next: Draft = { title: deriveTitle(text), body: text, status: 'todo', source: 'voice', images }
    if (chatCapture.current) {
      const capture = chatCapture.current
      setPhase('processing')
      try { await capture.finish(text) }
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

  const start = useCallback(async (continuation = false, capture: typeof chatCapture.current = null) => {
    if (phaseRef.current !== 'idle') return
    const { asr, settings, toast } = optsRef.current
    chatCapture.current = capture
    const recognize = capture?.recognize
    const cloud = capture ? !!recognize : settings.taskProcessor !== 'off' && settings.taskVoice === 'openai'
    if (!cloud && asr.state !== 'ready') {
      const msg =
        (asr.message && tr(asr.message)) ??
        (asr.state === 'loading' ? tr('Модель ещё загружается…') : asr.state === 'no-model' ? tr('Скачай модель в настройках') : tr('Распознавание сейчас недоступно'))
      toast({ kind: 'warn', label: tr('МИКРОФОН'), text: msg })
      if (continuation) setPhase('command')
      return
    }
    if (!continuation) command.current = capture || settings.taskProcessor === 'off' ? null : { project: optsRef.current.projectId, provider: settings.taskProcessor, previous: '' }
    phrases.current = recognize ? new PhraseTranscription(samples => recognize(samples,settings.language), text => {
      rawRef.current = text
      showSpeech()
    }) : null
    cloudAudio.current = cloud && !recognize ? [] : null
    let aborted = false
    transcriptRef.current = ''
    rawRef.current = ''
    editedRef.current = null
    absorbedRef.current = 0
    shownRef.current = 0
    lastEditRef.current = 0
    window.clearTimeout(speechTimer.current)
    setDraft({ ...EMPTY, images: continuation ? draftRef.current.images : [] })
    setTranscript('')
    levelRef.current = 0
    setPhase('starting')
    try {
      // Capture immediately. Audio is queued behind start in the ASR process.
      const warmup = cloud ? null : api.asr.start(settings.language)
      localReady.current = warmup
      const microphone = startRecorder({
        deviceId: settings.micDeviceId,
        onBatch: (s) => {
          if (aborted) return
          if (recognize) phrases.current?.push(s)
          else if (cloud) cloudAudio.current?.push(s)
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
        if (!cloud) api.asr.cancel()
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
  }, [setPhase, stop, setDraft])

  const startNativeChat = useCallback(async (accountId:string,finish:(text:string)=>Promise<void>) => {
    if (phaseRef.current !== 'idle') return
    const session: {id:string; timer?:number} = {id:''}
    native.current = session
    chatCapture.current = {finish}
    transcriptRef.current = ''
    setTranscript('')
    setPhase('starting')
    async function fail(e:unknown):Promise<void> {
      if (native.current !== session) return
      native.current = null
      chatCapture.current = null
      setPhase('idle')
      if (transcriptRef.current) await finish(transcriptRef.current)
      optsRef.current.toast({kind:'err',label:tr('РАСПОЗНАВАНИЕ'),text:describe(e)})
    }
    async function poll():Promise<void> {
      try {
        const status = await api.chat.nativeStatus(session.id)
        if (native.current !== session || phaseRef.current === 'finishing') return
        transcriptRef.current = status.text
        setTranscript(status.text)
        if (status.recording && phaseRef.current === 'starting') {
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
  },[setPhase,stop])

  const cancel = useCallback(() => {
    if (native.current) {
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
      case 'recording':
        localReady.current = null
        void recRef.current?.stop()
        recRef.current = null
        if (!cloudAudio.current && !phrases.current) api.asr.cancel()
        phrases.current?.cancel()
        phrases.current = null
        cloudAudio.current = null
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
    if (phaseRef.current === 'idle') void start()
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

  return { phase, startNativeChat, chatVoice:!!chatCapture.current && phase !== 'idle', modelName:opts.asr.modelName, startChat:(finish,recognize) => start(false,{finish,recognize}), beta: opts.settings.taskProcessor !== 'off', cloud: opts.settings.taskProcessor !== 'off' && opts.settings.taskVoice === 'openai', message, canReply: !!command.current, openCommand, submitCommand, continueVoice, transcript, editTranscript, startedAt, levelRef, draft, setDraft, addImages, removeImage, start, stop, cancel, toggle, openManual, create }
}
