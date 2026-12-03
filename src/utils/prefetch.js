// Download whole review videos in the background so playback and seeking become instant
// (browsers only buffer a few seconds of a paused <video>). One file at a time, in order;
// the reel being watched can jump the queue. Skipped where memory/data is precious.

const MAX_BYTES = 600 * 1024 * 1024

export function canPrefetch() {
  const c = navigator.connection
  if (c?.saveData || /(^|-)2g$|^3g$/.test(c?.effectiveType || '')) return false
  if (navigator.deviceMemory && navigator.deviceMemory < 4) return false
  return true
}

let chain = Promise.resolve()

/** Queue a job; urgent jobs start immediately instead of waiting their turn. */
export function queueDownload(job, urgent) {
  if (urgent) return job()
  const run = chain.then(job, job)
  chain = run.catch(() => {})
  return run
}

/** Fetch the whole file into a Blob; onProgress(0..1). Resolves null if too big or aborted. */
export async function downloadFully(url, { signal, onProgress } = {}) {
  const res = await fetch(url, { signal })
  if (!res.ok || !res.body) return null
  const total = Number(res.headers.get('content-length')) || 0
  if (total > MAX_BYTES) { res.body.cancel(); return null }
  const reader = res.body.getReader()
  const chunks = []
  let got = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    got += value.length
    if (got > MAX_BYTES) { reader.cancel(); return null }
    if (total) onProgress?.(got / total)
  }
  return new Blob(chunks, { type: res.headers.get('content-type') || 'video/mp4' })
}
