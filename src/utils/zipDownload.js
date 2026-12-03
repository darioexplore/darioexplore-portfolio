// Zip already-downloadable photos in the browser (no server limits), stored without
// recompression (JPEGs don't shrink). Chrome/Edge stream straight to disk; other
// browsers build the zip in memory first.
import { downloadZip } from 'client-zip'

const safe = s => String(s || 'photos').replace(/[\\/:*?"<>|]+/g, '-').trim().slice(0, 80) || 'photos'

/** items: [{ name, download }] · onProgress(doneFiles, totalFiles) · resolves false if the user cancels the save dialog */
export async function downloadAsZip(zipName, items, onProgress) {
  const filename = `${safe(zipName)}.zip`
  let writable = null
  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: filename, types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }] })
      writable = await handle.createWritable()
    } catch (e) {
      if (e.name === 'AbortError') return false
      writable = null // picker unavailable (e.g. iframe) → in-memory fallback
    }
  }

  const used = new Set()
  const unique = name => {
    let n = name, i = 1
    while (used.has(n.toLowerCase())) n = name.replace(/(\.\w+)?$/, m => ` (${i++})${m}`)
    used.add(n.toLowerCase())
    return n
  }

  let done = 0
  async function* files() {
    // fetch the next photo while the current one is being written
    let next = fetch(items[0].download)
    for (let i = 0; i < items.length; i++) {
      const res = await next
      if (!res.ok) throw new Error(`Couldn't download ${items[i].name}`)
      if (i + 1 < items.length) next = fetch(items[i + 1].download)
      yield { input: res, name: unique(items[i].name) }
      onProgress?.(++done, items.length)
    }
  }

  const zip = downloadZip(files())
  if (writable) {
    await zip.body.pipeTo(writable)
  } else {
    const url = URL.createObjectURL(await zip.blob())
    const a = Object.assign(document.createElement('a'), { href: url, download: filename })
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
  return true
}
