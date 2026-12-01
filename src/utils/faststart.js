// MP4 "fast start": move the moov (index) box in front of mdat so playback can begin
// before the whole file downloads. No re-encode. Works on File/Blob lazily: only the
// moov box (usually < 1 MB) is read into memory; media data is passed through as slices.
// Runs in browsers and Node 18+.

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts'])

async function readBoxes(blob) {
  const boxes = []
  let off = 0
  while (off + 8 <= blob.size) {
    const h = new DataView(await blob.slice(off, off + 16).arrayBuffer())
    let size = h.getUint32(0)
    const type = String.fromCharCode(h.getUint8(4), h.getUint8(5), h.getUint8(6), h.getUint8(7))
    if (size === 1) size = Number(h.getBigUint64(8))
    else if (size === 0) size = blob.size - off
    if (size < 8 || off + size > blob.size) return null // not a parseable MP4
    boxes.push({ type, off, size })
    off += size
  }
  return boxes
}

// Add `delta` to every chunk offset (stco/co64) inside moov. Returns false on 32-bit overflow.
function shiftChunkOffsets(view, start, end, delta) {
  let p = start
  while (p + 8 <= end) {
    let size = view.getUint32(p)
    const type = String.fromCharCode(view.getUint8(p + 4), view.getUint8(p + 5), view.getUint8(p + 6), view.getUint8(p + 7))
    let header = 8
    if (size === 1) { size = Number(view.getBigUint64(p + 8)); header = 16 }
    if (size < header || p + size > end) return true
    if (CONTAINERS.has(type)) {
      if (!shiftChunkOffsets(view, p + header, p + size, delta)) return false
    } else if (type === 'stco') {
      const n = view.getUint32(p + header + 4)
      for (let i = 0; i < n; i++) {
        const at = p + header + 8 + i * 4
        const v = view.getUint32(at) + delta
        if (v > 0xffffffff) return false // ponytail: would need stco→co64 rewrite; bail and upload as-is
        view.setUint32(at, v)
      }
    } else if (type === 'co64') {
      const n = view.getUint32(p + header + 4)
      for (let i = 0; i < n; i++) {
        const at = p + header + 8 + i * 8
        view.setBigUint64(at, view.getBigUint64(at) + BigInt(delta))
      }
    }
    p += size
  }
  return true
}

/** Returns a Blob with moov before mdat, or the original blob if already fast-start / not fixable. */
export async function faststart(blob) {
  const boxes = await readBoxes(blob)
  if (!boxes) return blob
  const moovIdx = boxes.findIndex(b => b.type === 'moov')
  const mdatIdx = boxes.findIndex(b => b.type === 'mdat')
  if (moovIdx < 0 || mdatIdx < 0 || moovIdx < mdatIdx) return blob

  const moov = boxes[moovIdx]
  const buf = await blob.slice(moov.off, moov.off + moov.size).arrayBuffer()
  const view = new DataView(buf)
  const header = view.getUint32(0) === 1 ? 16 : 8
  if (!shiftChunkOffsets(view, header, moov.size, moov.size)) return blob

  // New order: everything before mdat, moov, then the rest (minus the old moov).
  const parts = []
  for (const b of boxes.slice(0, mdatIdx)) parts.push(blob.slice(b.off, b.off + b.size))
  parts.push(buf)
  for (const b of boxes.slice(mdatIdx)) if (b !== moov) parts.push(blob.slice(b.off, b.off + b.size))
  return new Blob(parts, { type: blob.type || 'video/mp4' })
}
