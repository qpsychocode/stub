import { useEffect, useState } from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { playDoneSound } from '../lib/sound'
import { DEFAULT_SETTINGS, type AppSettings, type AsrStatus, type DeletedTicket, type Ticket, type UpdateState } from '@shared/contract'
import { api } from '../api'
import { acceleratorFromEvent, relTime } from '../lib/format'
import { ModelsPanel } from './ModelsPanel'
import { PhoneControl } from './PhoneControl'
import { AlertSettings } from './AgentCenter'
import { SyncPanel } from './SyncPanel'
import { useToast } from './Toasts'
import { Keycaps, Segmented, Select, Switch } from './ui'
import { tr } from '../lib/i18n'
import { DictationEngine } from './DictationEngine'
import type { Dictation } from '../store/useDictation'

interface Props {
  settings: AppSettings
  asr: AsrStatus
  dict: Dictation
  onChange: (patch: Partial<AppSettings>) => void
  onAsr: (s: AsrStatus) => void
  onRestoreTicket: (ticket: Ticket) => void
  update: UpdateState
}

function matchesCombo(a: string, b: string): boolean {
  const norm = (x: string): string =>
    x
      .split('+')
      .map((p) => (p === 'CommandOrControl' || p === 'CmdOrCtrl' ? 'Control' : p === 'Meta' ? 'Super' : p.length === 1 ? p.toUpperCase() : p))
      .sort()
      .join('+')
  return norm(a) === norm(b)
}

type SettingsTab = 'general' | 'voice' | 'keys' | 'sync' | 'phone' | 'more'
const TAB_KEY = 'stub-settings-tab'
const TABS: SettingsTab[] = ['general', 'voice', 'keys', 'sync', 'phone', 'more']

function savedTab(): SettingsTab {
  try {
    const t = localStorage.getItem(TAB_KEY) as SettingsTab | null
    return t && TABS.includes(t) ? t : 'general'
  } catch {
    return 'general'
  }
}

const LANGS = [
  { value: 'auto', label: 'Авто' },
  { value: 'ru', label: 'Русский' },
  { value: 'en', label: 'English' }
]

export function SettingsPopover({ settings, asr, dict, onChange, onAsr, onRestoreTicket, update }: Props): JSX.Element {
  const version = update.version
  const toast = useToast()
  const [mics, setMics] = useState<{ value: string; label: string }[]>([{ value: '', label: tr('По умолчанию') }])
  const [capturing, setCapturing] = useState(false)
  const [modelDir, setModelDir] = useState(settings.modelDir)
  useEffect(() => setModelDir(settings.modelDir), [settings.modelDir])
  const [reloading, setReloading] = useState(false)
  const [deleted, setDeleted] = useState<DeletedTicket[]>([])
  const [search,find]=useState('')
  const [system,auto]=useState(()=>localStorage.getItem('stub-system-theme')==='1')
  const [density,compact]=useState(()=>localStorage.getItem('stub-density')||'normal')
  const sections:Record<SettingsTab,string[]>={
    general:['Интерфейс','Общие','Уведомления','Тема','Плотность','Язык интерфейса','Обновления','Звук'],
    voice:['Голос','Замены в тексте','Словарь','Микрофон','Распознавание','Локальная модель STUB','Диктовка','Язык распознавания','Команды для доски · бета'],
    keys:['Клавиши','Сочетания клавиш','Горячие клавиши'],
    sync:['Аккаунт','Синхронизация'],
    phone:['Устройства','Телефон','QR','iPhone'],
    more:['Ещё','Корзина','Папка модели вручную','Резервная копия']
  }
  const matches=TABS.filter(t=>sections[t].some(s=>tr(s).toLowerCase().includes(search.trim().toLowerCase())))
  const [tab, setTab] = useState<SettingsTab>(savedTab)
  const pickTab = (t: SettingsTab): void => {
    setTab(t)
    try {
      localStorage.setItem(TAB_KEY, t)
    } catch {
      /* the tab just won't be remembered */
    }
  }

  useEffect(() => {
    let alive = true
    api.store
      .deleted()
      .then((list) => alive && setDeleted(list))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    let alive = true
    navigator.mediaDevices
      ?.enumerateDevices()
      .then((list) => {
        if (!alive) return
        const inputs = list.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
        setMics([{ value: '', label: tr('По умолчанию') }, ...inputs.map((d, i) => ({ value: d.deviceId, label: d.label || tr('Микрофон {0}', i + 1) }))])
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  const voiceKey = settings.voiceKey ?? DEFAULT_SETTINGS.voiceKey
  const [voiceCapturing, setVoiceCapturing] = useState(false)
  const [voiceError, setVoiceError] = useState<string | null>(null)

  useEffect(() => {
    if (!voiceCapturing) return
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setVoiceCapturing(false)
        return
      }
      const acc = acceleratorFromEvent(e)
      if (!acc) return
      setVoiceCapturing(false)
      const parts = acc.split('+')
      if (!parts.some((p) => p === 'Control' || p === 'Alt' || p === 'Super')) {
        setVoiceError(tr('Нужен модификатор: Ctrl, Alt или Win'))
      } else if (matchesCombo(acc, 'Control+Shift+N')) {
        setVoiceError(tr('Занято: Ctrl+Shift+N — ручное создание'))
      } else if (matchesCombo(acc, 'Control+Z')) {
        setVoiceError(tr('Занято: Ctrl+Z — отмена'))
      } else if (matchesCombo(acc, settings.hotkey)) {
        setVoiceError(tr('Совпадает с глобальной клавишей диктовки'))
      } else {
        setVoiceError(null)
        onChange({ voiceKey: acc })
        toast({ kind: 'ok', label: tr('ГОРЯЧАЯ КЛАВИША'), text: tr('Сочетание обновлено') })
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [voiceCapturing, onChange, settings.hotkey, toast])

  useEffect(() => {
    if (!capturing) return
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setCapturing(false)
        return
      }
      const acc = acceleratorFromEvent(e)
      if (!acc) return
      setCapturing(false)
      if (matchesCombo(acc, voiceKey)) {
        toast({ kind: 'err', label: tr('ГОРЯЧАЯ КЛАВИША'), text: tr('Совпадает с клавишей диктовки в окне') })
        return
      }
      void api.app.setHotkey(acc).then((ok) => {
        if (ok) {
          onChange({ hotkey: acc })
          toast({ kind: 'ok', label: tr('ГОРЯЧАЯ КЛАВИША'), text: tr('Сочетание обновлено') })
        } else {
          void api.app.setHotkey(settings.hotkey)
          toast({ kind: 'err', label: tr('ГОРЯЧАЯ КЛАВИША'), text: tr('Не удалось занять это сочетание — оно уже используется') })
        }
      })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [capturing, onChange, settings.hotkey, voiceKey, toast])

  const reload = async (): Promise<void> => {
    setReloading(true)
    onChange({ modelDir: modelDir.trim() })
    try {
      onAsr(await api.asr.reload(modelDir.trim()))
    } catch (e) {
      toast({ kind: 'err', label: tr('МОДЕЛЬ'), text: (e as Error).message || tr('Не удалось перезагрузить модель') })
    }
    setReloading(false)
  }

  const hotkeyFields = (
    <>
      <div className="field">
        <span className="field-label">{tr('Голосом (в окне)')}</span>
        <button
          type="button"
          className="hotkey-field"
          data-capturing={voiceCapturing}
          onClick={() => {
            setVoiceError(null)
            setVoiceCapturing((c) => !c)
          }}
        >
          {voiceCapturing ? <span className="hotkey-hint">{tr('Нажми сочетание…')}</span> : <Keycaps combo={voiceKey} />}
          <span className="hotkey-act">{voiceCapturing ? 'Esc' : tr('изменить')}</span>
        </button>
        {voiceError && (
          <div className="path-line" role="alert" style={{ color: 'var(--accent)' }}>
            <span className="path-text">{voiceError}</span>
          </div>
        )}
      </div>

      <div className="field">
        <span className="field-label">{tr('Голосом (из любой программы)')}</span>
        <button type="button" className="hotkey-field" data-capturing={capturing} onClick={() => setCapturing((c) => !c)}>
          {capturing ? <span className="hotkey-hint">{tr('Нажми сочетание…')}</span> : <Keycaps combo={settings.hotkey} />}
          <span className="hotkey-act">{capturing ? 'Esc' : tr('изменить')}</span>
        </button>
      </div>
    </>
  )

  return (
    <div className="pop-form settings">
      <nav className="preferences" aria-label={tr('Раздел настроек')}>
        <div className="pop-title">{tr('Настройки')}</div>
        <input type="search" className="input" placeholder={tr('Поиск')} aria-label={tr('Поиск настроек')} value={search} onChange={e=>find(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter' && matches.length){pickTab(matches[0]);find('')}}}/>
        {matches.map(key=><button type="button" data-tab={key} aria-pressed={tab===key} key={key} onClick={()=>{pickTab(key);find('')}}>
          {tr(sections[key][0])}
          {search && <small>{sections[key].slice(1).map(s=>tr(s)).find(s=>s.toLowerCase().includes(search.toLowerCase()))}</small>}
        </button>)}
        {!matches.length && <small>{tr('Ничего не найдено')}</small>}
      </nav>
      <div className="preferences-content" key={tab}>
      {tab === 'phone' && <PhoneControl/>}
      {tab === 'sync' && <SyncPanel />}
      {tab === 'general' && (
        <>
          <div className="field">
            <span className="field-label">{tr('Тема')}</span>
            <Segmented
              label={tr('Тема')}
              value={system?'system':settings.theme}
              options={[
                { value: 'system', label: tr('Система') },
                { value: 'paper', label: tr('Бумага') },
                { value: 'carbon', label: tr('Карбон') }
              ]}
              onChange={(theme) => {
                auto(theme==='system')
                localStorage.setItem('stub-system-theme',theme==='system'?'1':'0')
                if(theme!=='system')onChange({theme})
                window.dispatchEvent(new Event('stub-appearance'))
              }}
            />
          </div>
          <div className="field">
            <span className="field-label">{tr('Плотность')}</span>
            <Segmented label={tr('Плотность')} value={density} options={[{value:'normal',label:tr('Обычная')},{value:'compact',label:tr('Компактная')}]}
              onChange={value=>{
                compact(value)
                localStorage.setItem('stub-density',value)
                window.dispatchEvent(new Event('stub-appearance'))
              }}
            />
          </div>

          <div className="field">
            <span className="field-label">{tr('Язык интерфейса')}</span>
            <Segmented
              label={tr('Язык интерфейса')}
              value={settings.uiLanguage ?? 'ru'}
              options={[
                { value: 'ru', label: 'Русский' },
                { value: 'en', label: 'English' }
              ]}
              onChange={(uiLanguage) => onChange({ uiLanguage })}
            />
          </div>

          <div className="field-inline">
            <span>{tr('Звук готового тикета')}</span>
            <Switch
              checked={settings.doneSound !== false}
              onChange={(doneSound) => {
                onChange({ doneSound })
                if (doneSound) playDoneSound()
              }}
              label={tr('Звук готового тикета')}
            />
          </div>

          <div className="field-inline">
            <span>{tr('Возвращать фокус в STUB после отправки')}</span>
            <Switch checked={settings.returnFocus} onChange={(returnFocus) => onChange({ returnFocus })} label={tr('Возвращать фокус')} />
          </div>

          <div className="field">
            <span className="field-label">{tr('Уведомления')}</span>
            <AlertSettings/>
          </div>
          <div className="field">
            <span className="field-label">{tr('Версия STUB')}</span>
            <div className="field-row update-row">
              <span className="path-text" role="status" title={update.message}>
                {update.current}
                {update.status === 'checking' && ` · ${tr('проверяю…')}`}
                {update.status === 'none' && ` · ${tr('последняя')}`}
                {update.status === 'downloading' && ` · ${tr('скачиваю {0} · {1}%', update.version, update.percent ?? 0)}`}
                {update.status === 'installing' && ` · ${tr('Устанавливаю {0}…', update.version)}`}
                {update.status === 'ready' && ` · ${tr('готова {0}', update.version)}`}
                {update.status === 'available' && ` · ${tr('Новая версия {0}', update.version)}`}
                {update.status === 'error' && ` · ${tr('не удалось проверить')}`}
              </span>
              <span className="pop-spacer" />
              {update.status === 'available' && version ? (
                <button type="button" className="btn is-primary" onClick={() => api.updates.download(version)}>{tr('Скачать')}</button>
              ) : update.status === 'ready' ? (
                <button type="button" className="btn is-primary" onClick={() => api.updates.install()}>
                  {tr('Установить и перезапустить')}
                </button>
              ) : (
                <button type="button" className="btn is-ghost" disabled={update.status === 'installing' || update.status === 'checking' || update.status === 'downloading'} onClick={() => api.updates.check()}>
                  {tr('Проверить')}
                </button>
              )}
            </div>
            <button type="button" className="btn is-ghost" onClick={() => void api.updates.latestInstaller().catch((e: Error) =>
              toast({ kind:'err', label:tr('Не удалось скачать обновление'), text:e.message }))}>{tr('Скачать установщик отдельно')}</button>
            {update.message && (update.status === 'available' || update.status === 'ready') && (
              <div className="path-line" role="alert">{update.status === 'ready' ? tr('Не удалось установить обновление') : tr('Не удалось скачать обновление')} · {update.message}</div>
            )}
          </div>
        </>
      )}

      {tab === 'voice' && (
        <>
          <div className="field">
            <span className="field-label">{tr('Микрофон')}</span>
            <Select label={tr('Микрофон')} value={settings.micDeviceId} options={mics} onChange={(micDeviceId) => onChange({ micDeviceId })} />
          </div>

          <div className="field">
            <DictationEngine dict={dict} />
            <div className="voice-help">{tr('Этот способ распознавания используется в чате, на доске и с горячими клавишами.')}</div>
          </div>
          <div className="voice-sections">
            <details className="voice-section">
              <summary>
                <span>{tr('Локальная модель STUB')}
                  <small>{asr.state === 'error' ? tr('Не удалось загрузить модель') : asr.modelName || tr(asr.state === 'loading' ? 'Загрузка…' : 'Выбрать или скачать модель')}</small>
                </span>
                <ChevronRight size={15} aria-hidden="true" />
              </summary>
              <ModelsPanel role="live" asr={asr} onSelect={(dir) => {
                onChange({ modelDir: dir })
                void api.asr.reload(dir).then(onAsr)
              }} />
            </details>

            <details className="voice-section">
              <summary>{tr('Дополнительные настройки')}<ChevronRight size={15} aria-hidden="true" /></summary>
              <div className="field">
                <span className="field-label">{tr('Язык распознавания')}</span>
                <Segmented label={tr('Язык распознавания')} value={LANGS.some((l) => l.value === settings.language) ? settings.language : 'auto'} options={LANGS.map((l) => ({ ...l, label: tr(l.label) }))} onChange={(language) => onChange({ language })} />
              </div>
              <div className="field">
                <div className="field-inline">
                  <span>{tr('Уточнять русскую диктовку')}</span>
                  <Switch checked={settings.refine} onChange={(refine) => onChange({ refine })} label={tr('Уточнять русскую диктовку')} />
                </div>
                <div className="voice-help">{tr('Если установлена GigaAM, она повторно распознаёт русскую речь на компьютере и может исправить ошибки в итоговом тексте.')}</div>
                {settings.refine && <ModelsPanel role="refine" asr={asr} onSelect={() => undefined} />}
              </div>
              <div className="field">
                <span className="field-label">{tr('Команды для доски · бета')}</span>
                <Segmented label={tr('Обработчик команд')} value={settings.taskProcessor}
                  options={[{ value: 'off', label: tr('Выкл.') }, { value: 'codex', label: 'GPT · Codex' }, { value: 'claude', label: 'Claude Code' }]}
                  onChange={taskProcessor => onChange({ taskProcessor })} />
                {settings.taskProcessor !== 'off' && <div className="voice-help">{tr('Обработчик получает текст команды, номера, названия, сроки и статусы задач этого проекта. Нужен вход в выбранный CLI.')}</div>}
              </div>
            </details>
          </div>
          <details className="dictionary"><summary>{tr('Словарь')} · {tr('Замены в тексте')}</summary>
          <div className="field">
            <span className="field-label">{tr('Замены в тексте')}</span>
            <textarea
              className="input is-mono"
              rows={6}
              spellCheck={false}
              value={settings.replacements ?? ''}
              onChange={(e) => onChange({ replacements: e.target.value })}
              aria-label={tr('Замены в тексте')}
            />
            <div className="path-line">{tr('По строке: что = на что. Звёздочка берёт и окончания: стаб* = STUB')}</div>
          </div>

          </details>
        </>
      )}

      {tab === 'keys' && hotkeyFields}

      {tab === 'more' && (
        <>
          <div className="field">
            <span className="field-label">{tr('Папка модели вручную')}</span>
            <div className="field-row">
              <input
                className="input is-mono"
                style={{ flex: 1, minWidth: 0 }}
                value={modelDir}
                onChange={(e) => setModelDir(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void reload()
                }}
                placeholder={tr('авто (Beautiful Voice)')}
                spellCheck={false}
              />
              <button type="button" className="icon-btn is-boxed" onClick={() => void reload()} aria-label={tr('Перезагрузить модель')} data-tip={tr('Перезагрузить модель')} data-tip-pos="left" disabled={reloading}>
                <RefreshCw size={14} strokeWidth={1.75} className={reloading ? 'spin' : undefined} />
              </button>
            </div>
            <div className="path-line" data-tip={asr.modelDir || undefined}>
              <span className="path-text">{asr.modelDir ? tr('найдена: {0}', asr.modelDir) : tr('модель не найдена')}</span>
            </div>
          </div>

          <div className="field">
            <span className="field-label">{tr('Корзина')}</span>
            <div className="path-line">{tr('Удалённые тикеты. «Вернуть» положит тикет обратно на доску.')}</div>
            {deleted.length === 0 ? (
              <div className="path-line">{tr('Пусто')}</div>
            ) : (
              <ul className="trash-list">
                {deleted.map(({ ticket, deletedAt }) => (
                  <li key={ticket.id} className="trash-item">
                    <span className="trash-key">{ticket.key}</span>
                    <span className="trash-title" title={ticket.title}>
                      {ticket.title}
                    </span>
                    <span className="trash-time">{relTime(deletedAt, Date.now())}</span>
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => {
                        onRestoreTicket(ticket)
                        setDeleted((list) => list.filter((d) => d.ticket.id !== ticket.id))
                      }}
                    >
                      {tr('Вернуть')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
      </div>
    </div>
  )
}
