import type { CaptureResult, JobError, QueueItem, QueueState, WorkerMessage } from '../shared/model'
import { parseBatch, scoreUrl } from '../shared/score-url'
import { compilerRequest, releasePdf } from './offscreen'
import { downloadPublicPage } from './page-download'
import { claimNext, emptyQueue, enqueue, JobFailure, removeItems, stopQueue, transition } from './queue'

const queueKey = 'queue'
const ownedTabKey = 'ownedTab'
let mutation: Promise<unknown> = Promise.resolve()
let pumping = false
let wakeRequested = false
let initialized = false
let captureTab: number | undefined
let running: { id: string; controller: AbortController } | undefined

type OwnedTab = { jobId: string; tabId: number }

function serialize<T>(action: () => Promise<T>): Promise<T> {
  const result = mutation.then(action)
  mutation = result.catch(() => {})
  return result
}

async function readState(): Promise<QueueState> {
  const stored = await chrome.storage.local.get(queueKey)
  return (stored[queueKey] as QueueState | undefined) ?? emptyQueue
}

async function changeState(update: (state: QueueState) => QueueState) {
  return serialize(async () => {
    const before = await readState()
    const after = update(before)
    if (before !== after) {
      await chrome.storage.local.set({ [queueKey]: after })
      void chrome.runtime.sendMessage({ type: 'STATE_UPDATED', state: after }).catch(() => {})
    }
    return after
  })
}

async function closeOwnedTab(id: string) {
  const result = await chrome.storage.session.get(ownedTabKey)
  const owned = result[ownedTabKey] as OwnedTab | undefined
  if (owned?.jobId !== id) return

  await chrome.tabs.remove(owned.tabId).catch((error: Error) => {
    if (!error.message.includes('No tab with id')) throw error
  })
  await chrome.storage.session.remove(ownedTabKey)
}

async function waitForScoreDocument(tabId: number, scoreId: string, signal: AbortSignal) {
  signal.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', aborted)
      chrome.tabs.onUpdated.removeListener(updated)
      chrome.tabs.onRemoved.removeListener(removed)
      if (error) reject(error)
      else resolve()
    }
    const aborted = () => finish(signal.reason)
    const check = (tab: chrome.tabs.Tab) => {
      // Chrome exposes the committed URL before unrelated page resources finish loading.
      if (tab.pendingUrl || !tab.url || tab.url === 'about:blank') return
      if (scoreUrl(tab.url)?.scoreId === scoreId) finish()
      else if (tab.status === 'complete') {
        finish(new JobFailure('TAB_UNAVAILABLE', 'The tab is no longer on the requested MuseScore score.'))
      }
    }
    const updated = (id: number, _change: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) => {
      if (id === tabId) check(tab)
    }
    const removed = (id: number) => {
      if (id === tabId) finish(new JobFailure('TAB_UNAVAILABLE', 'The score tab was closed.'))
    }
    const timer = setTimeout(() => finish(new JobFailure('TAB_UNAVAILABLE', 'The score tab timed out.')), 60_000)
    signal.addEventListener('abort', aborted, { once: true })
    chrome.tabs.onUpdated.addListener(updated)
    chrome.tabs.onRemoved.addListener(removed)
    void chrome.tabs.get(tabId).then(check, finish)
  })
}

async function capture(item: QueueItem, signal: AbortSignal): Promise<Extract<CaptureResult, { ok: true }>> {
  try {
    signal.throwIfAborted()
    let tabId: number
    if (item.source === 'current_tab') {
      tabId = item.tabId
    } else {
      const tab = await chrome.tabs.create({ url: 'about:blank', active: false })
      if (tab.id === undefined) throw new JobFailure('TAB_UNAVAILABLE', 'Chrome could not open a score tab.')
      tabId = tab.id
      await chrome.storage.session.set({ [ownedTabKey]: { jobId: item.id, tabId } })
        .catch(async (error) => {
          await chrome.tabs.remove(tabId)
          throw error
        })
      signal.throwIfAborted()
      await chrome.tabs.update(tabId, { url: item.url, active: true })
      await chrome.windows.update(tab.windowId, { focused: true })
    }

    await waitForScoreDocument(tabId, item.scoreId, signal)
    captureTab = tabId
    await changeState((state) => transition(state, item.id, 'scrolling'))
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId }, files: ['content/scraper.js'], injectImmediately: true,
      })
      const target = { documentId: injection.documentId }
      const stopCapture = () => void chrome.tabs.sendMessage(tabId, { type: 'STOP_CAPTURE', jobId: item.id }, target).catch(() => {})
      signal.throwIfAborted()
      signal.addEventListener('abort', stopCapture, { once: true })

      try {
        const result: CaptureResult = await chrome.tabs.sendMessage(tabId, {
          type: 'CAPTURE_SCORE', jobId: item.id, scoreId: item.scoreId,
        }, target)
        signal.throwIfAborted()
        if (!result.ok) throw new JobFailure(result.error.code, result.error.message)
        return result
      } catch (error) {
        signal.throwIfAborted()
        const closed = error instanceof Error && /message (?:port|channel) closed|Receiving end does not exist/i.test(error.message)
        if (attempt || !closed) throw error
        const state = await readState()
        if (state.items.find(({ id }) => id === item.id)?.current !== 0) throw error
        await waitForScoreDocument(tabId, item.scoreId, signal)
      } finally {
        signal.removeEventListener('abort', stopCapture)
      }
    }
  } finally {
    captureTab = undefined
    if (item.source === 'queued_url') await closeOwnedTab(item.id)
  }
}

async function waitForDownload(downloadId: number, signal: AbortSignal) {
  signal.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', aborted)
      chrome.downloads.onChanged.removeListener(changed)
      if (error) reject(error)
      else resolve()
    }
    const aborted = () => finish(signal.reason)
    const check = (state: string | undefined) => {
      if (state === 'complete') finish()
      if (state === 'interrupted') finish(new Error('Chrome interrupted the PDF download.'))
    }
    const changed = ({ id, state }: chrome.downloads.DownloadDelta) => {
      if (id === downloadId) check(state?.current)
    }
    const timer = setTimeout(() => finish(new Error('The PDF download timed out.')), 25_000)
    signal.addEventListener('abort', aborted, { once: true })
    chrome.downloads.onChanged.addListener(changed)
    void chrome.downloads.search({ id: downloadId }).then(([download]) => check(download?.state), finish)
  })
}

function filenameFor(title: string) {
  return (title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120).replace(/^[. ]+|[. ]+$/g, '')
    || 'MuseScore') + '.pdf'
}

async function runJob(item: QueueItem, signal: AbortSignal) {
  // Scrolling and PDF compilation can each outlast Chrome's idle timeout.
  const keepAlive = setInterval(() => void chrome.runtime.getPlatformInfo().catch(() => {}), 20_000)
  let errorCode: JobError['code'] = 'CAPTURE_FAILED'
  try {
    const result = await capture(item, signal)
    signal.throwIfAborted()
    errorCode = 'PDF_FAILED'
    await changeState((state) => transition(state, item.id, 'compiling', { title: result.title }))
    signal.throwIfAborted()
    const pdf = await compilerRequest<{ url: string }>({
      target: 'compiler', type: 'COMPILE', jobId: item.id, title: result.title, total: result.total,
    })
    signal.throwIfAborted()
    if (!pdf.ok) throw new Error(pdf.error)

    errorCode = 'DOWNLOAD_FAILED'
    const downloadId = await chrome.downloads.download({
      url: pdf.url, filename: filenameFor(result.title), conflictAction: 'uniquify', saveAs: false,
    })
    try {
      await waitForDownload(downloadId, signal)
    } catch (error) {
      if (signal.aborted) await chrome.downloads.cancel(downloadId).catch(() => {})
      throw error
    }
    await changeState((state) => transition(state, item.id, 'done'))
  } catch (error) {
    if (signal.aborted) return
    const details: JobError = {
      code: error instanceof JobFailure ? error.code : errorCode,
      message: error instanceof Error ? error.message : String(error),
    }
    await changeState((state) => transition(state, item.id, 'error', { error: details }))
  } finally {
    clearInterval(keepAlive)
    await releasePdf(item.id)
  }
}

async function recoverInterruptedJob() {
  const state = await readState()
  if (!state.activeId) return
  const id = state.activeId
  await closeOwnedTab(id)
  await releasePdf(id)
  await changeState((current) => transition(current, id, 'error', {
    error: { code: 'INTERRUPTED', message: 'Chrome stopped the previous capture. Add the score again to retry.' },
  }))
}

function kickQueue() {
  wakeRequested = true
  if (pumping) return
  pumping = true
  void (async () => {
    wakeRequested = false
    if (!initialized) {
      await recoverInterruptedJob()
      initialized = true
    }
    do {
      wakeRequested = false
      while (true) {
        const state = await changeState((current) => {
          const next = claimNext(current)
          if (next.activeId) running = { id: next.activeId, controller: new AbortController() }
          return next
        })
        const active = state.items.find((item) => item.id === state.activeId)
        if (!active || !running) break
        try {
          await runJob(active, running.controller.signal)
        } finally {
          running = undefined
        }
      }
    } while (wakeRequested)
  })().catch((error) => {
    console.error('MuseGlass queue could not continue', error)
  }).finally(() => {
    pumping = false
    if (wakeRequested) kickQueue()
  })
}

async function handle(message: WorkerMessage, sender: chrome.runtime.MessageSender) {
  switch (message.type) {
    case 'GET_STATE':
      return { ok: true, state: await readState() }
    case 'ADD_BATCH': {
      const { scores, invalid, duplicates } = parseBatch(message.input)
      let added = 0
      const state = await changeState((before) => {
        const after = enqueue(before, scores, { source: 'queued_url' })
        added = after.items.length - before.items.length
        return after
      })
      kickQueue()
      return { ok: true, state, added, invalid, duplicates: duplicates + scores.length - added }
    }
    case 'ADD_CURRENT': {
      const tab = await chrome.tabs.get(message.tabId)
      const score = tab.url && scoreUrl(tab.url)
      if (!score) throw new Error('Open a MuseScore score to capture the current tab.')
      let added = 0
      const state = await changeState((before) => {
        const after = enqueue(before, [score], { source: 'current_tab', tabId: message.tabId })
        added = after.items.length - before.items.length
        return after
      })
      kickQueue()
      return { ok: true, state, added }
    }
    case 'REMOVE':
      return { ok: true, state: await changeState((state) => removeItems(state, message.id)) }
    case 'CLEAR':
      return { ok: true, state: await changeState((state) => removeItems(state)) }
    case 'STOP': {
      const state = await changeState((current) => {
        if (running && current.activeId === running.id) {
          running.controller.abort(new JobFailure('STOPPED', 'Stopped by user.'))
        }
        return stopQueue(current)
      })
      return { ok: true, state }
    }
    case 'PAGE_PROGRESS': {
      const state = await readState()
      if (sender.tab?.id !== captureTab || captureTab === undefined || sender.frameId !== 0
        || state.activeId !== message.jobId) throw new Error('The capture job is no longer active.')

      const signal = running?.controller.signal
      if (!signal || running?.id !== message.jobId) throw new Error('The capture job is no longer active.')
      try {
        signal.throwIfAborted()
        const page = 'url' in message.page ? await downloadPublicPage(message.page, signal) : message.page
        signal.throwIfAborted()
        const stored = await compilerRequest({
          target: 'compiler', type: 'STORE_PAGE', jobId: message.jobId, page,
        })
        if (!stored?.ok) throw new Error(stored?.error ?? 'The PDF compiler did not respond.')
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(`Sheet page ${message.current} of ${message.total}: ${reason}`)
      }
      await changeState((current) => transition(current, message.jobId, 'capturing', {
        current: message.current, total: message.total,
      }))
      return { ok: true }
    }
  }
}

chrome.runtime.onMessage.addListener((message: WorkerMessage, sender, respond) => {
  if (message?.target !== 'worker') return
  if (sender.tab && message.type !== 'PAGE_PROGRESS' && !sender.url?.startsWith(chrome.runtime.getURL(''))) return
  void handle(message, sender).then(respond, (error: Error) => respond({ ok: false, error: error.message }))
  return true
})

chrome.runtime.onStartup.addListener(kickQueue)
kickQueue()
