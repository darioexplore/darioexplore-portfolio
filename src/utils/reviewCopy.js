// Heavy videos get a high-quality streaming copy for watching (same resolution, up to 4K,
// ~16 Mbps H.264 High) so clients can press play and watch at once. The exact original is
// always uploaded too and is what the Download button gives.
// Light files (≤ 20 Mbps MP4) are streamed as-is, with only the lossless fast-start reorder.
import { Input, ALL_FORMATS, BlobSource, Output, Mp4OutputFormat, BufferTarget, Conversion } from 'mediabunny'
import { faststart } from './faststart'

const STREAM_MAX = 20e6 // originals above this can't play live on typical connections
const COMMON_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60]
const snapFps = raw => COMMON_FPS.reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a))
// Safari's encoder only does Constrained Baseline (less efficient), so it gets more bits.
const isWebKit = () => /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg/.test(navigator.userAgent)

async function streamCopy(file, input, track, bitrate) {
  if (typeof VideoEncoder === 'undefined') return null
  const w = track.displayWidth, h = track.displayHeight
  const scale = Math.min(1, 3840 / Math.max(w, h))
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
      bitrate: isWebKit() ? 24e6 : Math.min(16e6, bitrate),
      keyFrameInterval: 1, // snappy seeking to comments
      hardwareAcceleration: 'prefer-hardware',
    },
    audio: { codec: 'aac', bitrate: 256e3 },
  })
  if (!conversion.isValid) return null
  await conversion.execute()
  return new Blob([output.target.buffer], { type: 'video/mp4' })
}

/** Returns { blob, name, converted, fps }. converted=true → blob is a streaming copy; upload the original as master. */
export async function prepareVideo(file) {
  let fps, input, track, bitrate = 0
  try {
    input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
    track = await input.getPrimaryVideoTrack()
    const stats = await track?.computePacketStats(300)
    if (stats?.averagePacketRate) fps = snapFps(stats.averagePacketRate)
    bitrate = stats?.averageBitrate || 0
  } catch (e) { console.warn('[delivery] could not read video', e) }

  const heavy = bitrate > STREAM_MAX || !/\.mp4$/i.test(file.name)
  if (track && heavy) {
    try {
      const blob = await streamCopy(file, input, track, bitrate)
      if (blob) return { blob, name: file.name.replace(/\.\w+$/, '') + '-stream.mp4', converted: true, fps }
    } catch (e) { console.warn('[delivery] stream copy failed, using original', e) }
  }
  return { blob: await faststart(file), name: file.name, converted: false, fps }
}
