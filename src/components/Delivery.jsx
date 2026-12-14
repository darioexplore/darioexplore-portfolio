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
          <picture>
            {data.coverThumb && <source media="(max-width: 700px)" srcSet={data.coverThumb} />}
            <img src={data.cover} alt="" className={s.heroImg} fetchpriority="high" />
          </picture>
          <div className={s.heroInner}>
            <span className={s.brand}>Dario Viegas<span className={s.dot}>.</span></span>
            <div>
              {data.client && <div className={s.heroEyebrow}>{data.client}</div>}
              <h1 className={s.title}>{data.title}</h1>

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

// Navigation lives in the URL hash (#photos, #reels, #reel=<id>) so the phone's back button works.
// Every in-page step is a real history entry; the on-page "← back" buttons use history.back()
// when they can, so the phone's back gesture and the buttons always agree.
function useHashView() {
  const read = () => decodeURIComponent(window.location.hash.slice(1))
  const [view, setView] = useState(read)
  useEffect(() => {
    const on = () => setView(read())
    window.addEventListener('popstate', on)
    window.addEventListener('hashchange', on)
    return () => { window.removeEventListener('popstate', on); window.removeEventListener('hashchange', on) }
  }, [])
  const top = () => document.getElementById('gallery')?.scrollIntoView()
  const go = v => {
    history.pushState({ dv: true }, '', v ? '#' + encodeURIComponent(v).replace(/%3D/g, '=') : window.location.pathname)
    setView(v)
    top()
  }
  // Back to `to`: undo our own step if the previous entry is it, else jump there.
  const back = to => {
    if (history.state?.dv && history.state.from === to) { history.back(); top() } else go(to)
  }
  const goFrom = v => {
    history.pushState({ dv: true, from: read() }, '', v ? '#' + encodeURIComponent(v).replace(/%3D/g, '=') : window.location.pathname)
    setView(v)
    top()
  }
  return [view, goFrom, back]
}

// Reel covers are small JPGs (made at upload). Never a <video>: phones choke on several 4K decoders.
const ReelThumb = ({ data, reel }) => data.reelThumbs?.[reel.id]
  ? <img src={data.reelThumbs[reel.id]} alt="" loading="lazy" decoding="async" />
  : <span aria-hidden="true">▶</span>

// Only the open reel has a player; nothing video-related loads until a reel is opened.
function Sections({ token, data, setData }) {
  const reels = reelsOf(data.videos ?? (data.type === 'video' ? data.items : []), data.reelNames)
  const { content, activeReel } = sectionsView({ token, data, setData, reels })
  return (
    <>
      {content}
      {activeReel && <VideoReview key={activeReel.id} token={token} data={{ ...data, items: activeReel.versions, poster: data.reelThumbs?.[activeReel.id] }} setData={setData} />}
    </>
  )
}

function sectionsView({ token, data, setData, reels }) {
  const photos = data.photos ?? (data.type === 'photos' ? data.items : [])
  const docs = data.docs || []
  const [view, go, goBack] = useHashView()
  const isDone = r => approvalState(data.approvals?.[r.latest.id], data.approvers).final
  const kinds = [photos.length && 'photos', reels.length && 'reels', docs.length && 'docs'].filter(Boolean)

  if (!kinds.length) return { content: <p className={s.center}>Your files will appear here soon.</p> }

  const reelId = view.startsWith('reel=') ? view.slice(5) : null
  const reel = reels.find(r => r.id === reelId) || (reels.length === 1 && view === 'reels' ? reels[0] : null)

  const photoGallery = <PhotoGallery token={token} data={{ ...data, items: photos }} setData={setData} />
  const docList = <DocumentList docs={docs} />
  const review = r => ({ content: null, activeReel: r }) // the player itself is rendered (pre-mounted) by Sections
  const reelList = (
    <div className={s.folderGrid}>
      {reels.map(r => (
        <button key={r.id} className={s.folder} onClick={() => go(`reel=${r.id}`)}>
          <span className={s.folderThumb}><ReelThumb data={data} reel={r} /></span>
          <span className={s.folderBody}>
            <span className={s.folderKind}>{isDone(r) ? '✓ Approved' : 'Reel'}</span>
            <span className={s.folderTitle}>{r.name}</span>
            <span className={s.muted}>{r.versions.length > 1 ? `V${r.latest.version ?? r.versions.length} · latest` : '1 version'}</span>
          </span>
        </button>
      ))}
    </div>
  )
  const back = (label, to) => <div className={s.backBar}><button className={s.backLink} onClick={() => goBack(to)}>← {label}</button></div>

  // Only one kind of content → show it directly.
  if (kinds.length === 1) {
    if (photos.length) return { content: photoGallery }
    if (docs.length) return { content: docList }
    if (reels.length === 1) return review(reels[0])
    return reel ? { content: back('All reels', ''), activeReel: reel } : { content: reelList }
  }

  // Several kinds → folders.
  if (view === 'photos' && photos.length) return { content: <>{back('All files', '')}{photoGallery}</> }
  if (view === 'docs' && docs.length) return { content: <>{back('All files', '')}{docList}</> }
  if (reel) return { content: back(reels.length > 1 ? 'All reels' : 'All files', reels.length > 1 ? 'reels' : ''), activeReel: reel }
  if (view === 'reels' && reels.length) return { content: <>{back('All files', '')}{reelList}</> }

  const approved = reels.filter(isDone).length
  const unpaid = docs.filter(d => d.invoice && !d.paid).length
  return { content: (
    <div className={s.folderGrid}>
      {photos.length > 0 && (
        <button className={s.folder} onClick={() => go('photos')}>
          <span className={`${s.folderThumb} ${s.mosaic}`}>
            {[...new Set([...(data.highlights || []), data.cover, ...photos.map(p => p.thumb || p.preview)].filter(Boolean))].slice(0, 4).map(src => <img key={src} src={src} alt="" loading="lazy" />)}
          </span>
          <span className={s.folderBody}>
            <span className={s.folderKind}>Folder</span>
            <span className={s.folderTitle}>Photos</span>
            <span className={s.muted}>{photos.length} photo{photos.length !== 1 ? 's' : ''}{data.allowDownload === false ? ' · view only' : ''}</span>
          </span>
        </button>
      )}
      {reels.length > 0 && (
        <button className={s.folder} onClick={() => go(reels.length === 1 ? `reel=${reels[0].id}` : 'reels')}>
          <span className={s.folderThumb}><ReelThumb data={data} reel={reels[0]} /></span>
          <span className={s.folderBody}>
            <span className={s.folderKind}>Folder</span>
            <span className={s.folderTitle}>{reels.length === 1 ? 'Reel' : 'Reels'}</span>
            <span className={s.muted}>{reels.length} reel{reels.length !== 1 ? 's' : ''}{approved ? ` · ${approved} approved` : ''}</span>
          </span>
        </button>
      )}
      {docs.length > 0 && (
        <button className={s.folder} onClick={() => go('docs')}>
          <span className={`${s.folderThumb} ${s.docThumb}`}>
            <span className={s.docSheet}><span className={s.docExt}>{ext(docs[0].name)}</span></span>
          </span>
          <span className={s.folderBody}>
            <span className={s.folderKind}>Folder</span>
            <span className={s.folderTitle}>Documents</span>
            <span className={s.muted}>{docs.length} file{docs.length !== 1 ? 's' : ''}{unpaid ? <span className={s.unpaidText}> · {unpaid} unpaid invoice{unpaid > 1 ? 's' : ''}</span> : docs.some(d => d.invoice) ? ' · invoices paid ✓' : ''}</span>
          </span>
        </button>
      )}
    </div>
  ) }
}

const ext = name => (name.match(/\.(\w{1,5})$/)?.[1] || 'file').toUpperCase()
const fmtSize = b => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : b ? `${Math.max(1, Math.round(b / 1e3))} KB` : '')

function DocumentList({ docs }) {
  return (
    <section className={s.docList}>
      <div className={s.eyebrow}>Documents</div>
      {docs.some(d => d.invoice && !d.paid) && (
        <p className={s.unpaidNote}>{docs.filter(d => d.invoice && !d.paid).length === 1 ? 'There is 1 unpaid invoice. Please find it below.' : `There are ${docs.filter(d => d.invoice && !d.paid).length} unpaid invoices. Please find them below.`} Thank you!</p>
      )}
      {docs.map(d => (
        <a key={d.id} className={s.docRow} href={d.download} download={d.name}>
          <span className={s.docBadge}>{ext(d.name)}</span>
          <span className={s.docName}>{d.name}</span>
          <span className={s.docMeta}>
            {d.invoice && (d.paid
              ? <span className={s.paidTag}>✓ Paid{d.paidAt ? ` · ${new Date(d.paidAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : ''}</span>
              : <span className={s.unpaidTag}>Unpaid</span>)}
            <span className={s.muted}>{[d.invoice ? 'Invoice' : null, fmtSize(d.size), new Date(d.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })].filter(Boolean).join(' · ')}</span>
          </span>
          <span className={s.docDl}>↓ Download</span>
        </a>
      ))}
    </section>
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
                src={item.thumb || item.preview}
                decoding="async"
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
  // The open photo is a history entry: the phone's back gesture closes it instead of leaving the page.
  const close = useCallback(() => history.back(), [])
  useEffect(() => {
    history.pushState({ ...history.state, lb: true }, '')
    const onPop = () => setIndex(null)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [setIndex])
  useEffect(() => { // next/previous photos are ready before the swipe
    for (const d of [1, -1]) new Image().src = items[(index + d + items.length) % items.length].preview
  }, [index, items])
  const touch = useRef(null)

  useEffect(() => {
    const onKey = e => {
      if (e.key === 'Escape') close()
      if (e.key === 'ArrowRight') go(1)
      if (e.key === 'ArrowLeft') go(-1)
    }
    window.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = '' }
  }, [go, close])

  const isClaimed = claimed.has(item.id)
  const isSel = selected.has(item.id)

  return (
    <div
      className={s.lightbox}
      onClick={close}
      onTouchStart={e => { touch.current = e.touches[0].clientX }}
      onTouchEnd={e => { const dx = e.changedTouches[0].clientX - (touch.current ?? 0); if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1) }}
    >
      <img src={item.preview} alt={item.name} onClick={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()} draggable={false} />
      <button className={`${s.nav} ${s.prev}`} onClick={e => { e.stopPropagation(); go(-1) }} aria-label="Previous">‹</button>
      <button className={`${s.nav} ${s.next}`} onClick={e => { e.stopPropagation(); go(1) }} aria-label="Next">›</button>
      <div className={s.lbBar} onClick={e => e.stopPropagation()}>
        <span>{index + 1} / {items.length} · {item.name}</span>
        {viewOnly ? null : isClaimed
          ? <a className={s.cta} href={item.download} download={item.name}>↓ Download</a>
          : !unlimited && <button className={isSel ? s.cta : s.ghost} onClick={() => onToggle(item.id)}>{isSel ? '✓ Selected' : '+ Select'}</button>}
        <button className={s.ghost} onClick={close} aria-label="Close">Close</button>
      </div>
    </div>
  )
}
