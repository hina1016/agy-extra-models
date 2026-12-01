// The plugin's own requests to its endpoint on 127.0.0.1 (the supervisor's and the
// daemon's). They go through node:http, which sends Host and Connection and nothing
// else: Node's fetch adds Sec-Fetch-Mode, and the endpoint refuses that as a browser's
// mark (callerRefusal in proxy.mjs).
import http from 'node:http'

// Resolves to { status, json } (json undefined when the reply isn't JSON), or to
// undefined when nothing answers within `timeout` ms.
export function askLocal(port, pathname, { method = 'GET', headers = {}, timeout = 1500 } = {}) {
  return new Promise(resolve => {
    let settled = false
    let timer
    const done = value => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers, agent: false }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('error', () => done(undefined))
      res.on('end', () => {
        let json
        try {
          json = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {}
        done({ status: res.statusCode, json })
      })
    })
    timer = setTimeout(() => {
      req.destroy()
      done(undefined)
    }, timeout)
    req.on('error', () => done(undefined))
    req.end()
  })
}
