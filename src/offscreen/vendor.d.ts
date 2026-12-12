declare module 'pdfkit/js/pdfkit.standalone.js' {
  const PDFDocument: typeof import('pdfkit')
  export default PDFDocument
}

declare module 'svg-to-pdfkit' {
  export default function drawSvg(
    pdf: PDFKit.PDFDocument,
    svg: string,
    x: number,
    y: number,
    options: { width: number; height: number; imageCallback: (href: string) => string },
  ): void
}

declare module 'blob-stream' {
  import { Writable } from 'node:stream'
  export default function blobStream(): Writable & { toBlob(type: string): Blob }
}
