import { useEffect, type Dispatch, type MutableRefObject } from 'react'
import type { TaskProcessor, Ticket } from '@shared/contract'
import { api } from '../api'
import { tr } from '../lib/i18n'
import type { ToastInput } from '../components/Toasts'
import type { BoardAction, BoardState } from './useBoard'
import type { Draft } from './useDictation'

function dateTime(at: number): string {
  return new Date(at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
}

export function useTaskCommands(board: MutableRefObject<BoardState>, dispatch: Dispatch<BoardAction>, toast: (t: ToastInput) => void) {
  const lastIdKey = (project: string): string => 'stub-last-task-' + project

  useEffect(() => {
    const check = (): void => {
      const state = board.current
      if (!state.ready) return
      for (const t of state.tickets) {
        if (t.status === 'done' || t.dueAt == null || t.remindBefore == null) continue
        const when = t.dueAt - t.remindBefore * 60000
        if (when > Date.now()) continue
        const storageKey = 'stub-reminder-' + t.id
        if (localStorage.getItem(storageKey) === String(when)) continue
        localStorage.setItem(storageKey, String(when))
        toast({ label: tr('Напоминание'), text: t.key + ' · ' + t.title + ' · ' + dateTime(t.dueAt) })
        api.tasks.notify(t.key + ' · ' + t.title, dateTime(t.dueAt))
      }
    }
    const timer = window.setInterval(check, 5000)
    return () => window.clearInterval(timer)
  }, [board, toast])

  return async (projectId: string, provider: TaskProcessor, draft: Draft, previous: string): Promise<{ question?: string; result?: string }> => {
    const current = board.current
    if (current.activeProjectId !== projectId || current.settings.taskProcessor !== provider) throw new Error(tr('Проект или обработчик изменился'))
    const tickets = current.tickets.filter(t => t.projectId === projectId)
    const last = tickets.find(t => t.id === localStorage.getItem(lastIdKey(projectId)))
    const action = await api.tasks.interpret({
      provider, text: draft.body, previous, language: current.settings.uiLanguage, lastKey: last?.key ?? null,
      tickets: tickets.map(({ key, title, status, dueAt }) => ({ key, title, status, dueAt }))
    })
    const live = board.current
    if (live.activeProjectId !== projectId || live.settings.taskProcessor !== provider) throw new Error(tr('Проект или обработчик изменился'))
    if (action.action === 'clarify') return { question: action.question }
    if (action.action === 'list') {
      localStorage.removeItem(lastIdKey(projectId))
      const day = new Date(action.day + 'T12:00')
      const items = live.tickets.filter(t => t.projectId === projectId && t.status !== 'done' && (!action.day || (t.dueAt != null && new Date(t.dueAt).toDateString() === day.toDateString())))
        .sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity))
      return { result: items.map(t => [t.key, t.title, t.dueAt && dateTime(t.dueAt)].filter(Boolean).join(' · ')).join('\n') || tr('Задач нет') }
    }
    let id: string
    let summary: string
    if (action.action === 'create') {
      id = crypto.randomUUID()
      dispatch({ type: 'create', ticket: { id, title: action.title, body: action.body, dueAt: action.dueAt, remindBefore: action.remindBefore, source: draft.source, images: draft.images, status: 'todo' } })
      summary = ['T-' + String(live.seq + 1).padStart(3, '0'), action.title, action.dueAt && dateTime(action.dueAt)].filter(Boolean).join(' · ')
    } else {
      const target = tickets.find(t => t.key === action.key)
      const ticket = live.tickets.find(t => t.id === target?.id && t.projectId === projectId)
      if (!ticket || ticket.updatedAt !== target?.updatedAt) throw new Error(tr('Тикет изменился. Повтори команду'))
      id = ticket.id
      const patch: Partial<Pick<Ticket, 'status' | 'dueAt' | 'remindBefore' | 'images'>> = {}
      let change: string
      switch (action.action) {
        case 'reschedule': patch.dueAt = action.dueAt; change = dateTime(action.dueAt); break
        case 'complete': patch.status = 'done'; change = tr('Готово'); break
        case 'remind': patch.remindBefore = action.minutes; change = tr('Напомнить за {0} мин', action.minutes); break
      }
      if (draft.images.length) patch.images = [...(ticket.images ?? []), ...draft.images]
      dispatch({ type: 'update', id, patch })
      summary = [ticket.key, ticket.title, change].join(' · ')
    }
    localStorage.setItem(lastIdKey(projectId), id)
    toast({ kind: 'ok', label: tr('Задача'), text: summary })
    return {}
  }
}
