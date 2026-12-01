// Public client endpoint: view gallery, claim photos, leave video comments.
import { randomUUID } from 'node:crypto'
import { redis, K, loadGallery, publicView, CLAIM_LUA } from '../_delivery.js'

const COLORS = ['#E53935', '#FFD400', '#FFFFFF', '#00C2FF']
const num01 = n => Math.round(Math.min(1, Math.max(0, Number(n) || 0)) * 1000) / 1000

// Drawing = up to 200 strokes, 2000 points each, normalized 0..1 coords.
function cleanDrawing(d) {
  if (!Array.isArray(d) || !d.length) return null
  const out = d.slice(0, 200).map(st => ({
    c: COLORS.includes(st?.c) ? st.c : COLORS[0],
    w: Math.min(0.03, Math.max(0.001, Number(st?.w) || 0.004)),
    p: (Array.isArray(st?.p) ? st.p : []).slice(0, 2000).map(pt => [num01(pt?.[0]), num01(pt?.[1])]),
  })).filter(st => st.p.length)
  return out.length ? out : null
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Robots-Tag', 'noindex')
  const g = await loadGallery(req.query.token)
  if (!g) return res.status(404).json({ error: 'Not found' })

  if (req.method === 'GET') return res.json(publicView(g))
  if (req.method !== 'POST') return res.status(405).end()

  const { action } = req.body ?? {}

  if (action === 'claim') {
    if (g.meta.type !== 'photos') return res.status(400).json({ error: 'Not a photo gallery' })
    const valid = new Set(g.items.map(i => i.id))
    const ids = [...new Set(req.body.ids ?? [])].filter(id => valid.has(id))
    if (!ids.length) return res.status(400).json({ error: 'No photos selected' })
    const limit = g.meta.limit > 0 ? g.meta.limit : 1e9
    const count = await redis.eval(CLAIM_LUA, [K.claimed(req.query.token)], [String(limit), ...ids])
    if (count === -1) {
      return res.status(409).json({ error: `This gallery allows ${g.meta.limit} downloads. Fewer remain than selected.` })
    }
    return res.json(publicView(await loadGallery(req.query.token)))
  }

  if (action === 'comment') {
    if (g.meta.type !== 'video') return res.status(400).json({ error: 'Not a video review' })
    const { name, text, drawing, parentId } = req.body
    let { itemId, t } = req.body
    if (parentId) { // reply: inherits video + timestamp from the comment it answers
      const parent = g.comments.find(c => c.id === parentId && !c.parentId)
      if (!parent) return res.status(400).json({ error: 'Comment not found' })
      itemId = parent.itemId; t = parent.t
    }
    if (!g.items.some(i => i.id === itemId)) return res.status(400).json({ error: 'Unknown video' })
    const clean = s => String(s ?? '').trim()
    if (!clean(text) || clean(text).length > 2000) return res.status(400).json({ error: 'Comment must be 1–2000 characters' })
    const comment = {
      id: randomUUID(),
      itemId,
      t: Math.max(0, Number(t) || 0),
      name: clean(name).slice(0, 60) || 'Client',
      text: clean(text),
      createdAt: Date.now(),
      resolved: false,
      ...(parentId ? { parentId } : {}),
      ...(!parentId && cleanDrawing(drawing) ? { drawing: cleanDrawing(drawing) } : {}),
    }
    await redis.hset(K.comments(req.query.token), { [comment.id]: JSON.stringify(comment) })
    return res.status(201).json(comment)
  }

  return res.status(400).json({ error: 'Unknown action' })
}
