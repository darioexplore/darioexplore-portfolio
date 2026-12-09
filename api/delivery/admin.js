// Admin endpoint for deliveries. Auth: "Authorization: Bearer <ADMIN_PASSWORD>".
import { randomBytes, randomUUID } from 'node:crypto'
import { redis, K, isAdmin, loadGallery, signUpload, deleteFiles, cleanDrawing, groupApprovals, approvalState, isVideo, reelOf } from '../_delivery.js'

const approverList = v => (Array.isArray(v) ? v : String(v || '').split(','))
  .map(n => String(n).trim().slice(0, 60)).filter(Boolean).slice(0, 10)
const parse = v => (typeof v === 'string' ? JSON.parse(v) : v)
const coverOf = item => item.preview || item.url || null
const blobUrls = item => [item.preview, item.thumb, item.original, item.url, item.master].filter(Boolean)

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' })

  try {
    if (req.method === 'GET') {
      if (req.query.token) {
        const g = await loadGallery(req.query.token)
        return g ? res.json(g) : res.status(404).json({ error: 'Not found' })
      }
      const tokens = (await redis.smembers(K.index)) || []
      const list = await Promise.all(tokens.map(async token => {
        const [meta, count, claimed, comments, docsHash] = await Promise.all([
          redis.get(K.gallery(token)),
          redis.hlen(K.items(token)),
          redis.scard(K.claimed(token)),
          redis.hlen(K.comments(token)),
          redis.hgetall(K.docs(token)),
        ])
        let approval = null, photoCount = count, reelCount = 0
        if (meta && count > 0) {
          const [itemsHash, okHash] = await Promise.all([redis.hgetall(K.items(token)), redis.hgetall(K.approvals(token))])
          const items = Object.values(itemsHash || {}).map(parse)
          const videos = items.filter(isVideo)
          photoCount = items.length - videos.length
          const reels = Object.values(videos.reduce((m, v) => ((m[reelOf(v)] ||= []).push(v), m), {}))
          reelCount = reels.length
          if (reels.length) {
            const okByItem = groupApprovals(okHash)
            const states = reels.map(versions => {
              const latest = versions.reduce((a, b) => ((b.version ?? 0) >= (a.version ?? 0) ? b : a))
              return { version: latest.version ?? versions.length, ...approvalState(okByItem[latest.id], meta.approvers || []) }
            })
            approval = {
              ...states[0], // single-reel summary (older cards)
              final: states.every(x => x.final),
              approvedReels: states.filter(x => x.final).length,
              reels: states.length,
              count: states.reduce((n, x) => n + x.count, 0),
              waiting: [...new Set(states.flatMap(x => x.waiting))],
            }
          }
        }
        if (!meta) return null
        let cover = meta.cover
        if (!cover && count > 0) {
          const [, fields] = await redis.hscan(K.items(token), 0, { count: 2 })
          const item = fields?.[1] && parse(fields[1])
          cover = item ? coverOf(item) : null
        }
        const docList = Object.values(docsHash || {}).map(parse)
        const unpaidCount = docList.filter(d => d.invoice && !d.paid).length
        return { ...meta, cover, count, photoCount, reelCount, docCount: docList.length, unpaidCount, claimedCount: claimed, commentCount: comments, approval }
      }))
      return res.json(list.filter(Boolean).sort((a, b) => b.createdAt - a.createdAt))
    }

    if (req.method !== 'POST') return res.status(405).end()
    const b = req.body ?? {}
    const token = b.token

    switch (b.action) {
      case 'create': {
        const type = ['photos', 'video'].includes(b.type) ? b.type : 'project' // projects hold photos + reels
        const meta = {
          token: randomBytes(12).toString('base64url'),
          type,
          title: String(b.title || 'Untitled').slice(0, 120),
          client: String(b.client || '').slice(0, 120),
          email: String(b.email || '').trim().slice(0, 200),
          phone: String(b.phone || '').replace(/[^\d+]/g, '').slice(0, 20),
          limit: Math.max(0, parseInt(b.limit, 10) || 0), // 0 = unlimited
          approvers: approverList(b.approvers),
          allowDownload: b.allowDownload !== false,
          allowVideoDownload: b.allowVideoDownload === true,
          sections: { photos: b.photos !== false, videos: b.videos !== false },
          createdAt: Date.now(),
        }
        await redis.set(K.gallery(meta.token), meta)
        await redis.sadd(K.index, meta.token)
        return res.status(201).json(meta)
      }

      case 'update': {
        const meta = await redis.get(K.gallery(token))
        if (!meta) return res.status(404).json({ error: 'Not found' })
        if (b.title !== undefined) meta.title = String(b.title).slice(0, 120)
        if (b.client !== undefined) meta.client = String(b.client).slice(0, 120)
        if (b.limit !== undefined) meta.limit = Math.max(0, parseInt(b.limit, 10) || 0)
        if (b.email !== undefined) meta.email = String(b.email).trim().slice(0, 200)
        if (b.approvers !== undefined) meta.approvers = approverList(b.approvers)
        if (b.allowDownload !== undefined) meta.allowDownload = !!b.allowDownload
        if (b.allowVideoDownload !== undefined) meta.allowVideoDownload = !!b.allowVideoDownload
        if (b.photos !== undefined || b.videos !== undefined) {
          meta.sections = { photos: b.photos ?? meta.sections?.photos ?? true, videos: b.videos ?? meta.sections?.videos ?? true }
        }
        if (b.phone !== undefined) meta.phone = String(b.phone).replace(/[^\d+]/g, '').slice(0, 20)
        await redis.set(K.gallery(token), meta)
        return res.json(meta)
      }

      case 'addItem': {
        if (!(await redis.exists(K.gallery(token)))) return res.status(404).json({ error: 'Not found' })
        const i = b.item ?? {}
        let version, reel
        if (i.url) { // video: a new reel, or the next version of an existing reel
          reel = String(i.reel || randomBytes(6).toString('base64url')).slice(0, 40)
          const sameReel = Object.values((await redis.hgetall(K.items(token))) || {}).map(parse).filter(x => isVideo(x) && reelOf(x) === reel)
          version = sameReel.reduce((m, x, idx) => Math.max(m, x.version ?? idx + 1), 0) + 1
        }
        const item = {
          id: randomUUID(),
          name: String(i.name || 'file').slice(0, 200),
          createdAt: Date.now(),
          ...(version ? { version, reel } : {}),
          ...(i.url ? { url: i.url, ...(i.master ? { master: i.master } : {}), ...(Number(i.fps) > 0 && Number(i.fps) <= 240 ? { fps: Number(i.fps) } : {}) } : {}),
          ...(i.original ? { original: i.original, download: i.download || i.original, preview: i.preview, ...(i.thumb ? { thumb: i.thumb } : {}), w: i.w, h: i.h } : {}),
        }
        await redis.hset(K.items(token), { [item.id]: JSON.stringify(item) })
        const meta = await redis.get(K.gallery(token))
        if (meta && !meta.cover) await redis.set(K.gallery(token), { ...meta, cover: coverOf(item), coverId: item.id })
        return res.status(201).json(item)
      }

      case 'deleteItem':
      case 'deleteItems': {
        const ids = (b.ids ?? [b.id]).filter(Boolean).slice(0, 1000)
        if (!ids.length) return res.json({ ok: true })
        const raws = (await redis.hmget(K.items(token), ...ids)) || {}
        const items = Object.values(raws).filter(Boolean).map(parse)
        const urls = items.flatMap(blobUrls)
        if (urls.length) await deleteFiles(urls)
        await redis.hdel(K.items(token), ...ids)
        await redis.srem(K.claimed(token), ...ids)
        const okKeys = Object.keys((await redis.hgetall(K.approvals(token))) || {}).filter(k => ids.some(id => k === id || k.startsWith(`${id}:`)))
        if (okKeys.length) await redis.hdel(K.approvals(token), ...okKeys)
        const meta = await redis.get(K.gallery(token))
        if (meta && ids.includes(meta.coverId)) {
          const { cover, coverId, ...rest } = meta
          await redis.set(K.gallery(token), rest)
        }
        return res.json({ ok: true, deleted: items.length })
      }

      case 'signUpload': {
        if (!(await redis.exists(K.gallery(token)))) return res.status(404).json({ error: 'Not found' })
        if (!['orig', 'prev', 'thumb', 'video', 'master', 'doc'].includes(b.kind)) return res.status(400).json({ error: 'Bad kind' })
        return res.json(signUpload(token, b.kind, b.name))
      }

      case 'replaceItem': {
        const raw = await redis.hget(K.items(token), b.id)
        if (!raw || !b.url) return res.status(404).json({ error: 'Not found' })
        const old = parse(raw)
        const { master: _oldMaster, ...rest } = old
        const item = { ...rest, url: b.url, name: String(b.name || old.name).slice(0, 200), ...(b.master ? { master: b.master } : {}), ...(Number(b.fps) > 0 && Number(b.fps) <= 240 ? { fps: Number(b.fps) } : {}) }
        await redis.hset(K.items(token), { [item.id]: JSON.stringify(item) })
        await deleteFiles([old.url, old.master].filter(u => u && u !== item.url && u !== item.master))
        const meta = await redis.get(K.gallery(token))
        if (meta?.coverId === item.id) await redis.set(K.gallery(token), { ...meta, cover: item.url })
        return res.json(item)
      }

      case 'addDoc': {
        if (!(await redis.exists(K.gallery(token)))) return res.status(404).json({ error: 'Not found' })
        if (!b.url) return res.status(400).json({ error: 'url required' })
        const name = String(b.name || 'document').slice(0, 200)
        const doc = {
          id: randomUUID(), name, url: b.url, size: Math.max(0, Number(b.size) || 0), createdAt: Date.now(),
          invoice: b.invoice ?? /invoice|\binv\b|factura|fatura|rechnung|facture/i.test(name), // guess from the filename
          paid: false,
        }
        await redis.hset(K.docs(token), { [doc.id]: JSON.stringify(doc) })
        return res.status(201).json(doc)
      }

      case 'updateDoc': {
        const raw = await redis.hget(K.docs(token), b.id)
        if (!raw) return res.status(404).json({ error: 'Not found' })
        const doc = parse(raw)
        if (b.invoice !== undefined) doc.invoice = !!b.invoice
        if (b.name !== undefined) {
          const name = String(b.name).trim().slice(0, 200)
          if (!name) return res.status(400).json({ error: 'Name required' })
          const ext = doc.name.match(/\.\w{1,5}$/)?.[0] || ''
          doc.name = ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? name + ext : name // keep .pdf
        }
        if (b.paid !== undefined) { doc.paid = !!b.paid; doc.paidAt = b.paid ? Date.now() : undefined }
        if (b.paidAt !== undefined && doc.paid) {
          // "YYYY-MM-DD" from a date picker → midday UTC, so it reads as the same day in every timezone
          const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(b.paidAt) ? `${b.paidAt}T12:00:00Z` : b.paidAt)
          if (Number.isNaN(t) || t > Date.now() + 864e5) return res.status(400).json({ error: 'Invalid payment date' })
          doc.paidAt = t
        }
        await redis.hset(K.docs(token), { [doc.id]: JSON.stringify(doc) })
        return res.json(doc)
      }

      case 'deleteDoc': {
        const raw = await redis.hget(K.docs(token), b.id)
        if (raw) {
          await deleteFiles([parse(raw).url])
          await redis.hdel(K.docs(token), b.id)
        }
        return res.json({ ok: true })
      }

      case 'setReelName': {
        const meta = await redis.get(K.gallery(token))
        const name = String(b.name ?? '').trim().slice(0, 120)
        if (!meta || !b.reel) return res.status(404).json({ error: 'Not found' })
        const reelNames = { ...(meta.reelNames || {}) }
        if (name) reelNames[String(b.reel).slice(0, 40)] = name
        else delete reelNames[b.reel] // empty → back to the file name
        const next = { ...meta, reelNames }
        await redis.set(K.gallery(token), next)
        return res.json(next)
      }

      case 'setReelThumb': {
        const meta = await redis.get(K.gallery(token))
        if (!meta || !b.reel) return res.status(404).json({ error: 'Not found' })
        const old = meta.reelThumbs?.[b.reel]
        const next = { ...meta, reelThumbs: { ...(meta.reelThumbs || {}), [String(b.reel).slice(0, 40)]: b.url } }
        await redis.set(K.gallery(token), next)
        if (old && old !== b.url) await deleteFiles([old])
        return res.json(next)
      }

      case 'setHighlights': {
        const meta = await redis.get(K.gallery(token))
        if (!meta) return res.status(404).json({ error: 'Not found' })
        const photoIds = new Set(Object.values((await redis.hgetall(K.items(token))) || {}).map(parse).filter(i => !isVideo(i)).map(i => i.id))
        const next = { ...meta, highlights: [...new Set(b.ids || [])].filter(id => photoIds.has(id)).slice(0, 4) }
        await redis.set(K.gallery(token), next)
        return res.json(next)
      }

      case 'setCover': {
        const raw = await redis.hget(K.items(token), b.id)
        const meta = await redis.get(K.gallery(token))
        if (!raw || !meta) return res.status(404).json({ error: 'Not found' })
        const next = { ...meta, cover: coverOf(parse(raw)), coverId: b.id }
        await redis.set(K.gallery(token), next)
        return res.json(next)
      }

      case 'resetClaims':
        await redis.del(K.claimed(token))
        return res.json({ ok: true })

      case 'resolveComment': {
        const raw = await redis.hget(K.comments(token), b.id)
        if (!raw) return res.status(404).json({ error: 'Not found' })
        const c = typeof raw === 'string' ? JSON.parse(raw) : raw
        c.resolved = !!b.resolved
        await redis.hset(K.comments(token), { [c.id]: JSON.stringify(c) })
        return res.json(c)
      }

      case 'comment': {
        const raw = await redis.hget(K.items(token), b.itemId)
        const text = String(b.text ?? '').trim()
        if (!raw) return res.status(404).json({ error: 'Unknown video' })
        if (!text || text.length > 2000) return res.status(400).json({ error: 'Comment must be 1–2000 characters' })
        const drawing = cleanDrawing(b.drawing)
        const comment = { id: randomUUID(), itemId: b.itemId, t: Math.max(0, Number(b.t) || 0), name: 'Dario', admin: true, text, createdAt: Date.now(), resolved: false, ...(drawing ? { drawing } : {}) }
        await redis.hset(K.comments(token), { [comment.id]: JSON.stringify(comment) })
        return res.status(201).json(comment)
      }

      case 'reply': {
        const parentRaw = await redis.hget(K.comments(token), b.parentId)
        const text = String(b.text ?? '').trim()
        if (!parentRaw) return res.status(404).json({ error: 'Comment not found' })
        if (!text || text.length > 2000) return res.status(400).json({ error: 'Reply must be 1–2000 characters' })
        const parent = parse(parentRaw)
        const reply = { id: randomUUID(), parentId: parent.id, itemId: parent.itemId, t: parent.t, name: 'Dario', admin: true, text, createdAt: Date.now(), resolved: false }
        await redis.hset(K.comments(token), { [reply.id]: JSON.stringify(reply) })
        return res.status(201).json(reply)
      }

      case 'unapprove': {
        const keys = b.key ? [b.key] : Object.keys((await redis.hgetall(K.approvals(token))) || {}).filter(k => k === b.itemId || k.startsWith(`${b.itemId}:`))
        if (keys.length) await redis.hdel(K.approvals(token), ...keys)
        return res.json({ ok: true })
      }

      case 'deleteComment':
        await redis.hdel(K.comments(token), b.id)
        return res.json({ ok: true })

      case 'deleteGallery': {
        const g = await loadGallery(token)
        if (g) {
          const urls = [...g.items.flatMap(blobUrls), ...Object.values(g.meta.reelThumbs || {}), ...g.docs.map(d => d.url)]
          if (urls.length) await deleteFiles(urls)
        }
        await redis.del(K.gallery(token), K.items(token), K.claimed(token), K.comments(token), K.approvals(token), K.people(token), K.docs(token))
        await redis.srem(K.index, token)
        return res.json({ ok: true })
      }

      default:
        return res.status(400).json({ error: 'Unknown action' })
    }
  } catch (e) {
    console.error('[delivery/admin]', e)
    return res.status(500).json({ error: e.message })
  }
}
