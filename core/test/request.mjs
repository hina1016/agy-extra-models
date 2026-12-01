// fetch's shape over node:http, to ask the endpoint as the language server does: Node's
// own fetch adds Sec-Fetch-Mode, which the endpoint refuses as a browser's mark.
import http from 'node:http'

export function request(url, { method = 'GET', headers = {}, body } = {}) {
  const target = new URL(url)
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: target.hostname, port: target.port, path: target.pathname + target.search, method, headers, agent: false,
    }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('error', reject)
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve({
          status: res.statusCode,
          ok: res.statusCode >= 200 && res.statusCode < 300,
          headers: res.headers,
          text: async () => text,
          json: async () => JSON.parse(text),
        })
      })
    })
    req.on('error', reject)
    req.end(body)
  })
}
