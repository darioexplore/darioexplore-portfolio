import { useEffect, useRef, useState, useCallback } from 'react'
import s from './Delivery.module.css'
import VideoReview, { reelsOf, approvalState } from './VideoReview'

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
      {data.cover ? (
        <header className={s.hero}>
          <img src={data.cover} alt="" className={s.heroImg} />
          <div className={s.heroInner}>
            <span className={s.brand}>Dario Viegas<span className={s.dot}>.</span></span>
            <div>
              {data.client && <div className={s.heroEyebrow}>{data.client}</div>}
              <h1 className={s.title}>{data.title}</h1>
              <a href="#gallery" className={s.heroCta}>View gallery ↓</a>
            </div>
          </div>
        </header>
      ) : (
        <header className={s.header}>
          <span className={s.brand}>Dario Viegas<span className={s.dot}>.</span></span>
          <div>
            {data.client && <div className={s.eyebrow}>{data.client}</div>}
            <h1 className={s.title}>{data.title}</h1>
          </div>
        </header>
      )}
      <div id="gallery" />
      <Sections token={token} data={data} setData={setData} />
    </div>
  )
}

/* ─────────────────────── Photos + reels ─────────────────────── */

function Sections({ token, data, setData }) {
  const photos = data.photos ?? (data.type === 'photos' ? data.items : [])
  const reels = reelsOf(data.videos ?? (data.type === 'video' ? data.items : []))
  const sections = [
    ...(photos.length ? [{ id: 'photos', label: `Photos · ${photos.length}` }] : []),
    ...reels.map(r => ({ id: r.id, reel: r, label: r.name, done: approvalState(data.approvals?.[r.latest.id], data.approvers).final })),
  ]
  const [tab, setTab] = useState(null)
  const current = sections.find(x => x.id === tab) || sections[0]
  if (!current) return <p className={s.center}>Your files will appear here soon.</p>

  return (
    <>
      {sections.length > 1 && (
        <nav className={s.sectionTabs} aria-label="Deliverables">
          {sections.map(x => (
            <button key={x.id} className={`${s.sectionTab} ${x === current ? s.sectionTabOn : ''}`} onClick={() => setTab(x.id)} aria-current={x === current}>
              {x.reel && <span className={s.sectionKind}>{x.done ? '✓ Reel' : 'Reel'}</span>}
              {x.label}
            </button>
          ))}
        </nav>
      )}
      {current.id === 'photos'
        ? <PhotoGallery token={token} data={{ ...data, items: photos }} setData={setData} />
        : <VideoReview key={current.id} token={token} data={{ ...data, items: current.reel.versions }} setData={setData} />}
    </>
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
  const [zipping, setZipping] = useState(null) // { done, total }

  const viewOnly = data.allowDownload === false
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

  async function deliver(list) {
    if (list.length === 1) return triggerDownloads(list)
    setZipping({ done: 0, total: list.length }); setMsg('')
    try {
      const { downloadAsZip } = await import('../utils/zipDownload')
      await downloadAsZip(`${data.title}${data.client ? ` - ${data.client}` : ''}`, list, (done, total) => setZipping({ done, total }))
    } catch (e) {
      setMsg(`Zip failed (${e.message}). Downloading photos one by one instead.`)
      triggerDownloads(list)
    } finally {
      setZipping(null)
    }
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
      await deliver((json.photos ?? json.items).filter(i => ids.includes(i.id) && i.download))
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
        {viewOnly
          ? <span>View only</span>
          : unlimited
            ? <button className={s.linkBtn} onClick={() => claim(items.map(i => i.id))} disabled={busy || !!zipping}>↓ Download all ({items.length}) as ZIP</button>
            : <span><b>{remaining}</b> of {data.limit} downloads remaining</span>}
      </div>

      {!viewOnly && claimedItems.length > 0 && (
        <section className={s.claimed}>
          <div className={s.eyebrow}>Your downloads</div>
          <div className={s.claimedList}>
            {claimedItems.map(i => (
              <a key={i.id} href={i.download} download={i.name} className={s.chip}>↓ {i.name}</a>
            ))}
            {claimedItems.length > 1 && (
              <button className={`${s.chip} ${s.chipStrong}`} onClick={() => deliver(claimedItems)} disabled={!!zipping}>↓ All {claimedItems.length} as ZIP</button>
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
              {viewOnly ? null : isClaimed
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

      {(pending.length > 0 || msg || zipping) && (
        <div className={s.bar} role="status">
          <span>{zipping ? `Preparing ZIP… ${zipping.done}/${zipping.total} photos` : msg || `${pending.length} selected`}</span>
          {pending.length > 0 && !zipping && (
            <div className={s.barActions}>
              <button className={s.ghost} onClick={() => { setSelected(new Set()); setMsg('') }}>Clear</button>
              <button className={s.cta} onClick={() => claim(pending)} disabled={busy}>
                {busy ? 'Preparing…' : pending.length > 1 ? `Download ${pending.length} as ZIP` : 'Download'}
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
          viewOnly={viewOnly}
          onToggle={toggle}
        />
      )}
    </>
  )
}

function Lightbox({ items, index, setIndex, claimed, selected, unlimited, viewOnly, onToggle }) {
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
        {viewOnly ? null : isClaimed
          ? <a className={s.cta} href={item.download} download={item.name}>↓ Download</a>
          : !unlimited && <button className={isSel ? s.cta : s.ghost} onClick={() => onToggle(item.id)}>{isSel ? '✓ Selected' : '+ Select'}</button>}
        <button className={s.ghost} onClick={() => setIndex(null)} aria-label="Close">Close</button>
      </div>
    </div>
  )
}
