// What Google and the user's endpoint receive from the local endpoint. Google is sent
// the headers Antigravity's language server sends, in its order and spelling, and
// nothing more (core/lib/upstream.mjs): Node's own fetch would add Accept,
// Accept-Language, Sec-Fetch-Mode and Connection. There is no proxy, on purpose: the
// endpoint connects directly whatever HTTPS_PROXY says.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import zlib from 'node:zlib'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createProxy } from '../core/lib/proxy.mjs'

const AGY_UA = 'antigravity/cli/1.5.20 (aidev_client; os_type=darwin; arch=arm64; auth_method=consumer)'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-extra-upstream-'))
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
const pairs = raw => raw.flatMap((value, i) => (i % 2 ? [] : [[value, raw[i + 1]]]))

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

test('there is no proxy: with HTTPS_PROXY set and a proxy in the options, the endpoint still goes straight to Google', async t => {
  const proxied = []
  const proxy = http.createServer((req, res) => {
    proxied.push(req.url)
    res.writeHead(502).end()
  })
  proxy.on('connect', (req, socket) => {
    proxied.push(`CONNECT ${req.url}`)
    socket.destroy()
  })
  const proxyUrl = `http://127.0.0.1:${await listen(proxy)}`
  const seen = []
  const google = http.createServer(async (req, res) => {
    for await (const _ of req);
    seen.push(req.url)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":"google"}')
  })
  const googlePort = await listen(google)
  const saved = { HTTPS_PROXY: process.env.HTTPS_PROXY, HTTP_PROXY: process.env.HTTP_PROXY }
  process.env.HTTPS_PROXY = proxyUrl
  process.env.HTTP_PROXY = proxyUrl
  const dir = tmp()
  const endpoint = createProxy({ stateFile: path.join(dir, 'state.json'), dataDir: path.join(dir, 'data'), options: { upstream: `http://127.0.0.1:${googlePort}`, proxy: proxyUrl }, token: 't' })
  const { port } = await endpoint.listen(0)
  t.after(async () => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await endpoint.close()
    for (const server of [google, proxy]) {
      server.closeAllConnections()
      server.close()
    }
  })
  assert.equal((await asAgy(port, '/v1internal:loadCodeAssist', { metadata: {} })).text, '{"ok":"google"}')
  assert.deepEqual(seen, ['/v1internal:loadCodeAssist'])
  assert.deepEqual(proxied, [], 'nothing went to the proxy')
})
