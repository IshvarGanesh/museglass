import type { CaptureResult, PageAsset, PageSource, Reply, WorkerMessage } from '../shared/model'
import { publicSheetUrl, readPageAsset, sheetPath } from '../shared/page-assets'
import { scoreUrl } from '../shared/score-url'

const viewerSelector = '#jmuse-scroller-component'
const sheetSlotSelector = [
  'img[src*="score_"]', 'img[srcset*="score_"]', 'img[data-src*="score_"]', 'img[alt^="Page " i]',
  '[data-page-index]', '[data-page-number]', '[aria-label^="Page " i]',
].join(', ')
const nonSheetSection = '#score-scroll-purchase, [data-exclude-page-guardian="true"]'
const recommendationSelector = [
  nonSheetSection, '[id*="recommend" i]', '[aria-label*="recommend" i]', '[data-testid*="recommend" i]', 'h2', 'h3', 'h4', '[role="heading"]',
].join(', ')
const recommendationTitle = /^(recommendations?|recommended(?:\s+(?:for you|scores|sheet music))?|you may also like|similar (?:scores|sheet music)|related (?:scores|sheet music)|more scores like this)\s*$/i
const pollInterval = 250
const scrollDelay = 750
const bottomWait = 20_000
const unnumberedSettle = 8_000
const viewerWait = 30_000
const maxPages = 2000
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function pageSource(img: HTMLImageElement): PageSource | null {
  const source = img.currentSrc || img.src
  if (!source || !img.complete || !img.naturalWidth || !img.getClientRects().length) return null
  if (img.closest(`[aria-hidden="true"], [hidden], [inert], ${nonSheetSection}`)) return null
  const url = new URL(source)
  if (!['http:', 'https:'].includes(url.protocol)) return null

  const match = sheetPath(url)
  if (!match) return null
  const index = Number(match[1])
  if (index >= maxPages) return null
  return { index, kind: match[2].toLowerCase() as PageSource['kind'], url: url.href }
}

function displayedPages(viewer: HTMLElement) {
  const pages = new Map<number, PageSource>()
  for (const img of viewer.querySelectorAll('img')) {
    const page = pageSource(img)
    if (page && (page.kind === 'svg' || !pages.has(page.index))) pages.set(page.index, page)
  }
  return [...pages.values()].sort((a, b) => a.index - b.index)
}

function siblingPlaceholders(viewer: HTMLElement, image: HTMLImageElement, total: number | undefined) {
  for (let wrapper = image.parentElement; wrapper && wrapper !== viewer; wrapper = wrapper.parentElement) {
    const { width, height } = wrapper.style
    if (!width || !height || !wrapper.classList.length) continue
    const resemblesPage = (node: Element | null): node is HTMLElement => node instanceof HTMLElement
      && node.tagName === wrapper.tagName && node.style.width === width && !!node.style.height
      && [...wrapper.classList].every((name) => node.classList.contains(name))
      && !node.matches(nonSheetSection)

    // MuseScore sizes these siblings before adding their lazy-loaded images.
    const siblings = [wrapper]
    for (let node = wrapper.previousElementSibling; resemblesPage(node); node = node.previousElementSibling) {
      siblings.unshift(node)
    }
    for (let node = wrapper.nextElementSibling; resemblesPage(node); node = node.nextElementSibling) {
      siblings.push(node)
    }
    if (siblings.length > 1) return siblings.slice(0, total ?? maxPages)
  }
  return []
}

function pageSlots(viewer: HTMLElement, total: number | undefined) {
  const slots: HTMLElement[] = []
  for (const node of viewer.querySelectorAll<HTMLElement>(sheetSlotSelector)) {
    if (!node.getClientRects().length || node.closest(`[hidden], [aria-hidden="true"], [inert], ${nonSheetSection}`)) continue

    let index: number | undefined
    if (node instanceof HTMLImageElement) {
      const source = node.currentSrc || node.getAttribute('src') || node.getAttribute('data-src')
      const match = source && sheetPath(new URL(source, location.href))
      if (match) index = Number(match[1])
    }
    const pageLabel = node.getAttribute('aria-label') || node.getAttribute('alt') || ''
    const numberedLabel = /^page\s+(\d+)(?:\s+of\s+\d+)?\s*$/i.exec(pageLabel)
    const pageIndex = node.getAttribute('data-page-index')
    const pageNumber = node.getAttribute('data-page-number') || numberedLabel?.[1]
    if (index === undefined && pageIndex !== null && /^\d+$/.test(pageIndex)) index = Number(pageIndex)
    if (index === undefined && pageNumber && /^\d+$/.test(pageNumber)) index = Number(pageNumber) - 1
    if (index !== undefined && index >= 0 && index < (total ?? maxPages)) slots.push(node)
  }
  const image = slots.find((node): node is HTMLImageElement => node instanceof HTMLImageElement && !!pageSource(node))
  const placeholders = image ? siblingPlaceholders(viewer, image, total) : []
  return placeholders.length > 1 ? placeholders : slots
}

function readPageCount(viewer: HTMLElement) {
  const attributes = ['data-page-count', 'data-total-pages', 'data-pages']
  for (const name of attributes) {
    const node = viewer.hasAttribute(name) ? viewer : viewer.querySelector(`[${name}]`)
    const count = Number(node?.getAttribute(name))
    if (Number.isInteger(count) && count > 0 && count <= maxPages) return count
  }

  const firstSheet = viewer.querySelector<HTMLImageElement>('img[src*="score_0."]')
  const altCount = Number(firstSheet?.alt.match(/\b1\s+of\s+(\d+)\s+pages?\s*$/i)?.[1])
  if (altCount > 0 && altCount <= maxPages) return altCount

  for (const label of document.querySelectorAll('dt, th, td, [role="rowheader"]')) {
    if (label.textContent?.trim() !== 'Pages') continue
    const count = Number(label.nextElementSibling?.textContent?.trim())
    if (Number.isInteger(count) && count > 0 && count <= maxPages) return count
  }

  const textCount = /(?:^|\n)[ \t]*Pages(?:[ \t]+|[ \t]*\n[ \t]*)(\d+)[ \t]*(?=\n|$)/i.exec(document.body?.innerText ?? '')
  const count = Number(textCount?.[1])
  return count > 0 && count <= maxPages ? count : undefined
}

function officialBadge() {
  const titled = document.querySelectorAll('[title="Official Score" i], [aria-label="Official Score" i]')
  if ([...titled].some((node) => node.getClientRects().length)) return true
  return [...document.querySelectorAll('span, div, p, strong')].some((node) =>
    node.childElementCount === 0 && /^Official Score$/i.test(node.textContent?.trim() ?? '') && node.getClientRects().length)
}

function isScrollable(node: HTMLElement) {
  return node.clientHeight > 0 && node.scrollHeight > node.clientHeight + 1
    && /^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)
}

function scrollerFor(viewer: HTMLElement, slots: HTMLElement[]) {
  if (isScrollable(viewer)) return viewer
  // Some viewer layouts put the scrollable viewport inside the viewer root.
  for (let node = slots[0]?.parentElement; node && node !== viewer; node = node.parentElement) {
    if (isScrollable(node)) return node
  }
  for (let node = viewer.parentElement; node; node = node.parentElement) {
    if (isScrollable(node)) return node
  }
  return document.scrollingElement ?? document.documentElement
}

function hasPendingSheet(viewer: HTMLElement, found: Map<number, PageSource>) {
  return [...viewer.querySelectorAll('img')].some((img) => {
    if (!img.getClientRects().length || img.closest('[hidden], [aria-hidden="true"], [inert]')) return false
    const match = sheetPath(new URL(img.currentSrc || img.src || location.href))
    if (match) return !found.has(Number(match[1]))
    return !img.naturalWidth && /^page\s+\d+\b/i.test(img.alt)
  })
}

function sheetBounds(viewer: HTMLElement, scroller: Element, slots: HTMLElement[]) {
  const documentScroll = scroller === document.scrollingElement
  const height = documentScroll ? window.innerHeight : scroller.clientHeight
  const maximum = Math.max(0, scroller.scrollHeight - height)
  const viewportTop = documentScroll ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop
  const rects = slots.map((slot) => slot.getBoundingClientRect())
  const top = Math.min(...rects.map((rect) => rect.top))
  let bottom = Math.max(...rects.map((rect) => rect.bottom))
  const reference = rects[0]

  // Some viewer containers also contain the recommendations feed. A feed heading
  // in the score column can further limit the sheet bounds when wrappers overlap.
  const scope = scroller.contains(viewer) ? scroller : viewer
  for (const node of scope.querySelectorAll<HTMLElement>(recommendationSelector)) {
    if (!node.getClientRects().length || slots.some((slot) => node.contains(slot))) continue
    const heading = node.matches('h2, h3, h4, [role="heading"]')
    if (heading && !recommendationTitle.test(node.textContent?.trim() ?? '')) continue
    const rect = node.getBoundingClientRect()
    const overlap = Math.min(reference.right, rect.right) - Math.max(reference.left, rect.left)
    if (rect.top > top && overlap > reference.width * 0.3) bottom = Math.min(bottom, rect.top)
  }

  const offset = scroller.scrollTop - viewportTop
  const end = Math.max(0, Math.min(maximum, Math.floor(offset + bottom - height)))
  // A one-page score can already fit in the viewport before its top reaches the top edge.
  const start = Math.min(end, Math.max(0, Math.floor(offset + top)))
  return { start, end }
}

function moveScroller(scroller: Element, top: number, positions: Map<Element, number>) {
  if (Math.abs(scroller.scrollTop - top) < 1) return
  if (!positions.has(scroller)) positions.set(scroller, scroller.scrollTop)
  scroller.scrollTo({ top, behavior: 'instant' })
}

async function loadScore(id: string, positions: Map<Element, number>, signal: AbortSignal): Promise<PageSource[]> {
  const found = new Map<number, PageSource>()
  const started = Date.now()
  const deadline = started + 210_000
  let viewer: HTMLElement | null = null
  let total: number | undefined
  let scroller: Element | undefined
  let nextScroll = 0
  let bottomSince: number | undefined
  let previousEnd = -1
  let retried = false

  while (Date.now() < deadline) {
    signal.throwIfAborted()
    const now = Date.now()
    if (scoreUrl(location.href)?.scoreId !== id) throw new Error('The tab navigated away during capture.')

    const mounted = document.querySelector<HTMLElement>(viewerSelector)
    if (mounted !== viewer) {
      viewer = mounted
      found.clear()
      total = undefined
      scroller = undefined
      bottomSince = undefined
      previousEnd = -1
      retried = false
    }

    const previousCount = found.size
    const previousTotal = total
    if (viewer) {
      total = readPageCount(viewer) ?? total
      for (const page of displayedPages(viewer)) {
        if (page.kind === 'svg' || found.get(page.index)?.kind !== 'svg') found.set(page.index, page)
      }
    }

    const pages = [...found.values()].sort((a, b) => a.index - b.index)
    const expected = total ?? pages.length
    const complete = expected > 0 && pages.length >= expected
      && pages.slice(0, expected).every((page, index) => page.index === index)
    if (total && complete) return pages.slice(0, total)

    const slots = viewer ? pageSlots(viewer, total) : []
    const pending = viewer && hasPendingSheet(viewer, found)
    if (!viewer || !slots.length) {
      // Fresh tabs can show an empty viewer before MuseScore mounts its sheet images.
      if (!found.size && now - started >= 7_000 && officialBadge()) break
      if (now - started >= viewerWait) break
      await sleep(pollInterval)
      continue
    }

    const viewport = scrollerFor(viewer, slots)
    const { start, end } = sheetBounds(viewer, viewport, slots)
    if (viewport !== scroller) {
      scroller = viewport
      moveScroller(scroller, start, positions)
      nextScroll = now + scrollDelay
      bottomSince = undefined
    }

    if (!found.size) {
      if (now - started >= viewerWait) break
      await sleep(pollInterval)
      continue
    }

    if (previousEnd !== end || previousCount !== found.size || previousTotal !== total) bottomSince = undefined
    previousEnd = end

    if (scroller.scrollTop < end - 1) {
      bottomSince = undefined
      if (now >= nextScroll) {
        const step = Math.max(40, Math.floor(scroller.clientHeight * 0.55))
        moveScroller(scroller, Math.min(end, scroller.scrollTop + step), positions)
        nextScroll = now + (retried ? 1_200 : scrollDelay)
      }
    } else {
      bottomSince ??= now
      const quietFor = now - bottomSince
      if (!total && complete && !pending && quietFor >= unnumberedSettle && !officialBadge()) return pages
      if (quietFor >= bottomWait) {
        if (retried || end <= start + 1) break
        retried = true
        moveScroller(scroller, start, positions)
        nextScroll = now + 1_200
        bottomSince = undefined
      }
    }

    await sleep(pollInterval)
  }

  throw new Error(total
    ? `MuseScore loaded ${[...found.keys()].filter((index) => index < total).length} of ${total} sheet pages. Try again once the score viewer finishes loading.`
    : 'MuseScore did not finish loading the complete score.')
}

async function fetchPage(page: PageSource, signal: AbortSignal): Promise<PageAsset | PageSource> {
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(700 * attempt)
    signal.throwIfAborted()

    let response: Response
    try {
      response = await fetch(page.url, {
        credentials: 'same-origin',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      })
    } catch (error) {
      signal.throwIfAborted()
      const publicUrl = publicSheetUrl(page)
      // A CDN image can render successfully even when the page origin cannot read its bytes.
      if (error instanceof TypeError && publicUrl && publicUrl.origin !== location.origin) return page
      lastError = error
      continue
    }

    if (response.ok) {
      try {
        return await readPageAsset(response, page)
      } catch (error) {
        lastError = error
        continue
      }
    }

    lastError = new Error(`MuseScore returned HTTP ${response.status}`)
    if (response.status !== 429 && response.status < 500) break
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError)
  throw new Error(`Sheet page ${page.index + 1} (${new URL(page.url).hostname}): ${reason}`)
}

async function capture(jobId: string, id: string, signal: AbortSignal): Promise<CaptureResult> {
  if (scoreUrl(location.href)?.scoreId !== id) {
    return { ok: false, error: { code: 'TAB_UNAVAILABLE', message: 'The tab navigated away from the requested score.' } }
  }

  const positions = new Map<Element, number>()
  let scoreLoaded = false
  try {
    const pages = await loadScore(id, positions, signal)
    const privacy = /(?:^|\n)\s*Privacy\s+([^\n]+)/i.exec(document.body?.innerText ?? '')?.[1]
    if (privacy && /^(private|unlisted|only you|(?:only )?(?:people|anyone) with (?:the|a) link)\b/i.test(privacy.trim())) {
      return { ok: false, error: { code: 'PAYWALL_RESTRICTED', message: 'This score is not listed as public.' } }
    }

    scoreLoaded = true

    for (const page of pages) {
      if (scoreUrl(location.href)?.scoreId !== id) {
        return { ok: false, error: { code: 'TAB_UNAVAILABLE', message: 'The tab navigated away during capture.' } }
      }
      const asset = await fetchPage(page, signal)
      signal.throwIfAborted()
      const progress: WorkerMessage = {
        target: 'worker', type: 'PAGE_PROGRESS', jobId, current: page.index + 1, total: pages.length, page: asset,
      }
      const result: Reply = await chrome.runtime.sendMessage(progress)
      if (!result.ok) throw new Error(result.error)
    }

    const title = document.querySelector('h1')?.textContent?.trim() || document.title.trim() || 'MuseScore'
    return { ok: true, title, total: pages.length }
  } catch (error) {
    if (signal.aborted) return { ok: false, error: { code: 'STOPPED', message: 'Stopped by user.' } }
    if (scoreUrl(location.href)?.scoreId !== id) {
      return { ok: false, error: { code: 'TAB_UNAVAILABLE', message: 'The tab navigated away during capture.' } }
    }
    const viewer = document.querySelector<HTMLElement>(viewerSelector)
    if (!scoreLoaded && (!viewer || !displayedPages(viewer).length) && officialBadge()) {
      return { ok: false, error: { code: 'PAYWALL_RESTRICTED', message: 'This Official Score has no accessible sheet pages.' } }
    }
    return {
      ok: false,
      error: {
        code: scoreLoaded ? 'CAPTURE_FAILED' : 'SCORE_UNAVAILABLE',
        message: error instanceof Error ? error.message : String(error),
      },
    }
  } finally {
    for (const [scroller, top] of positions) {
      if (scroller.isConnected) scroller.scrollTo({ top, behavior: 'instant' })
    }
  }
}

const scope = globalThis as typeof globalThis & { museGlassCaptureInstalled?: boolean }
if (!scope.museGlassCaptureInstalled) {
  scope.museGlassCaptureInstalled = true
  let active: { jobId: string; controller: AbortController } | undefined
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return
    if (message?.type === 'STOP_CAPTURE') {
      if (active?.jobId === message.jobId) active?.controller.abort()
      respond({ ok: true })
      return
    }
    if (message?.type !== 'CAPTURE_SCORE') return
    if (active) {
      respond({ ok: false, error: { code: 'CAPTURE_FAILED', message: 'This tab is already capturing a score.' } })
      return
    }
    const controller = new AbortController()
    active = { jobId: message.jobId, controller }
    void capture(message.jobId, message.scoreId, controller.signal).then((result) => {
      active = undefined
      respond(result)
    })
    return true
  })
}
