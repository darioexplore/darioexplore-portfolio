// Shared helpers for /api/delivery/*. Underscore prefix = not deployed as a function.
import { Redis } from '@upstash/redis'

export const redis = new Redis({
  url: process.env.KV_REST_API_URL,
  token: process.env.KV_REST_API_TOKEN,
})

export const K = {
  index: 'dlv:index',                    // set of gallery tokens
  gallery: t => `dlv:g:${t}`,            // JSON meta
  items: t => `dlv:items:${t}`,          // hash id -> JSON item
  claimed: t => `dlv:claimed:${t}`,      // set of claimed item ids
  comments: t => `dlv:c:${t}`,           // hash id -> JSON comment
  approvals: t => `dlv:ok:${t}`,         // hash `${itemId}:${nameKey}` -> JSON { itemId, name, at }
  people: t => `dlv:people:${t}`,
  docs: t => `dlv:docs:${t}`,            // hash id -> JSON { id, name, url, size, createdAt } (invoices etc.)        // hash nameKey -> JSON { name, email, at } (admin-only)
}

export function isAdmin(req) {
  const auth = req.headers.authorization || ''
  const pw = auth.startsWith('Bearer ') ? auth.slice(7) : null
  return !!pw && !!process.env.ADMIN_PASSWORD && pw === process.env.ADMIN_PASSWORD
}

const parse = v => (typeof v === 'string' ? JSON.parse(v) : v)
export const nameKey = n => String(n || '').trim().toLowerCase().replace(/\s+/g, ' ')

// itemId -> [{ name, at, key }] (also reads the older one-approval-per-item format)
export function groupApprovals(hash) {
  const out = {}
  for (const [key, raw] of Object.entries(hash || {})) {
    const a = parse(raw)
    const itemId = a.itemId || key.split(':')[0]
    ;(out[itemId] ||= []).push({ name: a.name, at: a.at, key })
  }
  for (const list of Object.values(out)) list.sort((x, y) => x.at - y.at)
  return out
}

// Final when every required approver approved; with no list, any approval counts.
export function approvalState(list = [], approvers = []) {
  const done = new Set(list.map(a => nameKey(a.name)))
  const waiting = approvers.filter(n => !done.has(nameKey(n)))
  return { final: approvers.length ? waiting.length === 0 : list.length > 0, waiting, count: list.length }
}

export async function loadGallery(token) {
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(token || '')) return null
  const meta = await redis.get(K.gallery(token))
  if (!meta) return null
  const [itemsHash, claimed, commentsHash, approvalsHash, peopleHash, docsHash] = await Promise.all([
    redis.hgetall(K.items(token)),
    redis.smembers(K.claimed(token)),
    redis.hgetall(K.comments(token)),
    redis.hgetall(K.approvals(token)),
    redis.hgetall(K.people(token)),
    redis.hgetall(K.docs(token)),
  ])
  const items = Object.values(itemsHash || {}).map(parse)
    .sort((a, b) => (a.version ?? 0) - (b.version ?? 0) || a.name.localeCompare(b.name, undefined, { numeric: true }))
  const comments = Object.values(commentsHash || {}).map(parse)
    .sort((a, b) => a.t - b.t || a.createdAt - b.createdAt)
  const approvals = groupApprovals(approvalsHash)
  const people = Object.values(peopleHash || {}).map(parse).sort((a, b) => a.at - b.at)
  const docs = Object.values(docsHash || {}).map(parse).sort((a, b) => a.createdAt - b.createdAt)
  return { meta: parse(meta), items, claimed: claimed || [], comments, approvals, people, docs }
}

// What a client is allowed to see: full-res URLs only for already-claimed photos.
// ponytail: originals are public blobs behind unguessable random-suffix URLs that are
// never sent before a claim. Upgrade path: private Blob store + presigned GET URLs.
export const isVideo = i => !!i.url
export const reelOf = i => i.reel || 'main' // videos uploaded before reels existed form one reel

export function publicView({ meta, items, claimed, comments, approvals, docs = [] }) {
  const allowDownload = meta.allowDownload !== false // view-only projects never expose originals
  const claimedSet = new Set(allowDownload ? claimed : [])
  const photos = items.filter(i => !isVideo(i)).map(i => ({
    id: i.id, name: i.name, preview: i.preview, thumb: i.thumb || i.preview, w: i.w, h: i.h,
    ...(claimedSet.has(i.id) ? { download: i.download } : {}),
  }))
  const allowVideoDownload = meta.allowVideoDownload === true // videos are view-only unless enabled
  const videos = items.filter(isVideo).map(i => ({
    id: i.id, name: i.name, url: i.url, reel: reelOf(i), version: i.version, createdAt: i.createdAt, fps: i.fps,
    ...(allowVideoDownload ? { download: `${i.master || i.url}?download=1` } : {}),
  }))
  return {
    type: meta.type,
    title: meta.title,
    client: meta.client,
    limit: meta.limit,
    allowDownload,
    allowVideoDownload,
    cover: meta.cover && !items.some(i => i.id === meta.coverId && isVideo(i)) ? meta.cover : photos[0]?.preview || null,
    coverThumb: photos.find(p => p.preview === meta.cover)?.thumb || null, // lighter cover for phones
    highlights: (meta.highlights || []).map(id => photos.find(p => p.id === id)?.preview).filter(Boolean),
    reelThumbs: meta.reelThumbs || {},
    reelNames: meta.reelNames || {},
    docs: docs.map(d => ({
      id: d.id, name: d.name, size: d.size, createdAt: d.createdAt, download: `${d.url}?download=1&name=${encodeURIComponent(d.name)}`,
      invoice: !!d.invoice, ...(d.invoice ? { paid: !!d.paid, paidAt: d.paidAt } : {}),
    })),
    claimed,
    photos,
    videos,
    items: photos, // older client bundles read `items` for photo galleries
    comments,
    approvals,
    approvers: meta.approvers || [],
  }
}

// All-or-nothing claim: adds ids only if the total stays within the limit.
// Returns new claimed count, or -1 when the limit would be exceeded.
export const CLAIM_LUA = `
local new = 0
for i = 2, #ARGV do
  if redis.call('SISMEMBER', KEYS[1], ARGV[i]) == 0 then new = new + 1 end
end
if redis.call('SCARD', KEYS[1]) + new > tonumber(ARGV[1]) then return -1 end
for i = 2, #ARGV do redis.call('SADD', KEYS[1], ARGV[i]) end
return redis.call('SCARD', KEYS[1])
`

// ── Cloudflare R2 (via worker/index.js) ──────────────────────
import { createHmac, randomBytes } from 'node:crypto'
const R2_URL = (process.env.R2_WORKER_URL || '').replace(/\/$/, '')
const encodeKey = key => key.split('/').map(encodeURIComponent).join('/')

export function signedUrl(op, key, ttlSec = 12 * 3600) {
  if (!R2_URL || !process.env.R2_UPLOAD_SECRET) throw new Error('File storage not configured (R2_WORKER_URL / R2_UPLOAD_SECRET)')
  const exp = Math.floor(Date.now() / 1000) + ttlSec
  const sig = createHmac('sha256', process.env.R2_UPLOAD_SECRET).update(`${op}:${key}:${exp}`).digest('hex')
  return `${R2_URL}/${encodeKey(key)}?exp=${exp}&sig=${sig}`
}

// New random, unguessable key for an upload; returns where to PUT and the public URL.
export function signUpload(token, kind, name) {
  const safe = String(name || 'file').replace(/[^\w.\-]+/g, '_').slice(0, 120)
  const key = `delivery/${token}/${kind}/${randomBytes(12).toString('base64url')}/${safe}`
  return {
    putUrl: `${signedUrl('put', key)}&filename=${encodeURIComponent(String(name || safe).slice(0, 200))}`,
    url: `${R2_URL}/${encodeKey(key)}`,
  }
}

// Deletes files we stored in R2 (other URLs, e.g. old Vercel Blob ones, are skipped).
export async function deleteFiles(urls) {
  const keys = urls.filter(u => R2_URL && u?.startsWith(R2_URL + '/'))
    .map(u => decodeURIComponent(new URL(u).pathname.slice(1)))
  for (let i = 0; i < keys.length; i += 20) {
    await Promise.all(keys.slice(i, i + 20).map(k => fetch(signedUrl('del', k, 300), { method: 'DELETE' }).catch(() => {})))
  }
}

// ── Video annotations ──
const COLORS = ['#E53935', '#FFD400', '#FFFFFF', '#00C2FF']
const num01 = n => Math.round(Math.min(1, Math.max(0, Number(n) || 0)) * 1000) / 1000

// Drawing = up to 200 strokes, 2000 points each, normalized 0..1 coords.
export function cleanDrawing(d) {
  if (!Array.isArray(d) || !d.length) return null
  const out = d.slice(0, 200).map(st => ({
    c: COLORS.includes(st?.c) ? st.c : COLORS[0],
    w: Math.min(0.03, Math.max(0.001, Number(st?.w) || 0.004)),
    p: (Array.isArray(st?.p) ? st.p : []).slice(0, 2000).map(pt => [num01(pt?.[0]), num01(pt?.[1])]),
  })).filter(st => st.p.length)
  return out.length ? out : null
}


// Remember who took part (name + optional email) so Dario can update everyone later.
export async function rememberPerson(token, name, email) {
  const key = nameKey(name)
  if (!key) return
  const clean = String(email || '').trim().slice(0, 200)
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)
  const prev = parse(await redis.hget(K.people(token), key) || 'null')
  if (prev && (!valid || prev.email === clean)) return
  await redis.hset(K.people(token), { [key]: JSON.stringify({ name: String(name).trim().slice(0, 60), email: valid ? clean : prev?.email || '', at: prev?.at || Date.now() }) })
}

// ── Email to Dario (Resend). No-op until RESEND_API_KEY + NOTIFY_EMAIL are set. ──
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export async function notifyDario({ subject, lines, link }) {
  const key = process.env.RESEND_API_KEY, to = process.env.NOTIFY_EMAIL
  if (!key || !to) return false
  const html = `<div style="font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:#0E0C0B">
    ${lines.map(l => `<p style="margin:0 0 10px">${esc(l)}</p>`).join('')}
    ${link ? `<p style="margin:18px 0 0"><a href="${esc(link)}" style="background:#C0392B;color:#fff;padding:10px 16px;text-decoration:none;display:inline-block">Open delivery</a></p>` : ''}
  </div>`
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'Delivery <onboarding@resend.dev>', to: [to], subject, html }),
      signal: AbortSignal.timeout(5000),
    })
    if (!r.ok) console.error('[notify] resend', r.status, await r.text())
    return r.ok
  } catch (e) {
    console.error('[notify]', e.message)
    return false
  }
}
