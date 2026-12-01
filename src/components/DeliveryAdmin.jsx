import { useCallback, useEffect, useState } from 'react'
import { uploadFile } from '../utils/r2upload'
import s from './Delivery.module.css'
import VideoReview from './VideoReview'

const SESSION_KEY = 'dv_admin_pw' // shared with /links/admin
const PREVIEW_PX = 2000

const getPw = () => sessionStorage.getItem(SESSION_KEY) || ''

async function api(method, body, query = '') {
  const r = await fetch(`/api/delivery/admin${query}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getPw()}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const json = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(json.error || `Error ${r.status}`)
  return json
}

// Client-side downscale so clients never receive the original file before claiming.
async function makePreview(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const scale = Math.min(1, PREVIEW_PX / Math.max(bmp.width, bmp.height))
  const w = Math.round(bmp.width * scale)
  const h = Math.round(bmp.height * scale)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  canvas.getContext('2d').drawImage(bmp, 0, 0, w, h)
  bmp.close()
  const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.82))
  return { blob, w, h }
}

const linkFor = token => `${window.location.origin}/delivery/${token}`

export default function DeliveryAdmin() {
  const [authed, setAuthed] = useState(false)
  const [password, setPassword] = useState('')
  const [msg, setMsg] = useState('')
  const [list, setList] = useState([])
  const [openToken, setOpenToken] = useState(null)

  const refresh = useCallback(() => api('GET').then(setList).catch(e => setMsg(e.message)), [])

  async function deleteGallery(g) {
    if (!confirm(`Permanently delete "${g.title}" and all ${g.count} files? This cannot be undone.`)) return
    setList(l => l.filter(x => x.token !== g.token))
    try { await api('POST', { action: 'deleteGallery', token: g.token }) } catch (e) { setMsg(e.message) }
    refresh()
  }

  useEffect(() => {
    if (!getPw()) return
    fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: getPw() }) })
      .then(r => { if (r.ok) { setAuthed(true); refresh() } else sessionStorage.removeItem(SESSION_KEY) })
  }, [refresh])

  async function login(e) {
    e.preventDefault()
    const r = await fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) })
    if (!r.ok) { setMsg('Wrong password.'); return }
    sessionStorage.setItem(SESSION_KEY, password)
    setAuthed(true); setMsg(''); refresh()
  }

  if (!authed) {
    return (
      <div className={s.page}>
        <form onSubmit={login} className={s.login}>
          <div className={s.eyebrow}>Delivery — Admin</div>
          <input className={s.input} type="password" placeholder="Password" value={password} onChange={e => setPassword(e.target.value)} autoFocus autoComplete="current-password" aria-label="Password" />
          <button className={s.cta}>Enter →</button>
          {msg && <span className={s.err}>{msg}</span>}
        </form>
      </div>
    )
  }

  if (openToken) {
    return <GalleryEditor token={openToken} onBack={() => { setOpenToken(null); refresh() }} />
  }

  return (
    <div className={s.page}>
      <header className={s.adminHead}>
        <div className={s.eyebrow}>Delivery — Admin</div>
        <a href="/links/admin" className={s.linkBtn}>Links admin →</a>
      </header>

      <CreateForm onCreated={g => { refresh(); setOpenToken(g.token) }} />

      {msg && <p className={s.err}>{msg}</p>}

      <div className={s.adminList}>
        <div className={s.eyebrow}>Deliveries ({list.length})</div>
        {list.length === 0 && <p className={s.muted}>No deliveries yet.</p>}
        <div className={s.cards}>
          {list.map(g => (
            <article key={g.token} className={s.card}>
              <button className={s.cardCover} onClick={() => setOpenToken(g.token)} aria-label={`Open ${g.title}`}>
                {g.cover
                  ? (g.type === 'photos'
                    ? <img src={g.cover} alt="" loading="lazy" />
                    : <video src={`${g.cover}#t=1`} preload="metadata" muted playsInline />)
                  : <span className={s.cardEmpty}>No files yet</span>}
                <span className={s.cardType}>{g.type === 'photos' ? 'Photos' : 'Video'}</span>
              </button>
              <div className={s.cardBody}>
                <button className={s.cardTitle} onClick={() => setOpenToken(g.token)}>{g.title}</button>
                <div className={s.muted}>
                  {g.client && <>{g.client} · </>}
                  {g.count} file{g.count !== 1 ? 's' : ''}
                  {g.type === 'photos' && ` · ${g.claimedCount}/${g.limit || '∞'} downloaded`}
                  {g.type === 'video' && ` · ${g.commentCount} comment${g.commentCount !== 1 ? 's' : ''}`}
                  {g.approval?.final && <span className={s.okText}> · ✓ V{g.approval.version} approved</span>}
                  {g.approval && !g.approval.final && g.approval.count > 0 && <span className={s.okText}> · {g.approval.count} approval{g.approval.count > 1 ? 's' : ''}{g.approval.waiting.length ? `, waiting for ${g.approval.waiting.join(', ')}` : ''}</span>}
                </div>
                <div className={s.cardActions}>
                  <CopyLink token={g.token} />
                  <a className={s.linkBtn} href={`/delivery/${g.token}`} target="_blank" rel="noopener noreferrer">View ↗</a>
                  <button className={s.linkBtn} onClick={() => deleteGallery(g)}>Delete</button>
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>
    </div>
  )
}

function CopyLink({ token }) {
  const [done, setDone] = useState(false)
  return (
    <button className={s.ghost} onClick={() => { navigator.clipboard.writeText(linkFor(token)); setDone(true); setTimeout(() => setDone(false), 1500) }}>
      {done ? 'Copied ✓' : 'Copy link'}
    </button>
  )
}

function CreateForm({ onCreated }) {
  const [type, setType] = useState('photos')
  const [title, setTitle] = useState('')
  const [client, setClient] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [approvers, setApprovers] = useState('')
  const [limit, setLimit] = useState(10)
  const [err, setErr] = useState('')

  async function submit(e) {
    e.preventDefault()
    try {
      const g = await api('POST', { action: 'create', type, title, client, email, phone, approvers: type === 'video' ? approvers : '', limit: type === 'photos' ? limit : 0 })
      setTitle(''); setClient('')
      onCreated(g)
    } catch (e) { setErr(e.message) }
  }

  return (
    <form className={s.createForm} onSubmit={submit}>
      <div className={s.eyebrow}>New delivery</div>
      <div className={s.segment} role="radiogroup" aria-label="Delivery type">
        {['photos', 'video'].map(t => (
          <button type="button" key={t} role="radio" aria-checked={type === t} className={type === t ? s.cta : s.ghost} onClick={() => setType(t)}>
            {t === 'photos' ? 'Photo gallery' : 'Video review'}
          </button>
        ))}
      </div>
      <input className={s.input} placeholder="Title (e.g. Fairmont Udaipur — Stills)" value={title} onChange={e => setTitle(e.target.value)} required aria-label="Title" />
      <input className={s.input} placeholder="Client name" value={client} onChange={e => setClient(e.target.value)} aria-label="Client name" />
      <div className={s.formRow} style={{ justifyContent: 'stretch' }}>
        <input className={s.input} type="email" placeholder="Client email (for notifications)" value={email} onChange={e => setEmail(e.target.value)} aria-label="Client email" />
        <input className={s.input} type="tel" placeholder="WhatsApp number, e.g. +62…" value={phone} onChange={e => setPhone(e.target.value)} aria-label="Client WhatsApp number" />
      </div>
      {type === 'video' && (
        <label className={s.fieldLabel}>
          Who must approve? (optional, comma-separated, e.g. Mark Chen, Sara Lim)
          <input className={s.input} value={approvers} onChange={e => setApprovers(e.target.value)} placeholder="Leave empty: any one approval counts" />
        </label>
      )}
      {type === 'photos' && (
        <label className={s.fieldLabel}>
          Max photos client can download (0 = unlimited)
          <input className={s.input} type="number" min="0" value={limit} onChange={e => setLimit(e.target.value)} />
        </label>
      )}
      <div className={s.formRow}>
        {err && <span className={s.err}>{err}</span>}
        <button className={s.cta}>Create →</button>
      </div>
    </form>
  )
}

function GalleryEditor({ token, onBack }) {
  const [g, setG] = useState(null)
  const [uploads, setUploads] = useState([]) // {name, pct, error}
  const [notify, setNotify] = useState(null) // { version } after a new video version
  const [err, setErr] = useState('')

  const load = useCallback(() => api('GET', null, `?token=${token}`).then(d => { setG(d); return d }).catch(e => setErr(e.message)), [token])
  useEffect(() => { load() }, [load])

  if (!g) return <div className={s.page}><p className={s.center}>{err || 'Loading…'}</p></div>

  const { meta, items, claimed, comments } = g
  const claimedSet = new Set(claimed)
  const isPhotos = meta.type === 'photos'
  const nextVersion = items.reduce((m, x, idx) => Math.max(m, x.version ?? idx + 1), 0) + 1

  const setUp = (name, patch) => setUploads(u => u.map(x => (x.name === name ? { ...x, ...patch } : x)))

  // Heavy camera files → light 1080p review copy (shows conversion progress in the upload list).
  const prepareForUpload = file => {
    setUp(file.name, { pct: 0, note: 'Preparing…' })
    return import('../utils/reviewCopy').then(({ prepareVideo }) => prepareVideo(file, p => setUp(file.name, { pct: 0, note: `Converting for smooth playback ${Math.round(p * 100)}%` })))
  }

  async function uploadOne(file) {
    const sign = (kind, name) => api('POST', { action: 'signUpload', token, kind, name })
    try {
      if (isPhotos) {
        const [origSig, prevSig] = await Promise.all([sign('orig', file.name), sign('prev', file.name.replace(/\.\w+$/, '') + '.jpg')])
        const origP = uploadFile(origSig, file, p => setUp(file.name, { pct: Math.round(p * 95) }))
        const prevP = makePreview(file).then(({ blob, w, h }) => uploadFile(prevSig, blob).then(() => ({ w, h })))
        const [, { w, h }] = await Promise.all([origP, prevP])
        await api('POST', { action: 'addItem', token, item: { name: file.name, original: origSig.url, download: `${origSig.url}?download=1`, preview: prevSig.url, w, h } })
      } else {
        const { blob, name } = await prepareForUpload(file)
        const sig = await sign('video', name)
        await uploadFile(sig, blob, p => setUp(file.name, { pct: Math.round(p * 100), note: null }))
        await api('POST', { action: 'addItem', token, item: { name, url: sig.url } })
      }
      setUp(file.name, { pct: 100, done: true })
    } catch (e) {
      setUp(file.name, { error: e.message || 'Failed' })
    }
  }

  async function replaceVideo(item, file) {
    setUploads(u => [...u, { name: file.name, pct: 0 }])
    try {
      const { blob, name } = await prepareForUpload(file)
      const sig = await api('POST', { action: 'signUpload', token, kind: 'video', name })
      await uploadFile(sig, blob, p => setUp(file.name, { pct: Math.round(p * 100), note: null }))
      await api('POST', { action: 'replaceItem', token, id: item.id, url: sig.url, name })
      setUp(file.name, { pct: 100, done: true })
      load()
    } catch (e) {
      setUp(file.name, { error: e.message || 'Failed' })
    }
  }

  async function onFiles(e) {
    const files = [...e.target.files]
    e.target.value = ''
    setUploads(u => [...u, ...files.map(f => ({ name: f.name, pct: 0 }))])
    // 3 at a time
    const queue = [...files]
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length) await uploadOne(queue.shift())
    }))
    const fresh = await load()
    if (!isPhotos && fresh?.items?.length > 1) setNotify({ version: fresh.items.length })
  }

  const act = async (body, confirmText) => {
    if (confirmText && !confirm(confirmText)) return false
    try { await api('POST', { token, ...body }); await load(); return true } catch (e) { setErr(e.message); return false }
  }

  async function saveMeta(e) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    await act({ action: 'update', title: f.get('title'), client: f.get('client'), email: f.get('email'), phone: f.get('phone'), ...(isPhotos ? {} : { approvers: f.get('approvers') }), limit: f.get('limit') ?? 0 })
  }

  return (
    <div className={s.page}>
      <header className={s.adminHead}>
        <button className={s.linkBtn} onClick={onBack}>← All deliveries</button>
        <div className={s.formRow}>
          <button className={s.ghost} onClick={() => setNotify({ version: isPhotos ? null : items.length })}>Notify client</button>
          <a className={s.ghost} href={`/delivery/${token}`} target="_blank" rel="noopener noreferrer">Open client view ↗</a>
          <CopyLink token={token} />
        </div>
      </header>

      {notify && <NotifyPanel meta={meta} token={token} version={notify.version} people={g.people || []} onClose={() => setNotify(null)} />}

      <form className={s.createForm} onSubmit={saveMeta} key={[meta.title, meta.client, meta.limit, meta.email, meta.phone, (meta.approvers || []).join()].join('|')}>
        <div className={s.eyebrow}>{isPhotos ? 'Photo gallery' : 'Video review'} · {linkFor(token)}</div>
        <input className={s.input} name="title" defaultValue={meta.title} aria-label="Title" />
        <input className={s.input} name="client" defaultValue={meta.client} placeholder="Client name" aria-label="Client name" />
        <div className={s.formRow} style={{ justifyContent: 'stretch' }}>
          <input className={s.input} name="email" type="email" defaultValue={meta.email} placeholder="Client email" aria-label="Client email" />
          <input className={s.input} name="phone" type="tel" defaultValue={meta.phone} placeholder="WhatsApp, e.g. +62…" aria-label="Client WhatsApp number" />
        </div>
        {!isPhotos && (
          <label className={s.fieldLabel}>
            Who must approve? (comma-separated · empty = any one approval counts)
            <input className={s.input} name="approvers" defaultValue={(meta.approvers || []).join(', ')} placeholder="e.g. Mark Chen, Sara Lim" />
          </label>
        )}
        {isPhotos && (
          <label className={s.fieldLabel}>
            Download limit (0 = unlimited) · {claimed.length} used
            <input className={s.input} name="limit" type="number" min="0" defaultValue={meta.limit} />
          </label>
        )}
        <div className={s.formRow}>
          {err && <span className={s.err}>{err}</span>}
          <button className={s.cta}>Save</button>
        </div>
      </form>

      <section className={s.adminList}>
        <label className={s.drop}>
          <input type="file" multiple={isPhotos} accept={isPhotos ? 'image/jpeg,image/png,image/webp' : 'video/*'} onChange={onFiles} hidden />
          {isPhotos
            ? '+ Upload photos (JPEG / PNG)'
            : items.length === 0
              ? '+ Upload video (V1)'
              : `+ Upload new version V${nextVersion} with fixes · V1${items.length > 1 ? `–V${nextVersion - 1}` : ''} stay${items.length > 1 ? '' : 's'} available`}
        </label>
        {uploads.length > 0 && (
          <div className={s.uploads}>
            {uploads.map(u => (
              <div key={u.name} className={s.uploadRow}>
                <span>{u.name}</span>
                <span className={u.error ? s.err : s.muted}>{u.error || (u.done ? 'Done ✓' : u.pct === 0 && u.note ? u.note : `${u.pct}%`)}</span>
              </div>
            ))}
            <button className={s.linkBtn} onClick={() => setUploads(u => u.filter(x => !x.done))}>Clear finished</button>
          </div>
        )}
      </section>

      {isPhotos ? (
        <PhotoManager token={token} meta={meta} items={items} claimedSet={claimedSet} act={act} />
      ) : (
        <section className={s.adminList}>
          {items.map((i, idx) => (
            <div key={i.id} className={s.row}>
              <span className={s.rowTitle}><b className={s.rowType}>V{i.version ?? idx + 1}</b> {i.name}{idx === items.length - 1 && items.length > 1 && <span className={s.muted}> · latest</span>}</span>
              <label className={s.ghost} style={{ cursor: 'pointer' }}>
                Replace this file
                <input type="file" accept="video/*" hidden onChange={e => { const f = e.target.files[0]; e.target.value = ''; if (f) replaceVideo(i, f) }} />
              </label>
              <button className={s.ghost} onClick={() => act({ action: 'deleteItem', id: i.id }, `Delete ${i.name} and its file?`)}>Delete</button>
            </div>
          ))}
          {items.length > 0 && (
            <VideoReview
              token={token}
              onReply={(parent, text) => api('POST', { action: 'reply', token, parentId: parent.id, text })}
              onComment={payload => api('POST', { action: 'comment', token, ...payload })}
              onUnapprove={(itemId, key) => api('POST', { action: 'unapprove', token, itemId, key })}
              data={{ items, comments }}
              setData={updater => setG(prev => ({ ...prev, ...updater({ items: prev.items, comments: prev.comments }) }))}
              admin={c => (
                <div className={s.formRow} style={{ justifyContent: 'flex-start', marginTop: 8 }}>
                  <button className={s.linkBtn} onClick={() => act({ action: 'resolveComment', id: c.id, resolved: !c.resolved })}>{c.resolved ? 'Reopen' : 'Resolve'}</button>
                  <button className={s.linkBtn} onClick={() => act({ action: 'deleteComment', id: c.id }, 'Delete comment?')}>Delete</button>
                </div>
              )}
            />
          )}
        </section>
      )}

      {!isPhotos && (g.people || []).length > 0 && (
        <section className={s.adminList}>
          <div className={s.eyebrow}>People who took part ({g.people.length})</div>
          {g.people.map(p => (
            <div key={p.name} className={s.row}>
              <span className={s.rowTitle}>{p.name}</span>
              {p.email ? <a className={s.linkBtn} href={`mailto:${p.email}`}>{p.email}</a> : <span className={s.muted}>no email</span>}
            </div>
          ))}
        </section>
      )}

      <section className={s.adminList}>
        <button className={s.ghost} onClick={async () => {
          if (!confirm(`Permanently delete "${meta.title}" and all its files? This cannot be undone.`)) return
          await api('POST', { action: 'deleteGallery', token }); onBack()
        }}>Delete delivery</button>
      </section>
    </div>
  )
}

function PhotoManager({ token, meta, items, claimedSet, act }) {
  const [sel, setSel] = useState(new Set())
  const [filter, setFilter] = useState('all') // all | downloaded | not
  const [lastIdx, setLastIdx] = useState(null)

  const shown = items.filter(i => filter === 'all' || (filter === 'downloaded') === claimedSet.has(i.id))
  const toggle = (id, idx, shift) => {
    setSel(prev => {
      const next = new Set(prev)
      if (shift && lastIdx !== null) {
        const [a, b] = [Math.min(lastIdx, idx), Math.max(lastIdx, idx)]
        shown.slice(a, b + 1).forEach(i => next.add(i.id))
      } else if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    setLastIdx(idx)
  }
  const selIds = [...sel].filter(id => items.some(i => i.id === id))
  const allShownSelected = shown.length > 0 && shown.every(i => sel.has(i.id))

  async function bulkDelete() {
    if (await act({ action: 'deleteItems', ids: selIds }, `Delete ${selIds.length} photo${selIds.length > 1 ? 's' : ''}? Files are removed permanently.`)) setSel(new Set())
  }

  return (
    <section className={s.adminList}>
      <div className={s.toolbar}>
        <div className={s.eyebrow} style={{ margin: 0 }}>{items.length} photos · {claimedSet.size} downloaded</div>
        <div className={s.segment}>
          {[['all', 'All'], ['downloaded', 'Downloaded'], ['not', 'Not downloaded']].map(([k, label]) => (
            <button key={k} className={filter === k ? s.cta : s.ghost} onClick={() => setFilter(k)}>{label}</button>
          ))}
        </div>
        <span className={s.spacer} />
        {claimedSet.size > 0 && <button className={s.linkBtn} onClick={() => act({ action: 'resetClaims' }, 'Reset downloads? The client gets their full allowance back.')}>Reset downloads</button>}
      </div>

      <div className={s.toolbar}>
        <button className={s.ghost} onClick={() => setSel(allShownSelected ? new Set() : new Set(shown.map(i => i.id)))}>
          {allShownSelected ? 'Unselect all' : 'Select all'}
        </button>
        {selIds.length > 0 && <>
          <span className={s.muted}>{selIds.length} selected</span>
          {selIds.length === 1 && <button className={s.ghost} onClick={() => act({ action: 'setCover', id: selIds[0] })}>Set as cover</button>}
          <button className={s.ghost} onClick={() => setSel(new Set())}>Clear</button>
          <button className={s.cta} onClick={bulkDelete}>Delete {selIds.length}</button>
        </>}
        {selIds.length === 0 && <span className={s.muted}>Click photos to select · Shift-click for a range</span>}
      </div>

      <div className={s.adminGrid}>
        {shown.map((i, idx) => {
          const on = sel.has(i.id)
          return (
            <figure
              key={i.id}
              className={`${s.tile} ${s.adminTile} ${on ? s.sel : ''}`}
              onClick={e => toggle(i.id, idx, e.shiftKey)}
              role="checkbox"
              aria-checked={on}
              tabIndex={0}
              onKeyDown={e => (e.key === ' ' || e.key === 'Enter') && (e.preventDefault(), toggle(i.id, idx, e.shiftKey))}
              title={i.name}
            >
              <img src={i.preview} alt={i.name} loading="lazy" draggable={false} />
              <span className={`${s.check} ${on ? s.checkOn : ''}`}>{on ? '✓' : ''}</span>
              {meta.coverId === i.id && <span className={s.coverTag}>Cover</span>}
              {claimedSet.has(i.id) && <span className={s.badge}>↓ Downloaded</span>}
            </figure>
          )
        })}
      </div>
    </section>
  )
}

function NotifyPanel({ meta, token, version, people, onClose }) {
  const everyone = [...new Set([meta.email, ...people.map(p => p.email)].filter(Boolean))]
  const link = linkFor(token)
  const hi = meta.client ? `Hi ${meta.client},` : 'Hi,'
  const what = meta.type === 'video'
    ? (version > 1 ? `Version ${version} of "${meta.title}" is ready with your changes.` : `"${meta.title}" is ready for your review.`)
    : `Your photos from "${meta.title}" are ready.`
  const action = meta.type === 'video' ? 'You can watch it and leave comments here:' : 'You can view and download them here:'
  const body = `${hi}\n\n${what}\n${action}\n${link}\n\nThanks,\nDario`
  const subject = meta.type === 'video' && version > 1 ? `${meta.title}: version ${version} ready` : `${meta.title}: ready for you`
  const [copied, setCopied] = useState(false)
  const phone = (meta.phone || '').replace(/[^\d]/g, '')

  return (
    <section className={s.notify} role="status">
      <div className={s.formRow} style={{ justifyContent: 'space-between' }}>
        <div className={s.eyebrow} style={{ margin: 0 }}>{version > 1 ? `V${version} uploaded · notify client` : 'Notify client'}</div>
        <button className={s.linkBtn} onClick={onClose}>Close</button>
      </div>
      <pre className={s.notifyText}>{body}</pre>
      <div className={s.toolbar}>
        <a className={s.cta} href={`mailto:${encodeURIComponent(meta.email || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`}>✉ Email{meta.email ? ` ${meta.email}` : ''}</a>
        {everyone.length > 1 && (
          <a className={s.cta} href={`mailto:?bcc=${everyone.map(encodeURIComponent).join(',')}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.replace(hi, 'Hi everyone,'))}`}>
            ✉ Email everyone ({everyone.length})
          </a>
        )}
        <a className={s.ghost} href={`https://wa.me/${phone}?text=${encodeURIComponent(body)}`} target="_blank" rel="noopener noreferrer">WhatsApp{phone ? ` +${phone}` : ''}</a>
        <button className={s.ghost} onClick={() => { navigator.clipboard.writeText(body); setCopied(true); setTimeout(() => setCopied(false), 1500) }}>{copied ? 'Copied ✓' : 'Copy message'}</button>
      </div>
      {!meta.email && !meta.phone && <p className={s.muted}>Tip: add the client's email or WhatsApp above to fill these in automatically.</p>}
    </section>
  )
}
