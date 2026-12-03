// End-to-end check of worker/index.js + api/_delivery.js signing.
// Start the worker first: cd worker && echo UPLOAD_SECRET=local-test-secret > .dev.vars && npx wrangler dev --local --port 8799
// Run: node scripts/test-r2-worker.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
process.env.R2_WORKER_URL = 'http://localhost:8799'
process.env.R2_UPLOAD_SECRET = 'local-test-secret'
process.env.KV_REST_API_URL ||= 'https://example.invalid'; process.env.KV_REST_API_TOKEN ||= 'x'
const { signUpload, signedUrl, deleteFiles } = await import('../api/_delivery.js')
const md5 = b => createHash('md5').update(b).digest('hex')

// 1. small photo, single PUT, original filename preserved on download
const photo = Buffer.alloc(3_000_000, 7)
const p = signUpload('tok123', 'orig', 'Kimpton HK 41.jpg')
assert.equal((await fetch(p.putUrl, { method: 'PUT', body: photo, headers: { 'Content-Type': 'image/jpeg' } })).status, 200)
let r = await fetch(p.url)
assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/jpeg'); assert.equal(md5(Buffer.from(await r.arrayBuffer())), md5(photo))
r = await fetch(p.url + '?download=1')
assert.match(r.headers.get('content-disposition'), /attachment; filename="Kimpton HK 41.jpg"/); await r.arrayBuffer()
r = await fetch(p.url + '?download=1&name=' + encodeURIComponent('Renamed: final/v2.jpg')) // custom download name
assert.match(r.headers.get('content-disposition'), /filename="Renamed- final-v2.jpg"/); await r.arrayBuffer()

// 2. bad / expired signatures rejected
assert.equal((await fetch(p.putUrl.replace(/sig=\w/, 'sig=0'), { method: 'PUT', body: 'x' })).status, 403)
assert.equal((await fetch(p.url, { method: 'PUT', body: 'x' })).status, 403)
assert.equal((await fetch(p.url, { method: 'DELETE' })).status, 403)

// 3. 120 MB video via multipart (same code path as the browser uploader, minus XHR)
const video = Buffer.alloc(120 * 1024 * 1024); for (let i = 0; i < video.length; i += 4096) video[i] = i % 251
const v = signUpload('tok123', 'video', 'reel.mp4')
const { uploadId } = await (await fetch(`${v.putUrl}&mpu=create`, { method: 'POST', headers: { 'Content-Type': 'video/mp4' } })).json()
const PART = 50 * 1024 * 1024, parts = []
for (let i = 0; i * PART < video.length; i++) {
  parts.push(await (await fetch(`${v.putUrl}&mpu=part&uploadId=${encodeURIComponent(uploadId)}&n=${i + 1}`, { method: 'PUT', body: video.subarray(i * PART, (i + 1) * PART) })).json())
}
r = await fetch(`${v.putUrl}&mpu=complete&uploadId=${encodeURIComponent(uploadId)}`, { method: 'POST', body: JSON.stringify({ parts: parts.map(({ partNumber, etag }) => ({ partNumber, etag })) }) })
assert.equal((await r.json()).size, video.length)

// 4. range request (what video players do)
r = await fetch(v.url, { headers: { Range: 'bytes=100-1099' } })
assert.equal(r.status, 206); assert.equal(r.headers.get('content-range'), `bytes 100-1099/${video.length}`)
assert.equal(md5(Buffer.from(await r.arrayBuffer())), md5(video.subarray(100, 1100)))
r = await fetch(v.url, { headers: { Range: 'bytes=-500' } })
assert.equal(r.status, 206); assert.equal(md5(Buffer.from(await r.arrayBuffer())), md5(video.subarray(-500)))

// 5. delete
await deleteFiles([p.url, v.url, 'https://other.example/not-ours.jpg'])
assert.equal((await fetch(p.url)).status, 404); assert.equal((await fetch(v.url)).status, 404)
console.log('R2 worker: single + multipart upload, filename download, range reads, auth rejections, delete: all passed')

// 6. WebSocket upload path (what the browser uses first)
{
  const { uploadFile } = await import('../src/utils/r2upload.js')
  for (const size of [300_000, 25 * 1024 * 1024 + 123]) {
    const buf = Buffer.alloc(size); for (let i = 0; i < size; i += 997) buf[i] = (i * 7) % 256
    const s = signUpload('tok123', 'orig', 'ws photo.jpg'); let last = 0
    const res = await uploadFile(s, new Blob([buf], { type: 'image/jpeg' }), p => { last = p })
    assert.equal(res.ok, true); assert.equal(res.size, size); assert.equal(last, 1)
    const r = await fetch(s.url); assert.equal(r.headers.get('content-type'), 'image/jpeg')
    assert.equal(md5(Buffer.from(await r.arrayBuffer())), md5(buf), `ws upload of ${size} bytes is byte-identical`)
    await deleteFiles([s.url])
  }
  // wrong declared size → rejected, nothing stored
  const s = signUpload('tok123', 'orig', 'bad.jpg')
  const err = await new Promise(res => {
    const ws = new WebSocket(`${s.putUrl.replace(/^http/, 'ws')}&size=10`)
    ws.binaryType = 'arraybuffer'
    ws.onopen = () => { ws.send(new Uint8Array(5)); ws.send('done') }
    ws.onmessage = e => res(JSON.parse(e.data))
  })
  assert.match(err.error, /Expected 10 bytes, got 5/)
  assert.equal((await fetch(s.url)).status, 404)
  // bad signature → handshake refused
  const refused = await new Promise(res => { const ws = new WebSocket(`${s.putUrl.replace(/^http/, 'ws').replace(/sig=\w/, 'sig=0')}&size=5`); ws.onopen = () => res(false); ws.onerror = () => res(true) })
  assert.equal(refused, true)
  console.log('R2 worker WebSocket path: small + 25 MB byte-identical, progress, size check, signature check: all passed')
}
