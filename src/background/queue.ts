import type { JobError, JobSource, Phase, QueueItem, QueueState } from '../shared/model'
import type { scoreUrl } from '../shared/score-url'

export const emptyQueue: QueueState = { items: [], activeId: null }

const nextPhase: Partial<Record<Phase, Phase>> = {
  opening: 'scrolling',
  scrolling: 'capturing',
  capturing: 'compiling',
  compiling: 'done',
}

export function enqueue(
  state: QueueState,
  scores: NonNullable<ReturnType<typeof scoreUrl>>[],
  source: JobSource,
) {
  const outstanding = new Set(state.items
    .filter((item) => item.phase !== 'done' && item.phase !== 'error' && item.phase !== 'stopped')
    .map((item) => item.scoreId))
  const items = [...state.items]

  for (const score of scores) {
    if (outstanding.has(score.scoreId)) continue
    outstanding.add(score.scoreId)
    items.push({ ...score, ...source, id: crypto.randomUUID(), phase: 'queued', current: 0, total: 0 })
  }

  return { ...state, items }
}

export function claimNext(state: QueueState): QueueState {
  const next = state.items.find((item) => item.phase === 'queued')
  if (state.activeId || !next) return state

  return {
    activeId: next.id,
    items: state.items.map((item) => item.id === next.id ? { ...item, phase: 'opening' } : item),
  }
}

export function transition(
  state: QueueState,
  id: string,
  phase: Phase,
  details: Partial<Pick<QueueItem, 'current' | 'total' | 'title' | 'error'>> = {},
): QueueState {
  const item = state.items.find((entry) => entry.id === id)
  if (!item || state.activeId !== id) return state

  const progress = phase === 'capturing' && item.phase === 'capturing'
  if (phase !== 'error' && !progress && nextPhase[item.phase] !== phase) return state

  return {
    activeId: phase === 'done' || phase === 'error' ? null : id,
    items: state.items.map((entry) => entry.id === id ? { ...entry, ...details, phase } : entry),
  }
}

export function stopQueue(state: QueueState): QueueState {
  if (!state.activeId && !state.items.some((item) => item.phase === 'queued')) return state

  return {
    activeId: null,
    items: state.items.map((item) => item.id === state.activeId || item.phase === 'queued'
      ? { ...item, phase: 'stopped' }
      : item),
  }
}

export function removeItems(state: QueueState, id?: string): QueueState {
  return {
    ...state,
    items: state.items.filter((item) => item.id === state.activeId || (id !== undefined && item.id !== id)),
  }
}

export class JobFailure extends Error {
  constructor(readonly code: JobError['code'], message: string) {
    super(message)
  }
}
