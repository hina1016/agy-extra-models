// Requests to Google's Cloud Code endpoint and to the user's endpoint.
//
// They go out through node:https and node:http, not fetch. On Node, which runs this
// project, fetch adds headers of its own to every request (Accept: */*,
// Accept-Language: *, Sec-Fetch-Mode: cors and Connection: keep-alive, measured
// 2026-12-01), none of which Antigravity's language server sends, and it ignores the
// proxy (magpie-agy-native's Bun takes one in fetch, Node's doesn't). Here a request
// carries the headers it is given, in the order and spelling given, with Host and
// Content-Length filled in where they stand, and nothing more: Node's own Connection
// header is taken off too.
//
// Through an HTTP proxy (the `proxy` option, else HTTPS_PROXY), https goes through a
// CONNECT tunnel, kept alive like a direct connection. Replies come back the way
// fetch hands them back: bodies decoded, so a forwarded reply never carries the
// upstream's content-encoding. fetch's time limits are kept: 10 s to connect, and
// 300 s of silence before a reply's head or between pieces of its body.
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import zlib from 'node:zlib'
import { pipeline } from 'node:stream'

export const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length',
])

const CONNECT_MS = 10 * 1000
const IDLE_MS = 300 * 1000
// How long a connection is kept for the next request: Go's default, as the language
// server keeps its own.
const KEEP_IDLE_MS = 90 * 1000

// The HTTP proxy Google is reached through: the `proxy` option, else HTTPS_PROXY from
// the environment the endpoint was started in.
export function proxyFrom(option, env = process.env) {
  const value = (typeof option === 'string' && option.trim()) || env.HTTPS_PROXY || env.https_proxy || ''
  if (!value) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

// Request headers to pass on, from a node:http IncomingMessage's raw header list, as
// [name, value] pairs in their order and spelling. Host and Content-Length keep their
// places, for send() to fill in.
export function requestHeaders(rawHeaders) {
  const out = []
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i].toLowerCase()
    if (name === 'host' || name === 'content-length' || !HOP_BY_HOP.has(name)) out.push([rawHeaders[i], rawHeaders[i + 1]])
  }
  return out
}

// Response headers to pass back: the body is re-sent as decoded, chunked bytes.
export function responseHeaders(headers) {
  const out = {}
  for (const [name, value] of headers) {
    if (HOP_BY_HOP.has(name) || name === 'content-encoding' || name === 'set-cookie') continue
    out[name] = value
  }
  return out
}

function pairsOf(headers) {
  if (!headers) return []
  if (Array.isArray(headers)) return headers.map(([name, value]) => [String(name), String(value)])
  if (typeof headers.entries === 'function' && typeof headers.get === 'function') return [...headers.entries()]
  return Object.entries(headers).map(([name, value]) => [name, String(value)])
}

// The headers as they go out, in the order given; a name given twice is sent once,
// its values joined. Expect is left out: the body is already here, and with it Node
// would write the head before Connection can be taken off.
function outgoing(headers, host, body) {
  const out = new Map()
  for (const [name, value] of pairsOf(headers)) {
    const key = name.toLowerCase()
    if (key === 'host') {
      if (!out.has(key)) out.set(key, [name, host])
    } else if (key === 'content-length') {
      if (body && !out.has(key)) out.set(key, [name, String(body.length)])
    } else if (!HOP_BY_HOP.has(key) && key !== 'expect') {
      const had = out.get(key)
      if (had) had[1] = `${had[1]}, ${value}`
      else out.set(key, [name, value])
    }
  }
  const list = [...out.values()]
  if (!out.has('host')) list.unshift(['Host', host])
  if (body && !out.has('content-length')) list.push(['Content-Length', String(body.length)])
  return list
}

// No error code, so the message is what reaches the log and the language server.
const failure = message => new Error(message)

// Gives a connection CONNECT_MS to be made: `event` is 'connect', or 'secureConnect'
// for TLS.
function connectWithin(socket, event) {
  const timer = setTimeout(() => socket.destroy(failure(`no connection within ${CONNECT_MS / 1000} s`)), CONNECT_MS)
  socket.once(event, () => clearTimeout(timer))
  socket.once('close', () => clearTimeout(timer))
  return socket
}

const bare = hostname => hostname.replace(/^\[|\]$/g, '')
const portOf = url => Number(url.port) || (url.protocol === 'https:' ? 443 : 80)

function proxyAuthorization(proxy) {
  if (!proxy.username && !proxy.password) return undefined
  return 'Basic ' + Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')
}

// A tunnel through the proxy to host:port, opened with CONNECT.
function tunnel(proxy, host, port) {
  return new Promise((resolve, reject) => {
    const headers = { Host: `${host}:${port}` }
    const auth = proxyAuthorization(proxy)
    if (auth) headers['Proxy-Authorization'] = auth
    const req = (proxy.protocol === 'https:' ? https : http).request({
      host: bare(proxy.hostname), port: portOf(proxy), method: 'CONNECT', path: `${host}:${port}`, headers, agent: false,
    })
    const timer = setTimeout(() => req.destroy(failure(`the proxy did not open a tunnel within ${CONNECT_MS / 1000} s`)), CONNECT_MS)
    req.once('close', () => clearTimeout(timer))
    req.once('connect', (res, socket) => {
      clearTimeout(timer)
      if (res.statusCode === 200) return resolve(socket)
      socket.destroy()
      reject(failure(`the proxy answered ${res.statusCode} to CONNECT ${host}:${port}`))
    })
    req.removeHeader('connection')
    req.on('error', reject)
    req.end()
  })
}

// Kept-alive connections, each closed once idle for KEEP_IDLE_MS.
const AGENT = { keepAlive: true, timeout: KEEP_IDLE_MS, ALPNProtocols: ['http/1.1'] }

class DirectHttp extends http.Agent {
  createConnection(options, done) {
    return connectWithin(super.createConnection(options, done), 'connect')
  }
}

class DirectHttps extends https.Agent {
  createConnection(options, done) {
    return connectWithin(super.createConnection(options, done), 'secureConnect')
  }
}

const direct = { 'http:': new DirectHttp(AGENT), 'https:': new DirectHttps(AGENT) }

// https through the proxy: each pooled connection is a TLS session inside a tunnel.
class TunnelAgent extends https.Agent {
  constructor(proxy) {
    super(AGENT)
    this.proxy = new URL(proxy)
  }

  createConnection(options, done) {
    tunnel(this.proxy, options.host, options.port).then(
      socket => done(null, connectWithin(tls.connect({ ...options, socket }), 'secureConnect')),
      error => done(error),
    )
  }
}

const tunnels = new Map()
function tunnelAgent(proxy) {
  if (!tunnels.has(proxy)) tunnels.set(proxy, new TunnelAgent(proxy))
  return tunnels.get(proxy)
}

// Decodes gzip, deflate (zlib) and br as fetch does, lenient about a cut end.
function decoded(res) {
  const coding = String(res.headers['content-encoding'] || '').trim().toLowerCase()
  let decoder
  if (coding === 'gzip' || coding === 'x-gzip') {
    decoder = zlib.createGunzip({ flush: zlib.constants.Z_SYNC_FLUSH, finishFlush: zlib.constants.Z_SYNC_FLUSH })
  } else if (coding === 'deflate') {
    decoder = zlib.createInflate({ flush: zlib.constants.Z_SYNC_FLUSH, finishFlush: zlib.constants.Z_SYNC_FLUSH })
  } else if (coding === 'br') {
    decoder = zlib.createBrotliDecompress({ flush: zlib.constants.BROTLI_OPERATION_FLUSH, finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH })
  }
  if (!decoder) return res
  pipeline(res, decoder, () => {})
  return decoder
}

function headersOf(rawHeaders) {
  const headers = new Headers()
  for (let i = 0; i < rawHeaders.length; i += 2) {
    try {
      headers.append(rawHeaders[i], rawHeaders[i + 1])
    } catch {} // a value fetch would refuse is left out
  }
  return headers
}

// What the endpoint reads of a reply, shaped as fetch's Response.
function replyOf(res) {
  const body = decoded(res)
  const bytes = async () => {
    const chunks = []
    for await (const chunk of body) chunks.push(chunk)
    return Buffer.concat(chunks)
  }
  return {
    status: res.statusCode,
    headers: headersOf(res.rawHeaders),
    body,
    text: async () => (await bytes()).toString('utf8'),
    json: async () => JSON.parse((await bytes()).toString('utf8')),
  }
}

// Sends a request, and resolves once the reply's head is in to a reply shaped as
// fetch's Response; rejects when no reply comes (a refused connection, a proxy that
// says no, an abort, a time limit). Redirects are not followed.
export function send(url, { method = 'POST', headers, body, signal, proxy } = {}) {
  const target = new URL(url)
  const payload = body && body.length && method !== 'GET' && method !== 'HEAD' ? body : undefined
  const list = outgoing(headers, target.host, payload)
  const secure = target.protocol === 'https:'
  let module = secure ? https : http
  let options = { method, host: bare(target.hostname), port: portOf(target), path: target.pathname + target.search, signal, agent: direct[target.protocol] }
  if (proxy) {
    const via = new URL(proxy)
    if (secure) options.agent = tunnelAgent(via.href)
    else {
      // plain http goes to the proxy whole, in absolute form
      module = via.protocol === 'https:' ? https : http
      options = { ...options, host: bare(via.hostname), port: portOf(via), path: target.href, agent: false }
      const auth = proxyAuthorization(via)
      if (auth) list.push(['Proxy-Authorization', auth])
    }
  }
  options.headers = Object.fromEntries(list)
  return new Promise((resolve, reject) => {
    const req = module.request({ ...options, timeout: IDLE_MS }, res => resolve(replyOf(res)))
    req.on('timeout', () => req.destroy(failure(`nothing came for ${IDLE_MS / 1000} s`)))
    req.removeHeader('connection')
    req.on('error', reject)
    req.end(payload)
  })
}

// Writes a reply's body to a node:http response, honouring backpressure.
export async function pipeBody(body, res, signal) {
  if (!body) return
  for await (const chunk of body) {
    if (signal?.aborted) break
    if (!res.write(chunk)) await drained(res)
  }
}

export function drained(res) {
  return new Promise(resolve => {
    const done = () => {
      res.off?.('drain', done)
      res.off?.('close', done)
      resolve()
    }
    res.once('drain', done)
    res.once('close', done)
  })
}
