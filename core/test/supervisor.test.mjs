// The supervisor in a home of its own: it starts the real daemon and writes the
// shell block while the row is on, and takes the block out when it goes off.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { startSupervisor, compareVersions } from '../lib/supervisor.mjs'
import { request } from './request.mjs'

test('compareVersions orders plugin versions', () => {
  assert.equal(compareVersions('0.1.1', '0.1.0'), 1)
  assert.equal(compareVersions('0.1.0', '0.1.10'), -1)
  assert.equal(compareVersions('0.2.0', '0.2.0'), 0)
  assert.equal(compareVersions('1.0.0', '0.9.9'), 1)
})

const freePort = () => new Promise(resolve => {
  const server = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => resolve(port))
  })
})

async function waitFor(check, ms = 8000) {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error('timed out')
    await new Promise(r => setTimeout(r, 100))
  }
}

const health = port => request(`http://127.0.0.1:${port}/__agy-native/health`).then(r => r.json()).catch(() => undefined)

// The environment of a home of its own: os.homedir() reads USERPROFILE on Windows.
const homeEnv = home => ({ PATH: process.env.PATH, HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot })

function stopDaemon(data) {
  try {
    process.kill(Number(fs.readFileSync(path.join(data, 'daemon.pid'), 'utf8')))
  } catch {}
}

test('the row switched on starts the endpoint and the block; switched off takes the block out', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-home-'))
  const zshrc = path.join(home, '.zshrc')
  fs.writeFileSync(zshrc, '# mine\n')
  const state = path.join(home, '.config', 'agy-extra-models', 'state.json')
  const data = path.join(home, '.config', 'agy-extra-models')
  fs.mkdirSync(path.dirname(state), { recursive: true })
  fs.writeFileSync(state, JSON.stringify({ enabled: true, gatewayUrl: 'http://127.0.0.1:9', gatewayKey: 'k', models: [{ id: 'a/b', name: 'B' }] }))
  const port = await freePort()
  const env = { ...homeEnv(home), AGY_NATIVE_STATE: state, AGY_NATIVE_DATA: data }
  const logs = []
  const supervisor = startSupervisor({
    options: { port, upstream: 'http://127.0.0.1:9' }, env, home, loginShell: '/bin/zsh', platform: 'darwin',
    execPath: process.execPath, checkEvery: 200, log: (level, message) => logs.push(`${level} ${message}`),
  })
  t.after(() => {
    supervisor.stop()
    stopDaemon(data)
  })

  const up = await waitFor(() => health(port))
  assert.equal(up.connected, true)
  assert.equal(up.models, 1)
  // its checks tell the endpoint the supervisor is there (the test's own don't)
  await waitFor(async () => (await health(port)).lastSupervisor > up.lastSupervisor)
  await waitFor(() => fs.readFileSync(zshrc, 'utf8').includes(`export CLOUD_CODE_URL=http://127.0.0.1:${port}`))
  assert.ok(fs.existsSync(path.join(data, 'backups', 'zshrc.' + path.basename(home) + '.before-agy-native')))

  fs.writeFileSync(state, '{}')
  await supervisor.ensure()
  await waitFor(() => fs.readFileSync(zshrc, 'utf8') === '# mine\n')
  assert.equal((await health(port)).connected, false, 'the endpoint stays up for language servers started before')

  // a second supervisor (another plugin host) finds the endpoint there and starts no other
  const token = fs.readFileSync(path.join(data, 'control.token'), 'utf8').trim()
  const bye = await request(`http://127.0.0.1:${port}/__agy-native/exit`, { method: 'POST', headers: { 'x-agy-native-token': token } })
  assert.equal(bye.status, 204)
  await waitFor(async () => !(await health(port)))
  assert.ok(logs.some(line => line.includes('started the agy-extra-models endpoint')), logs.join('\n'))
})

test('options changed: the endpoint hands over to a new one instead of being stopped', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-home-'))
  const state = path.join(home, '.config', 'agy-extra-models', 'state.json')
  const data = path.join(home, '.config', 'agy-extra-models')
  fs.mkdirSync(path.dirname(state), { recursive: true })
  fs.writeFileSync(state, JSON.stringify({ enabled: true, gatewayUrl: 'http://127.0.0.1:9', gatewayKey: 'k', models: [] }))
  const port = await freePort()
  const env = { ...homeEnv(home), AGY_NATIVE_STATE: state, AGY_NATIVE_DATA: data }
  const logs = []
  const start = options => startSupervisor({
    options, env, home, loginShell: '/bin/zsh', platform: 'darwin', execPath: process.execPath, checkEvery: 200,
    log: (level, message) => logs.push(`${level} ${message}`),
  })
  let supervisor = start({ port, upstream: 'http://127.0.0.1:9', shell: 'off' })
  t.after(() => {
    supervisor.stop()
    stopDaemon(data)
  })
  const first = await waitFor(() => health(port))
  supervisor.stop()

  // the plugin host comes back with other options
  supervisor = start({ port, upstream: 'http://127.0.0.1:9', shell: 'off', maxEntries: 50 })
  const next = await waitFor(async () => {
    const now = await health(port)
    return now && now.pid !== first.pid && now
  }, 15000)
  assert.match(next.optionsKey, /"maxEntries":50/)
  assert.ok(logs.some(line => line.includes('updating the endpoint') && line.includes('options changed')), logs.join('\n'))
  assert.ok(!logs.some(line => line.includes('restarting the endpoint')), logs.join('\n'))
})
