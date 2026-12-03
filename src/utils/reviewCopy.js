// Videos are uploaded exactly as exported: no re-encoding, no resizing, no compression.
// Only two lossless steps happen before upload:
//  1. read the frame rate (so the player's frame stepping is exact)
//  2. "fast start": move the MP4 index to the front so playback can begin before the
//     whole file has downloaded (bytes of every frame and the audio are unchanged)
import { Input, ALL_FORMATS, BlobSource } from 'mediabunny'
import { faststart } from './faststart'

const COMMON_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60]
const snapFps = raw => COMMON_FPS.reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a))

async function readFps(file) {
  try {
    const track = await new Input({ source: new BlobSource(file), formats: ALL_FORMATS }).getPrimaryVideoTrack()
    const { averagePacketRate } = (await track?.computePacketStats(300)) || {}
    return averagePacketRate ? snapFps(averagePacketRate) : undefined
  } catch {
    return undefined
  }
}

/** Returns { blob, name, converted: false, fps } — the original video, untouched. */
export async function prepareVideo(file) {
  const [fps, blob] = await Promise.all([readFps(file), faststart(file)])
  return { blob, name: file.name, converted: false, fps }
}
