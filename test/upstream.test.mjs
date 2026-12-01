// What Google and the user's endpoint receive from the local endpoint, directly and
// through an HTTP proxy. Google is sent the headers Antigravity's language server
// sends, in its order and spelling, and nothing more (core/lib/upstream.mjs): Node's
// own fetch would add Accept, Accept-Language, Sec-Fetch-Mode and Connection, and
// wouldn't use the proxy at all.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import zlib from 'node:zlib'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createProxy } from '../core/lib/proxy.mjs'
import { send } from '../core/lib/upstream.mjs'
import { request } from '../core/test/request.mjs'

const DAEMON = fileURLToPath(new URL('../core/daemon.mjs', import.meta.url))
const AGY_UA = 'antigravity/cli/1.5.20 (aidev_client; os_type=darwin; arch=arm64; auth_method=consumer)'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-extra-upstream-'))
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
const freePort = () => new Promise(resolve => {
  const server = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => resolve(port))
  })
})
const pairs = raw => raw.flatMap((value, i) => (i % 2 ? [] : [[value, raw[i + 1]]]))

async function waitFor(check, ms = 10000) {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error('timed out')
    await new Promise(r => setTimeout(r, 50))
  }
}

// What agy 1.5.20 sent the endpoint (2026-12-01, through a recording port): these
// headers, in this order and spelling, and no Connection.
const agyHeaders = (host, body) => [
  ['Host', host], ['User-Agent', AGY_UA], ['Content-Length', String(Buffer.byteLength(JSON.stringify(body)))],
  ['Authorization', 'Bearer GOOGLE-TOKEN'], ['Content-Type', 'application/json'], ['Accept-Encoding', 'gzip'],
]

function asAgy(port, pathname, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: pathname, agent: false, headers: Object.fromEntries(agyHeaders(`127.0.0.1:${port}`, body)) }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('error', reject)
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.removeHeader('connection')
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}

test("Google is sent the language server's own headers, in its order and spelling, and nothing more", async t => {
  const seen = []
  const google = http.createServer(async (req, res) => {
    for await (const _ of req);
    seen.push({ headers: pairs(req.rawHeaders), socket: req.socket.remotePort })
    if (req.url.startsWith('/v1internal:streamGenerateContent')) {
      // gzip, in two pieces flushed apart, as a stream comes
      res.writeHead(200, { 'content-type': 'text/event-stream', 'content-encoding': 'gzip' })
      const gzip = zlib.createGzip()
      gzip.pipe(res)
      gzip.write('data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"text":"from ')
      gzip.flush(() => setTimeout(() => gzip.end('google"}]}}]}}\r\n\r\n'), 20))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":"google"}')
  })
  const googlePort = await listen(google)
  const dir = tmp()
  const endpoint = createProxy({ stateFile: path.join(dir, 'state.json'), dataDir: path.join(dir, 'data'), options: { upstream: `http://127.0.0.1:${googlePort}` }, token: 't' })
  const { port } = await endpoint.listen(0)
  t.after(async () => {
    await endpoint.close()
    google.closeAllConnections()
    google.close()
  })

  const poll = { metadata: {} }
  assert.equal((await asAgy(port, '/v1internal:loadCodeAssist', poll)).text, '{"ok":"google"}')
  const turn = { model: 'gemini-x', project: 'p', request: { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] } }
  const streamed = await asAgy(port, '/v1internal:streamGenerateContent?alt=sse', turn)
  assert.equal(streamed.headers['content-encoding'], undefined, 'the stream comes back decoded')
  assert.match(streamed.text, /"text":"from google"/)
  const host = `127.0.0.1:${googlePort}`
  assert.deepEqual(seen.map(s => s.headers), [agyHeaders(host, poll), agyHeaders(host, turn)])
  assert.equal(seen[1].socket, seen[0].socket, 'one kept-alive connection')
})

test("the user's endpoint gets none of fetch's own headers either", async t => {
  const seen = []
  const gateway = http.createServer(async (req, res) => {
    for await (const _ of req);
    seen.push(pairs(req.rawHeaders))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'pong' }] }, finishReason: 'STOP' }] })}\r\n\r\n`)
  })
  const gatewayPort = await listen(gateway)
  const dir = tmp()
  const stateFile = path.join(dir, 'state.json')
  fs.writeFileSync(stateFile, JSON.stringify({ enabled: true, gatewayUrl: `http://127.0.0.1:${gatewayPort}`, models: [{ id: 'acme/chat', name: 'Chat', context: 200000, output: 8192 }] }))
  process.env.AGY_EXTRA_MODELS_KEY ||= 'sk-upstream-0123456789'
  const endpoint = createProxy({ stateFile, dataDir: path.join(dir, 'data'), options: { upstream: 'http://127.0.0.1:9' }, token: 't' })
  const { port } = await endpoint.listen(0)
  t.after(async () => {
    await endpoint.close()
    gateway.closeAllConnections()
    gateway.close()
  })
  const reply = await asAgy(port, '/v1internal:streamGenerateContent?alt=sse', { model: 'extra-acme-chat', project: 'p', requestType: 'agent', request: { contents: [{ role: 'user', parts: [{ text: 'ping' }] }] } })
  assert.match(reply.text, /pong/)
  assert.deepEqual(seen[0].map(([name]) => name.toLowerCase()), ['host', 'content-type', 'authorization', 'user-agent', 'content-length'])
})

// A certificate for localhost, made for the test; undefined without openssl.
function certificate(dir) {
  const key = path.join(dir, 'key.pem')
  const cert = path.join(dir, 'cert.pem')
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' })
    return { key: fs.readFileSync(key), cert: fs.readFileSync(cert), file: cert }
  } catch {
    return undefined
  }
}

test('through HTTPS_PROXY, the endpoint reaches Google in one kept-alive CONNECT tunnel, with the credentials in the URL', async t => {
  const dir = tmp()
  const tls = certificate(dir)
  if (!tls) return t.skip('openssl is needed to make a test certificate')
  const seen = []
  const google = https.createServer({ key: tls.key, cert: tls.cert }, async (req, res) => {
    for await (const _ of req);
    seen.push({ headers: pairs(req.rawHeaders), socket: req.socket.remotePort })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":"google"}')
  })
  const googlePort = await listen(google)
  const connects = []
  const proxy = http.createServer((req, res) => res.writeHead(502).end())
  proxy.on('connect', (req, socket) => {
    connects.push({ target: req.url, auth: req.headers['proxy-authorization'] })
    const [host, port] = req.url.split(':')
    const out = net.connect(Number(port), host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      out.pipe(socket)
      socket.pipe(out)
    })
    out.on('error', () => socket.destroy())
    socket.on('error', () => out.destroy())
  })
  const proxyPort = await listen(proxy)

  // the endpoint as launchd runs it, with the proxy from its environment
  const port = await freePort()
  const data = path.join(dir, 'data')
  fs.mkdirSync(data)
  fs.writeFileSync(path.join(data, 'options.json'), JSON.stringify({ port, upstream: `https://localhost:${googlePort}` }))
  const env = {
    PATH: process.env.PATH, HOME: dir, AGY_NATIVE_DATA: data, AGY_NATIVE_STATE: path.join(dir, 'state.json'),
    NODE_EXTRA_CA_CERTS: tls.file, HTTPS_PROXY: `http://me:p%40ss@127.0.0.1:${proxyPort}`,
  }
  const child = spawn(process.execPath, [DAEMON], { env, stdio: 'ignore' })
  t.after(() => {
    child.kill()
    for (const server of [google, proxy]) {
      server.closeAllConnections()
      server.close()
    }
  })
  await waitFor(() => request(`http://127.0.0.1:${port}/__agy-native/health`).then(r => r.json()).catch(() => undefined))

  const poll = { metadata: {} }
  for (let i = 0; i < 2; i++) assert.equal((await asAgy(port, '/v1internal:loadCodeAssist', poll)).text, '{"ok":"google"}')
  assert.deepEqual(connects, [{ target: `localhost:${googlePort}`, auth: `Basic ${Buffer.from('me:p@ss').toString('base64')}` }])
  const host = `localhost:${googlePort}`
  assert.deepEqual(seen.map(s => s.headers), [agyHeaders(host, poll), agyHeaders(host, poll)])
  assert.equal(seen[1].socket, seen[0].socket, 'the same tunnel')
})

test('a proxy that refuses the tunnel gives an error that says so', async t => {
  const proxy = http.createServer((req, res) => res.writeHead(502).end())
  proxy.on('connect', (req, socket) => socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n'))
  const proxyPort = await listen(proxy)
  t.after(() => proxy.close())
  await assert.rejects(
    send('https://localhost:1/v1internal:loadCodeAssist', { headers: [['Content-Type', 'application/json']], body: Buffer.from('{}'), proxy: `http://127.0.0.1:${proxyPort}` }),
    /the proxy answered 407 to CONNECT localhost:1/,
  )
})
