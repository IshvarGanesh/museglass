export function scoreUrl(input: string) {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    return null
  }

  const museScoreHost = url.hostname === 'musescore.com' || url.hostname.endsWith('.musescore.com')
  if (!museScoreHost || !['https:', 'http:'].includes(url.protocol)
    || url.username || url.password || url.port) return null

  const match = /^\/(?:user\/)?[^/]+\/scores\/(\d+)(?:\/[^/]+)?\/?$/.exec(url.pathname)
  if (!match) return null

  url.search = ''
  url.hash = ''
  url.pathname = url.pathname.replace(/\/$/, '')
  return { url: url.href, scoreId: match[1] }
}

export function parseBatch(input: string) {
  const scores = new Map<string, NonNullable<ReturnType<typeof scoreUrl>>>()
  const invalid: string[] = []
  let duplicates = 0

  for (const line of input.split(/\r?\n/)) {
    if (!line.trim()) continue
    const score = scoreUrl(line)
    if (!score) invalid.push(line.trim())
    else if (scores.has(score.scoreId)) duplicates++
    else scores.set(score.scoreId, score)
  }

  return { scores: [...scores.values()], invalid, duplicates }
}
