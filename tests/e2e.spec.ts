import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect, test } from '@playwright/test'
import type { BrowserContext } from '@playwright/test'
import { sheetPng, sheetSvg } from './sheets'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = join(root, 'dist')
const longTitle = 'Nocturne in E-flat Major — Concert Arrangement for Solo Piano (Extended Edition with Performance Notes)'
const score = (id: number) => `https://musescore.com/user/123/scores/${id}`

type ScoreScroll = { id: number; hydrated: boolean; top: number; limit: number }

function hydratingScore(id: number) {
  const assetOrigin = id === 222 ? 'https://fixture-cdn.musescore.com' : ''
  return `<!doctype html>
    <h1>Fixture ${id}</h1>
    <div style="height:180px"></div>
    <div id="jmuse-scroller-component" style="height:180vh">Loading score…</div>
    <footer style="height:350vh">Recommendations</footer>
    ${id === 222 ? '<img src="/fixtures/unrelated-222.png" width="1" height="1">' : ''}
    <script>
      let hydrated = false;
      window.addEventListener('scroll', () => {
        const sheet = document.getElementById('sheet-pages');
        const limit = Math.floor(window.scrollY + (sheet?.getBoundingClientRect().bottom || 0) - innerHeight);
        void window.observeScoreScroll({ id: ${id}, hydrated, top: window.scrollY, limit });
        if (!hydrated || Math.abs(window.scrollY - limit) > 1) return;
        const placeholder = document.getElementById('next');
        if (!placeholder.firstElementChild) {
          const image = document.createElement('img');
          image.src = '${assetOrigin}/fixtures/${id}/score_1.png@0';
          image.style.cssText = 'position:absolute;bottom:0;left:0;width:160px;height:240px';
          placeholder.append(image);
        }
      });
      setTimeout(() => {
        document.getElementById('jmuse-scroller-component').outerHTML =
          '<div id="jmuse-scroller-component">'
          + '<section id="sheet-pages" style="height:calc(100vh + 160px);position:relative">'
          + '<div class="sheet-placeholder" style="width:160px;height:240px">'
          + '<img src="/fixtures/${id}/score_0.svg" alt="Fixture – 1 of 2 pages" width="160" height="240"></div>'
          + '<div class="sheet-placeholder" id="next" style="width:160px;height:calc(100vh - 80px)"></div>'
          + '</section><section aria-label="Recommended scores" style="height:200vh"><h2>Recommended scores</h2></section>'
          + '</div><p>Pages 2</p>';
        hydrated = true;
      }, 1900);
    </script>`
}

test.beforeAll(() => {
  execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' })
})

test('fits the popup and downloads a lazy-loaded batch sequentially', async ({}, testInfo) => {
  test.setTimeout(45_000)
  const profile = await mkdtemp(join(tmpdir(), 'museglass-e2e-'))
  let context: BrowserContext | undefined
  let releaseUnrelated: (() => void) | undefined
  try {
    const downloadsPath = join(profile, 'downloads')
    await mkdir(join(profile, 'Default'))
    await writeFile(join(profile, 'Default', 'Preferences'), JSON.stringify({
      download: { default_directory: downloadsPath, prompt_for_download: false },
    }))
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
      acceptDownloads: true,
      downloadsPath,
    })

    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const foregroundScores: string[] = []
    const scrolls: ScoreScroll[] = []
    let capturedWithUnrelatedRequestPending = false
    await context.exposeBinding('observeScoreScroll', (_source, event: ScoreScroll) => { scrolls.push(event) })
    const requests: number[] = []
    const slowScoreEvents: string[] = []
    let retriedPng = false
    const opened: number[] = []
    await context.route(/^https:\/\/(?:fixture-cdn\.)?musescore\.com\//, async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/fixtures/unrelated-222.png') {
        await new Promise<void>((resolve) => { releaseUnrelated = resolve })
        await route.fulfill({ contentType: 'image/png', body: Buffer.from(sheetPng, 'base64') }).catch(() => {})
        return
      }
      const match = /\/scores\/(\d+)$/.exec(path)
      if (match) {
        const id = Number(match[1])
        opened.push(id)
        const markup = id === 222 || id === 444 ? hydratingScore(id) : id === 333
          ? '<h1>Restricted arrangement</h1><span>Official Score</span><div id="jmuse-scroller-component"></div>'
          : `<h1>${id === 111 ? longTitle : `Fixture ${id}`}</h1>
            <div id="jmuse-scroller-component" style="height:320px;overflow-y:auto" data-page-count="2">
              <img src="/fixtures/${id}/score_0.svg" width="160" height="240">
              <div style="height:640px"></div>
              <img id="next" width="160" height="240" alt="Page 2">
            </div>
            <script>
              let lazyTimer;
              document.getElementById('jmuse-scroller-component').addEventListener('scroll', (event) => {
                const img = document.getElementById('next');
                if (img.hasAttribute('src')) return;
                clearTimeout(lazyTimer);
                const top = event.target.scrollTop;
                if (${id} === 111 ? top >= 320 && top < 520 : top > 520) {
                  lazyTimer = setTimeout(() => { img.src = '/fixtures/${id}/score_1.png'; }, 550);
                }
              });
            </script>`
        await route.fulfill({ contentType: 'text/html; charset=utf-8', body: markup })
        return
      }
      const fixture = /^\/fixtures\/(\d+)\/score_(\d+)\.(svg|png)(?:@\d+)?$/.exec(path)
      if (!fixture) {
        await route.fulfill({ status: 404 })
        return
      }
      requests.push(Number(fixture[1]))
      const slow = fixture[1] === '111'
      const render = route.request().resourceType() === 'image'
      if (render && fixture[2] === '0' && fixture[1] !== '444') {
        const selected = await worker.evaluate(async () => {
          const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
          return active?.url
        })
        foregroundScores.push(selected ?? '')
      }
      if (fixture[1] === '222' && fixture[2] === '0' && !render) {
        capturedWithUnrelatedRequestPending = !!releaseUnrelated
        releaseUnrelated?.()
        releaseUnrelated = undefined
      }
      if (slow && fixture[2] === '1' && render) {
        // Exceed the old four-second bottom wait before the later page renders.
        await new Promise((resolve) => setTimeout(resolve, 4_500))
        slowScoreEvents.push('page 2 rendered')
      }
      if (slow && !render) {
        slowScoreEvents.push(`capture page ${Number(fixture[2]) + 1}`)
        if (fixture[2] === '1' && !retriedPng) {
          retriedPng = true
          await route.fulfill({ status: 503 })
          return
        }
      }
      if (fixture[3] === 'svg') {
        await route.fulfill({ contentType: 'image/svg+xml', body: sheetSvg })
      } else {
        await route.fulfill({
          contentType: 'image/png',
          // An explicit mismatch preserves CORS enforcement with Playwright route fulfillment.
          headers: fixture[1] === '222' ? { 'access-control-allow-origin': 'https://unrelated.example' } : {},
          body: Buffer.from(sheetPng, 'base64'),
        })
      }
    })

    const extensionId = new URL(worker.url()).host
    const popup = await context.newPage()
    await popup.setViewportSize({ width: 380, height: 600 })
    const errors: string[] = []
    popup.on('pageerror', (error) => errors.push(error.message))
    popup.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    await popup.goto(`chrome-extension://${extensionId}/popup/index.html`)
    await expect(popup.getByRole('heading', { name: 'MuseGlass' })).toBeVisible()
    const installedVersion = await popup.evaluate(() => chrome.runtime.getManifest().version)
    await expect(popup.locator('.app-version')).toHaveText(`v${installedVersion}`)
    await expect(popup.getByRole('button', { name: 'Download Current Score' })).toBeDisabled()
    expect(await popup.locator('body').evaluate((body) => getComputedStyle(body).width)).toBe('380px')
    await expect(popup.locator('.shell')).toHaveCSS('border-top-left-radius', '0px')
    await expect(popup.locator('.shell')).toHaveCSS('background-image', /linear-gradient/)
    await expect(popup.locator('.panel').first()).toHaveCSS('border-top-left-radius', '22px')
    await expect.poll(() => popup.locator('.brand-icon').evaluate((logo) => (logo as HTMLImageElement).naturalWidth)).toBe(128)
    expect(await popup.locator('.glass').first().evaluate((card) => getComputedStyle(card).backdropFilter)).toMatch(/blur\(/)
    await popup.evaluate(() => {
      const phases: string[] = []
      Reflect.set(window, 'museGlassPhases', phases)
      chrome.runtime.onMessage.addListener((message) => {
        if (message.type !== 'STATE_UPDATED') return
        const job = message.state.items.find((item: { scoreId: string }) => item.scoreId === '111')
        if (job) phases.push(job.phase)
      })
    })

    await popup.getByLabel('Batch URLs').fill([score(111), score(222), score(333), score(111)].join('\n'))
    await popup.getByRole('button', { name: 'Add to Queue' }).click()
    await expect(popup.getByRole('status')).toHaveText('Added 3 scores. Skipped 1 duplicate.')
    const queue = popup.getByRole('region', { name: 'Queue' })
    await expect(queue.getByText('Done', { exact: true })).toHaveCount(2, { timeout: 20_000 })
    await expect(queue.getByText('Failed', { exact: true })).toHaveAttribute('title', /PAYWALL_RESTRICTED/, { timeout: 12_000 })
    expect(opened).toEqual([111, 222, 333])
    expect(foregroundScores).toEqual([score(111), score(222)])
    expect(capturedWithUnrelatedRequestPending).toBe(true)
    const queuedScrolls = scrolls.filter(({ id }) => id === 222)
    expect(queuedScrolls.some(({ hydrated, top, limit }) => hydrated && Math.abs(top - limit) <= 1)).toBe(true)
    expect(queuedScrolls.every(({ hydrated, top, limit }) => hydrated && top <= limit + 1)).toBe(true)
    expect([...new Set(requests)]).toEqual([111, 222])
    expect(requests.lastIndexOf(111)).toBeLessThan(requests.indexOf(222))
    expect(slowScoreEvents).toEqual(['page 2 rendered', 'capture page 1', 'capture page 2', 'capture page 2'])
    const phases = await popup.evaluate(() => Reflect.get(window, 'museGlassPhases') as string[])
    expect([...new Set(phases)]).toEqual(['queued', 'opening', 'scrolling', 'capturing', 'compiling', 'done'])

    const title = queue.getByText(longTitle, { exact: true })
    await expect(title).toHaveAttribute('title', longTitle)
    expect(await title.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
    for (const width of [380, 320]) {
      await popup.setViewportSize({ width, height: 600 })
      const layout = await popup.locator('.shell').evaluate((shell) => {
        const { left, right } = shell.getBoundingClientRect()
        const panel = shell.querySelector('.panel')!.getBoundingClientRect()
        const clipped = [...shell.querySelectorAll('.panel, .status-chip, .queue-list, .queue-row, .pill, button')]
          .filter((element) => {
            const bounds = element.getBoundingClientRect()
            return bounds.left < left || bounds.right > right
          })
          .map((element) => element.className)
        return {
          clipped, shellLeft: left, shellRight: right,
          left: panel.left - left, right: right - panel.right, docWidth: document.documentElement.scrollWidth,
        }
      })
      expect(layout.clipped).toEqual([])
      expect(layout.shellLeft).toBe(0)
      expect(layout.shellRight).toBe(width)
      expect(layout.left).toBeCloseTo(layout.right, 0)
      expect(layout.docWidth).toBe(width)
    }
    await popup.setViewportSize({ width: 380, height: 600 })
    await popup.locator('body').screenshot({ path: testInfo.outputPath('popup.png'), animations: 'disabled' })

    const downloads = await popup.evaluate(() => chrome.downloads.search({ state: 'complete' }))
    expect(downloads).toHaveLength(2)
    for (const download of downloads) {
      const pdf = await readFile(download.filename)
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
      expect(pdf.toString('latin1')).toMatch(/\/Count 2\b/)
    }
    expect(await popup.evaluate(async () => (await chrome.tabs.query({ url: '*://musescore.com/*' })).length)).toBe(0)

    const currentPage = await context.newPage()
    await currentPage.goto(score(444))
    await expect(currentPage.locator('#jmuse-scroller-component img').first()).toBeVisible()
    const currentButton = popup.getByRole('button', { name: 'Download Current Score' })
    await expect(currentButton).toBeEnabled()
    await currentButton.click()
    await expect(queue.getByText('Done', { exact: true })).toHaveCount(3, { timeout: 15_000 })
    expect(currentPage.isClosed()).toBe(false)
    const directScrolls = scrolls.filter(({ id }) => id === 444)
    expect(directScrolls.some(({ hydrated, top, limit }) => hydrated && Math.abs(top - limit) <= 1)).toBe(true)
    expect(directScrolls.every(({ hydrated, top, limit }) => hydrated && top <= limit + 1)).toBe(true)

    await popup.getByRole('button', { name: 'Remove score 333' }).click()
    await expect(queue.getByText('Failed', { exact: true })).toHaveCount(0)
    await popup.getByRole('button', { name: 'Clear queue' }).click()
    await expect(queue.getByText('No scores in the queue.')).toBeVisible()
    expect(errors).toEqual([])

    await popup.getByLabel('Batch URLs').fill([score(111), score(222)].join('\n'))
    await popup.getByRole('button', { name: 'Add to Queue' }).click()
    await expect(popup.getByRole('region', { name: 'Active capture' })).toBeVisible()
    await popup.getByRole('button', { name: 'Stop all downloads' }).click()
    await expect(queue.getByText('Stopped', { exact: true })).toHaveCount(2)
    await expect(popup.getByRole('region', { name: 'Active capture' })).toHaveCount(0)
    await expect.poll(() => popup.evaluate(async () =>
      (await chrome.tabs.query({ url: '*://musescore.com/*' })).map(({ url }) => url),
    )).toEqual([score(444)])
    expect(opened.slice(-2)).not.toEqual([111, 222])
    expect(await popup.evaluate(async () => (await chrome.downloads.search({ state: 'complete' })).length)).toBe(3)
  } finally {
    releaseUnrelated?.()
    await context?.close()
    await rm(profile, { recursive: true, force: true })
  }
})
