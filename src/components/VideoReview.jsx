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

// Detect frame rate from consecutive decoded frames; snap to a standard rate.
function detectFps(video) {
  return new Promise(resolve => {
    if (!('requestVideoFrameCallback' in HTMLVideoElement.prototype)) return resolve(25)
    const times = []
    const wasMuted = video.muted
    const done = fps => { video.pause(); video.muted = wasMuted; video.currentTime = 0; resolve(fps) }
    const timeout = setTimeout(() => done(25), 2500)
    const onFrame = (_, meta) => {
      times.push(meta.mediaTime)
      if (times.length < 8) return video.requestVideoFrameCallback(onFrame)
      clearTimeout(timeout)
      const deltas = times.slice(1).map((t, i) => t - times[i]).filter(d => d > 0).sort((a, b) => a - b)
      const raw = 1 / deltas[Math.floor(deltas.length / 2)]
      done(COMMON_FPS.reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a)))
    }
    video.muted = true
    video.requestVideoFrameCallback(onFrame)
    video.play().catch(() => { clearTimeout(timeout); done(25) })
  })
}

// ── component ────────────────────────────────────────────────
export default function VideoReview({ token, data, setData, admin }) {
  const [activeId, setActiveId] = useState(data.items[0]?.id)
  const video = data.items.find(i => i.id === activeId)
  if (!video) return <p className={s.center}>No video uploaded yet.</p>
  return (
    <div className={s.review}>
      {data.items.length > 1 && (
        <div className={s.versions}>
          {data.items.map(v => (
            <button key={v.id} className={v.id === activeId ? s.cta : s.ghost} onClick={() => setActiveId(v.id)}>{v.name}</button>
          ))}
        </div>
      )}
      <Player key={video.id + video.url} token={token} video={video} comments={data.comments.filter(c => c.itemId === video.id)} setData={setData} admin={admin} />
    </div>
  )
}

function Player({ token, video, comments, setData, admin }) {
  const vRef = useRef(null)
  const wrapRef = useRef(null)
  const cvRef = useRef(null)
  const drawingRef = useRef(null) // stroke in progress
  const [meta, setMeta] = useState(null) // {w, h, duration}
  const [fps, setFps] = useState(25)
  const [t, setT] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [drawMode, setDrawMode] = useState(false)
  const [color, setColor] = useState(COLORS[0])
  const [strokes, setStrokes] = useState([]) // draft annotation
  const [activeComment, setActiveComment] = useState(null)
  const [stamp, setStamp] = useState(null)
  const [name, setName] = useState(() => { try { return localStorage.getItem('dlv_name') || '' } catch { return '' } })
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [loadError, setLoadError] = useState(false)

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
    v.pause()
    v.currentTime = Math.max(0, Math.min(time, (v.duration || 0) - 0.001))
    setT(v.currentTime)
  }, [])

  const step = useCallback(d => {
    const v = vRef.current
    if (!v) return
    seekTo(timeOfFrame(frameOf(v.currentTime, fps) + d, fps))
  }, [fps, seekTo])

  const togglePlay = useCallback(() => {
    const v = vRef.current
    if (!v) return
    if (v.paused) { setDrawMode(false); setActiveComment(null); v.play() } else v.pause()
  }, [])

  // Smooth timecode while playing
  useEffect(() => {
    if (!playing) return
    let id
    const tick = () => { setT(vRef.current?.currentTime || 0); id = requestAnimationFrame(tick) }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [playing])

  // Keyboard: space = play/pause, ←/→ = one frame, shift = one second
  useEffect(() => {
    const onKey = e => {
      if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return
      if (e.key === ' ') { e.preventDefault(); togglePlay() }
      else if (e.key === 'ArrowRight') { e.preventDefault(); e.shiftKey ? seekTo(vRef.current.currentTime + 1) : step(1) }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); e.shiftKey ? seekTo(vRef.current.currentTime - 1) : step(-1) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [togglePlay, step, seekTo])

  async function onLoaded(e) {
    const v = e.currentTarget
    setLoadError(false)
    setMeta({ w: v.videoWidth, h: v.videoHeight, duration: v.duration })
    setFps(await detectFps(v))
    setT(0)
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
    try { localStorage.setItem('dlv_name', name) } catch {}
    const at = stamp ?? vRef.current?.currentTime ?? 0
    const r = await fetch(`/api/delivery/${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'comment', itemId: video.id, t: at, name, text, drawing: strokes.length ? strokes : undefined }),
    })
    const json = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setErr(json.error || 'Could not post comment.'); return }
    setData(d => ({ ...d, comments: [...d.comments, json].sort((a, b) => a.t - b.t) }))
    setText(''); setStamp(null); setStrokes([]); setDrawMode(false); setActiveComment(json)
  }

  const discardDraft = () => { setStrokes([]); setStamp(null); setDrawMode(false) }

  const stageStyle = meta
    ? { width: `min(100%, calc(70vh * ${meta.w} / ${meta.h}))`, aspectRatio: `${meta.w} / ${meta.h}` }
    : { aspectRatio: '16 / 9', maxHeight: '70vh' }

  return (
    <>
      <div className={s.playerCol}>
        <div ref={wrapRef} className={s.stage} style={stageStyle}>
          <video
            ref={vRef}
            src={video.url}
            playsInline
            preload="auto"
            muted={muted}
            onLoadedMetadata={onLoaded}
            onPlay={() => setPlaying(true)}
            onPause={() => { setPlaying(false); setT(vRef.current.currentTime) }}
            onSeeked={() => setT(vRef.current.currentTime)}
            onClick={togglePlay}
            onError={() => setLoadError(true)}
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
          {loadError && (
            <div className={s.stageError}>
              This video can't be played right now.<br />{admin ? 'Use “Replace file” above to upload it again. Comments are kept.' : 'Please ask Dario to re-upload it.'}
            </div>
          )}
          {shown && <div className={s.stageTag}>{shown.name} · {timecode(shown.t, fps)}</div>}
        </div>

        {/* Timeline */}
        <div className={s.track} onPointerDown={onTrackDown} onPointerMove={e => e.buttons === 1 && !e.target.dataset.marker && scrub(e)} role="slider" aria-label="Timeline" aria-valuemin={0} aria-valuemax={duration} aria-valuenow={t}>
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
        </div>

        <form className={s.commentForm} onSubmit={submit}>
          <div className={s.formRow}>
            <input className={s.input} placeholder="Your name" value={name} onChange={e => setName(e.target.value)} maxLength={60} aria-label="Your name" />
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
          <div key={c.id} className={`${s.comment} ${c.resolved ? s.resolved : ''} ${activeComment?.id === c.id ? s.commentOn : ''}`}>
            <button className={s.time} onClick={() => openComment(c)}>{timecode(c.t, fps).slice(3)}</button>
            <div className={s.commentBody}>
              <div className={s.commentName}>{c.name}{c.drawing && ' · ✎'}{c.resolved && ' · Resolved'}</div>
              <p>{c.text}</p>
              {admin && admin(c)}
            </div>
          </div>
        ))}
      </aside>
    </>
  )
}
