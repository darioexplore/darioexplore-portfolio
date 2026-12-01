// Make a lightweight review copy of heavy videos in the browser before upload:
// 4K / high-bitrate camera files → 1080p H.264 ~8 Mbps, index at the front.
// Uses WebCodecs (hardware encoder on Macs). Falls back to the original file.
import { Input, ALL_FORMATS, BlobSource, Output, Mp4OutputFormat, BufferTarget, Conversion } from 'mediabunny'
import { faststart } from './faststart'

const MAX_SHORT_SIDE = 1080
const MAX_BITRATE = 12e6 // files above this get converted even if ≤ 1080p
const TARGET_BITRATE = 8e6

async function convert(file, onProgress) {
  if (typeof VideoEncoder === 'undefined') return null
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  const track = await input.getPrimaryVideoTrack()
  if (!track) return null
  const w = track.displayWidth, h = track.displayHeight
  const { averageBitrate } = await track.computePacketStats(300)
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

/** Returns { blob, name, converted } ready to upload. Never throws for conversion problems. */
export async function prepareVideo(file, onProgress) {
  try {
    const blob = await convert(file, onProgress)
    if (blob) return { blob, name: file.name.replace(/\.\w+$/, '') + '.mp4', converted: true }
  } catch (e) {
    console.warn('[delivery] review copy failed, uploading original', e)
  }
  return { blob: await faststart(file), name: file.name, converted: false }
}
