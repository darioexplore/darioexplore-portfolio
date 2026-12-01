// Public client endpoint: view gallery, claim photos, leave video comments.
import { randomUUID } from 'node:crypto'
import { redis, K, loadGallery, publicView, CLAIM_LUA, cleanDrawing, nameKey, rememberPerson, groupApprovals, approvalState, notifyDario } from '../_delivery.js'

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
    await rememberPerson(req.query.token, comment.name, req.body.email)
    return res.status(201).json(comment)
  }

  if (action === 'approve') {
    if (g.meta.type !== 'video') return res.status(400).json({ error: 'Not a video review' })
    const { itemId } = req.body
    const name = String(req.body.name ?? '').trim().slice(0, 60)
    if (!g.items.some(i => i.id === itemId)) return res.status(400).json({ error: 'Unknown video' })
    if (!name) return res.status(400).json({ error: 'Please add your name to approve' })
    const key = `${itemId}:${nameKey(name)}`
    const approval = { itemId, name, at: Date.now() }
    await redis.hset(K.approvals(req.query.token), { [key]: JSON.stringify(approval) })
    await rememberPerson(req.query.token, name, req.body.email)

    // Email Dario: who approved, which version, and whether it's now final.
    const idx = g.items.findIndex(i => i.id === itemId)
    const label = `V${g.items[idx].version ?? idx + 1}`
    const list = groupApprovals(await redis.hgetall(K.approvals(req.query.token)))[itemId]
    const state = approvalState(list, g.meta.approvers || [])
    const already = (g.approvals[itemId] || []).some(a => a.key === key)
    if (!already) {
      await notifyDario({
        subject: state.final && (g.meta.approvers || []).length
          ? `✓ Final approval: ${g.meta.title} ${label}`
          : `✓ ${name} approved ${g.meta.title} ${label}`,
        lines: [
          `${name}${g.meta.client ? ` (${g.meta.client})` : ''} approved ${label} of "${g.meta.title}".`,
          state.final
            ? ((g.meta.approvers || []).length ? 'All required approvers have now approved. This version is final.' : 'This version is approved.')
            : `Still waiting for: ${state.waiting.join(', ')}.`,
          `Approved by so far: ${list.map(a => a.name).join(', ')}.`,
        ],
        link: `https://${req.headers.host || 'www.darioexplore.com'}/delivery/admin`,
      })
    }
    return res.json({ ...approval, key })
  }

  return res.status(400).json({ error: 'Unknown action' })
}
