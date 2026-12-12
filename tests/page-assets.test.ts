import { describe, expect, it } from 'vitest'
import { publicSheetUrl, readPageAsset } from '../src/shared/page-assets'
import { sheetPng, sheetSvg } from './sheets'

const sheet = { index: 1, kind: 'svg', url: 'https://cdn1.musescore.com/assets/score_1.svg?v=2' } as const

describe('public sheet asset downloads', () => {
  it('allows an HTTPS MuseScore asset matching the discovered page', () => {
    expect(publicSheetUrl(sheet)?.href).toBe(sheet.url)
  })

  it('recognizes MuseScore page size suffixes in PNG filenames', () => {
    const png = { index: 0, kind: 'png', url: 'https://musescore.com/assets/score_0.png@0?no-cache=123' } as const
    expect(publicSheetUrl(png)?.href).toBe(png.url)
    expect(publicSheetUrl({ ...png, url: png.url.replace('@0', '@other') })).toBeNull()
  })

  it.each([
    'https://musescore.com.example.com/assets/score_1.svg',
    'https://user@cdn1.musescore.com/assets/score_1.svg',
    'https://cdn1.musescore.com/private/account',
    'https://cdn1.musescore.com/assets/score_2.svg',
    'https://cdn1.musescore.com/assets/score_1.png',
    'http://cdn1.musescore.com/assets/score_1.svg',
  ])('rejects an out-of-scope URL %s', (url) => {
    expect(publicSheetUrl({ ...sheet, url })).toBeNull()
  })

  it('validates SVG and PNG bytes before forwarding them to the compiler', async () => {
    await expect(readPageAsset(new Response(sheetSvg), sheet)).resolves.toMatchObject({ data: sheetSvg })
    const png = { ...sheet, kind: 'png' } as const
    const bytes = Uint8Array.from(atob(sheetPng), (character) => character.charCodeAt(0))
    await expect(readPageAsset(new Response(bytes), png)).resolves.toMatchObject({ data: sheetPng })
    await expect(readPageAsset(new Response('<html>Connection challenge</html>'), sheet)).rejects.toThrow('SVG')
    await expect(readPageAsset(new Response('<html>Connection challenge</html>'), png)).rejects.toThrow('PNG')
  })
})
