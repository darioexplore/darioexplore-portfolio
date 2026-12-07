import { useCallback, useEffect, useRef, useState } from 'react'
import s from './Delivery.module.css'

const COLORS = ['#E53935', '#FFD400', '#FFFFFF', '#00C2FF']
const COMMON_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60]
const PEN_W = 0.004 // stroke width as a fraction of frame width

// ── helpers ──────────────────────────────────────────────────
const frameOf = (t, fps) => Math.floor(t * fps + 1e-4)
const timeOfFrame = (f, fps) => (f + 0.5) / fps // mid-frame: avoids landing on the previous frame

export function timecode(t, fps) {
  const nominal = Math.round(fps)
  const total = frameOf(t, fps)
  const ff = total % nominal
  const secs = Math.floor(total / nominal)
  const p = n => String(n).padStart(2, '0')
  return `${p(Math.floor(secs / 3600))}:${p(Math.floor(secs / 60) % 60)}:${p(secs % 60)}:${p(ff)}`
}

function drawStrokes(ctx, strokes, w, h) {
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const st of strokes) {
    if (!st.p.length) continue
    ctx.strokeStyle = st.c
    ctx.lineWidth = Math.max(1.5, st.w * w)
    ctx.beginPath()
    ctx.moveTo(st.p[0][0] * w, st.p[0][1] * h)
    for (const [x, y] of st.p) ctx.lineTo(x * w, y * h)
    if (st.p.length === 1) ctx.lineTo(st.p[0][0] * w + 0.1, st.p[0][1] * h)
    ctx.stroke()
  }
}


// ── component ────────────────────────────────────────────────
const nameKey = n => String(n || '').trim().toLowerCase().replace(/\s+/g, ' ')
export function approvalState(list, approvers = []) {
  list = Array.isArray(list) ? list : list ? [list] : [] // tolerate older single-approval data
  const done = new Set(list.map(a => nameKey(a.name)))
  const waiting = approvers.filter(n => !done.has(nameKey(n)))
  return { final: approvers.length ? waiting.length === 0 : list.length > 0, waiting, count: list.length }
}

// Group video files into reels (each reel = its versions, oldest first).
export function reelsOf(videos = [], names = {}) {
  const map = new Map()
  for (const v of videos) {
    const id = v.reel || 'main'
    if (!map.has(id)) map.set(id, [])
    map.get(id).push(v)
  }
  return [...map].map(([id, versions]) => {
    versions.sort((a, b) => (a.version ?? 0) - (b.version ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0))
    return { id, versions, latest: versions[versions.length - 1], name: names[id] || versions[0].name.replace(/\.\w+$/, '').replace(/[_-]+/g, ' ') }
  })
}

const vLabel = (v, idx) => `V${v.version ?? idx + 1}`

// onReply(parent, text, name) → saved reply; admin passes its own (posts as Dario).
export default function VideoReview({ token, data, setData, admin, onReply, onComment, onUnapprove, onSetThumb, active = true }) {
  const latest = data.items[data.items.length - 1]
  const [activeId, setActiveId] = useState(null) // null = follow the latest version
  const video = data.items.find(i => i.id === activeId) || latest
  if (!video) return <p className={s.center}>No video uploaded yet.</p>
  const countFor = id => data.comments.filter(c => c.itemId === id && !c.parentId).length
  return (
    <div className={s.review}>
      {data.items.length > 1 && (
        <div className={s.versions} role="tablist" aria-label="Versions">
          {data.items.map((v, idx) => (
            <button key={v.id} role="tab" aria-selected={v.id === video.id} className={v.id === video.id ? s.cta : s.ghost} onClick={() => setActiveId(v === latest ? null : v.id)} title={v.name}>
              {approvalState(data.approvals?.[v.id], data.approvers).final && '✓ '}{vLabel(v, idx)}{v === latest && ' · Latest'}{countFor(v.id) > 0 && ` · ${countFor(v.id)} 💬`}
            </button>
          ))}
        </div>
      )}
      {data.items.length > 1 && video !== latest && (
        <div className={s.oldVersion}>
          You're viewing an older version. <button className={s.linkBtn} onClick={() => setActiveId(null)}>Go to {vLabel(latest, data.items.length - 1)} →</button>
        </div>
      )}
      <Player key={video.id + video.url} token={token} video={video} comments={data.comments.filter(c => c.itemId === video.id)} setData={setData} admin={admin} onReply={onReply} onComment={onComment}
        approvals={[].concat(data.approvals?.[video.id] || [])} approvers={data.approvers || []} onSetThumb={onSetThumb} poster={data.poster} active={active} label={vLabel(video, data.items.indexOf(video))} isLatest={video === latest} onUnapprove={onUnapprove} />
    </div>
  )
}

function Player({ token, video, comments: all, setData, admin, onReply, onComment, approvals, approvers, label, isLatest, onUnapprove, onSetThumb, poster, active = true }) {
  const [thumbState, setThumbState] = useState('') // '' | 'saving' | 'saved' | error text
  const comments = all.filter(c => !c.parentId)
  const repliesOf = id => all.filter(c => c.parentId === id).sort((a, b) => a.createdAt - b.createdAt)
  const [replyTo, setReplyTo] = useState(null)
  const [replyText, setReplyText] = useState('')
  const [replyBusy, setReplyBusy] = useState(false)
  const vRef = useRef(null)
  const wrapRef = useRef(null)
  const cvRef = useRef(null)
  const drawingRef = useRef(null) // stroke in progress
  const [meta, setMeta] = useState(null) // {w, h, duration}
  const [fps, setFps] = useState(video.fps || 25)
  const fpsKnown = useRef(!!video.fps)
  const [t, setT] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [drawMode, setDrawMode] = useState(false)
  const [color, setColor] = useState(COLORS[0])
  const [strokes, setStrokes] = useState([]) // draft annotation
  const [activeComment, setActiveComment] = useState(null)
  const [stamp, setStamp] = useState(null)
  const [name, setName] = useState(() => { try { return localStorage.getItem('dlv_name') || '' } catch { return '' } })
  const [email, setEmail] = useState(() => { try { return localStorage.getItem('dlv_email') || '' } catch { return '' } })
  const rememberMe = () => { try { localStorage.setItem('dlv_name', name.trim()); localStorage.setItem('dlv_email', email.trim()) } catch {} }
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [loadError, setLoadError] = useState(false)
  // Originals can be heavier than the viewer's connection. Rather than stutter, wait until
  // the browser says the rest can play without stopping, then play.
  const [loadingToPlay, setLoadingToPlay] = useState(false)
  const [bufPct, setBufPct] = useState(0)
  const wantPlay = useRef(false)
  const samples = useRef([]) // [wallSeconds, bufferedEndSeconds] to estimate download speed
  const [waitSecs, setWaitSecs] = useState(null)
  const bufEndNow = () => {
    const v = vRef.current
    if (!v?.buffered.length) return 0
    let end = 0
    for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.5) end = Math.max(end, v.buffered.end(i))
    return end
  }
  // Can playback start now and reach the end without stopping, at the measured loading speed?
  const readyToPlay = () => {
    const v = vRef.current
    if (!v?.duration) return false
    const end = bufEndNow(), remaining = v.duration - v.currentTime, ahead = end - v.currentTime
    if (end >= v.duration - 0.1) { setWaitSecs(0); return true }
    const ss = samples.current, a = ss[0], b = ss[ss.length - 1]
    if (!a || b[0] - a[0] < 1.5) return false // not enough data to judge yet
    const rate = (b[1] - a[1]) / (b[0] - a[0]) // seconds of video loaded per second
    const need = remaining * Math.max(0, 1 - rate) * 1.15 + 1
    setWaitSecs(rate > 0 ? Math.max(0, Math.ceil((need - ahead) / rate)) : null)
    return ahead >= need
  }

  const restore = useRef(null)
  const [buffering, setBuffering] = useState(true)

  const frame = frameOf(t, fps)
  const duration = meta?.duration || 0

  // Which saved drawing to show: the selected comment, while paused on its frame.
  const shown = !playing && activeComment && frameOf(activeComment.t, fps) === frame ? activeComment : null

  // ── canvas rendering ──
  const redraw = useCallback(() => {
    const cv = cvRef.current
    if (!cv) return
    const dpr = window.devicePixelRatio || 1
    const w = cv.clientWidth, h = cv.clientHeight
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr) }
    const ctx = cv.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    if (shown?.drawing) drawStrokes(ctx, shown.drawing, w, h)
    drawStrokes(ctx, drawingRef.current ? [...strokes, drawingRef.current] : strokes, w, h)
  }, [strokes, shown])

  useEffect(() => { redraw() }, [redraw])
  useEffect(() => {
    const ro = new ResizeObserver(redraw)
    if (wrapRef.current) ro.observe(wrapRef.current)
    return () => ro.disconnect()
  }, [redraw])

  // ── playback ──
  const seekTo = useCallback(time => {
    const v = vRef.current
    if (!v) return
    wantPlay.current = false
    samples.current = []
    setLoadingToPlay(false)
    v.pause()
    v.currentTime = Math.max(0, Math.min(time, (v.duration || 0) - 0.001))
    setT(v.currentTime)
  }, [])

  const step = useCallback(d => {
    const v = vRef.current
    if (!v) return
    seekTo(timeOfFrame(frameOf(v.currentTime, fps) + d, fps))
  }, [fps, seekTo])

  const playWhenReady = useCallback(() => {
    const v = vRef.current
    if (!v) return
    wantPlay.current = true
    if (readyToPlay()) { setLoadingToPlay(false); v.play().catch(() => {}); return }
    v.pause()
    setLoadingToPlay(true)
  }, [])
  const togglePlay = useCallback(() => {
    const v = vRef.current
    if (!v) return
    if (v.paused && !wantPlay.current) { setDrawMode(false); setActiveComment(null); playWhenReady() }
    else { wantPlay.current = false; setLoadingToPlay(false); v.pause() }
  }, [playWhenReady])
  const onBufferProgress = () => {
    const v = vRef.current
    if (!v?.duration) return
    const end = bufEndNow()
    setBufPct(Math.min(1, end / v.duration))
    const now = performance.now() / 1000
    samples.current = [...samples.current.filter(([t]) => now - t < 4), [now, end]]
    if (wantPlay.current && v.paused && readyToPlay()) { setLoadingToPlay(false); v.play().catch(() => {}) }
  }

  // Older uploads have no stored fps: measure it from real playback, without extra downloads.
  useEffect(() => {
    const v = vRef.current
    if (!playing || fpsKnown.current || !v || !('requestVideoFrameCallback' in v)) return
    const times = []
    let id
    const onFrame = (_, m) => {
      times.push(m.mediaTime)
      if (times.length < 10) { id = v.requestVideoFrameCallback(onFrame); return }
      const d = times.slice(1).map((t, i) => t - times[i]).filter(x => x > 0).sort((a, b) => a - b)
      if (d.length) {
        const raw = 1 / d[Math.floor(d.length / 2)]
        setFps([23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60].reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a)))
        fpsKnown.current = true
      }
    }
    id = v.requestVideoFrameCallback(onFrame)
    return () => v.cancelVideoFrameCallback?.(id)
  }, [playing])

  // Smooth timecode while playing
  useEffect(() => {
    if (!playing) return
    let id
    const tick = () => { setT(vRef.current?.currentTime || 0); id = requestAnimationFrame(tick) }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [playing])

  // Keyboard: space = play/pause, ←/→ = one frame, shift = one second
  // Hidden (pre-loading) players: no keyboard shortcuts, and stop playback when hidden.
  useEffect(() => { if (!active) { wantPlay.current = false; setLoadingToPlay(false); vRef.current?.pause() } }, [active])

  useEffect(() => {
    if (!active) return
    const onKey = e => {
      if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return
      if (e.key === ' ') { e.preventDefault(); togglePlay() }
      else if (e.key === 'ArrowRight') { e.preventDefault(); e.shiftKey ? seekTo(vRef.current.currentTime + 1) : step(1) }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); e.shiftKey ? seekTo(vRef.current.currentTime - 1) : step(-1) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [togglePlay, step, seekTo, active])

  async function onLoaded(e) {
    const v = e.currentTarget
    setLoadError(false)
    setMeta({ w: v.videoWidth, h: v.videoHeight, duration: v.duration })
    const r = restore.current
    restore.current = null
    if (r) { // switched to the local copy mid-session: keep position and play state
      v.currentTime = r.t
      setT(r.t)
      if (r.playing) v.play().catch(() => {})
    } else setT(0)
  }

  // ── timeline scrubbing ──
  const scrub = e => {
    const r = e.currentTarget.getBoundingClientRect()
    seekTo(((e.clientX - r.left) / r.width) * duration)
  }
  const onTrackDown = e => {
    if (e.target.dataset.marker) return
    e.currentTarget.setPointerCapture(e.pointerId)
    scrub(e)
  }

  // ── drawing ──
  const pt = e => {
    const r = cvRef.current.getBoundingClientRect()
    const r3 = n => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000
    return [r3((e.clientX - r.left) / r.width), r3((e.clientY - r.top) / r.height)]
  }
  const onDown = e => {
    if (!drawMode) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drawingRef.current = { c: color, w: PEN_W, p: [pt(e)] }
    if (stamp === null) setStamp(vRef.current.currentTime)
    setActiveComment(null)
    redraw()
  }
  const onMove = e => {
    const st = drawingRef.current
    if (!st) return
    const p = pt(e), last = st.p[st.p.length - 1]
    if (Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) < 0.003) return
    st.p.push(p)
    redraw()
  }
  const onUp = () => {
    const st = drawingRef.current
    if (!st) return
    drawingRef.current = null
    setStrokes(prev => [...prev, st])
  }

  const startDraw = () => {
    vRef.current?.pause()
    setDrawMode(d => !d)
    if (stamp === null) setStamp(vRef.current?.currentTime ?? 0)
  }

  // ── comments ──
  const openComment = c => { seekTo(c.t); setActiveComment(c); setDrawMode(false) }

  async function submit(e) {
    e.preventDefault()
    if (!text.trim()) return
    setBusy(true); setErr('')
    if (!onComment) {
      if (!name.trim()) { setErr('Please add your name so Dario knows who wrote this.'); return }
      rememberMe()
    }
    const at = stamp ?? vRef.current?.currentTime ?? 0
    const payload = { itemId: video.id, t: at, text, drawing: strokes.length ? strokes : undefined }
    let json
    try {
      if (onComment) json = await onComment(payload)
      else {
        const r = await fetch(`/api/delivery/${token}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'comment', name, email, ...payload }),
        })
        json = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(json.error || 'Could not post comment.')
      }
    } catch (e) {
      setErr(e.message); setBusy(false); return
    }
    setBusy(false)
    setData(d => ({ ...d, comments: [...d.comments, json].sort((a, b) => a.t - b.t) }))
    setText(''); setStamp(null); setStrokes([]); setDrawMode(false); setActiveComment(json)
  }

  async function sendReply(parent) {
    if (!replyText.trim()) return
    setReplyBusy(true); setErr('')
    try {
      let saved
      if (onReply) saved = await onReply(parent, replyText)
      else {
        if (!name.trim()) throw new Error('Please add your name first.')
        try { localStorage.setItem('dlv_name', name) } catch {}
        const r = await fetch(`/api/delivery/${token}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'comment', parentId: parent.id, name, email, text: replyText }),
        })
        saved = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(saved.error || 'Could not send reply.')
      }
      setData(d => ({ ...d, comments: [...d.comments, saved] }))
      setReplyText(''); setReplyTo(null)
    } catch (e) {
      setErr(e.message)
    } finally {
      setReplyBusy(false)
    }
  }

  const discardDraft = () => { setStrokes([]); setStamp(null); setDrawMode(false) }

  const stageStyle = meta
    ? { width: `min(100%, calc(70vh * ${meta.w} / ${meta.h}))`, aspectRatio: `${meta.w} / ${meta.h}` }
    : { aspectRatio: '16 / 9', maxHeight: '70vh' }

  return (
    <>
      <div className={s.playerCol}>
        <ApprovalBar
          approvals={approvals}
          approvers={approvers}
          label={label}
          canApprove={!onComment && isLatest}
          isAdmin={!!onComment}
          name={name}
          setName={setName}
          onApprove={async () => {
            const r = await fetch(`/api/delivery/${token}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'approve', itemId: video.id, name, email }),
            })
            const json = await r.json().catch(() => ({}))
            if (!r.ok) throw new Error(json.error || 'Could not approve.')
            rememberMe()
            setData(d => {
              const list = (d.approvals?.[video.id] || []).filter(a => a.key !== json.key)
              return { ...d, approvals: { ...(d.approvals || {}), [video.id]: [...list, { name: json.name, at: json.at, key: json.key }] } }
            })
          }}
          onUnapprove={onUnapprove && (async a => {
            await onUnapprove(video.id, a.key)
            setData(d => ({ ...d, approvals: { ...(d.approvals || {}), [video.id]: (d.approvals?.[video.id] || []).filter(x => x.key !== a.key) } }))
          })}
        />
        <div ref={wrapRef} className={s.stage} style={stageStyle}>
          <video
            ref={vRef}
            src={video.url}
            playsInline
            preload={active ? 'auto' : 'metadata'} // hidden players must not compete for bandwidth
            muted={muted}
            crossOrigin="anonymous"
            poster={poster}
            onLoadedMetadata={onLoaded}
            onPlay={() => setPlaying(true)}
            onPause={() => { setPlaying(false); setT(vRef.current.currentTime) }}
            onClick={togglePlay}
            onError={() => setLoadError(true)}
            onWaiting={() => { setBuffering(true); if (wantPlay.current) playWhenReady() }}
            onProgress={onBufferProgress}
            onEnded={() => { wantPlay.current = false }}
            onSeeking={() => setBuffering(true)}
            onCanPlay={() => setBuffering(false)}
            onPlaying={() => setBuffering(false)}
            onSeeked={() => { setBuffering(false); setT(vRef.current.currentTime); onBufferProgress() }}
            onContextMenu={e => e.preventDefault()}
            className={s.video}
          />
          <canvas
            ref={cvRef}
            className={`${s.canvas} ${drawMode ? s.canvasOn : ''}`}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          />
          {loadingToPlay && !loadError
            ? <div className={s.buffering} aria-live="polite"><span className={s.spinner} />Loading original file… {Math.round(bufPct * 100)}%{waitSecs ? ` · plays in ~${waitSecs}s` : ''}</div>
            : buffering && !loadError && <div className={s.buffering} aria-live="polite"><span className={s.spinner} />Loading…</div>}
          {loadError && (
            <div className={s.stageError}>
              This video can't be played right now.<br />{admin ? 'Use “Replace file” above to upload it again. Comments are kept.' : 'Please ask Dario to re-upload it.'}
            </div>
          )}
          {shown && <div className={s.stageTag}>{shown.name} · {timecode(shown.t, fps)}</div>}
        </div>

        {/* Timeline */}
        <div className={s.track} onPointerDown={onTrackDown} onPointerMove={e => e.buttons === 1 && !e.target.dataset.marker && scrub(e)} role="slider" aria-label="Timeline" aria-valuemin={0} aria-valuemax={duration} aria-valuenow={t}>
          <div className={s.trackLoaded} style={{ width: `${bufPct * 100}%` }} />
          <div className={s.trackFill} style={{ width: duration ? `${(t / duration) * 100}%` : 0 }} />
          {duration > 0 && comments.map(c => (
            <button
              key={c.id}
              data-marker="1"
              className={`${s.marker} ${c.resolved ? s.markerDone : ''} ${activeComment?.id === c.id ? s.markerOn : ''}`}
              style={{ left: `${(c.t / duration) * 100}%` }}
              onClick={() => openComment(c)}
              title={`${timecode(c.t, fps)} · ${c.name}: ${c.text}`}
              aria-label={`Comment at ${timecode(c.t, fps)} by ${c.name}`}
            />
          ))}
        </div>

        {/* Controls */}
        <div className={s.controls}>
          <button className={s.ctl} onClick={() => step(-1)} aria-label="Previous frame" title="Previous frame (←)">‹</button>
          <button className={s.ctl} onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'} title="Play / pause (space)">{playing ? '❚❚' : '▶'}</button>
          <button className={s.ctl} onClick={() => step(1)} aria-label="Next frame" title="Next frame (→)">›</button>
          <span className={s.tc}>{timecode(t, fps)} <span className={s.mutedTc}>/ {timecode(duration, fps)} · F{frame} · {fps}fps</span></span>
          <span className={s.spacer} />
          <button className={`${s.ctl} ${drawMode ? s.ctlOn : ''}`} onClick={startDraw} aria-pressed={drawMode} title="Draw on this frame">✎ Draw</button>
          {drawMode && COLORS.map(c => (
            <button key={c} className={`${s.swatch} ${color === c ? s.swatchOn : ''}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={`Pen colour ${c}`} />
          ))}
          {strokes.length > 0 && <>
            <button className={s.ctl} onClick={() => setStrokes(st => st.slice(0, -1))} title="Undo stroke">↶</button>
            <button className={s.ctl} onClick={() => setStrokes([])} title="Clear drawing">Clear</button>
          </>}
          <button className={s.ctl} onClick={() => setMuted(m => !m)} aria-label={muted ? 'Unmute' : 'Mute'}>{muted ? '🔇' : '🔊'}</button>
          <button className={s.ctl} onClick={() => wrapRef.current?.requestFullscreen?.()} aria-label="Fullscreen">⛶</button>
          {onSetThumb && (
            <button className={s.ctl} disabled={thumbState === 'saving'} title="Use the frame on screen as this reel's thumbnail" onClick={async () => {
              const v = vRef.current
              if (!v?.videoWidth) return
              v.pause(); setThumbState('saving')
              try {
                const scale = Math.min(1, 1600 / v.videoWidth)
                const c = Object.assign(document.createElement('canvas'), { width: Math.round(v.videoWidth * scale), height: Math.round(v.videoHeight * scale) })
                c.getContext('2d').drawImage(v, 0, 0, c.width, c.height)
                const blob = await new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('capture failed'))), 'image/jpeg', 0.85))
                await onSetThumb(blob)
                setThumbState('saved'); setTimeout(() => setThumbState(''), 2000)
              } catch (e) { setThumbState(e.message || 'Failed') }
            }}>{thumbState === 'saving' ? 'Saving…' : thumbState === 'saved' ? 'Thumbnail set ✓' : thumbState ? `⚠ ${thumbState}` : '🖼 Set as thumbnail'}</button>
          )}
          {video.download && <a className={`${s.ctl} ${s.ctlDownload}`} href={video.download} download={video.name} title="Download this version (original quality)">↓ Download</a>}
        </div>

        <form className={s.commentForm} onSubmit={submit}>
          <div className={s.formRow}>
            {onComment
              ? <span className={s.postingAs}>Commenting as <b>Dario</b></span>
              : <>
                  <input className={s.input} placeholder="Your name (required)" value={name} onChange={e => setName(e.target.value)} maxLength={60} aria-label="Your name" required />
                  <input className={s.input} type="email" placeholder="Email for updates (optional)" value={email} onChange={e => setEmail(e.target.value)} maxLength={200} aria-label="Your email, optional" />
                </>}
            <button type="button" className={s.stamp} onClick={() => { vRef.current.pause(); setStamp(vRef.current.currentTime) }} title="Pin comment to the current frame">
              @ {timecode(stamp ?? t, fps)}
            </button>
          </div>
          <textarea
            className={s.textarea}
            placeholder="Pause on a frame, draw if you like, and describe the change…"
            value={text}
            onFocus={() => { vRef.current?.pause(); if (stamp === null) setStamp(vRef.current?.currentTime ?? 0) }}
            onChange={e => setText(e.target.value)}
            maxLength={2000}
            rows={3}
            aria-label="Comment"
          />
          <div className={s.formRow}>
            {strokes.length > 0 && <span className={s.muted}>✎ Drawing attached</span>}
            {err && <span className={s.err}>{err}</span>}
            {(strokes.length > 0 || stamp !== null) && <button type="button" className={s.ghost} onClick={discardDraft}>Discard</button>}
            <button className={s.cta} disabled={busy || !text.trim()}>{busy ? 'Posting…' : 'Post comment'}</button>
          </div>
        </form>
      </div>

      <aside className={s.comments}>
        <div className={s.eyebrow}>{comments.length} comment{comments.length !== 1 ? 's' : ''}</div>
        {comments.length === 0 && <p className={s.muted}>Step through frames with ← →, pause, draw on the frame and leave a note.</p>}
        {comments.map(c => (
          <article key={c.id} className={`${s.thread} ${c.resolved ? s.resolved : ''} ${activeComment?.id === c.id ? s.threadOn : ''}`}>
            <Message c={c} admin={admin} stamp={
              <button className={s.stampChip} onClick={() => openComment(c)} title="Jump to this frame">
                ▶ {timecode(c.t, fps).slice(3)}{c.drawing && ' ✎'}
              </button>
            } />
            {repliesOf(c.id).length > 0 && (
              <div className={s.replies}>
                {repliesOf(c.id).map(r => <Message key={r.id} c={r} admin={admin} />)}
              </div>
            )}
            {replyTo === c.id ? (
              <div className={s.composer}>
                {!onReply && !name && (
                  <input className={s.input} placeholder="Your name" value={name} onChange={e => setName(e.target.value)} maxLength={60} aria-label="Your name" />
                )}
                <textarea
                  className={s.textarea}
                  rows={2}
                  autoFocus
                  placeholder="Write a reply…"
                  value={replyText}
                  onChange={e => setReplyText(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) sendReply(c) }}
                  maxLength={2000}
                  aria-label="Reply"
                />
                <div className={s.formRow}>
                  <span className={s.hint}>⌘ + Enter to send</span>
                  <button type="button" className={s.ghost} onClick={() => { setReplyTo(null); setReplyText('') }}>Cancel</button>
                  <button type="button" className={s.cta} disabled={replyBusy || !replyText.trim()} onClick={() => sendReply(c)}>{replyBusy ? 'Sending…' : 'Send'}</button>
                </div>
              </div>
            ) : (
              <button className={s.replyBtn} onClick={() => { setReplyTo(c.id); setReplyText('') }}>
                ↳ Reply{repliesOf(c.id).length > 0 && ` · ${repliesOf(c.id).length} ${repliesOf(c.id).length === 1 ? 'reply' : 'replies'}`}
              </button>
            )}
          </article>
        ))}
      </aside>
    </>
  )
}

function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.round(h / 24)
  return d < 7 ? `${d}d ago` : new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

function Message({ c, stamp, admin }) {
  const initials = (c.admin ? 'Dario' : c.name || '?').trim().split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase()
  return (
    <div className={`${s.msg} ${c.admin ? s.msgDario : ''}`}>
      <span className={s.avatar} aria-hidden="true">{initials}</span>
      <div className={s.msgMain}>
        <div className={s.msgHead}>
          <span className={s.msgName}>{c.admin ? 'Dario' : c.name}</span>
          {c.admin && <span className={s.adminBadge}>Creator</span>}
          <span className={s.msgTime} title={new Date(c.createdAt).toLocaleString()}>{ago(c.createdAt)}</span>
          {c.resolved && <span className={s.msgResolved}>✓ Resolved</span>}
        </div>
        {stamp}
        <p className={s.msgText}>{c.text}</p>
        {admin && <div className={s.msgAdmin}>{admin(c)}</div>}
      </div>
    </div>
  )
}

function ApprovalBar({ approvals, approvers, label, canApprove, isAdmin, name, setName, onApprove, onUnapprove }) {
  const [step, setStep] = useState('idle') // idle | confirm | busy
  const [err, setErr] = useState('')
  const { final, waiting } = approvalState(approvals, approvers)
  const iApproved = approvals.some(a => nameKey(a.name) === nameKey(name))

  const go = async () => {
    if (!name.trim()) { setErr('Add your name to approve.'); return }
    setStep('busy'); setErr('')
    try { await onApprove(); setStep('idle') } catch (e) { setErr(e.message); setStep('confirm') }
  }

  return (
    <div className={`${s.approval} ${final ? s.approvalDone : ''}`} role="status">
      <div className={s.approvalInfo}>
        {final && <div className={s.approvalTitle}><span className={s.approvalIcon} aria-hidden="true">✓</span><b>{label} approved{approvers.length ? ' · final' : ''}</b></div>}
        {approvals.length > 0 ? (
          <div className={s.approverList}>
            {approvals.map(a => (
              <span key={a.key} className={s.approverChip} title={new Date(a.at).toLocaleString()}>
                ✓ {a.name}
                {onUnapprove && <button className={s.chipX} onClick={() => confirm(`Remove ${a.name}'s approval?`) && onUnapprove(a)} aria-label={`Remove ${a.name}'s approval`}>×</button>}
              </span>
            ))}
          </div>
        ) : (
          <span className={s.muted}>{isAdmin ? `${label}: waiting for client approval` : 'Happy with this version?'}</span>
        )}
        {waiting.length > 0 && <span className={s.waiting}>Waiting for {waiting.join(', ')}</span>}
      </div>

      {canApprove && !iApproved && (step === 'idle' ? (
        <button className={s.approveBtn} onClick={() => setStep('confirm')}>✓ Approve {label}</button>
      ) : (
        <div className={s.approveConfirm}>
          <span>Approve <b>{label}</b>?</span>
          {!name.trim() && <input className={s.input} style={{ maxWidth: 180 }} placeholder="Your name" value={name} onChange={e => setName(e.target.value)} maxLength={60} aria-label="Your name" autoFocus />}
          <button className={s.approveBtn} disabled={step === 'busy'} onClick={go}>{step === 'busy' ? 'Approving…' : 'Yes, approve'}</button>
          <button className={s.ghost} onClick={() => { setStep('idle'); setErr('') }}>Cancel</button>
        </div>
      ))}
      {canApprove && iApproved && <span className={s.muted}>You approved this version</span>}
      {err && <span className={s.err}>{err}</span>}
    </div>
  )
}
