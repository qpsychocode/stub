import { useEffect, useState } from 'react'
import { Check, ChevronDown, Download, RefreshCw, Trash2, X } from 'lucide-react'
import { REFINE_MODEL_ID, type AsrStatus, type ModelItem, type ModelsState } from '@shared/contract'
import { api } from '../api'
import { getLanguage, tr } from '../lib/i18n'

interface Props {
  asr: AsrStatus
  onSelect: (dir: string) => void
  /** live: the recognizer to pick. refine: only the model that re-hears a finished dictation. */
  role: 'live' | 'refine'
}

const SHOWN = 3

/** Folder paths from settings may use either slash. */
const flat = (p: string): string => p.replace(/\\/g, '/').toLowerCase()
const samePath = (a: string | undefined, b: string): boolean => a !== undefined && a !== '' && flat(a) === flat(b)

const size = (bytes: number): string => (bytes >= 1024 ** 3 ? tr('{0} ГБ', (bytes / 1024 ** 3).toFixed(1)) : tr('{0} МБ', Math.round(bytes / 1024 ** 2)))

/** Speech models: the best three first, the rest behind "more". Downloads go on with the panel closed. */
export function ModelsPanel({ asr, onSelect, role }: Props): JSX.Element {
  const [state, setState] = useState<ModelsState | null>(null)
  const [more, setMore] = useState(false)
  const refresh = (): void => void api.models.state().then(setState).catch(() => undefined)

  useEffect(() => {
    refresh()
    return api.models.onEvent((e) => {
      if (e.job === null) refresh()
      else setState((s) => s && { ...s, items: s.items.map((i) => (i.id === e.id ? { ...i, job: e.job } : i)) })
    })
  }, [])

  const busy = asr.state === 'listening' || asr.state === 'finishing'
  const lang = getLanguage()
  // Catalog order is the recommendation; models that speak the interface language come first.
  const all = (state?.items ?? []).filter((i) => (role === 'refine') === (i.id === REFINE_MODEL_ID))
  const items = role === 'live' ? [...all].sort((a, b) => Number(b.langs.includes(lang)) - Number(a.langs.includes(lang))) : all
  const external = role === 'live' ? (state?.external ?? []) : []
  const rest = items.slice(SHOWN)
  const hidden = rest.length + external.length
  const activeOutside = role === 'live' && asr.modelDir !== '' && !items.slice(0, SHOWN).some((m) => samePath(m.installed?.dir, asr.modelDir))

  const meta = (m: ModelItem): string => {
    if (m.job) return m.job.phase === 'unpack' ? tr('распаковываю…') : `${size(m.job.received)} / ${size(m.job.total)}`
    const facts = [
      m.accuracy !== undefined ? tr('точность {0}%', m.accuracy) : null,
      m.speed !== undefined ? tr('скорость {0}%', m.speed) : null,
      m.installed ? (m.updateAvailable ? tr('есть версия {0}', m.version) : tr('скачана')) : size(m.bytes)
    ]
    return facts.filter(Boolean).join(' · ')
  }

  const row = (key: string, title: string, sub: string, note: string | null, dir: string | null, actions: JSX.Element | null, item?: ModelItem, badge?: string): JSX.Element => {
    const active = dir !== null && samePath(dir, asr.modelDir)
    return (
      <li key={key} className="model-row" data-active={active}>
        <button type="button" className="model-pick" disabled={dir === null || active || busy} onClick={() => dir && onSelect(dir)} title={dir && !active ? tr('Выбрать эту модель') : undefined}>
          <span className="model-mark">{active && <Check size={12} strokeWidth={3} />}</span>
          <span className="model-text">
            <span className="model-title">
              {title}
              {badge && <span className="model-badge">{badge}</span>}
            </span>
            <span className="model-meta">{sub}</span>
            {note && <span className="model-note">{note}</span>}
          </span>
        </button>
        {actions}
        {item?.job && (
          <span className="model-progress" role="progressbar" aria-valuenow={Math.round((item.job.received / item.job.total) * 100)}>
            <span style={{ width: `${(item.job.received / item.job.total) * 100}%` }} />
          </span>
        )}
      </li>
    )
  }

  const catalogRow = (m: ModelItem, index: number): JSX.Element => {
    const actions = m.job ? (
      <button type="button" className="icon-btn" onClick={() => api.models.cancel(m.id)} aria-label={tr('Отменить скачивание')} title={tr('Отменить скачивание')}>
        <X size={14} strokeWidth={1.75} />
      </button>
    ) : (
      <>
        {(!m.installed || m.updateAvailable) && (
          <button type="button" className="icon-btn" onClick={() => api.models.download(m.id)} aria-label={m.installed ? tr('Обновить') : tr('Скачать')} title={m.installed ? tr('Обновить') : tr('Скачать')}>
            {m.installed ? <RefreshCw size={14} strokeWidth={1.75} /> : <Download size={14} strokeWidth={1.75} />}
          </button>
        )}
        {m.installed && !samePath(m.installed.dir, asr.modelDir) && (
          <button
            type="button"
            className="icon-btn is-danger"
            aria-label={tr('Удалить модель')}
            title={tr('Удалить модель')}
            onClick={() => {
              if (m.installed) void api.models.remove(m.installed.dir).then(refresh)
            }}
          >
            <Trash2 size={14} strokeWidth={1.75} />
          </button>
        )}
      </>
    )
    // The refine model works beside the chosen one, so it is never a choice here.
    const dir = role === 'refine' ? null : (m.installed?.dir ?? null)
    return row(m.id, tr(m.name), meta(m), tr(m.note), dir, actions, m, role === 'live' && index === 0 && m.recommended ? tr('Рекомендуем') : undefined)
  }

  const externalRow = (m: { dir: string; name: string }): JSX.Element => row(m.dir, m.name, 'Beautiful Voice', null, m.dir, null)

  return (
    <div className="field">
      {role === 'live' && <span className="field-label">{tr('Модель распознавания')}</span>}
      {!state && <div className="path-line">{tr('Загружаю список…')}</div>}
      <ul className="model-list">
        {(role === 'live' ? items.slice(0, SHOWN) : items).map(catalogRow)}
        {/* The model in use always shows, even when it is not among the first three. */}
        {!more && activeOutside && rest.filter((m) => samePath(m.installed?.dir, asr.modelDir)).map((m) => catalogRow(m, SHOWN))}
        {!more && activeOutside && external.filter((m) => samePath(m.dir, asr.modelDir)).map(externalRow)}
        {more && rest.map((m) => catalogRow(m, SHOWN))}
        {more && external.map(externalRow)}
      </ul>
      {role === 'live' && hidden > 0 && (
        <button type="button" className="model-more" data-open={more} onClick={() => setMore((v) => !v)} aria-expanded={more}>
          <span>{more ? tr('Скрыть') : tr('Ещё модели · {0}', hidden)}</span>
          <ChevronDown size={13} strokeWidth={1.75} />
        </button>
      )}
      {role === 'live' && <div className="path-line">{tr('Точность и скорость замерены на русской речи; скорость 100% у самой быстрой.')}</div>}
      {state && !state.online && <div className="path-line">{tr('Нет связи с GitHub: новые версии не проверены')}</div>}
    </div>
  )
}
