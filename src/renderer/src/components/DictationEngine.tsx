import type { Dictation } from '../store/useDictation'
import { tr } from '../lib/i18n'

export function DictationEngine({ dict }: { dict: Dictation }): JSX.Element {
  const { engine, engineHint, modelName, setEngine, voiceProfiles } = dict
  const selected = voiceProfiles.find(a => 'profile:' + a.id === engine)
  return <>
    <label>
      {tr('Распознавание речи')}
      <select className="input" value={engine} disabled={dict.phase !== 'idle'} onChange={e => setEngine(e.target.value)}>
        <option value="local">STUB ({modelName || tr('выбери локальную модель')})</option>
        {voiceProfiles.map(a => <option key={a.id} value={'profile:' + a.id}>
          {a.name} ({a.provider === 'codex' ? 'ChatGPT Dictation' : a.provider === 'claude' ? 'Claude Code /voice' : 'Antigravity Dictation'})
        </option>)}
        <option value="openai">OpenAI API (gpt-transcribe)</option>
        {engineHint && <option value={engine} disabled>{tr('Профиль недоступен')}</option>}
      </select>
    </label>
    <small>{engineHint ?? tr(selected?.provider === 'codex' ? 'STUB отправляет аудио в ChatGPT через выбранный профиль Codex.'
      : selected?.provider === 'claude' ? 'Claude Code использует системный микрофон. В режиме «Авто» язык диктовки совпадает с языком STUB.'
      : selected ? 'Микрофоном и языком диктовки управляет Antigravity.'
        : engine === 'openai' ? 'Аудио отправляется в OpenAI. Нужен OPENAI_API_KEY.'
          : 'Речь распознаётся на компьютере моделью из настроек STUB.')}</small>
    {(engine === 'openai' || selected?.provider === 'codex') && <label>
      <input type="checkbox" checked={dict.preview} disabled={dict.phase !== 'idle'}
        onChange={event => dict.setPreview(event.target.checked)} /> {tr('Показывать текст по паузам')}
      <small className="voice-help">{tr('Без предпросмотра STUB отправляет короткие записи целиком.')}</small>
    </label>}
  </>
}
