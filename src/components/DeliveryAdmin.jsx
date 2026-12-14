import { useCallback, useEffect, useRef, useState } from 'react'
import { uploadFile } from '../utils/r2upload'
import s from './Delivery.module.css'
import VideoReview, { reelsOf, approvalState } from './VideoReview'

const SESSION_KEY = 'dv_admin_pw' // shared with /links/admin
const PREVIEW_PX = 2000 // lightbox
const THUMB_PX = 800 // grid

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
async function makePreview(file, px = PREVIEW_PX, q = 0.82) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const scale = Math.min(1, px / Math.max(bmp.width, bmp.height))
  const w = Math.round(bmp.width * scale)
  const h = Math.round(bmp.height * scale)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  canvas.getContext('2d').drawImage(bmp, 0, 0, w, h)
  bmp.close()
  const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', q))
  return { blob, w, h }
}

// First frame (at 1 s) of a local video file as a small JPG, for the reel cover.
function videoCover(file) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video')
    const url = URL.createObjectURL(file)
    const done = r => { URL.revokeObjectURL(url); r() }
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url
    v.onloadedmetadata = () => { v.currentTime = Math.min(1, (v.duration || 2) / 2) }
    v.onseeked = () => {
      const scale = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight))
      const c = document.createElement('canvas')
      c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale)
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height)
      c.toBlob(b => done(() => (b ? resolve(b) : reject(new Error('cover failed')))), 'image/jpeg', 0.8)
    }
    v.onerror = () => done(() => reject(new Error('cover failed')))
  })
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
        <div className={s.eyebrow}>Projects ({list.length})</div>
        {list.length === 0 && <p className={s.muted}>No projects yet.</p>}
        <div className={s.cards}>
          {list.map(g => (
            <article key={g.token} className={s.card}>
              <button className={s.cardCover} onClick={() => setOpenToken(g.token)} aria-label={`Open ${g.title}`}>
                {g.cover
                  ? (/\/video\/|\.(mp4|mov|m4v|webm)(\?|$)/i.test(g.cover)
                    ? <video src={`${g.cover}#t=1`} preload="metadata" muted playsInline />
                    : <img src={g.cover} alt="" loading="lazy" />)
                  : <span className={s.cardEmpty}>No files yet</span>}
                <span className={s.cardType}>{g.type === 'photos' ? 'Photos' : g.type === 'video' ? 'Video' : 'Project'}</span>
              </button>
              <div className={s.cardBody}>
                <button className={s.cardTitle} onClick={() => setOpenToken(g.token)}>{g.title}</button>
                <div className={s.muted}>
                  {g.client && <>{g.client} · </>}
                  {[
                    g.photoCount ? `${g.photoCount} photo${g.photoCount !== 1 ? 's' : ''}` : null,
                    g.reelCount ? `${g.reelCount} reel${g.reelCount !== 1 ? 's' : ''}` : null,
                    g.docCount ? `${g.docCount} doc${g.docCount !== 1 ? 's' : ''}` : null,
                  ].filter(Boolean).join(' · ') || 'Empty'}
                  {g.photoCount > 0 && (g.allowDownload === false ? ' · photos view only' : g.limit ? ` · ${g.claimedCount}/${g.limit} downloaded` : <span className={s.warnText}> · all photos downloadable</span>)}
                  {g.reelCount > 0 && (g.allowVideoDownload ? ' · videos downloadable' : ' · videos view only')}
                  {g.commentCount > 0 && ` · ${g.commentCount} comment${g.commentCount !== 1 ? 's' : ''}`}
                  {g.unpaidCount > 0 && <span className={s.unpaidText}> · {g.unpaidCount} unpaid invoice{g.unpaidCount > 1 ? 's' : ''}</span>}
                  {g.approval?.final && <span className={s.okText}> · ✓ {g.approval.reels > 1 ? 'All reels approved' : `V${g.approval.version} approved`}</span>}
                  {g.approval && !g.approval.final && g.approval.count > 0 && <span className={s.okText}> · {g.approval.reels > 1 ? `${g.approval.approvedReels}/${g.approval.reels} reels approved` : `${g.approval.count} approval${g.approval.count > 1 ? 's' : ''}`}{g.approval.waiting.length ? `, waiting for ${g.approval.waiting.join(', ')}` : ''}</span>}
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
  const [title, setTitle] = useState('')
  const [client, setClient] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [settings, setSettings] = useState(() => settingsFrom(null))
  const [err, setErr] = useState('')

  async function submit(e) {
    e.preventDefault()
    if (!settings.photos && !settings.videos) return
    try {
      const g = await api('POST', { action: 'create', title, client, email, phone, ...settingsPayload(settings) })
      setTitle(''); setClient(''); setEmail(''); setPhone(''); setSettings(settingsFrom(null))
      onCreated(g)
    } catch (e) { setErr(e.message) }
  }

  return (
    <form className={s.createForm} onSubmit={submit}>
      <div className={s.eyebrow}>New project</div>
      <input className={s.input} placeholder="Title (e.g. Kimpton Hong Kong)" value={title} onChange={e => setTitle(e.target.value)} required aria-label="Title" />
      <input className={s.input} placeholder="Client name" value={client} onChange={e => setClient(e.target.value)} aria-label="Client name" />
      <div className={s.formRow} style={{ justifyContent: 'stretch' }}>
        <input className={s.input} type="email" placeholder="Client email (for notifications)" value={email} onChange={e => setEmail(e.target.value)} aria-label="Client email" />
        <input className={s.input} type="tel" placeholder="WhatsApp number, e.g. +62…" value={phone} onChange={e => setPhone(e.target.value)} aria-label="Client WhatsApp number" />
      </div>
      <ContentSettings value={settings} onChange={setSettings} />
      <div className={s.formRow}>
        {err && <span className={s.err}>{err}</span>}
        <button className={s.cta} disabled={!settings.photos && !settings.videos}>Create →</button>
      </div>
    </form>
  )
}

function GalleryEditor({ token, onBack }) {
  const [g, setG] = useState(null)
  const [uploads, setUploads] = useState([]) // {name, pct, error}
  const [notify, setNotify] = useState(null) // { reelName, version } or {} for a general update
  const [err, setErr] = useState('')
  const [settings, setSettings] = useState(null)

  const load = useCallback(() => api('GET', null, `?token=${token}`).then(d => { setG(d); setSettings(settingsFrom(d.meta)); return d }).catch(e => setErr(e.message)), [token])
  useEffect(() => { load() }, [load])

  if (!g) return <div className={s.page}><p className={s.center}>{err || 'Loading…'}</p></div>

  const { meta, items, claimed, comments } = g
  const claimedSet = new Set(claimed)
  const photos = items.filter(i => !i.url)
  const reels = reelsOf(items.filter(i => i.url), meta.reelNames)

  const setUp = (name, patch) => setUploads(u => u.map(x => (x.name === name ? { ...x, ...patch } : x)))
  const sign = (kind, name) => api('POST', { action: 'signUpload', token, kind, name })

  // Heavy originals get a streaming copy for instant playback; the original is kept for download.
  const prepareForUpload = file => {
    setUp(file.name, { pct: 0, note: 'Preparing fast-play copy…' })
    return import('../utils/reviewCopy').then(({ prepareVideo }) => prepareVideo(file))
  }

  async function uploadPhoto(file) {
    const jpg = file.name.replace(/\.\w+$/, '') + '.jpg'
    const [origSig, prevSig, thumbSig] = await Promise.all([sign('orig', file.name), sign('prev', jpg), sign('thumb', jpg)])
    const origP = uploadFile(origSig, file, p => setUp(file.name, { pct: Math.round(p * 95) }))
    const prevP = makePreview(file).then(({ blob, w, h }) => uploadFile(prevSig, blob).then(() => ({ w, h })))
    const thumbP = makePreview(file, THUMB_PX, 0.78).then(({ blob }) => uploadFile(thumbSig, blob)) // small grid image, like Pixieset
    const [, { w, h }] = await Promise.all([origP, prevP, thumbP])
    await api('POST', { action: 'addItem', token, item: { name: file.name, original: origSig.url, download: `${origSig.url}?download=1`, preview: prevSig.url, thumb: thumbSig.url, w, h } })
  }

  // When a streaming copy was made, also store the untouched original (what Download gives).
  async function uploadMaster(file, converted) {
    if (!converted) return undefined
    const sig = await sign('master', file.name)
    await uploadFile(sig, file, p => setUp(file.name, { pct: Math.round(p * 60), note: null }))
    return sig.url
  }

  async function uploadVideo(file, reel) {
    const { blob, name, converted, fps } = await prepareForUpload(file)
    const master = await uploadMaster(file, converted)
    const sig = await sign('video', name)
    await uploadFile(sig, blob, p => setUp(file.name, { pct: Math.round((master ? 60 : 0) + p * (master ? 40 : 100)), note: null }))
    const added = await api('POST', { action: 'addItem', token, item: { name: file.name, url: sig.url, reel, master, fps } })
    if (!meta.reelThumbs?.[added.reel]) { // reels need an image cover; Dario can change it later
      try {
        const cover = await videoCover(file)
        const cs = await sign('prev', `${added.reel}-thumb.jpg`)
        await uploadFile(cs, cover)
        await api('POST', { action: 'setReelThumb', token, reel: added.reel, url: cs.url })
      } catch (e) { console.warn('[delivery] reel cover failed', e) }
    }
    return added
  }

  async function uploadDoc(file) {
    const sig = await sign('doc', file.name)
    await uploadFile(sig, file, p => setUp(file.name, { pct: Math.round(p * 100) }))
    await api('POST', { action: 'addDoc', token, name: file.name, url: sig.url, size: file.size })
  }

  // kind: 'photos' | 'docs' | 'reels' (each file = new reel) | 'version' (reel given)
  async function upload(files, kind, reel) {
    files = [...files]
    setUploads(u => [...u, ...files.map(f => ({ name: f.name, pct: 0 }))])
    let added
    const queue = [...files]
    await Promise.all(Array.from({ length: Math.min(kind === 'photos' || kind === 'docs' ? 3 : 1, queue.length) }, async () => {
      while (queue.length) {
        const file = queue.shift()
        try {
          if (kind === 'photos') await uploadPhoto(file)
          else if (kind === 'docs') await uploadDoc(file)
          else added = await uploadVideo(file, reel)
          setUp(file.name, { pct: 100, done: true })
        } catch (e) {
          setUp(file.name, { error: e.message || 'Failed' })
        }
      }
    }))
    await load()
    if (kind === 'version' && added) setNotify({ reelName: reels.find(r => r.id === reel)?.name, version: added.version })
  }

  async function replaceVideo(item, file) {
    setUploads(u => [...u, { name: file.name, pct: 0 }])
    try {
      const { blob, name, converted, fps } = await prepareForUpload(file)
      const master = await uploadMaster(file, converted)
      const sig = await sign('video', name)
      await uploadFile(sig, blob, p => setUp(file.name, { pct: Math.round((master ? 60 : 0) + p * (master ? 40 : 100)), note: null }))
      await api('POST', { action: 'replaceItem', token, id: item.id, url: sig.url, name: file.name, master, fps })
      setUp(file.name, { pct: 100, done: true })
      load()
    } catch (e) {
      setUp(file.name, { error: e.message || 'Failed' })
    }
  }

  const act = async (body, confirmText) => {
    if (confirmText && !confirm(confirmText)) return false
    try { await api('POST', { token, ...body }); await load(); return true } catch (e) { setErr(e.message); return false }
  }

  async function saveMeta(e) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    if (!settings.photos && !settings.videos) return
    await act({ action: 'update', title: f.get('title'), client: f.get('client'), email: f.get('email'), phone: f.get('phone'), ...settingsPayload(settings) })
  }

  const filePicker = (label, { accept, multiple, onPick, big }) => (
    <label className={big ? s.drop : s.ghost} style={big ? undefined : { cursor: 'pointer' }}>
      <input type="file" accept={accept} multiple={multiple} hidden onChange={e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) onPick(f) }} />
      {label}
    </label>
  )

  return (
    <div className={s.page}>
      <header className={s.adminHead}>
        <button className={s.linkBtn} onClick={onBack}>← All deliveries</button>
        <div className={s.formRow}>
          <button className={s.ghost} onClick={() => setNotify({})}>Notify client</button>
          <a className={s.ghost} href={`/delivery/${token}`} target="_blank" rel="noopener noreferrer">Open client view ↗</a>
          <CopyLink token={token} />
        </div>
      </header>

      {notify && <NotifyPanel meta={meta} token={token} {...notify} hasPhotos={photos.length > 0} reelCount={reels.length} people={g.people || []} onClose={() => setNotify(null)} />}

      <form className={s.createForm} onSubmit={saveMeta} key={[meta.title, meta.client, meta.limit, meta.email, meta.phone, (meta.approvers || []).join()].join('|')}>
        <div className={s.eyebrow}>Project settings · {linkFor(token)}</div>
        <input className={s.input} name="title" defaultValue={meta.title} aria-label="Title" />
        <input className={s.input} name="client" defaultValue={meta.client} placeholder="Client name" aria-label="Client name" />
        <div className={s.formRow} style={{ justifyContent: 'stretch' }}>
          <input className={s.input} name="email" type="email" defaultValue={meta.email} placeholder="Client email" aria-label="Client email" />
          <input className={s.input} name="phone" type="tel" defaultValue={meta.phone} placeholder="WhatsApp, e.g. +62…" aria-label="Client WhatsApp number" />
        </div>
        {settings && <ContentSettings value={settings} onChange={setSettings} claimedCount={claimed.length} />}
        <div className={s.formRow}>
          {err && <span className={s.err}>{err}</span>}
          <button className={s.cta}>Save settings</button>
        </div>
      </form>

      {uploads.length > 0 && <UploadPanel uploads={uploads} onClear={() => setUploads(u => u.filter(x => !x.done && !x.error))} />}

      {/* ── Photos ── */}
      {(meta.sections?.photos !== false || photos.length > 0) && <>
      <section className={s.adminList}>
        <h2 className={s.sectionHead}>Photos <span className={s.muted}>{photos.length} · {meta.allowDownload === false ? 'view only' : meta.limit ? `client selects up to ${meta.limit} to download` : <span className={s.warnText}>client can download ALL photos</span>}</span></h2>
        {filePicker('+ Upload photos (JPEG / PNG)', { accept: 'image/jpeg,image/png,image/webp', multiple: true, big: true, onPick: f => upload(f, 'photos') })}
      </section>
      {photos.length > 0 && <PhotoManager token={token} meta={meta} items={photos} claimedSet={claimedSet} act={act} />}
      </>}

      {/* ── Reels ── */}
      {(meta.sections?.videos !== false || reels.length > 0) && (
      <section className={s.adminList}>
        <h2 className={s.sectionHead}>Videos / reels <span className={s.muted}>{reels.length} · {meta.allowVideoDownload ? 'view + download' : 'view + comment only'}</span></h2>
        {filePicker('+ Upload new reel(s) · each file becomes its own reel', { accept: 'video/*', multiple: true, big: true, onPick: f => upload(f, 'reels') })}
        {reels.map(r => (
          <ReelAdmin
            key={r.id}
            reel={r}
            token={token}
            g={g}
            setG={setG}
            act={act}
            filePicker={filePicker}
            onNewVersion={f => upload(f.slice(0, 1), 'version', r.id)}
            onReplace={replaceVideo}
          />
        ))}
      </section>
      )}

      {/* ── Documents ── */}
      <section className={s.adminList}>
        <h2 className={s.sectionHead}>Documents <span className={s.muted}>{(g.docs || []).length} · always downloadable</span></h2>
        {filePicker('+ Upload invoices / documents (PDF, etc.)', { accept: '.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip,.png,.jpg,.jpeg', multiple: true, big: true, onPick: f => upload(f, 'docs') })}
        {(g.docs || []).map(d => (
          <div key={d.id} className={s.row}>
            <span className={s.rowTitle}><b className={s.rowType}>{(d.name.match(/\.(\w{1,5})$/)?.[1] || 'file').toUpperCase()}</b> <InlineName value={d.name} label="document" onSave={name => act({ action: 'updateDoc', id: d.id, name })} /> <span className={s.muted}>· {new Date(d.createdAt).toLocaleDateString()}{d.size ? ` · ${(d.size / 1e6).toFixed(1)} MB` : ''}</span></span>
            <Choice label={`${d.name} type`} value={!!d.invoice} onChange={v => act({ action: 'updateDoc', id: d.id, invoice: v })} options={[[true, 'Invoice'], [false, 'Document']]} />
            {d.invoice && (
              <button className={`${s.payBtn} ${d.paid ? s.payPaid : s.payUnpaid}`} onClick={() => act({ action: 'updateDoc', id: d.id, paid: !d.paid })} title={d.paid ? 'Click to mark unpaid' : 'Click to mark paid'}>
                {d.paid ? '✓ Paid' : '● Unpaid'}
              </button>
            )}
            {d.invoice && d.paid && (
              <label className={s.paidOn}>
                on
                <input
                  type="date"
                  className={s.input}
                  value={d.paidAt ? new Date(d.paidAt - new Date(d.paidAt).getTimezoneOffset() * 6e4).toISOString().slice(0, 10) : ''}
                  max={new Date().toISOString().slice(0, 10)}
                  onChange={e => e.target.value && act({ action: 'updateDoc', id: d.id, paidAt: e.target.value })}
                  aria-label={`Payment date for ${d.name}`}
                />
              </label>
            )}
            <a className={s.ghost} href={d.url} target="_blank" rel="noopener noreferrer">Open</a>
            <button className={s.ghost} onClick={() => act({ action: 'deleteDoc', id: d.id }, `Delete ${d.name}? The client won't see it anymore.`)}>Delete</button>
          </div>
        ))}
      </section>

      {(g.people || []).length > 0 && (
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
        }}>Delete project</button>
      </section>
    </div>
  )
}

function ReelAdmin({ reel, token, g, setG, act, filePicker, onNewVersion, onReplace }) {
  const [open, setOpen] = useState(false)
  const next = (reel.latest.version ?? reel.versions.length) + 1
  const st = approvalState(g.approvals?.[reel.latest.id], g.meta.approvers || [])
  const reelComments = g.comments.filter(c => reel.versions.some(v => v.id === c.itemId) && !c.parentId)

  return (
    <article className={s.reelCard}>
      <div className={s.reelHead}>
        <div className={s.reelHeadMain}>
          <span className={s.reelThumb}>
            {g.meta.reelThumbs?.[reel.id] ? <img src={g.meta.reelThumbs[reel.id]} alt="" /> : <video src={`${reel.latest.url}#t=1`} preload="metadata" muted playsInline />}
          </span>
          <div>
          <InlineName className={s.reelName} value={reel.name} label="reel" onSave={name => act({ action: 'setReelName', reel: reel.id, name })} />
          <div className={s.muted}>
            {reel.versions.length} version{reel.versions.length > 1 ? 's' : ''} · {reelComments.length} comment{reelComments.length !== 1 ? 's' : ''}
            {st.final ? <span className={s.okText}> · ✓ V{reel.latest.version ?? reel.versions.length} approved</span> : st.count > 0 && <span className={s.okText}> · {st.count} approval{st.count > 1 ? 's' : ''}{st.waiting.length ? `, waiting for ${st.waiting.join(', ')}` : ''}</span>}
          </div>
          {!g.meta.reelThumbs?.[reel.id] && <div className={s.muted} style={{ fontSize: 11 }}>Tip: Open review → pause on a frame → 🖼 Set as thumbnail</div>}
          </div>
        </div>
        <div className={s.formRow}>
          {filePicker(`+ Upload V${next} with fixes`, { accept: 'video/*', onPick: onNewVersion })}
          <button className={open ? s.cta : s.ghost} onClick={() => setOpen(o => !o)}>{open ? 'Close review' : 'Open review'}</button>
        </div>
      </div>
      {reel.versions.map((v, idx) => (
        <div key={v.id} className={s.row}>
          <span className={s.rowTitle}><b className={s.rowType}>V{v.version ?? idx + 1}</b> {v.name}{v === reel.latest && reel.versions.length > 1 && <span className={s.muted}> · latest</span>}</span>
          {filePicker('Replace this file', { accept: 'video/*', onPick: f => onReplace(v, f[0]) })}
          <button className={s.ghost} onClick={() => act({ action: 'deleteItem', id: v.id }, `Delete ${v.name}? Its comments stay hidden with it.`)}>Delete</button>
        </div>
      ))}
      {open && (
        <VideoReview
          token={token}
          onReply={(parent, text) => api('POST', { action: 'reply', token, parentId: parent.id, text })}
          onComment={payload => api('POST', { action: 'comment', token, ...payload })}
          onUnapprove={(itemId, key) => api('POST', { action: 'unapprove', token, itemId, key })}
          onSetThumb={async blob => {
            const sig = await api('POST', { action: 'signUpload', token, kind: 'prev', name: `${reel.id}-thumb.jpg` })
            await uploadFile(sig, new Blob([blob], { type: 'image/jpeg' }))
            const meta = await api('POST', { action: 'setReelThumb', token, reel: reel.id, url: sig.url })
            setG(prev => ({ ...prev, meta }))
          }}
          data={{ items: reel.versions, comments: g.comments, approvals: g.approvals, approvers: g.meta.approvers || [], poster: g.meta.reelThumbs?.[reel.id] }}
          setData={updater => setG(prev => ({ ...prev, ...updater({ items: reel.versions, comments: prev.comments, approvals: prev.approvals, approvers: prev.meta.approvers || [] }) }))}
          admin={c => (
            <div className={s.formRow} style={{ justifyContent: 'flex-start', marginTop: 8 }}>
              <button className={s.linkBtn} onClick={() => act({ action: 'resolveComment', id: c.id, resolved: !c.resolved })}>{c.resolved ? 'Reopen' : 'Resolve'}</button>
              <button className={s.linkBtn} onClick={() => act({ action: 'deleteComment', id: c.id }, 'Delete comment?')}>Delete</button>
            </div>
          )}
        />
      )}
    </article>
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
          {selIds.length === 1 && <button className={s.ghost} onClick={() => act({ action: 'setCover', id: selIds[0] })}>Set as cover (banner)</button>}
          {selIds.length <= 4 && <button className={s.ghost} onClick={async () => { if (await act({ action: 'setHighlights', ids: selIds })) setSel(new Set()) }}>Use as folder preview ({selIds.length}/4)</button>}
          <button className={s.ghost} onClick={() => setSel(new Set())}>Clear</button>
          <button className={s.cta} onClick={bulkDelete}>Delete {selIds.length}</button>
        </>}
        {selIds.length === 0 && <span className={s.muted}>Click photos to select · Shift-click for a range · pick 1 for the banner cover, up to 4 for the folder preview</span>}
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
              {(meta.coverId === i.id || (meta.highlights || []).includes(i.id)) && (
                <span className={s.coverTag}>{[meta.coverId === i.id && 'Cover', (meta.highlights || []).includes(i.id) && `Preview ${(meta.highlights || []).indexOf(i.id) + 1}`].filter(Boolean).join(' · ')}</span>
              )}
              {claimedSet.has(i.id) && <span className={s.badge}>↓ Downloaded</span>}
            </figure>
          )
        })}
      </div>
    </section>
  )
}

function NotifyPanel({ meta, token, reelName, version, hasPhotos, reelCount, people, onClose }) {
  const everyone = [...new Set([meta.email, ...people.map(p => p.email)].filter(Boolean))]
  const link = linkFor(token)
  const hi = meta.client ? `Hi ${meta.client},` : 'Hi,'
  const what = version > 1
    ? `Version ${version} of "${reelName || meta.title}" is ready with your changes.`
    : hasPhotos && reelCount
      ? `Your photos and ${reelCount === 1 ? 'reel' : 'reels'} from "${meta.title}" are ready.`
      : hasPhotos ? `Your photos from "${meta.title}" are ready.` : `"${meta.title}" is ready for your review.`
  const action = version > 1 || !hasPhotos
    ? 'You can watch it and leave comments here:'
    : reelCount ? 'You can download the photos and review the reels here:' : 'You can view and download them here:'
  const body = `${hi}\n\n${what}\n${action}\n${link}\n\nThanks,\nDario`
  const subject = version > 1 ? `${reelName || meta.title}: version ${version} ready` : `${meta.title}: ready for you`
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

const settingsFrom = meta => ({
  photos: meta?.sections?.photos ?? true,
  videos: meta?.sections?.videos ?? true,
  allowDownload: meta?.allowDownload !== false,
  allowVideoDownload: meta?.allowVideoDownload === true,
  limited: meta ? (meta.limit ?? 0) > 0 : true, // new projects: client selects a set number
  limit: meta?.limit > 0 ? meta.limit : 10,
  approvers: (meta?.approvers || []).join(', '),
})

function Choice({ value, onChange, options, label }) {
  return (
    <div className={s.segment} role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={String(v)} type="button" role="radio" aria-checked={value === v} className={value === v ? s.cta : s.ghost} onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  )
}

// What the project contains, and what the client may do with each kind of file.
function ContentSettings({ value: v, onChange, claimedCount }) {
  const set = patch => onChange({ ...v, ...patch })
  const access = [[true, 'View + download'], [false, 'View only']]
  return (
    <div className={s.contentSettings}>
      <div className={s.fieldLabel}>What's in this project?</div>

      <div className={`${s.kindBox} ${v.photos ? '' : s.kindOff}`}>
        <label className={s.kindHead}>
          <input type="checkbox" checked={v.photos} onChange={e => set({ photos: e.target.checked })} /> Photos
        </label>
        {v.photos && <>
          <div className={s.kindRow}>
            <span className={s.kindLabel}>Client can</span>
            <Choice label="Photo access" value={v.allowDownload} onChange={x => set({ allowDownload: x })} options={access} />
          </div>
          {v.allowDownload && (
            <div className={s.kindRow}>
              <span className={s.kindLabel}>How many?{claimedCount ? ` · ${claimedCount} downloaded so far` : ''}</span>
              <Choice label="How many photos the client can download" value={v.limited} onChange={x => set({ limited: x })} options={[[true, 'Client selects up to…'], [false, 'All photos']]} />
              {v.limited
                ? <input className={s.input} style={{ maxWidth: 110 }} type="number" min="1" value={v.limit} onChange={e => set({ limit: e.target.value })} aria-label="Number of photos the client can select and download" />
                : <span className={s.warnText}>Client can download every photo, without selecting.</span>}
            </div>
          )}
        </>}
      </div>

      <div className={`${s.kindBox} ${v.videos ? '' : s.kindOff}`}>
        <label className={s.kindHead}>
          <input type="checkbox" checked={v.videos} onChange={e => set({ videos: e.target.checked })} /> Videos / reels
        </label>
        {v.videos && <>
          <div className={s.kindRow}>
            <span className={s.kindLabel}>Client can</span>
            <Choice label="Video access" value={v.allowVideoDownload} onChange={x => set({ allowVideoDownload: x })} options={[[false, 'View + comment only'], [true, 'View + download']]} />
          </div>
          {v.allowVideoDownload && <p className={s.muted} style={{ margin: 0 }}>Clients download exactly the file you upload.</p>}
          <label className={s.kindRow}>
            <span className={s.kindLabel}>Who must approve?</span>
            <input className={s.input} value={v.approvers} onChange={e => set({ approvers: e.target.value })} placeholder="Optional, e.g. Mark Chen, Sara Lim · empty = any one approval" aria-label="Required approvers" />
          </label>
        </>}
      </div>
      {!v.photos && !v.videos && <span className={s.err}>Choose at least photos or videos.</span>}
    </div>
  )
}

const settingsPayload = v => ({
  photos: v.photos, videos: v.videos,
  allowDownload: v.allowDownload, allowVideoDownload: v.allowVideoDownload,
  limit: v.allowDownload && v.limited ? Math.max(1, parseInt(v.limit, 10) || 1) : 0, approvers: v.approvers,
})

// Always-visible upload progress (bottom-right), so it's clear something is happening
// wherever you are on the page.
function UploadPanel({ uploads, onClear }) {
  const [open, setOpen] = useState(true)
  const active = uploads.filter(u => !u.done && !u.error)
  const failed = uploads.filter(u => u.error)
  const title = active.length
    ? `Uploading ${active.length} file${active.length > 1 ? 's' : ''}…`
    : failed.length ? `${failed.length} upload${failed.length > 1 ? 's' : ''} failed` : `All ${uploads.length} uploads done ✓`

  useEffect(() => {
    if (!active.length) return
    const warn = e => { e.preventDefault(); e.returnValue = '' } // closing the tab would stop uploads
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [active.length])

  return (
    <aside className={`${s.uploadPanel} ${failed.length && !active.length ? s.uploadPanelErr : ''}`} role="status" aria-live="polite">
      <div className={s.uploadPanelHead}>
        <button className={s.uploadPanelTitle} onClick={() => setOpen(o => !o)} aria-expanded={open}>{title} {open ? '▾' : '▴'}</button>
        {!active.length && <button className={s.uploadPanelX} onClick={onClear} aria-label="Close">×</button>}
      </div>
      {open && (
        <div className={s.uploadPanelList}>
          {active.length > 0 && <p className={s.uploadPanelHint}>Keep this tab open until it finishes.</p>}
          {uploads.map(u => (
            <div key={u.name} className={s.uploadItem}>
              <div className={s.uploadItemTop}>
                <span className={s.uploadItemName}>{u.name}</span>
                <span className={u.error ? s.err : s.muted}>{u.error ? 'Failed' : u.done ? '✓' : u.note && u.pct === 0 ? '' : `${u.pct}%`}</span>
              </div>
              {u.error
                ? <div className={s.err}>{u.error}</div>
                : !u.done && (
                  <>
                    <div className={s.uploadBar}><div className={s.uploadBarFill} style={{ width: `${u.note && u.pct === 0 ? 0 : u.pct}%` }} /></div>
                    {u.note && <div className={s.uploadItemNote}>{u.note}</div>}
                  </>
                )}
            </div>
          ))}
        </div>
      )}
    </aside>
  )
}

// Click ✎ to rename in place · Enter or clicking away saves · Esc cancels.
function InlineName({ value, onSave, className, label }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(value)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const cancelled = useRef(false)
  const start = () => { setText(value); setErr(''); cancelled.current = false; setEditing(true) }
  const save = async () => {
    if (cancelled.current || busy) return
    const t = text.trim()
    if (!t || t === value) { setEditing(false); return }
    setBusy(true); setErr('')
    const ok = await onSave(t)
    setBusy(false)
    if (ok === false) { setErr("Couldn't save, try again"); return }
    setEditing(false)
  }
  const cancel = () => { cancelled.current = true; setEditing(false); setErr('') }
  if (!editing) {
    return (
      <span className={`${s.inlineName} ${className || ''}`}>
        {value}
        <button className={s.renameBtn} onClick={start} aria-label={`Rename ${label}`} title="Rename">✎</button>
      </span>
    )
  }
  return (
    <span className={s.inlineEdit}>
      <input
        className={s.input}
        value={text}
        autoFocus
        disabled={busy}
        onChange={e => setText(e.target.value)}
        onBlur={save}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } if (e.key === 'Escape') cancel() }}
        aria-label={`New ${label} name`}
        maxLength={200}
      />
      <button className={s.cta} onMouseDown={e => e.preventDefault()} onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      <button className={s.ghost} onMouseDown={e => { e.preventDefault(); cancel() }}>Cancel</button>
      {err && <span className={s.err}>{err}</span>}
    </span>
  )
}
