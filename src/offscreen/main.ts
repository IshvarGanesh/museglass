import type { CompilerMessage, PageAsset } from '../shared/model'
import { compilePdf } from './compiler'

const pagesByJob = new Map<string, Map<number, PageAsset>>()
const urlsByJob = new Map<string, string>()

async function receive(message: CompilerMessage) {
  const { jobId } = message
  switch (message.type) {
    case 'STORE_PAGE': {
      const pages = pagesByJob.get(jobId) ?? new Map<number, PageAsset>()
      pages.set(message.page.index, message.page)
      pagesByJob.set(jobId, pages)
      return { ok: true }
    }
    case 'COMPILE': {
      const pages = pagesByJob.get(jobId)
      try {
        if (pages?.size !== message.total) throw new Error('Some score pages did not reach the PDF compiler.')
        const pdf = await compilePdf([...pages.values()], message.title)
        const url = URL.createObjectURL(pdf)
        urlsByJob.set(jobId, url)
        return { ok: true, url }
      } finally {
        pagesByJob.delete(jobId)
      }
    }
    case 'RELEASE': {
      pagesByJob.delete(jobId)
      const url = urlsByJob.get(jobId)
      if (url) URL.revokeObjectURL(url)
      urlsByJob.delete(jobId)
      return { ok: true }
    }
  }
}

chrome.runtime.onMessage.addListener((message: CompilerMessage, sender, respond) => {
  if (message?.target !== 'compiler' || sender.id !== chrome.runtime.id || sender.tab) return
  void receive(message).then(respond, (error: Error) => respond({ ok: false, error: error.message }))
  return true
})
