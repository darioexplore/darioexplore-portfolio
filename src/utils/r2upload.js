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

// Fast path: one WebSocket per file = its own connection (HTTP uploads share one capped
// connection). Streams 512 KB chunks, keeps ≤ 16 MB unacknowledged in flight.
const WS_CHUNK = 512 * 1024
const WS_WINDOW = 16 * 1024 * 1024

function wsUpload(putUrl, blob, onProgress) {
  return new Promise((resolve, reject) => {
    const contentType = blob.type || 'application/octet-stream'
    const ws = new WebSocket(`${putUrl.replace(/^http/, 'ws')}&size=${blob.size}&ct=${encodeURIComponent(contentType)}`)
    ws.binaryType = 'arraybuffer'
    let acked = 0, opened = false, settled = false, wake = null
    const finish = (fn, v) => { if (!settled) { settled = true; fn(v) } }
    const timer = setTimeout(() => { if (!opened) { ws.close(); finish(reject, Object.assign(new Error('WebSocket unavailable'), { fallback: true })) } }, 8000)

    ws.onmessage = e => {
      let msg = {}
      try { msg = JSON.parse(e.data) } catch {}
      if (msg.ack) { acked = msg.ack; onProgress?.(acked / blob.size); wake?.() }
      if (msg.ok) finish(resolve, msg)
      if (msg.error) finish(reject, new Error(msg.error))
    }
    ws.onerror = () => finish(reject, Object.assign(new Error('Connection lost'), { fallback: !opened }))
    ws.onclose = () => { wake?.(); finish(reject, Object.assign(new Error('Upload interrupted'), { fallback: !opened })) }
    ws.onopen = async () => {
      opened = true
      clearTimeout(timer)
      try {
        for (let off = 0; off < blob.size; off += WS_CHUNK) {
          while (off - acked > WS_WINDOW && !settled) await new Promise(r => { wake = r })
          if (settled) return
          ws.send(await blob.slice(off, off + WS_CHUNK).arrayBuffer())
        }
        ws.send('done')
      } catch (err) {
        finish(reject, err)
      }
    }
  })
}

export async function uploadFile({ putUrl }, blob, onProgress) {
  const contentType = blob.type || 'application/octet-stream'
  if (typeof WebSocket !== 'undefined' && blob.size > 0) {
    try {
      return await wsUpload(putUrl, blob, onProgress)
    } catch (e) {
      // ponytail: WebSocket blocked or dropped → retry the whole file over plain HTTP (slower, ~11 Mbps)
      console.warn('[upload] WebSocket path failed, using HTTP:', e.message)
      onProgress?.(0)
    }
  }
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
