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
    const name = (obj.customMetadata?.filename || key.split('/').pop()).replace(/"/g, '')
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

export default {
  async fetch(req, env) {
    const url = new URL(req.url)
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
    const key = decodeURIComponent(url.pathname.slice(1))
    if (!key.startsWith('delivery/')) return fail(404, 'Not found')

    if (req.method === 'GET' || req.method === 'HEAD') return serve(req, env, key, url)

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
        httpMetadata: { contentType: req.headers.get('content-type') || 'application/octet-stream' },
        customMetadata: { filename: url.searchParams.get('filename') || key.split('/').pop() },
      }
      const mpu = url.searchParams.get('mpu')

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
