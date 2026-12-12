import { describe, expect, it } from 'vitest'
import { claimNext, emptyQueue, enqueue, removeItems, stopQueue, transition } from '../src/background/queue'
import { parseBatch } from '../src/shared/score-url'

const first = 'https://musescore.com/user/12/scores/101'
const second = 'https://www.musescore.com/performer/scores/202'

describe('batch parsing', () => {
  it('accepts score URLs, trims lines and normalizes tracking parameters', () => {
    const batch = parseBatch(`  ${first}/?ref=test#top\r\n\n${second}\ninvalid`)
    expect(batch.scores).toEqual([{ url: first, scoreId: '101' }, { url: second, scoreId: '202' }])
    expect(batch.invalid).toEqual(['invalid'])
  })

  it('rejects lookalike hosts, non-score paths and non-web protocols', () => {
    const rejected = [
      'https://musescore.com.evil.test/user/12/scores/101',
      'https://musescore.com/sheetmusic',
      'ftp://musescore.com/user/12/scores/101',
      'https://user:password@musescore.com/user/12/scores/101',
    ]
    expect(parseBatch(rejected.join('\n')).invalid).toEqual(rejected)
  })

  it('deduplicates the same score across origins and URL variants', () => {
    const batch = parseBatch(`${first}\nhttps://www.musescore.com/performer/scores/101/title?ref=test`)
    expect(batch.duplicates).toBe(1)
    expect(batch.scores.map(({ scoreId }) => scoreId)).toEqual(['101'])
  })
})

describe('queue', () => {
  it('deduplicates outstanding scores across batch and current tab and allows retry after failure', () => {
    const scores = parseBatch(first).scores
    let state = enqueue(emptyQueue, scores, { source: 'current_tab', tabId: 25 })
    state = enqueue(state, scores, { source: 'queued_url' })
    expect(state.items).toHaveLength(1)
    expect(state.items[0]).toMatchObject({ source: 'current_tab', tabId: 25 })
    state = claimNext(state)
    state = transition(state, state.items[0].id, 'error')
    expect(enqueue(state, scores, { source: 'queued_url' }).items).toHaveLength(2)
  })

  it('claims one job and advances strictly in order', () => {
    let state = enqueue(emptyQueue, parseBatch(`${first}\n${second}`).scores, { source: 'queued_url' })
    const [a, b] = state.items
    state = claimNext(state)
    expect(state.activeId).toBe(a.id)
    expect(claimNext(state)).toBe(state)
    expect(transition(state, b.id, 'scrolling')).toBe(state)
    expect(transition(state, a.id, 'done')).toBe(state)

    state = transition(state, a.id, 'scrolling')
    state = transition(state, a.id, 'capturing', { current: 1, total: 2 })
    expect(state.items[0]).toMatchObject({ phase: 'capturing', current: 1, total: 2 })
    state = transition(state, a.id, 'compiling')
    state = transition(state, a.id, 'done')
    expect(state.activeId).toBeNull()
    expect(claimNext(state).activeId).toBe(b.id)
  })

  it('keeps the active job when removing or clearing jobs', () => {
    const state = claimNext(enqueue(emptyQueue, parseBatch(`${first}\n${second}`).scores, { source: 'queued_url' }))
    expect(removeItems(state, state.items[0].id).items).toHaveLength(2)
    expect(removeItems(state).items).toEqual([state.items[0]])
  })
})

it('stops active and queued items and allows adding them again', () => {
  const score = parseBatch('https://musescore.com/user/1/scores/123').scores
  const active = claimNext(enqueue(emptyQueue, score, { source: 'queued_url' }))
  const stopped = stopQueue(active)
  expect(stopped.activeId).toBeNull()
  expect(stopped.items[0].phase).toBe('stopped')
  expect(claimNext(stopped)).toBe(stopped)
  const retried = enqueue(stopped, score, { source: 'queued_url' })
  expect(retried.items.map(({ phase }) => phase)).toEqual(['stopped', 'queued'])
})
