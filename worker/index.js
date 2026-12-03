// Cloudflare Worker in front of the R2 bucket that stores client deliveries.
//  GET/HEAD /<key>            public read (range requests for video, ?download=1 forces save)
//  PUT  /<key>?exp&sig        single upload (≤ 95 MB)
//  POST /<key>?mpu=create     multipart start  → { uploadId }
//  PUT  /<key>?mpu=part&uploadId&n   multipart part → { partNumber, etag }
//  POST /<key>?mpu=complete&uploadId  body: { parts }
//  DELETE /<key>?exp&sig      delete
// Writes require sig = HMAC-SHA256(UPLOAD_SECRET, `${op}:${key}:${exp}`), issued by the
// Vercel admin API, so only you can upload/delete. Keys contain a random segment, so
// files can't be guessed.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, PUT, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Expose-Headers': 'ETag, Content-Length, Content-Range, Accept-Ranges',
  'Access-Control-Max-Age': '86400',
}
const enc = new TextEncoder()

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
const fail = (status, error) => json({ error }, status)

async function hmac(secret, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(msg))
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('')
}

function safeEqual(a = '', b = '') {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

async function serve(req, env, key, url) {
  const obj = await env.BUCKET.get(key, { range: req.headers, onlyIf: req.headers })
  if (!obj) return fail(404, 'Not found')
  const h = new Headers(CORS)
  obj.writeHttpMetadata(h)
  h.set('ETag', obj.httpEtag)
  h.set('Accept-Ranges', 'bytes')
  h.set('Cache-Control', 'public, max-age=31536000, immutable')
  if (url.searchParams.has('download')) {
    const asked = (url.searchParams.get('name') || '').replace(/[\\/:*?"<>|\r\n]+/g, '-').trim().slice(0, 200)
    const name = (asked || obj.customMetadata?.filename || key.split('/').pop()).replace(/"/g, '')
    h.set('Content-Disposition', `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`)
  }
  if (!('body' in obj)) return new Response(null, { status: 304, headers: h })

  let status = 200
  const r = obj.range
  if (req.headers.has('range') && r) {
    const isSuffix = r.suffix !== undefined
    const offset = isSuffix ? obj.size - r.suffix : r.offset ?? 0
    const length = isSuffix ? r.suffix : r.length ?? obj.size - offset
    h.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${obj.size}`)
    h.set('Content-Length', String(length))
    status = 206
  } else {
    h.set('Content-Length', String(obj.size))
  }
  return new Response(req.method === 'HEAD' ? null : obj.body, { status, headers: h })
}

// WebSocket upload: browsers squeeze parallel HTTP uploads into one connection, which
// Cloudflare caps at ~11 Mbps; each WebSocket gets its own connection (measured ~5x faster).
// Binary messages are streamed straight into R2 (no buffering/copying). The server acks
// written bytes so the client can keep a bounded amount in flight.
//   client → binary chunks …, then text "done"
//   server → {"ack": bytes} …, then {"ok": true, "size": n} or {"error": "…"}
function wsUpload(env, key, meta, size) {
  if (!Number.isSafeInteger(size) || size <= 0 || size > 5 * 1024 ** 3) return fail(400, 'Bad size')
  const [client, server] = Object.values(new WebSocketPair())
  server.accept()

  const { readable, writable } = new FixedLengthStream(size)
  const writer = writable.getWriter()
  const stored = env.BUCKET.put(key, readable, meta)
  let written = 0, lastAck = 0, chain = Promise.resolve(), failed = false
  const send = obj => { try { server.send(JSON.stringify(obj)) } catch {} }
  const abort = msg => {
    if (failed) return
    failed = true
    send({ error: msg })
    writer.abort(msg).catch(() => {})
    try { server.close(1011, 'upload failed') } catch {}
  }

  server.addEventListener('message', e => {
    chain = chain.then(async () => {
      if (failed) return
      if (typeof e.data === 'string') {
        if (e.data !== 'done') return
        if (written !== size) return abort(`Expected ${size} bytes, got ${written}`)
        await writer.close()
        const obj = await stored
        send({ ok: true, size: obj.size })
        server.close(1000, 'done')
        return
      }
      const chunk = new Uint8Array(e.data instanceof ArrayBuffer ? e.data : ArrayBuffer.isView(e.data) ? e.data.buffer : await e.data.arrayBuffer())
      if (written + chunk.byteLength > size) return abort('Too much data')
      await writer.write(chunk)
      written += chunk.byteLength
      if (written - lastAck >= 2 * 1024 * 1024 || written === size) { lastAck = written; send({ ack: written }) }
    }).catch(err => abort(err.message))
  })
  server.addEventListener('close', () => { if (written !== size) writer.abort('closed early').catch(() => {}) })
  server.addEventListener('error', () => abort('socket error'))

  return new Response(null, { status: 101, webSocket: client })
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url)
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
    const key = decodeURIComponent(url.pathname.slice(1))
    if (!key.startsWith('delivery/')) return fail(404, 'Not found')

    const isWs = req.headers.get('Upgrade') === 'websocket'
    if ((req.method === 'GET' || req.method === 'HEAD') && !isWs) return serve(req, env, key, url)

    // Everything else is a write: verify signature.
    const op = req.method === 'DELETE' ? 'del' : 'put'
    const exp = Number(url.searchParams.get('exp'))
    if (!env.UPLOAD_SECRET) return fail(500, 'Worker not configured')
    if (!exp || exp < Date.now() / 1000) return fail(403, 'Link expired')
    if (!safeEqual(await hmac(env.UPLOAD_SECRET, `${op}:${key}:${exp}`), url.searchParams.get('sig') || '')) {
      return fail(403, 'Bad signature')
    }

    try {
      if (req.method === 'DELETE') {
        await env.BUCKET.delete(key)
        return json({ ok: true })
      }

      const meta = {
        httpMetadata: { contentType: url.searchParams.get('ct') || req.headers.get('content-type') || 'application/octet-stream' },
        customMetadata: { filename: url.searchParams.get('filename') || key.split('/').pop() },
      }
      const mpu = url.searchParams.get('mpu')

      if (isWs) return wsUpload(env, key, meta, Number(url.searchParams.get('size')))

      if (!mpu && req.method === 'PUT') {
        const obj = await env.BUCKET.put(key, req.body, meta)
        return json({ ok: true, size: obj.size })
      }
      if (mpu === 'create' && req.method === 'POST') {
        const up = await env.BUCKET.createMultipartUpload(key, meta)
        return json({ uploadId: up.uploadId })
      }
      const uploadId = url.searchParams.get('uploadId')
      if (mpu === 'part' && req.method === 'PUT') {
        const part = await env.BUCKET.resumeMultipartUpload(key, uploadId).uploadPart(Number(url.searchParams.get('n')), req.body)
        return json(part)
      }
      if (mpu === 'complete' && req.method === 'POST') {
        const { parts } = await req.json()
        const obj = await env.BUCKET.resumeMultipartUpload(key, uploadId).complete(parts)
        return json({ ok: true, size: obj.size })
      }
      if (mpu === 'abort' && req.method === 'POST') {
        await env.BUCKET.resumeMultipartUpload(key, uploadId).abort()
        return json({ ok: true })
      }
      return fail(400, 'Unknown operation')
    } catch (e) {
      return fail(500, e.message)
    }
  },
}
