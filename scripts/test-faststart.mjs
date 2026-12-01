// Self-check for src/utils/faststart.js. Needs ffmpeg. Run: node scripts/test-faststart.mjs
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { faststart } from '../src/utils/faststart.js'

const dir = mkdtempSync(join(tmpdir(), 'faststart-'))
const slow = join(dir, 'slow.mp4'), fixed = join(dir, 'fixed.mp4')
// ffmpeg puts moov at the end unless +faststart is given
execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', 'public/video/mainvideo-web.mp4', '-t', '6', '-c', 'copy', slow])
const order = f => { const b = readFileSync(f); const out = []; let o = 0; while (o < b.length) { const s = b.readUInt32BE(o); out.push(b.toString('latin1', o + 4, o + 8)); o += s } return out }
assert.ok(order(slow).indexOf('moov') > order(slow).indexOf('mdat'), 'test file should start slow')

const out = await faststart(new Blob([readFileSync(slow)], { type: 'video/mp4' }))
writeFileSync(fixed, Buffer.from(await out.arrayBuffer()))
assert.ok(order(fixed).indexOf('moov') < order(fixed).indexOf('mdat'), 'moov moved before mdat')
const md5 = f => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-map', '0', '-f', 'framemd5', '-']).toString()
assert.equal(md5(fixed), md5(slow), 'every decoded frame identical')
const again = await faststart(out)
assert.equal(again, out, 'already fast-start files are returned untouched')
console.log('faststart: moov moved, all frames identical, idempotent')
