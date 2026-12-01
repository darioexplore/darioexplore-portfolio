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
