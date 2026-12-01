// One endpoint making way for the next, with real endpoint processes in a folder of
// their own, a stand-in for Google that holds a stream open, and no supervisor.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { claimSuccession, waitingSuccessor, SUCCESSOR_LOCK } from '../lib/handover.mjs'
import { request } from './request.mjs'

const DAEMON = fileURLToPath(new URL('../daemon.mjs', import.meta.url))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-handover-'))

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
    await sleep(50)
  }
}

const exitOf = child => new Promise(resolve => {
  if (child.exitCode !== null) resolve(child.exitCode)
  else child.once('exit', code => resolve(code))
})

test('a successor lock is claimed once, kept fresh while held, and freed', async () => {
  const dir = tmp()
  const lock = path.join(dir, SUCCESSOR_LOCK)
  const claim = claimSuccession(dir, { pid: process.pid, version: '9.9.9' }, { beatEvery: 50 })
  assert.ok(claim)
  assert.deepEqual(waitingSuccessor(dir), { pid: process.pid, version: '9.9.9' })
  assert.equal(claimSuccession(dir, { pid: process.pid, version: 'other' }), undefined, 'one successor waits at a time')
  const past = new Date(Date.now() - 60 * 1000)
  fs.utimesSync(lock, past, past)
  assert.equal(waitingSuccessor(dir), undefined, 'a lock not touched for a while is stale')
  await sleep(150)
  assert.ok(waitingSuccessor(dir), 'the claim touched it again')
  claim.release()
  assert.equal(fs.existsSync(lock), false)

  // a lock left by a process that is gone is taken over
  const gone = spawn(process.execPath, ['-e', ''])
  await exitOf(gone)
  fs.writeFileSync(lock, JSON.stringify({ pid: gone.pid, version: 'old' }))
  assert.equal(waitingSuccessor(dir), undefined)
  const next = claimSuccession(dir, { pid: process.pid, version: 'new' })
  assert.equal(waitingSuccessor(dir).version, 'new')
  assert.equal(next.held(), true)
  next.release()
  assert.equal(next.held(), false)
})

test('an endpoint asked to hand over finishes its requests, and goes only once its successor waits', async t => {
  const home = tmp()
  const data = path.join(home, 'data')
  const state = path.join(home, 'agy-native.json')
  fs.mkdirSync(data)
  fs.writeFileSync(state, JSON.stringify({ enabled: true, gatewayUrl: 'http://127.0.0.1:9', gatewayKey: 'k', models: [] }))

  // Google's stand-in: a generation streams one event, then waits to be let go.
  let letGo
  const held = new Promise(resolve => { letGo = resolve })
  const google = http.createServer(async (req, res) => {
    for await (const _ of req);
    if (req.url.startsWith('/v1internal:streamGenerateContent')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: {"n":0}\r\n\r\n')
      await held
      for (let n = 1; n < 5; n++) res.write(`data: {"n":${n}}\r\n\r\n`)
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise(resolve => google.listen(0, '127.0.0.1', resolve))
  const port = await freePort()
  fs.writeFileSync(path.join(data, 'options.json'), JSON.stringify({ port, upstream: `http://127.0.0.1:${google.address().port}` }))
  const env = { PATH: process.env.PATH, HOME: home, AGY_NATIVE_STATE: state, AGY_NATIVE_DATA: data }
  const children = []
  const start = () => {
    const child = spawn(process.execPath, [DAEMON], { env, stdio: 'ignore' })
    children.push(child)
    return child
  }
  t.after(() => {
    letGo()
    for (const child of children) child.kill()
    google.close()
  })
  const health = () => request(`http://127.0.0.1:${port}/__agy-native/health`).then(r => r.json()).catch(() => undefined)
  const token = () => fs.readFileSync(path.join(data, 'control.token'), 'utf8').trim()

  const first = start()
  const up = await waitFor(health)
  assert.equal(up.pid, first.pid)
  assert.equal(up.handover, true)
  assert.equal(up.leaving, false)

  const denied = await request(`http://127.0.0.1:${port}/__agy-native/handover`, { method: 'POST', headers: { 'x-agy-native-token': 'wrong' } })
  assert.equal(denied.status, 403)
  const asked = await request(`http://127.0.0.1:${port}/__agy-native/handover`, { method: 'POST', headers: { 'x-agy-native-token': token() } })
  assert.equal(asked.status, 202)
  await sleep(700)
  const alone = await health()
  assert.equal(alone.pid, first.pid, 'with no successor waiting, it stays')
  assert.equal(alone.leaving, true)

  const stream = request(`http://127.0.0.1:${port}/v1internal:streamGenerateContent?alt=sse`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'gemini-x', request: { contents: [] } }),
  }).then(r => r.text())
  await waitFor(async () => (await health())?.inFlight === 1)

  const second = start()
  await waitFor(() => waitingSuccessor(data)?.pid === second.pid)
  const third = start()
  assert.equal(await exitOf(third), 0, 'a second successor finds one waiting, and goes')
  await sleep(700)
  const during = await health()
  assert.equal(during.pid, first.pid, 'a stream in flight keeps the endpoint in place')
  assert.equal(during.inFlight, 1)

  letGo()
  const text = await stream
  assert.equal(text.split(/\r?\n\r?\n/).filter(Boolean).length, 5, 'the stream arrives whole')
  const next = await waitFor(async () => {
    const now = await health()
    return now?.pid === second.pid && now
  })
  assert.equal(next.leaving, false)
  assert.equal(await exitOf(first), 0)
  assert.equal(fs.existsSync(path.join(data, SUCCESSOR_LOCK)), false)
  assert.equal(fs.readFileSync(path.join(data, 'daemon.pid'), 'utf8'), String(second.pid))

  // the port changed hands within moments of the old endpoint going
  const log = fs.readFileSync(path.join(data, 'daemon.log'), 'utf8')
  const stamp = re => new Date(log.match(re)[1].replace(' ', 'T')).getTime()
  const left = stamp(/^(\S+ \S+) info stopping: handing over to /m)
  const took = stamp(/^(\S+ \S+) info .*taking over from /m)
  assert.ok(took - left < 1000, `${took - left} ms between going and taking over`)
})
