import { useEffect, useRef, useState, useCallback } from 'react'
import s from './Delivery.module.css'

export const fmtTime = t => {
  const m = Math.floor(t / 60)
  const sec = Math.floor(t % 60)
  return `${m}:${String(sec).padStart(2, '0')}`
}

export default function Delivery({ token }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    fetch(`/api/delivery/${token}`)
      .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(setData)
      .catch(code => setError(code === 404 ? 'This link is invalid or has expired.' : 'Could not load this delivery.'))
  }, [token])

  if (error) return <div className={s.page}><p className={s.center}>{error}</p></div>
  if (!data) return <div className={s.page}><p className={s.center}>Loading…</p></div>

  return (
    <div className={s.page}>
      <header className={s.header}>
        <span className={s.brand}>Dario Viegas<span className={s.dot}>.</span></span>
        <div>
          {data.client && <div className={s.eyebrow}>{data.client}</div>}
          <h1 className={s.title}>{data.title}</h1>
        </div>
      </header>
      {data.type === 'photos'
        ? <PhotoGallery token={token} data={data} setData={setData} />
        : <VideoReview token={token} data={data} setData={setData} />}
    </div>
  )
}

/* ─────────────────────────── Photos ─────────────────────────── */

function triggerDownloads(items) {
  // Browsers throttle bursts of downloads; space them out.
  items.forEach((item, i) => setTimeout(() => {
    const a = document.createElement('a')
    a.href = item.download
    a.download = item.name
    document.body.appendChild(a)
    a.click()
    a.remove()
  }, i * 700))
}

function PhotoGallery({ token, data, setData }) {
  const storeKey = `dlv_sel_${token}`
  const [selected, setSelected] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem(storeKey)) || []) } catch { return new Set() }
  })
  const selectedRef = useRef(selected) // latest selection, safe across rapid clicks
  selectedRef.current = selected
  const [open, setOpen] = useState(null) // index in items
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const unlimited = !data.limit
  const claimed = new Set(data.claimed)
  const remaining = unlimited ? Infinity : Math.max(0, data.limit - claimed.size)
  const pending = [...selected].filter(id => !claimed.has(id))

  useEffect(() => {
    try { localStorage.setItem(storeKey, JSON.stringify(pending)) } catch {}
  }, [pending.join(','), storeKey])

  const toggle = id => {
    if (claimed.has(id)) return
    const prev = selectedRef.current
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else if ([...prev].filter(x => !claimed.has(x)).length >= remaining) {
      setMsg(`You can choose ${data.limit} photos in total.`)
      return
    } else next.add(id)
    selectedRef.current = next
    setMsg('')
    setSelected(next)
  }

  async function claim(ids) {
    if (!ids.length) return
    if (!unlimited && !confirm(
      `Download ${ids.length} photo${ids.length > 1 ? 's' : ''}?\n\nThis uses ${ids.length} of your ${remaining} remaining downloads and can't be undone.`
    )) return
    setBusy(true); setMsg('')
    try {
      const r = await fetch(`/api/delivery/${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'claim', ids }),
      })
      const json = await r.json()
      if (!r.ok) { setMsg(json.error || 'Something went wrong.'); return }
      setData(json)
      setSelected(new Set())
      triggerDownloads(json.items.filter(i => ids.includes(i.id)))
    } finally {
      setBusy(false)
    }
  }

  const items = data.items
  const claimedItems = items.filter(i => claimed.has(i.id))

  return (
    <>
      <div className={s.infoBar}>
        <span>{items.length} photos</span>
        {unlimited
          ? <button className={s.linkBtn} onClick={() => claim(items.filter(i => !claimed.has(i.id)).map(i => i.id))} disabled={busy}>Download all</button>
          : <span><b>{remaining}</b> of {data.limit} downloads remaining</span>}
      </div>

      {claimedItems.length > 0 && (
        <section className={s.claimed}>
          <div className={s.eyebrow}>Your downloads</div>
          <div className={s.claimedList}>
            {claimedItems.map(i => (
              <a key={i.id} href={i.download} download={i.name} className={s.chip}>↓ {i.name}</a>
            ))}
            {claimedItems.length > 1 && (
              <button className={s.chip} onClick={() => triggerDownloads(claimedItems)}>↓ Download all again</button>
            )}
          </div>
        </section>
      )}

      <div className={s.grid}>
        {items.map((item, idx) => {
          const isClaimed = claimed.has(item.id)
          const isSel = selected.has(item.id)
          return (
            <figure key={item.id} className={`${s.tile} ${isSel ? s.sel : ''}`}>
              <img
                src={item.preview}
                alt={item.name}
                loading="lazy"
                width={item.w}
                height={item.h}
                onClick={() => setOpen(idx)}
                onContextMenu={e => e.preventDefault()}
                draggable={false}
              />
              {isClaimed
                ? <a className={s.badge} href={item.download} download={item.name}>↓ Downloaded</a>
                : !unlimited && (
                  <button
                    className={`${s.pick} ${isSel ? s.pickOn : ''}`}
                    onClick={() => toggle(item.id)}
                    aria-pressed={isSel}
                    aria-label={isSel ? `Unselect ${item.name}` : `Select ${item.name}`}
                  >{isSel ? '✓' : '+'}</button>
                )}
            </figure>
          )
        })}
      </div>

      {(pending.length > 0 || msg) && (
        <div className={s.bar} role="status">
          <span>{msg || `${pending.length} selected`}</span>
          {pending.length > 0 && (
            <div className={s.barActions}>
              <button className={s.ghost} onClick={() => { setSelected(new Set()); setMsg('') }}>Clear</button>
              <button className={s.cta} onClick={() => claim(pending)} disabled={busy}>
                {busy ? 'Preparing…' : `Download ${pending.length}`}
              </button>
            </div>
          )}
        </div>
      )}

      {open !== null && (
        <Lightbox
          items={items}
          index={open}
          setIndex={setOpen}
          claimed={claimed}
          selected={selected}
          unlimited={unlimited}
          onToggle={toggle}
        />
      )}
    </>
  )
}

function Lightbox({ items, index, setIndex, claimed, selected, unlimited, onToggle }) {
  const item = items[index]
  const go = useCallback(d => setIndex(i => (i + d + items.length) % items.length), [items.length, setIndex])

  useEffect(() => {
    const onKey = e => {
      if (e.key === 'Escape') setIndex(null)
      if (e.key === 'ArrowRight') go(1)
      if (e.key === 'ArrowLeft') go(-1)
    }
    window.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = '' }
  }, [go, setIndex])

  const isClaimed = claimed.has(item.id)
  const isSel = selected.has(item.id)

  return (
    <div className={s.lightbox} onClick={() => setIndex(null)}>
      <img src={item.preview} alt={item.name} onClick={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()} draggable={false} />
      <button className={`${s.nav} ${s.prev}`} onClick={e => { e.stopPropagation(); go(-1) }} aria-label="Previous">‹</button>
      <button className={`${s.nav} ${s.next}`} onClick={e => { e.stopPropagation(); go(1) }} aria-label="Next">›</button>
      <div className={s.lbBar} onClick={e => e.stopPropagation()}>
        <span>{index + 1} / {items.length} · {item.name}</span>
        {isClaimed
          ? <a className={s.cta} href={item.download} download={item.name}>↓ Download</a>
          : !unlimited && <button className={isSel ? s.cta : s.ghost} onClick={() => onToggle(item.id)}>{isSel ? '✓ Selected' : '+ Select'}</button>}
        <button className={s.ghost} onClick={() => setIndex(null)} aria-label="Close">Close</button>
      </div>
    </div>
  )
}

/* ─────────────────────────── Video ─────────────────────────── */

export function VideoReview({ token, data, setData, admin }) {
  const [activeId, setActiveId] = useState(data.items[0]?.id)
  const [duration, setDuration] = useState(0)
  const [stamp, setStamp] = useState(null)
  const [name, setName] = useState(() => { try { return localStorage.getItem('dlv_name') || '' } catch { return '' } })
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const videoRef = useRef(null)

  const video = data.items.find(i => i.id === activeId)
  const comments = data.comments.filter(c => c.itemId === activeId)

  if (!video) return <p className={s.center}>No video uploaded yet.</p>

  const seek = t => {
    const v = videoRef.current
    if (!v) return
    v.currentTime = t
    v.pause()
    v.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  const captureStamp = () => {
    const v = videoRef.current
    if (!v) return
    v.pause()
    setStamp(v.currentTime)
  }

  async function submit(e) {
    e.preventDefault()
    if (!text.trim()) return
    setBusy(true); setErr('')
    try { localStorage.setItem('dlv_name', name) } catch {}
    const t = stamp ?? videoRef.current?.currentTime ?? 0
    const r = await fetch(`/api/delivery/${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'comment', itemId: activeId, t, name, text }),
    })
    const json = await r.json()
    setBusy(false)
    if (!r.ok) { setErr(json.error || 'Could not post comment.'); return }
    setData(d => ({ ...d, comments: [...d.comments, json].sort((a, b) => a.t - b.t) }))
    setText(''); setStamp(null)
  }

  return (
    <div className={s.review}>
      {data.items.length > 1 && (
        <div className={s.versions}>
          {data.items.map(v => (
            <button key={v.id} className={v.id === activeId ? s.cta : s.ghost} onClick={() => { setActiveId(v.id); setStamp(null) }}>
              {v.name}
            </button>
          ))}
        </div>
      )}

      <div className={s.playerCol}>
        <video
          ref={videoRef}
          key={video.id}
          src={video.url}
          controls
          playsInline
          preload="metadata"
          controlsList="nodownload"
          onContextMenu={e => e.preventDefault()}
          onLoadedMetadata={e => setDuration(e.currentTarget.duration)}
          className={s.video}
        />
        <div className={s.markers} aria-label="Comment markers">
          {duration > 0 && comments.map(c => (
            <button
              key={c.id}
              className={`${s.marker} ${c.resolved ? s.markerDone : ''}`}
              style={{ left: `${(c.t / duration) * 100}%` }}
              onClick={() => seek(c.t)}
              title={`${fmtTime(c.t)} · ${c.name}: ${c.text}`}
              aria-label={`Comment at ${fmtTime(c.t)} by ${c.name}`}
            />
          ))}
        </div>

        <form className={s.commentForm} onSubmit={submit}>
          <div className={s.formRow}>
            <input className={s.input} placeholder="Your name" value={name} onChange={e => setName(e.target.value)} maxLength={60} aria-label="Your name" />
            <button type="button" className={s.stamp} onClick={captureStamp} title="Use current video time">
              @ {fmtTime(stamp ?? 0)}
            </button>
          </div>
          <textarea
            className={s.textarea}
            placeholder="Leave feedback at this moment…"
            value={text}
            onFocus={() => stamp === null && captureStamp()}
            onChange={e => setText(e.target.value)}
            maxLength={2000}
            rows={3}
            aria-label="Comment"
          />
          <div className={s.formRow}>
            {err && <span className={s.err}>{err}</span>}
            <button className={s.cta} disabled={busy || !text.trim()}>{busy ? 'Posting…' : 'Post comment'}</button>
          </div>
        </form>
      </div>

      <aside className={s.comments}>
        <div className={s.eyebrow}>{comments.length} comment{comments.length !== 1 ? 's' : ''}</div>
        {comments.length === 0 && <p className={s.muted}>Pause anywhere and type to leave timestamped feedback.</p>}
        {comments.map(c => (
          <div key={c.id} className={`${s.comment} ${c.resolved ? s.resolved : ''}`}>
            <button className={s.time} onClick={() => seek(c.t)}>{fmtTime(c.t)}</button>
            <div className={s.commentBody}>
              <div className={s.commentName}>{c.name}{c.resolved && ' · Resolved'}</div>
              <p>{c.text}</p>
              {admin && admin(c)}
            </div>
          </div>
        ))}
      </aside>
    </div>
  )
}
