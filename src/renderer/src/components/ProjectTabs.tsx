import { useEffect, useRef, useState } from 'react'
import { useDroppable } from '@dnd-kit/core'
import { AnimatePresence } from 'motion/react'
import { createPortal } from 'react-dom'
import { ProjectOptions } from './ChatReview'
import { ChevronDown, Settings, Columns3, MessageSquare, Plus, SquareTerminal, X } from 'lucide-react'
import type { ChatBinding, ChatList, HarnessTarget, Project } from '@shared/contract'
import { api } from '../api'
import { Select } from './ui'
import { Popover } from './Popover'
import { useToast } from './Toasts'
import { tr } from '../lib/i18n'

interface Props {
  navigation: HTMLDivElement|null
  projects: Project[]
  activeId: string
  /** Tickets per project: open ones are shown on the tab, any at all block deleting it. */
  counts: Record<string, { open: number; total: number }>
  onMove: (id: string, to: string) => void
  onActivate: (id: string) => void
  onAdd: (fields: ProjectFields) => void
  onUpdate: (id: string, fields: ProjectFields) => void
  onDelete: (id: string) => void
  targets: HarnessTarget[]
  onBindChat: (id: string, targetId: string, chat: ChatBinding | null) => void
  terminalOpen: boolean
  chatOpen: boolean
  onToggleChat: () => void
  onToggleTerminal: () => void
}

interface ProjectFields {
  name: string
  folder?: string
  repo?: string
}

const REPO_LINK = /^(https:\/\/|git@)[\w.@:/~-]+$/

type Editing = { mode: 'edit'; id: string } | { mode: 'new' } | null

interface TabProps {
  project: Project
  active: boolean
  open: number
  onMove: Props['onMove']
  elRef: (el: HTMLElement | null) => void
  onActivate: () => void
  onEdit: () => void
}

/** A project tab; also a drop target that moves a ticket into that project. */
function Tab({ project, active, open, elRef, onMove, onActivate, onEdit }: TabProps): JSX.Element {
  const [over,setOver] = useState(false)
  const mime = 'application/x-stub-project'
  const { setNodeRef, isOver } = useDroppable({ id: `project:${project.id}`, data: { type: 'project' }, disabled: active })
  return (
    <button
      type="button"
      ref={(el) => {
        setNodeRef(el)
        elRef(el)
      }}
      className="project-tab"
      data-active={active}
      data-over={isOver || over}
      draggable
      onDragStart={e => { e.dataTransfer.setData(mime,project.id); e.dataTransfer.effectAllowed = 'move' }}
      onDragOver={e => { if (e.dataTransfer.types.includes(mime)) { e.preventDefault(); setOver(true) } }}
      onDragLeave={() => setOver(false)}
      onDragEnd={() => setOver(false)}
      onDrop={e => { setOver(false); if (e.dataTransfer.types.includes(mime)) { e.preventDefault(); onMove(e.dataTransfer.getData(mime),project.id) } }}
      aria-pressed={active}
      title={tr('Правый клик: название, папка и чат для тикетов')}
      onClick={onActivate}
      onDoubleClick={onEdit}
      onContextMenu={(e) => {
        e.preventDefault()
        onEdit()
      }}
    >
      <span className="project-tab-name">{project.name}</span>
      {!!project.doneUnseen && <span className="project-tab-dot" role="img" aria-label={tr('Есть готовые тикеты: {0}', project.doneUnseen)} data-tip={tr('Есть готовые тикеты: {0}', project.doneUnseen)} data-tip-pos="bottom" />}
      {open > 0 && <span className="project-tab-count">{open}</span>}
    </button>
  )
}

/** One row per app with a window: which of its chats this project's tickets go to. */
function ChatPicker({ project, targets, onBind }: { project: Project; targets: HarnessTarget[]; onBind: (targetId: string, chat: ChatBinding | null) => void }): JSX.Element {
  const [lists, setLists] = useState<Record<string, ChatList> | null>(null)
  useEffect(() => {
    let alive = true
    void Promise.all(targets.map(async (t) => [t.id, await api.harness.listChats(t)] as const)).then((r) => alive && setLists(Object.fromEntries(r)))
    return () => {
      alive = false
    }
  }, [targets])
  const encode = (c: ChatBinding | null | undefined): string => (c ? JSON.stringify([c.group, c.title]) : '')
  const shown = targets.filter((t) => (lists?.[t.id]?.found && lists[t.id].supported) || project.chats?.[t.id])
  return (
    <div className="field">
      <span className="field-label">{tr('Куда отправлять тикеты')}</span>
      {!lists && <div className="path-line">{tr('Ищу чаты…')}</div>}
      {lists && targets.length > 0 && targets.every((t) => lists[t.id]?.supported === false) && <div className="path-line">{tr('Выбор чата пока работает только на Windows')}</div>}
      {lists && shown.length === 0 && targets.some((t) => lists[t.id]?.supported) && <div className="path-line">{tr('Открой Claude или Codex, чтобы выбрать чат')}</div>}
      {shown.map((t) => {
        const list = lists?.[t.id]
        const bound = project.chats?.[t.id]
        const options = [
          { value: '', label: tr('Чат, открытый сейчас') },
          ...(list?.groups ?? []).map((g) => ({ value: encode({ group: g, title: null }), label: tr('{0} · новая сессия', g) })),
          ...(list?.chats ?? []).map((c) => ({ value: encode(c), label: `${c.group} · ${c.title}` }))
        ]
        if (bound && !options.some((o) => o.value === encode(bound))) options.push({ value: encode(bound), label: `${bound.group} · ${bound.title ?? tr('новая сессия')}` })
        return (
          <div key={t.id} className="chat-row">
            <span className="chat-target">{t.name}</span>
            <Select
              label={t.name}
              value={encode(bound)}
              options={options}
              onChange={(v) => {
                if (!v) return onBind(t.id, null)
                const [group, title] = JSON.parse(v) as [string, string | null]
                onBind(t.id, { group, title })
              }}
            />
            {list?.found && list.supported && list.chats.length === 0 && <div className="path-line">{tr('Чаты не видны: разверни окно приложения и открой его боковую панель')}</div>}
          </div>
        )
      })}
    </div>
  )
}

function ProjectEditor({ initial, isNew, deleteBlock, chats, onSave, onDelete, onClose }: {
  initial: ProjectFields
  isNew: boolean
  deleteBlock: string | null
  chats: JSX.Element | null
  onSave: (fields: ProjectFields) => void
  onDelete: () => void
  onClose: () => void
}): JSX.Element {
  const toast = useToast()
  const [name, setName] = useState(initial.name)
  const [folder, setFolder] = useState(initial.folder ?? '')
  const [repo, setRepo] = useState(initial.repo ?? '')
  const [cloning, setCloning] = useState(false)
  const link = repo.trim()
  const linkBad = link !== '' && !REPO_LINK.test(link)
  const needsClone = link !== '' && !linkBad && !folder
  const valid = name.trim().length > 0 && !linkBad && !cloning

  const save = async (): Promise<void> => {
    let dir = folder
    if (needsClone) {
      const parent = await api.terminals.pickFolder()
      if (!parent) return
      setCloning(true)
      try {
        dir = await api.terminals.clone(link, parent)
        toast({ kind: 'ok', label: 'GITHUB', text: tr('Склонировано: {0}', dir) })
      } catch (e) {
        toast({ kind: 'err', label: 'GITHUB', text: (e as Error).message })
        setCloning(false)
        return
      }
    }
    onSave({ name: name.trim(), folder: dir || undefined, repo: link || undefined })
  }

  return (
    <form
      className="pop-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (valid) void save()
      }}
    >
      <div className="pop-title">{isNew ? tr('Новый проект') : tr('Проект')}</div>
      <label className="field">
        <span className="field-label">{tr('Название')}</span>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={32} autoFocus spellCheck={false} />
      </label>
      <div className="field">
        <span className="field-label">{tr('Папка проекта')}</span>
        <div className="proj-folder">
          <span className="proj-folder-path" data-empty={!folder} title={folder || undefined}>
            <bdi>{folder || tr('не выбрана')}</bdi>
          </span>
          {folder && (
            <button type="button" className="icon-btn" aria-label={tr('Сбросить папку')} title={tr('Сбросить папку')} onClick={() => setFolder('')}>
              <X size={12} strokeWidth={2} />
            </button>
          )}
          <button type="button" className="btn is-ghost" onClick={() => void api.terminals.pickFolder().then((f) => f && setFolder(f))}>
            {tr('Выбрать…')}
          </button>
        </div>
      </div>
      <label className="field">
        <span className="field-label">{tr('Репозиторий GitHub')}</span>
        <input className="input" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder={tr('https://github.com/… (необязательно)')} spellCheck={false} aria-invalid={linkBad} />
        {linkBad && <span className="field-error">{tr('Нужна ссылка: https://… или git@…')}</span>}
        {needsClone && <span className="path-line">{tr('Нет папки: при сохранении склонирую репозиторий — выбери, куда')}</span>}
      </label>
      {chats}
      {!isNew && deleteBlock && <p className="pop-text">{deleteBlock}</p>}
      <div className="pop-actions">
        {!isNew && (
          <button type="button" className="btn is-ghost is-danger" onClick={onDelete} disabled={deleteBlock !== null}>
            {tr('Удалить')}
          </button>
        )}
        <span className="pop-spacer" />
        <button type="button" className="btn is-ghost" onClick={onClose}>
          {tr('Отмена')}
        </button>
        <button type="submit" className="btn is-primary" disabled={!valid}>
          {cloning ? tr('Клонирую…') : isNew ? tr('Добавить') : tr('Сохранить')}
        </button>
      </div>
    </form>
  )
}

export function ProjectTabs({ navigation, projects, activeId, counts, onMove, onActivate, onAdd, onUpdate, onDelete, targets, onBindChat, terminalOpen, onToggleTerminal, chatOpen, onToggleChat }: Props): JSX.Element|null {
  const els = useRef<Record<string, HTMLElement | null>>({})
  const addRef = useRef<HTMLButtonElement>(null)
  const [editing, setEditing] = useState<Editing>(null)

  const [switching,setSwitching]=useState(false)
  const switcher=useRef<HTMLButtonElement>(null)
  const active=projects.find(p=>p.id===activeId)
  const compact=chatOpen && !!active
  const edited = editing?.mode === 'edit' ? projects.find((p) => p.id === editing.id) : undefined
  const editedTotal = edited ? counts[edited.id]?.total ?? 0 : 0
  const deleteBlock = projects.length < 2 ? tr('Это единственный проект, его нельзя удалить.') : editedTotal > 0 ? tr('Чтобы удалить проект, сначала перенеси или удали его тикеты.') : null

  if (!navigation) return null
  return createPortal(
    <nav className="project-tabs" aria-label={tr('Проекты')}>
      {compact && <button className="project-tab project-switch" ref={switcher} aria-label={tr('Проекты')+' · '+active.name}
        aria-expanded={switching} onClick={()=>setSwitching(!switching)}
        onContextMenu={e=>{e.preventDefault();setSwitching(false);setEditing({mode:'edit',id:active.id})}}>
        <span className="project-tab-name">{active.name}</span>
        {projects.some(p=>p.doneUnseen) && <span className="project-tab-dot"/>}<ChevronDown size={14}/>
      </button>}
      {compact && switching && <Popover anchor={switcher.current} placement="bottom-end" width={252} onClose={()=>setSwitching(false)}>
        <div className="project-switch-list">
          {projects.map(p=><button key={p.id} aria-pressed={p.id===activeId} onClick={()=>{setSwitching(false);onActivate(p.id)}}>
            <span className="project-tab-name">{p.name}</span>{!!p.doneUnseen && <span className="project-tab-dot"/>}
            <small>{counts[p.id]?.open || ''}</small>
          </button>)}
          <button onClick={()=>{setSwitching(false);setEditing({mode:'edit',id:active.id})}}><Settings size={15}/>{tr('Настройки проекта')}</button>
          <button onClick={()=>{setSwitching(false);setEditing({mode:'new'})}}><Plus size={15}/>{tr('Новый проект')}</button>
        </div>
      </Popover>}
      {!compact && <div className="project-strip">
      {projects.map((p) => (
        <Tab
          key={p.id}
          project={p}
          onMove={onMove}
          active={p.id === activeId}
          open={counts[p.id]?.open ?? 0}
          elRef={(el) => {
            els.current[p.id] = el
          }}
          onActivate={() => onActivate(p.id)}
          onEdit={() => setEditing({ mode: 'edit', id: p.id })}
        />
      ))}
      <button type="button" ref={addRef} className="project-add" onClick={() => setEditing({ mode: 'new' })} aria-label={tr('Новый проект')} data-tip={tr('Новый проект')} data-tip-pos="bottom">
        <Plus size={14} strokeWidth={1.75} />
      </button>

      </div>}
      <AnimatePresence>
        {editing && (edited || editing.mode === 'new') && (
          <Popover key={editing.mode === 'edit' ? editing.id : 'new'} anchor={compact ? switcher.current : edited ? els.current[edited.id] ?? null : addRef.current} placement="bottom-end" width={380} onClose={() => setEditing(null)}>
            <ProjectEditor
              initial={{ name: edited?.name ?? '', folder: edited?.folder, repo: edited?.repo }}
              isNew={editing.mode === 'new'}
              deleteBlock={deleteBlock}
              chats={edited ? <><ProjectOptions project={edited.id} section="git"/><ChatPicker project={edited} targets={targets} onBind={(targetId, chat) => onBindChat(edited.id, targetId, chat)} /></> : null}
              onClose={() => setEditing(null)}
              onSave={(fields) => {
                if (edited) onUpdate(edited.id, fields)
                else onAdd(fields)
                setEditing(null)
              }}
              onDelete={() => {
                if (edited) onDelete(edited.id)
                setEditing(null)
              }}
            />
          </Popover>
        )}
      </AnimatePresence>
      <button type="button" className="term-toggle board-toggle" aria-label={tr('Доска')} data-active={!chatOpen && !terminalOpen} aria-pressed={!chatOpen && !terminalOpen} onClick={()=>chatOpen ? onToggleChat() : terminalOpen && onToggleTerminal()}>
        <Columns3 size={14}/><span>{tr('Доска')}</span>
      </button>
      <button type="button" className="term-toggle" aria-label={tr('Чат')} data-active={chatOpen} aria-pressed={chatOpen} onClick={onToggleChat}>
        <MessageSquare size={14}/><span>{tr('Чат')}</span>
      </button>
      <button type="button" className="term-toggle" aria-label={tr('Терминал')} data-active={terminalOpen} aria-pressed={terminalOpen} onClick={onToggleTerminal}>
        <SquareTerminal size={14} strokeWidth={1.75} />
        <span>{tr('Терминал')}</span>
      </button>
    </nav>,navigation
  )
}
