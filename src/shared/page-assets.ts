import type { PageAsset, PageSource } from './model'

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10]

export function sheetPath(url: URL) {
  return /\/score_(\d+)\.(svg|png)(?:(?:@|%40)\d+)?$/i.exec(url.pathname)
}

export function publicSheetUrl(page: PageSource): URL | null {
  let url: URL
  try {
    url = new URL(page.url)
  } catch {
    return null
  }

  const match = sheetPath(url)
  const museScoreHost = url.hostname === 'musescore.com' || url.hostname.endsWith('.musescore.com')
  if (url.protocol !== 'https:' || !museScoreHost || url.username || url.password || url.port
    || !match || Number(match[1]) !== page.index || match[2].toLowerCase() !== page.kind) return null
  return url
}

export async function readPageAsset(response: Response, { index, kind }: PageSource): Promise<PageAsset> {
  if (kind === 'svg') {
    const data = await response.text()
    if (!/<svg\b/i.test(data)) throw new Error('The server did not return an SVG image.')
    return { index, kind, data }
  }

  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!pngSignature.every((byte, position) => bytes[position] === byte)) {
    throw new Error('The server did not return a PNG image.')
  }

  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 16_384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16_384))
  }
  return { index, kind, data: btoa(binary) }
}
