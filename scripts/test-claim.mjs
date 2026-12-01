// Self-check for the delivery download-limit script. Needs a local redis-server.
// Run: node scripts/test-claim.mjs
import { execFileSync, spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../api/_delivery.js', import.meta.url), 'utf8')
const lua = src.match(/CLAIM_LUA = `([\s\S]*?)`/)[1]
const port = '6399'
const srv = spawn('redis-server', ['--port', port, '--save', '', '--appendonly', 'no'], { stdio: 'ignore' })
await new Promise(r => setTimeout(r, 400))
const claim = (...ids) => Number(execFileSync('redis-cli', ['-p', port, 'EVAL', lua, '1', 'k', '3', ...ids]).toString().trim())
try {
  execFileSync('redis-cli', ['-p', port, 'DEL', 'k'])
  assert.equal(claim('a', 'b'), 2)            // within limit
  assert.equal(claim('a'), 2)                 // re-claim is free
  assert.equal(claim('c', 'd'), -1)           // would exceed 3: rejected, nothing added
  assert.equal(claim('c'), 3)                 // last slot
  assert.equal(claim('d'), -1)                // full
  assert.equal(claim('a', 'b', 'c'), 3)       // already-owned still re-downloadable
  console.log('claim limit: all checks passed')
} finally { srv.kill() }
