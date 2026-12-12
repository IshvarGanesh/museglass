import type { PageSource } from '../shared/model'
import { publicSheetUrl, readPageAsset } from '../shared/page-assets'

export async function downloadPublicPage(page: PageSource, signal: AbortSignal) {
  const url = publicSheetUrl(page)
  if (!url) throw new Error('The image URL is outside MuseGlass’s public MuseScore scope.')

  const response = await fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  })
  if (!response.ok) throw new Error(`MuseScore’s image server returned HTTP ${response.status}.`)
  return readPageAsset(response, page)
}
