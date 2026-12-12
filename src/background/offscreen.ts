import type { CompilerMessage, Reply } from '../shared/model'

const documentPath = 'offscreen/offscreen.html'
let creating: Promise<void> | undefined

async function ensureOffscreen() {
  creating ??= (async () => {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      documentUrls: [chrome.runtime.getURL(documentPath)],
    })
    if (!contexts.length) {
      await chrome.offscreen.createDocument({
        url: documentPath,
        reasons: [chrome.offscreen.Reason.BLOBS],
        justification: 'Assemble score pages and provide a PDF Blob URL to Chrome Downloads.',
      })
    }
  })().finally(() => { creating = undefined })
  await creating
}

export async function compilerRequest<T = object>(message: CompilerMessage): Promise<Reply<T>> {
  await ensureOffscreen()
  return chrome.runtime.sendMessage(message)
}

export function releasePdf(jobId: string) {
  return chrome.runtime.sendMessage({ target: 'compiler', type: 'RELEASE', jobId }).catch(() => {})
}
