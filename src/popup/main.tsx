import { ArrowDownToLine, FileMusic, Globe2, ListPlus, LoaderCircle, Plus, Square, Trash2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Phase, QueueItem, QueueState, Reply, WorkerMessage } from '../shared/model'
import { scoreUrl } from '../shared/score-url'
import './styles.css'

const version = chrome.runtime.getManifest().version

const isActive = (item: QueueItem) => !['queued', 'done', 'error', 'stopped'].includes(item.phase)

const phaseText: Record<Phase, string> = {
  queued: 'Waiting in queue…',
  opening: 'Opening score…',
  scrolling: 'Loading sheet pages…',
  capturing: 'Capturing sheet pages…',
  compiling: 'Stitching PDF…',
  done: 'PDF downloaded',
  error: 'Capture failed',
  stopped: 'Stopped',
}

type AddResult = { added: number; invalid?: string[]; duplicates?: number }

function ActiveCard({ item }: { item: QueueItem }) {
  const percentage = item.total ? Math.round(item.current * 100 / item.total) : 0
  const stage = item.phase === 'capturing' && item.total
    ? `Capturing page ${item.current} of ${item.total}…` : phaseText[item.phase]

  return (
    <section className="glass active-card" aria-label="Active capture">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="status-dot live" aria-hidden="true" />
          <h2 className="truncate" title={item.title || item.url}>
            {item.title || `Score ${item.scoreId}`}
          </h2>
        </div>
        <span className="percentage">{percentage}%</span>
      </div>
      <div
        className="progress"
        role="progressbar"
        aria-label="Pages captured"
        aria-valuenow={percentage}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="progress-fill" style={{ width: `${Math.max(percentage, 5)}%` }} />
      </div>
      <p className="muted capture-stage" aria-live="polite">{stage}</p>
    </section>
  )
}

function QueueRow({ item, remove }: { item: QueueItem; remove: () => void }) {
  const active = isActive(item)
  const label = active ? 'Downloading' : ({
    queued: 'Queued', done: 'Done', error: 'Failed', stopped: 'Stopped',
  }[item.phase as 'queued' | 'done' | 'error' | 'stopped'])
  return (
    <li className="queue-row">
      <span className="queue-icon" aria-hidden="true"><FileMusic size={16} /></span>
      <span className="queue-title" title={item.title || item.url}>
        {item.title || `Score ${item.scoreId}`}
      </span>
      <span tabIndex={item.error ? 0 : undefined} className={`pill ${active ? 'downloading' : item.phase}`}
        aria-label={item.error ? `Failed. ${item.error.message}` : undefined}
        title={item.error ? `${item.error.code} · ${item.error.message}` : undefined}>
        {label}
      </span>
      {active
        ? <LoaderCircle size={15} className="queue-spinner muted animate-spin motion-reduce:animate-none" aria-hidden="true" />
        : <button className="icon-button" type="button" onClick={remove} aria-label={`Remove score ${item.scoreId}`}><X size={14} /></button>}
      {item.error && <p className="queue-error error-text">{item.error.message}</p>}
    </li>
  )
}

function App() {
  const [queue, setQueue] = useState<QueueState>({ activeId: null, items: [] })
  const [current, setCurrent] = useState<{ id: number; title?: string }>()
  const [batch, setBatch] = useState('')
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>()
  const [busy, setBusy] = useState(false)
  const active = queue.items.find((item) => item.id === queue.activeId)

  useEffect(() => {
    let mounted = true
    let broadcastReceived = false
    let tabVersion = 0
    const update = (message: { type?: string; state?: QueueState }) => {
      if (message.type !== 'STATE_UPDATED' || !message.state) return
      broadcastReceived = true
      setQueue(message.state)
    }
    const refreshTab = () => {
      const version = ++tabVersion
      void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
        if (!mounted || version !== tabVersion) return
        setCurrent(tab?.id !== undefined && tab.url && scoreUrl(tab.url)
          ? { id: tab.id, title: tab.title } : undefined)
      }).catch(() => {})
    }

    chrome.runtime.onMessage.addListener(update)
    chrome.tabs.onActivated.addListener(refreshTab)
    chrome.tabs.onUpdated.addListener(refreshTab)
    refreshTab()
    const request: WorkerMessage = { target: 'worker', type: 'GET_STATE' }
    void chrome.runtime.sendMessage(request).then((response: Reply<{ state: QueueState }>) => {
      if (mounted && !broadcastReceived && response.ok) setQueue(response.state)
    }).catch((error: Error) => {
      if (mounted) setNotice({ text: error.message, error: true })
    })

    return () => {
      mounted = false
      chrome.runtime.onMessage.removeListener(update)
      chrome.tabs.onActivated.removeListener(refreshTab)
      chrome.tabs.onUpdated.removeListener(refreshTab)
    }
  }, [])

  async function send<T = object>(request: WorkerMessage, onSuccess?: (result: T) => void) {
    setBusy(true)
    setNotice(undefined)
    try {
      const result: Reply<T> = await chrome.runtime.sendMessage(request)
      if (!result.ok) throw new Error(result.error)
      onSuccess?.(result)
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : String(error), error: true })
    } finally {
      setBusy(false)
    }
  }

  function addBatch(event: React.FormEvent) {
    event.preventDefault()
    void send<AddResult>({ target: 'worker', type: 'ADD_BATCH', input: batch }, ({ added, invalid = [], duplicates = 0 }) => {
      setBatch(invalid.join('\n'))
      const summary = [
        added ? `Added ${added} ${added === 1 ? 'score' : 'scores'}.` : '',
        duplicates ? `Skipped ${duplicates} ${duplicates === 1 ? 'duplicate' : 'duplicates'}.` : '',
        invalid.length ? `Check ${invalid.length} invalid ${invalid.length === 1 ? 'URL' : 'URLs'}.` : '',
      ].filter(Boolean).join(' ')
      setNotice({ text: summary, error: !!invalid.length })
    })
  }

  return (
    <main className="shell">
      <header className="masthead">
        <div className="brand">
          <img className="brand-icon" src="/icons/museglass-128.png" width={46} height={46} alt="" />
          <div className="min-w-0">
            <h1>MuseGlass</h1>
            <p className="muted tagline">Sheet music to PDF <span className="app-version">v{version}</span></p>
          </div>
        </div>
        <div className={`status-chip ${active ? 'working' : ''}`}>
          <span className={`status-dot ${active ? 'live' : ''}`} aria-hidden="true" />
          {active ? 'Working' : 'Ready'}
        </div>
      </header>

      <section className="glass panel" aria-labelledby="current-heading">
        <div className="panel-heading">
          <span className="heading-icon" aria-hidden="true"><Globe2 size={17} /></span>
          <div className="min-w-0">
            <h2 id="current-heading">Current Tab</h2>
            <p className="muted current-description truncate" title={current?.title}>
              {current ? current.title || 'MuseScore score detected' : 'Open a MuseScore score to capture it here.'}
            </p>
          </div>
        </div>
        <button className="button primary" disabled={!current || busy} type="button"
          onClick={() => current && void send<AddResult>({ target: 'worker', type: 'ADD_CURRENT', tabId: current.id },
            (result) => { if (!result.added) setNotice({ text: 'This score is already in the queue.' }) })}>
          {active ? <ListPlus size={15} /> : <ArrowDownToLine size={15} />}
          {active ? 'Add Current Tab to Queue' : 'Download Current Score'}
        </button>
      </section>

      <form className="glass panel" onSubmit={addBatch}>
        <label htmlFor="batch" className="panel-heading">
          <span className="heading-icon" aria-hidden="true"><ListPlus size={18} /></span>
          Batch URLs
        </label>
        <textarea id="batch" value={batch} onChange={(event) => setBatch(event.target.value)} rows={3}
          spellCheck={false} placeholder="Paste one MuseScore score URL per line" />
        <button className="button secondary" disabled={busy || !batch.trim()} type="submit">
          <Plus size={16} /> Add to Queue
        </button>
      </form>

      {notice && <p role="status" className={`notice ${notice.error ? 'error-text' : ''}`}>{notice.text}</p>}
      {active && <ActiveCard item={active} />}

      <section className="queue" aria-labelledby="queue-heading">
        <div className="queue-heading">
          <div className="flex min-w-0 items-center gap-2">
            <h2 id="queue-heading">Queue</h2>
            {!!queue.items.length && <span className="queue-count">{queue.items.length}</span>}
          </div>
          <div className="flex items-center gap-1">
            {(active || queue.items.some((item) => item.phase === 'queued')) &&
              <button className="clear-button stop-button" disabled={busy} type="button" aria-label="Stop all downloads"
                onClick={() => void send({ target: 'worker', type: 'STOP' })}>
                <Square size={11} fill="currentColor" /> Stop
              </button>}
            {queue.items.some((item) => item.id !== queue.activeId) &&
              <button className="clear-button" disabled={busy} type="button"
                onClick={() => void send({ target: 'worker', type: 'CLEAR' })}>
                <Trash2 size={13} /> Clear queue
              </button>}
          </div>
        </div>
        {queue.items.length
          ? <ul className="glass queue-list">
              {queue.items.map((item) => <QueueRow key={item.id} item={item}
                remove={() => void send({ target: 'worker', type: 'REMOVE', id: item.id })} />)}
            </ul>
          : <p className="empty muted">No scores in the queue.</p>}
      </section>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
