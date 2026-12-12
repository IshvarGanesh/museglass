import blobStream from 'blob-stream'
import PDFDocument from 'pdfkit/js/pdfkit.standalone.js'
import drawSvg from 'svg-to-pdfkit'
import type { PageAsset } from '../shared/model'

function svgLength(value?: string) {
  const match = /^([\d.]+)\s*(px|pt|mm|cm|in|pc)?$/i.exec(value?.trim() ?? '')
  if (!match) return undefined
  const unitScale = { px: 0.75, pt: 1, mm: 72 / 25.4, cm: 72 / 2.54, in: 72, pc: 12 }
  const unit = (match[2]?.toLowerCase() ?? 'px') as keyof typeof unitScale
  const points = Number(match[1]) * unitScale[unit]
  return Number.isFinite(points) && points > 0 ? points : undefined
}

function svgSize(svg: string): [number, number] {
  const root = /^(?:\s|<\?[^]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)*<svg\b([^>]*)>/i.exec(svg)?.[1]
  if (root === undefined) throw new Error('Invalid SVG sheet page.')
  const attr = (name: string) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])(.*?)\\1`, 'i').exec(root)?.[2]
  const width = svgLength(attr('width'))
  const height = svgLength(attr('height'))
  if (width && height) return [width, height]

  const box = attr('viewBox')?.trim().split(/[\s,]+/).map(Number)
  if (box?.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) {
    throw new Error('The SVG sheet page has no usable dimensions.')
  }
  const ratio = box[2] / box[3]
  return [width ?? (height ? height * ratio : box[2] * 0.75), height ?? (width ? width / ratio : box[3] * 0.75)]
}

function pngSize(base64: string): [number, number] {
  const header = atob(base64.slice(0, 32))
  if (header.length < 24 || !header.startsWith('\x89PNG\r\n\x1a\n') || header.slice(12, 16) !== 'IHDR') {
    throw new Error('Invalid PNG sheet page.')
  }
  const bytes = Uint8Array.from(header, (char) => char.charCodeAt(0))
  const view = new DataView(bytes.buffer)
  return [view.getUint32(16) * 0.75, view.getUint32(20) * 0.75]
}

export async function compilePdf(pages: PageAsset[], title = 'MuseScore'): Promise<Blob> {
  const sorted = [...pages].sort((a, b) => a.index - b.index)
  if (!sorted.length || sorted.some((page, index) => page.index !== index)) {
    throw new Error('The score must have one sheet page per index, starting at page 0.')
  }
  const sizes = sorted.map((page) => {
    const size = page.kind === 'svg' ? svgSize(page.data) : pngSize(page.data)
    if (size.some((dimension) => !Number.isFinite(dimension) || dimension <= 0 || dimension > 14400)) {
      throw new Error(`Invalid dimensions for sheet page ${page.index + 1}.`)
    }
    return size
  })

  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ autoFirstPage: false, margin: 0, info: { Title: title, Creator: 'MuseGlass' } })
    const stream = blobStream()
    stream.on('finish', () => resolve(stream.toBlob('application/pdf')))
    stream.on('error', reject)
    pdf.on('error', reject)
    pdf.pipe(stream)
    try {
      for (const [index, page] of sorted.entries()) {
        const [width, height] = sizes[index]
        pdf.addPage({ size: [width, height], margin: 0 })
        if (page.kind === 'svg') {
          drawSvg(pdf, page.data, 0, 0, {
            width, height,
            imageCallback: (href) => /^data:image\/(?:png|jpeg);base64,/i.test(href) ? href : '',
          })
        } else {
          pdf.image(`data:image/png;base64,${page.data}`, 0, 0, { width, height })
        }
      }
      pdf.end()
    } catch (error) {
      pdf.destroy()
      stream.destroy()
      reject(error)
    }
  })
}
