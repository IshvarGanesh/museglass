import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { compilePdf } from '../src/offscreen/compiler'
import { sheetPng, sheetSvg } from './sheets'

describe('PDF compiler', () => {
  it('compiles SVG and PNG in index order with the expected page dimensions', async () => {
    const pdf = await compilePdf([
      { index: 1, kind: 'png', data: sheetPng },
      { index: 0, kind: 'svg', data: sheetSvg },
    ], 'Mixed score')
    const contents = Buffer.from(await pdf.arrayBuffer()).toString('latin1')
    expect(pdf.type).toBe('application/pdf')
    expect(contents.startsWith('%PDF-')).toBe(true)
    expect(contents).toMatch(/\/Count 2\b/)
    expect(contents.indexOf('/MediaBox [0 0 120 180]')).toBeGreaterThan(0)
    expect(contents.indexOf('/MediaBox [0 0 120 180]')).toBeLessThan(contents.indexOf('/MediaBox [0 0 0.75 0.75]'))
    expect(contents).toMatch(/\/Subtype \/Image\b/)
  })

  it('keeps SVG-only pages vector-based', async () => {
    const pdf = await compilePdf([{ index: 0, kind: 'svg', data: sheetSvg }])
    const contents = Buffer.from(await pdf.arrayBuffer()).toString('latin1')
    expect(contents.startsWith('%PDF-')).toBe(true)
    expect(contents).not.toMatch(/\/Subtype \/Image\b/)
    const streams = [...contents.matchAll(/\/Filter \/FlateDecode[\s\S]*?stream\n([\s\S]*?)\nendstream/g)]
    const drawing = streams.map(([, data]) => inflateSync(Buffer.from(data, 'latin1')).toString()).join('\n')
    expect(drawing).toContain('10 20 m')
    expect(drawing).toContain('150 20 l')
  })

  it('rejects missing pages and malformed dimensions', async () => {
    await expect(compilePdf([{ index: 1, kind: 'svg', data: sheetSvg }])).rejects.toThrow('starting at page 0')
    await expect(compilePdf([{ index: 0, kind: 'svg', data: '<svg />' }])).rejects.toThrow('dimensions')
  })
})
