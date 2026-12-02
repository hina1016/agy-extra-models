// The endpoint process in a home of its own, with no supervisor: when magpie switches
// the row off (as it does before removing the plugin), the endpoint takes its own
// shell block out, so no block is left behind once the plugin's files are gone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import http from 'node:http'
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

  // os.homedir() reads USERPROFILE on Windows
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot, AGY_NATIVE_STATE: state, AGY_NATIVE_DATA: data, AGY_NATIVE_CHECK_MS: '100' }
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

test('with its supervisor gone and nothing using it, the endpoint takes its block out and goes; the supervisor’s checks or requests keep it', { timeout: 30000 }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-daemon-'))
  const data = path.join(home, 'data')
  const state = path.join(home, 'agy-native.json')
  fs.mkdirSync(data)
  fs.writeFileSync(state, JSON.stringify({ enabled: true, gatewayUrl: 'http://127.0.0.1:9', gatewayKey: 'k', models: [] }))
  // Google: answers at once, or, for a long generation, after 1.5 seconds
  const google = http.createServer((req, res) => setTimeout(() => res.end('{}'), req.url.includes('Generate') ? 1500 : 0))
  await new Promise(resolve => google.listen(0, '127.0.0.1', resolve))
  t.after(() => google.close())
  const port = await freePort()
  fs.writeFileSync(path.join(data, 'options.json'), JSON.stringify({ port, upstream: `http://127.0.0.1:${google.address().port}` }))
  const zshrc = path.join(home, '.zshrc')
  fs.writeFileSync(zshrc, withBlock('# mine\n', blockFor('sh', port)))

  const env = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot, AGY_NATIVE_STATE: state, AGY_NATIVE_DATA: data,
    AGY_NATIVE_CHECK_MS: '100', AGY_NATIVE_GONE_MS: '300', AGY_NATIVE_RETIRE_MS: '300',
  }
  const child = spawn(process.execPath, [DAEMON], { env, stdio: 'ignore' })
  t.after(() => child.kill())
  let gone = false
  const exited = new Promise(resolve => child.on('exit', code => resolve((gone = true) && code)))
  const ask = (pathname, headers = {}) => request(`http://127.0.0.1:${port}${pathname}`, { headers }).catch(() => undefined)
  const health = () => ask('/__agy-native/health').then(r => r?.json())
  await waitFor(health)
  const keep = async (ms, pathname, headers) => {
    for (const end = Date.now() + ms; Date.now() < end && !gone;) {
      await ask(pathname, headers)
      await new Promise(r => setTimeout(r, 100))
    }
  }

  // the supervisor checks on it
  await keep(1000, '/__agy-native/health', { 'x-agy-native-supervisor': '1' })
  assert.equal((await health())?.pid, child.pid, 'the supervisor’s checks keep it')
  // the supervisor gone, a language server still using it
  await keep(1000, '/v1internal:loadCodeAssist')
  assert.equal((await health())?.pid, child.pid, 'requests keep it')
  // and a request in flight for longer than it waits
  const long = await request(`http://127.0.0.1:${port}/v1internal:streamGenerateContent?alt=sse`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'gemini-3-flash', request: { contents: [] } }),
  })
  assert.equal(long?.status, 200)
  assert.equal((await health())?.pid, child.pid, 'a request in flight keeps it')
  assert.match(fs.readFileSync(zshrc, 'utf8'), /CLOUD_CODE_URL/)

  // nothing but the shell block's own checks, which don't count
  const watching = keep(3000, '/__agy-native/health')
  const code = await Promise.race([exited, new Promise(r => setTimeout(r, 5000, 'still running'))])
  await watching
  assert.equal(code, 0)
  assert.equal(fs.readFileSync(zshrc, 'utf8'), '# mine\n')
  assert.match(fs.readFileSync(path.join(data, 'daemon.log'), 'utf8'), /stopping: supervisor gone for \d+ min, and nothing used the endpoint for \d+ min/)
  assert.match(fs.readFileSync(path.join(data, 'daemon.log'), 'utf8'), /supervisor gone, and the endpoint idle: CLOUD_CODE_URL block taken out of .*\.zshrc/)
})
