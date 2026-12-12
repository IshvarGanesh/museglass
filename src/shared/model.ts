export type Phase = 'queued' | 'opening' | 'scrolling' | 'capturing' | 'compiling' | 'done' | 'error' | 'stopped'

export type JobError = {
  code: 'PAYWALL_RESTRICTED' | 'SCORE_UNAVAILABLE' | 'TAB_UNAVAILABLE' | 'CAPTURE_FAILED'
    | 'PDF_FAILED' | 'DOWNLOAD_FAILED' | 'INTERRUPTED' | 'STOPPED'
  message: string
}

export type JobSource = { source: 'current_tab'; tabId: number } | { source: 'queued_url' }

export type QueueItem = JobSource & {
  id: string
  url: string
  scoreId: string
  title?: string
  phase: Phase
  current: number
  total: number
  error?: JobError
}

export type QueueState = { items: QueueItem[]; activeId: string | null }

export type PageAsset = { index: number; kind: 'svg' | 'png'; data: string }

export type PageSource = Pick<PageAsset, 'index' | 'kind'> & { url: string }

export type CaptureResult = { ok: true; title: string; total: number } | { ok: false; error: JobError }

export type WorkerMessage = { target: 'worker' } & (
  | { type: 'GET_STATE' }
  | { type: 'ADD_CURRENT'; tabId: number }
  | { type: 'ADD_BATCH'; input: string }
  | { type: 'REMOVE'; id: string }
  | { type: 'CLEAR' }
  | { type: 'STOP' }
  | { type: 'PAGE_PROGRESS'; jobId: string; current: number; total: number; page: PageAsset | PageSource }
)

export type CompilerMessage = { target: 'compiler'; jobId: string } & (
  | { type: 'STORE_PAGE'; page: PageAsset }
  | { type: 'COMPILE'; title: string; total: number }
  | { type: 'RELEASE' }
)

export type Reply<T = object> = ({ ok: true } & T) | { ok: false; error: string }
