// Requests to Google's Cloud Code endpoint and to magpie's gateway.
//
// fetch is used on purpose: the daemon runs on magpie's own Bun, whose node:https
// does not honour custom agents, while fetch behaves the same in Bun and Node and
// takes a proxy in Bun (`proxy`). fetch hands back decoded bodies, so a forwarded
// reply never carries the upstream's content-encoding.

export const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length',
])

// The HTTP proxy Google is reached through: the plugin's `proxy` option, else
// HTTPS_PROXY from the environment the daemon was started in.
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

// Request headers to pass on, from a node:http IncomingMessage's raw header list.
export function requestHeaders(rawHeaders) {
  const headers = new Headers()
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i].toLowerCase()
    if (!HOP_BY_HOP.has(name)) headers.append(name, rawHeaders[i + 1])
  }
  return headers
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

export function send(url, { method = 'POST', headers, body, signal, proxy } = {}) {
  const init = { method, headers, signal, redirect: 'manual' }
  if (body && body.length && method !== 'GET' && method !== 'HEAD') init.body = body
  if (proxy && typeof globalThis.Bun !== 'undefined') init.proxy = proxy
  return fetch(url, init)
}

// Writes a fetch Response body to a node:http response, honouring backpressure.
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
