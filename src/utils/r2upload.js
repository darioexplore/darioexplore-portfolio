// Upload a File/Blob to R2 through the delivery worker using a signed URL from the admin API.
// ≤ 95 MB: one PUT. Larger (videos): 50 MB parts, 3 at a time, each retried twice.

const SINGLE_MAX = 95 * 1024 * 1024
const PART = 50 * 1024 * 1024

function send(method, url, body, { onProgress, contentType } = {}) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open(method, url)
    if (contentType) x.setRequestHeader('Content-Type', contentType)
    if (onProgress) x.upload.onprogress = e => onProgress(e.loaded)
    x.onload = () => {
      let data = {}
      try { data = JSON.parse(x.responseText || '{}') } catch {}
      x.status < 300 ? resolve(data) : reject(new Error(data.error || `Upload failed (${x.status})`))
    }
    x.onerror = () => reject(new Error('Network error, check your connection'))
    x.send(body)
  })
}

async function retry(fn, tries = 3) {
  for (let i = 1; ; i++) {
    try { return await fn() } catch (e) { if (i >= tries) throw e; await new Promise(r => setTimeout(r, 1000 * i)) }
  }
}

export async function uploadFile({ putUrl }, blob, onProgress) {
  const contentType = blob.type || 'application/octet-stream'
  if (blob.size <= SINGLE_MAX) {
    return retry(() => send('PUT', putUrl, blob, { contentType, onProgress: l => onProgress?.(l / blob.size) }))
  }

  const { uploadId } = await send('POST', `${putUrl}&mpu=create`, null, { contentType })
  const id = encodeURIComponent(uploadId)
  const count = Math.ceil(blob.size / PART)
  const loaded = new Array(count).fill(0)
  const parts = new Array(count)
  let next = 0
  const worker = async () => {
    while (next < count) {
      const i = next++
      const part = await retry(() => send('PUT', `${putUrl}&mpu=part&uploadId=${id}&n=${i + 1}`, blob.slice(i * PART, (i + 1) * PART), {
        onProgress: l => { loaded[i] = l; onProgress?.(loaded.reduce((a, b) => a + b, 0) / blob.size) },
      }))
      parts[i] = { partNumber: part.partNumber, etag: part.etag }
    }
  }
  try {
    await Promise.all([worker(), worker(), worker()])
  } catch (e) {
    send('POST', `${putUrl}&mpu=abort&uploadId=${id}`).catch(() => {})
    throw e
  }
  return send('POST', `${putUrl}&mpu=complete&uploadId=${id}`, JSON.stringify({ parts }), { contentType: 'application/json' })
}
