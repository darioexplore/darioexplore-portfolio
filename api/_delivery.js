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
}

export function isAdmin(req) {
  const auth = req.headers.authorization || ''
  const pw = auth.startsWith('Bearer ') ? auth.slice(7) : null
  return !!pw && !!process.env.ADMIN_PASSWORD && pw === process.env.ADMIN_PASSWORD
}

const parse = v => (typeof v === 'string' ? JSON.parse(v) : v)

export async function loadGallery(token) {
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(token || '')) return null
  const meta = await redis.get(K.gallery(token))
  if (!meta) return null
  const [itemsHash, claimed, commentsHash] = await Promise.all([
    redis.hgetall(K.items(token)),
    redis.smembers(K.claimed(token)),
    redis.hgetall(K.comments(token)),
  ])
  const items = Object.values(itemsHash || {}).map(parse)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  const comments = Object.values(commentsHash || {}).map(parse)
    .sort((a, b) => a.t - b.t || a.createdAt - b.createdAt)
  return { meta: parse(meta), items, claimed: claimed || [], comments }
}

// What a client is allowed to see: full-res URLs only for already-claimed photos.
// ponytail: originals are public blobs behind unguessable random-suffix URLs that are
// never sent before a claim. Upgrade path: private Blob store + presigned GET URLs.
export function publicView({ meta, items, claimed, comments }) {
  const claimedSet = new Set(claimed)
  return {
    type: meta.type,
    title: meta.title,
    client: meta.client,
    limit: meta.limit,
    cover: meta.type === 'photos' ? meta.cover || items[0]?.preview || null : null,
    claimed,
    items: items.map(i => meta.type === 'photos'
      ? { id: i.id, name: i.name, preview: i.preview, w: i.w, h: i.h,
          ...(claimedSet.has(i.id) ? { download: i.download } : {}) }
      : { id: i.id, name: i.name, url: i.url }),
    comments: meta.type === 'video' ? comments : [],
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
