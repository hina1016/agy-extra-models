// The supervisor launchd runs: first with the core's supervisor stood in for, then
// for real, with the endpoint on a spare port and a stand-in for the gateway.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runSupervisor } from '../src/runner.mjs'
import { placesOf, saveConfig } from '../src/config.mjs'
import { KEY_ENV, VERSION, readJSON, writeJSON } from '../core/lib/paths.mjs'
import { BEGIN } from '../core/lib/shell.mjs'
import { request } from '../core/test/request.mjs'

const KEY = 'sk-runner-0123456789'

function setUp() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-extra-runner-'))
  const dir = path.join(home, 'data')
  const env = { PATH: process.env.PATH, HOME: home, AGY_NATIVE_DATA: dir }
  return { home, dir, env, places: placesOf(env, home) }
}

async function waitFor(check, ms = 8000) {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error('timed out')
    await new Promise(r => setTimeout(r, 50))
  }
}

function fakeStart() {
  const starts = []
  const start = ({ options, env }) => {
    const s = { options, key: env[KEY_ENV], ensured: 0, stopped: false, ensure() { this.ensured++ }, stop() { this.stopped = true } }
    starts.push(s)
    return s
  }
  return { start, starts }
}

test('state follows the configuration; a new key or new options start the supervisor again', async t => {
  const { home, env, places } = setUp()
  saveConfig(places, { endpoint: 'https://gw.example.com', keyStamp: 'one', models: [{ id: 'm1', context: 200000 }] })
  let key = KEY
  const reads = []
  const { start, starts } = fakeStart()
  const logs = []
  // The watcher can miss an edit made just as it starts (macOS FSEvents); the periodic
  // check catches it then, as it does when launchd runs it.
  const runner = runSupervisor({
    env, home, start, checkEvery: 1000, versionOnDisk: () => VERSION,
    readKey: service => (reads.push(service), { key }), log: (level, message) => logs.push(`${level} ${message}`),
  })
  t.after(runner.stop)
  assert.equal(starts.length, 1)
  assert.equal(starts[0].key, KEY, 'the key is in the environment the endpoint is started with')
  assert.equal(starts[0].options.keyStamp, 'one')
  assert.deepEqual(reads, [places.service])
  assert.equal(fs.readFileSync(places.state, 'utf8').includes(KEY), false)

  // a hand edit to the models: state only, the same supervisor
  const config = JSON.parse(fs.readFileSync(places.config, 'utf8'))
  config.models.push({ id: 'm2', context: 100000 })
  fs.writeFileSync(places.config, JSON.stringify(config))
  await waitFor(() => JSON.parse(fs.readFileSync(places.state, 'utf8')).models.length === 2)
  assert.equal(starts.length, 1)
  assert.equal(reads.length, 1, 'the key is read again only for a new key')

  // a new key: read again, and a new supervisor (whose options differ, so the endpoint hands over)
  key = 'sk-runner-NEW-0123456789'
  saveConfig(places, { ...config, endpoint: 'https://gw.example.com', keyStamp: 'two' })
  await waitFor(() => starts.length === 2)
  assert.equal(starts[0].stopped, true)
  assert.equal(starts[1].key, 'sk-runner-NEW-0123456789')

  // a configuration that can't be read keeps the last state
  fs.writeFileSync(places.config, '{ broken')
  runner.check()
  assert.equal(JSON.parse(fs.readFileSync(places.state, 'utf8')).models.length, 2)
  assert.ok(logs.some(l => l.startsWith('error supervisor:') && l.includes('stays in use')))

  // none at all switches the endpoint off
  fs.rmSync(places.config)
  runner.check()
  assert.equal(JSON.parse(fs.readFileSync(places.state, 'utf8')).enabled, false)
})

test('a locked keychain is tried again; the endpoint is started as soon as the key is there', () => {
  const { home, env, places } = setUp()
  saveConfig(places, { endpoint: 'https://gw.example.com', models: [{ id: 'm1', context: 200000 }] })
  let reply = { error: 'User interaction is not allowed.' }
  const { start, starts } = fakeStart()
  const logs = []
  const runner = runSupervisor({ env, home, start, checkEvery: 60000, versionOnDisk: () => VERSION, readKey: () => reply, log: (level, message) => logs.push(`${level} ${message}`) })
  assert.equal(starts[0].key, undefined)
  assert.ok(logs.some(l => l.includes('could not read the key from the keychain, trying again')))
  reply = { key: KEY }
  runner.check()
  assert.equal(env[KEY_ENV], KEY)
  assert.equal(starts.length, 1)
  assert.equal(starts[0].ensured, 1, 'no waiting for the next check')
  runner.stop()
})

test('an update on disk ends the supervisor, for launchd to start the new version', () => {
  const { home, env, places } = setUp()
  saveConfig(places, { endpoint: 'https://gw.example.com', models: [] })
  const { start, starts } = fakeStart()
  let version = VERSION
  let updated = 0
  const runner = runSupervisor({ env, home, start, checkEvery: 60000, versionOnDisk: () => version, readKey: () => ({ key: KEY }), onUpdated: () => updated++, log: () => {} })
  version = '99.0.0'
  runner.check()
  assert.equal(updated, 1)
  assert.equal(starts[0].stopped, true)
})

const freePort = () => new Promise(resolve => {
  const server = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => resolve(port))
  })
})

test('for real: the endpoint serves a model with the key from the keychain, which is in no file', async t => {
  const { home, dir, env, places } = setUp()
  const seen = []
  const gateway = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'pong' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1 } })}\r\n\r\n`)
  })
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve))
  t.after(() => gateway.close())
  const port = await freePort()
  saveConfig(places, {
    endpoint: `http://127.0.0.1:${gateway.address().port}`, port, shell: 'off', keyStamp: 'one', upstream: 'http://127.0.0.1:9',
    models: [{ id: 'acme/chat-1', name: 'Chat 1', context: 200000, output: 8192 }],
  })
  const runner = runSupervisor({ env, home, checkEvery: 60000, versionOnDisk: () => VERSION, readKey: () => ({ key: KEY }), log: () => {} })
  t.after(() => {
    runner.stop()
    try {
      process.kill(Number(fs.readFileSync(path.join(dir, 'daemon.pid'), 'utf8')))
    } catch {}
  })
  const health = await waitFor(() => request(`http://127.0.0.1:${port}/__agy-native/health`).then(r => r.json()).then(h => (h.connected ? h : undefined)).catch(() => undefined))
  assert.equal(health.models, 1)
  const reply = await request(`http://127.0.0.1:${port}/v1internal:streamGenerateContent?alt=sse`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer GOOGLE-TOKEN' },
    body: JSON.stringify({ model: 'extra-acme-chat-1', project: 'p', request: { contents: [{ role: 'user', parts: [{ text: 'ping' }] }] } }),
  })
  assert.equal(reply.status, 200)
  assert.ok((await reply.text()).includes('pong'))
  assert.deepEqual(seen.map(s => [s.url, s.auth]), [['/v1beta/models/acme/chat-1:streamGenerateContent?alt=sse', `Bearer ${KEY}`]])
  for (const file of fs.readdirSync(dir)) {
    const full = path.join(dir, file)
    if (fs.statSync(full).isFile()) assert.equal(fs.readFileSync(full, 'utf8').includes(KEY), false, `${file} has the key`)
  }
  assert.equal(fs.existsSync(path.join(home, '.zshrc')), false, 'shell off: no profile written')
})

// The endpoint checks the state once a minute (AGY_NATIVE_CHECK_MS here) and takes its
// own shell block out once it has been off for two checks. Run as launchd runs it, the
// key is in its environment only, never in state.json, so on must stay on.
test('for real: with the key only in its environment, the endpoint keeps its block while on, and takes it out itself once off', async t => {
  const { home, dir, env, places } = setUp()
  env.SHELL = '/bin/zsh'
  env.AGY_NATIVE_CHECK_MS = '100'
  const port = await freePort()
  saveConfig(places, {
    endpoint: 'http://127.0.0.1:9', port, shell: 'all', keyStamp: 'one', upstream: 'http://127.0.0.1:9',
    models: [{ id: 'acme/chat-1', name: 'Chat 1', context: 200000, output: 8192 }],
  })
  const runner = runSupervisor({ env, home, checkEvery: 60000, versionOnDisk: () => VERSION, readKey: () => ({ key: KEY }), log: () => {} })
  t.after(() => {
    runner.stop()
    try {
      process.kill(Number(fs.readFileSync(path.join(dir, 'daemon.pid'), 'utf8')))
    } catch {}
  })
  const zshrc = path.join(home, '.zshrc')
  const hasBlock = () => fs.existsSync(zshrc) && fs.readFileSync(zshrc, 'utf8').includes(BEGIN)
  const health = () => request(`http://127.0.0.1:${port}/__agy-native/health`).then(r => r.json()).catch(() => undefined)
  const up = await waitFor(async () => {
    const h = await health()
    return h?.connected && hasBlock() ? h : undefined
  })
  const state = readJSON(places.state, {})
  assert.equal(state.enabled, true)
  assert.equal('gatewayKey' in state, false, 'no key in state.json')
  const made = path.join(dir, 'backups', `zshrc.${path.basename(home)}.made-by-agy-native`)
  assert.equal(fs.existsSync(made), true, 'the supervisor made the profile, and marked it so')

  await new Promise(r => setTimeout(r, 1000)) // ten of the endpoint's checks
  assert.equal(hasBlock(), true, 'the block stays while on')
  assert.equal((await health()).pid, up.pid)

  // switched off with no supervisor left to take the block out: the endpoint does
  runner.stop()
  writeJSON(places.state, { ...state, enabled: false })
  await waitFor(() => !fs.existsSync(zshrc))
  assert.equal(fs.existsSync(made), false, 'the profile it made, and the mark, are gone')
  const after = await health()
  assert.equal(after.pid, up.pid, 'it still serves the language servers started before')
  assert.equal(after.connected, false)
  assert.match(fs.readFileSync(path.join(dir, 'daemon.log'), 'utf8'), /switched off: CLOUD_CODE_URL block taken out of .*\.zshrc/)
})
