// Self-check for src/utils/zipDownload.js: builds a real zip and validates it with `unzip`.
// Run: python3 -m http.server 8811 --directory public/portfolio/fairmont & node scripts/test-zip.mjs
import assert from 'node:assert/strict'
import { writeFileSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let saved = null
globalThis.window = {} // no showSaveFilePicker → in-memory path
globalThis.document = { createElement: () => ({ click() { saved = this.href }, remove() {} }), body: { appendChild() {} } }
const blobs = new Map()
URL.createObjectURL = b => { const u = `blob:test/${blobs.size}`; blobs.set(u, b); return u }
URL.revokeObjectURL = () => {}

const { downloadAsZip } = await import('../src/utils/zipDownload.js')
const base = 'http://localhost:8811/'
const names = ['Fairmont - Udaipur - stills-15.jpg', 'Fairmont - Udaipur - stills-18.jpg']
const items = [
  { name: 'a.jpg', download: base + encodeURIComponent(names[0]) },
  { name: 'a.jpg', download: base + encodeURIComponent(names[1]) }, // duplicate name
]
const progress = []
assert.equal(await downloadAsZip('Kimpton: HK / Stills', items, (d, t) => progress.push(`${d}/${t}`)), true)
assert.deepEqual(progress, ['1/2', '2/2'])
const dir = mkdtempSync(join(tmpdir(), 'zip-')), file = join(dir, 'out.zip')
writeFileSync(file, Buffer.from(await blobs.get(saved).arrayBuffer()))
const listing = execFileSync('unzip', ['-l', file]).toString()
assert.match(listing, /a\.jpg/); assert.match(listing, /a \(1\)\.jpg/, 'duplicate names get a suffix')
execFileSync('unzip', ['-tq', file]) // throws on CRC/format errors
execFileSync('unzip', ['-q', '-o', file, '-d', dir])
assert.deepEqual(readFileSync(join(dir, 'a.jpg')), readFileSync(join('public/portfolio/fairmont', names[0])), 'byte-identical')
console.log(`zip: ${statSync(file).size} bytes, 2 photos, valid CRCs, unique names, byte-identical: all passed`)
