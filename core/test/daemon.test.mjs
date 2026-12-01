// The endpoint process in a home of its own, with no supervisor: when magpie switches
// the row off (as it does before removing the plugin), the endpoint takes its own
// shell block out, so no block is left behind once the plugin's files are gone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { blockFor, withBlock } from '../lib/shell.mjs'
import { request } from './request.mjs'

const DAEMON = fileURLToPath(new URL('../daemon.mjs', import.meta.url))

const freePort = () => new Promise(resolve => {
  const server = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => resolve(port))
  })
})

async function waitFor(check, ms = 10000) {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error('timed out')
    await new Promise(r => setTimeout(r, 50))
  }
}

test('switched off with no supervisor left, the endpoint takes its own block out and keeps serving', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-daemon-'))
  const data = path.join(home, 'data')
  const state = path.join(home, 'agy-native.json')
  fs.mkdirSync(data)
  fs.writeFileSync(state, JSON.stringify({ enabled: true, gatewayUrl: 'http://127.0.0.1:9', gatewayKey: 'k', models: [] }))
  const port = await freePort()
  fs.writeFileSync(path.join(data, 'options.json'), JSON.stringify({ port, upstream: 'http://127.0.0.1:9' }))
  const zshrc = path.join(home, '.zshrc')
  fs.writeFileSync(zshrc, withBlock('# mine\n', blockFor('sh', port)))
  // another endpoint's block, on another port, is left alone
  const profile = path.join(home, '.profile')
  const theirs = withBlock('# theirs\n', blockFor('sh', port + 1))
  fs.writeFileSync(profile, theirs)

  const env = { PATH: process.env.PATH, HOME: home, AGY_NATIVE_STATE: state, AGY_NATIVE_DATA: data, AGY_NATIVE_CHECK_MS: '100' }
  const child = spawn(process.execPath, [DAEMON], { env, stdio: 'ignore' })
  t.after(() => child.kill())
  const health = () => request(`http://127.0.0.1:${port}/__agy-native/health`).then(r => r.json()).catch(() => undefined)
  await waitFor(health)

  await new Promise(r => setTimeout(r, 400))
  assert.match(fs.readFileSync(zshrc, 'utf8'), /CLOUD_CODE_URL/, 'the block stays while the row is on')

  fs.writeFileSync(state, '{}')
  await waitFor(() => fs.readFileSync(zshrc, 'utf8') === '# mine\n')
  assert.equal(fs.readFileSync(profile, 'utf8'), theirs)
  const after = await health()
  assert.equal(after.pid, child.pid, 'it still serves the language servers started before')
  assert.equal(after.connected, false)
  const log = fs.readFileSync(path.join(data, 'daemon.log'), 'utf8')
  assert.match(log, /switched off: CLOUD_CODE_URL block taken out of .*\.zshrc/)
})
