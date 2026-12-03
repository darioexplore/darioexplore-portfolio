// Make a lightweight review copy of heavy videos in the browser before upload:
// 4K / high-bitrate camera files → 1080p H.264 ~8 Mbps, index at the front.
// Uses WebCodecs (hardware encoder on Macs). Falls back to the original file.
import { Input, ALL_FORMATS, BlobSource, Output, Mp4OutputFormat, BufferTarget, Conversion } from 'mediabunny'
import { faststart } from './faststart'

const MAX_SHORT_SIDE = 1080
const MAX_BITRATE = 7e6 // files above this get converted even if ≤ 1080p
const TARGET_BITRATE = 5e6 // ~1080p review quality that still starts fast on hotel / mobile connections
const COMMON_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60]
const snapFps = raw => COMMON_FPS.reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a))

// Frame rate of the file (stored at upload so the client player needn't probe it).
async function probe(file) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  const track = await input.getPrimaryVideoTrack()
  if (!track) return null
  const stats = await track.computePacketStats(300)
  return { input, track, stats, fps: stats.averagePacketRate ? snapFps(stats.averagePacketRate) : undefined }
}

async function convert(file, info, onProgress) {
  if (typeof VideoEncoder === 'undefined' || !info) return null
  const { input, track, stats: { averageBitrate } } = info
  const w = track.displayWidth, h = track.displayHeight
  const short = Math.min(w, h)
  if (short <= MAX_SHORT_SIDE && averageBitrate <= MAX_BITRATE && /\.mp4$/i.test(file.name)) return null

  const scale = Math.min(1, MAX_SHORT_SIDE / short)
  const even = n => Math.max(2, Math.round(n / 2) * 2)
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() })
  const conversion = await Conversion.init({
    input,
    output,
    video: {
      width: even(w * scale),
      height: even(h * scale),
      fit: 'contain',
      codec: 'avc',
      bitrate: TARGET_BITRATE,
      keyFrameInterval: 1, // a keyframe every second → snappy seeking to comments
      hardwareAcceleration: 'prefer-hardware',
    },
    audio: { codec: 'aac', bitrate: 192e3 },
  })
  if (!conversion.isValid) return null
  conversion.onProgress = p => onProgress?.(p)
  await conversion.execute()
  return new Blob([output.target.buffer], { type: 'video/mp4' })
}

/** Returns { blob, name, converted, fps } ready to upload. Never throws for conversion problems. */
export async function prepareVideo(file, onProgress) {
  let info = null
  try { info = await probe(file) } catch (e) { console.warn('[delivery] could not read video', e) }
  try {
    const blob = await convert(file, info, onProgress)
    if (blob) return { blob, name: file.name.replace(/\.\w+$/, '') + '.mp4', converted: true, fps: info?.fps }
  } catch (e) {
    console.warn('[delivery] review copy failed, uploading original', e)
  }
  return { blob: await faststart(file), name: file.name, converted: false, fps: info?.fps }
}
