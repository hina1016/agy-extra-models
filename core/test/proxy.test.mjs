// The endpoint between a stand-in for Google's Cloud Code and a stand-in for
// magpie's gateway, asked as Antigravity's language server asks it.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import zlib from 'node:zlib'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createProxy, callerRefusal } from '../lib/proxy.mjs'
import { PLACEHOLDER_SIGNATURE } from '../lib/signatures.mjs'

const CATALOGUE = {
  models: {
    'gemini-4-neon-high': { displayName: 'Gemini 4 Neon (High)', model: 'MODEL_PLACEHOLDER_M532', apiProvider: 'API_PROVIDER_GOOGLE_GEMINI', maxTokens: 1048576 },
    'claude-opus-5-5-high': { displayName: 'Claude Opus 5.5 (High)', model: 'MODEL_PLACEHOLDER_M402', apiProvider: 'API_PROVIDER_ANTHROPIC_VERTEX' },
  },
  groupedModels: { 'gemini-4-neon': { displayName: 'Gemini 4 Neon' } },
  agentModelSorts: [{ displayName: 'Recommended', groups: [{ modelIds: ['gemini-4-neon-high', 'claude-opus-5-5-high'] }] }],
}
const EXPERIMENTS = {
  experimentIds: [7],
  flags: [
    { name: 'enable-orchestrator-model-selection', boolValue: true },
    { name: 'orchestrator-model-roles', stringValue: '{"orchestrators":["gemini-4-neon"],"executors":["gemini-4-hydrogen"]}' },
    { name: 'use-aicode-mendel', boolValue: true },
  ],
}
const MODELS = [
  { id: 'acme/gpt-6.2-sol', name: 'GPT-6.2 Sol', context: 922000, output: 128000, images: true, efforts: ['low', 'high'] },
  { id: 'deepseek/v4-pro', name: 'DeepSeek V4 Pro', context: 1048576, output: 65536, images: false, efforts: [] },
  { id: 'acme/broken-model', name: 'Broken', context: 200000, output: 8192, efforts: [] },
]

const google = []
const magpie = []
let googleServer, magpieServer, proxy, base, dir, stateFile, magpieUrl, googleUrl

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
async function bodyOf(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}
let tick = 0
function writeState(state) {
  fs.writeFileSync(stateFile, JSON.stringify(state))
  const when = new Date(Date.now() + ++tick * 1000)
  fs.utimesSync(stateFile, when, when)
}
function events(text) {
  return text.split(/\r?\n\r?\n/).filter(Boolean).map(block => JSON.parse(block.replace(/^data: /, '')))
}
function post(pathname, body, headers = {}) {
  return fetch(base + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer GOOGLE-TOKEN', ...headers },
    body: JSON.stringify(body),
  })
}
// A request with headers fetch won't let a test choose (Host, Origin).
function raw(port, pathname, headers = {}, body = '{}') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, res => {
      let text = ''
      res.on('data', chunk => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, text }))
    })
    req.on('error', reject)
    req.end(body)
  })
}
const envelope = (model, request = {}) => ({
  model, project: 'projects/p', requestId: 'agent/1', userAgent: 'antigravity', requestType: 'agent',
  request: { contents: [{ role: 'user', parts: [{ text: 'hi' }] }], sessionId: '-42', labels: { x: 'y' },
    generationConfig: { maxOutputTokens: 100, thinkingConfig: { includeThoughts: false, thinkingBudget: 0 } }, ...request },
})

before(async () => {
  googleServer = http.createServer(async (req, res) => {
    const body = await bodyOf(req)
    google.push({ path: req.url, auth: req.headers.authorization, body })
    if (req.url === '/v1internal:fetchAvailableModels') {
      const json = JSON.stringify(CATALOGUE)
      if (/gzip/.test(req.headers['accept-encoding'] || '')) {
        res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' })
        res.end(zlib.gzipSync(json))
      } else {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(json)
      }
      return
    }
    if (req.url === '/v1internal:listExperiments') {
      res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' })
      res.end(zlib.gzipSync(JSON.stringify(EXPERIMENTS)))
      return
    }
    if (req.url.startsWith('/v1internal:streamGenerateContent')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end('data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"text":"from google"}]}}]}}\r\n\r\n')
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":"google"}')
  })
  magpieServer = http.createServer(async (req, res) => {
    const body = await bodyOf(req)
    magpie.push({ path: req.url, headers: req.headers, body: JSON.parse(body || '{}') })
    if (req.url.includes('broken-model')) {
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end('{"error":{"code":429,"message":"every account is used up"}}')
      return
    }
    if (req.url.includes(':generateContent')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'whole' }] } }], usageMetadata: { promptTokenCount: 7 } }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Hel"}]}}]}\n\n')
    res.write('data: {"candidates":[{"content":{"role":"model","parts":[{"text":"lo"},{"functionCall":{"id":"c1","name":"view_file","args":{"path":"a"}},"thoughtSignature":"REAL-SIG"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":12,"candidatesTokenCount":3,"totalTokenCount":15}}\n\n')
    res.end()
  })
  const googlePort = await listen(googleServer)
  googleUrl = `http://127.0.0.1:${googlePort}`
  const magpiePort = await listen(magpieServer)
  magpieUrl = `http://127.0.0.1:${magpiePort}`
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-proxy-'))
  stateFile = path.join(dir, 'agy-native.json')
  writeState({ enabled: true, gatewayUrl: magpieUrl, gatewayKey: 'agent-key', models: MODELS })
  proxy = createProxy({ stateFile, dataDir: path.join(dir, 'data'), options: { upstream: `http://127.0.0.1:${googlePort}` }, token: 'secret' })
  const address = await proxy.listen(0)
  base = `http://127.0.0.1:${address.port}`
})

after(async () => {
  await proxy.close()
  for (const server of [googleServer, magpieServer]) {
    server.closeAllConnections()
    server.close()
  }
})

test('the catalogue keeps every Google entry and gains magpie entries', async () => {
  const response = await post('/v1internal:fetchAvailableModels', { project: 'projects/p' }, { 'accept-encoding': 'gzip' })
  assert.equal(response.status, 200)
  const catalogue = await response.json()
  for (const [id, entry] of Object.entries(CATALOGUE.models)) assert.deepEqual(catalogue.models[id], entry)
  const ids = Object.keys(catalogue.models).filter(id => id.startsWith('extra-'))
  assert.deepEqual(ids.sort(), ['extra-acme-broken-model', 'extra-acme-gpt-6.2-sol-high', 'extra-acme-gpt-6.2-sol-low', 'extra-deepseek-v4-pro'])
  assert.equal(catalogue.models['extra-acme-gpt-6.2-sol-high'].apiProvider, 'API_PROVIDER_OPENAI_RESPONSES_VERTEX')
  assert.equal(catalogue.agentModelSorts[0].groups[0].modelIds.length, 6)
  const asked = google.at(-1)
  assert.equal(asked.path, '/v1internal:fetchAvailableModels')
  assert.equal(asked.auth, 'Bearer GOOGLE-TOKEN', "Google gets the language server's own request")
})

test("magpie's models join the Orchestrator roles Google's experiments name", async () => {
  const response = await post('/v1internal:listExperiments', { project: 'projects/p' }, { 'accept-encoding': 'gzip' })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.deepEqual(body.flags[0], EXPERIMENTS.flags[0])
  const roles = JSON.parse(body.flags[1].stringValue)
  assert.equal(roles.orchestrators[0], 'gemini-4-neon')
  assert.equal(roles.executors[0], 'gemini-4-hydrogen')
  for (const id of ['extra-acme-gpt-6.2-sol', 'extra-deepseek-v4-pro']) {
    assert.ok(roles.orchestrators.includes(id), id)
    assert.ok(roles.executors.includes(id), id)
  }
  assert.deepEqual(body.flags[2], { name: 'use-aicode-mendel', boolValue: false }, 'flag polls stay where the endpoint sees them')
  assert.equal(google.at(-1).auth, 'Bearer GOOGLE-TOKEN')
})

test('a magpie model is served by magpie, without the Google token or Cloud Code fields', async () => {
  const before = google.length
  const response = await post('/v1internal:streamGenerateContent?alt=sse', envelope('extra-acme-gpt-6.2-sol-high'))
  assert.equal(response.status, 200)
  const chunks = events(await response.text())
  assert.equal(chunks.length, 2)
  assert.deepEqual(chunks.flatMap(c => c.response.candidates[0].content.parts.filter(p => p.text).map(p => p.text)), ['Hel', 'lo'])
  const call = chunks[1].response.candidates[0].content.parts[1]
  assert.equal(call.thoughtSignature, PLACEHOLDER_SIGNATURE, "magpie's signature never reaches the language server")
  assert.equal(chunks[1].response.usageMetadata.promptTokenCount, 12, 'usage reaches the language server, which compacts by it')
  const asked = magpie.at(-1)
  assert.equal(asked.path, '/v1beta/models/acme/gpt-6.2-sol:streamGenerateContent?alt=sse')
  assert.equal(asked.headers.authorization, 'Bearer agent-key')
  assert.equal(asked.headers['x-magpie-session'], undefined, 'no session header for an endpoint that takes none')
  assert.deepEqual(Object.keys(asked.body).sort(), ['contents', 'generationConfig'])
  assert.deepEqual(asked.body.generationConfig, { maxOutputTokens: 100, thinkingConfig: { thinkingLevel: 'high', includeThoughts: true } })
  assert.equal(google.length, before, 'nothing went to Google')
})

test('the session header goes only to an endpoint that takes one', async () => {
  writeState({ enabled: true, gatewayUrl: magpieUrl, gatewayKey: 'agent-key', models: MODELS, sessionHeader: 'x-magpie-session' })
  try {
    const response = await post('/v1internal:streamGenerateContent?alt=sse', envelope('extra-acme-gpt-6.2-sol-high'))
    assert.equal(response.status, 200)
    await response.text()
    assert.equal(magpie.at(-1).headers['x-magpie-session'], 'agy--42')
  } finally {
    writeState({ enabled: true, gatewayUrl: magpieUrl, gatewayKey: 'agent-key', models: MODELS })
  }
})

test('the history sent back to magpie carries magpie its signature again', async () => {
  const request = {
    contents: [
      { role: 'user', parts: [{ text: 'hi' }] },
      { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'view_file', args: { path: 'a' } }, thoughtSignature: PLACEHOLDER_SIGNATURE }] },
      { role: 'user', parts: [{ functionResponse: { id: 'c1', name: 'view_file', response: { output: 'x' } } }] },
    ],
  }
  const response = await post('/v1internal:streamGenerateContent?alt=sse', envelope('extra-acme-gpt-6.2-sol-low', request))
  await response.text()
  const asked = magpie.at(-1)
  assert.equal(asked.body.contents[1].parts[0].thoughtSignature, 'REAL-SIG')
  assert.equal(asked.body.generationConfig.thinkingConfig.thinkingLevel, 'low')
})

test('a model without levels runs at its own default, unasked', async () => {
  const response = await post('/v1internal:generateContent', envelope('extra-deepseek-v4-pro'))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.response.candidates[0].content.parts[0].text, 'whole')
  const asked = magpie.at(-1)
  assert.equal(asked.path, '/v1beta/models/deepseek/v4-pro:generateContent')
  assert.deepEqual(asked.body.generationConfig, { maxOutputTokens: 100 })
})

test("Google's own models go to Google as they came", async () => {
  const response = await post('/v1internal:streamGenerateContent?alt=sse', envelope('gemini-4-neon-high'))
  assert.equal(response.status, 200)
  assert.match(await response.text(), /from google/)
  const asked = google.at(-1)
  assert.equal(asked.path, '/v1internal:streamGenerateContent?alt=sse')
  assert.equal(asked.auth, 'Bearer GOOGLE-TOKEN')
  assert.deepEqual(JSON.parse(asked.body), envelope('gemini-4-neon-high'))
})

test("magpie's refusal reaches the language server as a status it doesn't retry", async () => {
  const response = await post('/v1internal:streamGenerateContent?alt=sse', envelope('extra-acme-broken-model'))
  assert.equal(response.status, 400)
  const body = await response.json()
  assert.equal(body.error.status, 'FAILED_PRECONDITION')
  assert.match(body.error.message, /acme\/broken-model: the endpoint answered 429: every account is used up/)
})

test('other Cloud Code calls pass through', async () => {
  const response = await post('/v1internal:loadCodeAssist', { metadata: {} })
  assert.deepEqual(await response.json(), { ok: 'google' })
  const health = await (await fetch(base + '/__agy-native/health')).json()
  assert.equal(health.name, 'agy-extra-models')
  assert.equal(health.connected, true)
  assert.equal(health.models, 3)
})

test('an entry magpie no longer offers is refused, not sent to Google', async () => {
  const before = google.length
  const response = await post('/v1internal:streamGenerateContent?alt=sse', envelope('extra-gone-model'))
  assert.equal(response.status, 400)
  assert.match((await response.json()).error.message, /no longer set up/)
  assert.equal(google.length, before)
})

test('switched off in magpie: the catalogue is Google’s alone, and magpie entries are refused', async () => {
  writeState({})
  try {
    const catalogue = await (await post('/v1internal:fetchAvailableModels', {})).json()
    assert.deepEqual(catalogue, CATALOGUE)
    assert.deepEqual(await (await post('/v1internal:listExperiments', {})).json(), EXPERIMENTS)
    const response = await post('/v1internal:streamGenerateContent?alt=sse', envelope('extra-deepseek-v4-pro'))
    assert.equal(response.status, 400)
    assert.match((await response.json()).error.message, /is switched off/)
  } finally {
    writeState({ enabled: true, gatewayUrl: magpieUrl, gatewayKey: 'agent-key', models: MODELS })
  }
})

test('magpie down: a clear error, Google still reachable', async () => {
  writeState({ enabled: true, gatewayUrl: 'http://127.0.0.1:9', gatewayKey: 'k', models: MODELS })
  try {
    const response = await post('/v1internal:streamGenerateContent?alt=sse', envelope('extra-deepseek-v4-pro'))
    assert.equal(response.status, 400)
    assert.match((await response.json()).error.message, /endpoint is not reachable/)
    const google = await post('/v1internal:loadCodeAssist', {})
    assert.equal(google.status, 200)
  } finally {
    writeState({ enabled: true, gatewayUrl: magpieUrl, gatewayKey: 'agent-key', models: MODELS })
  }
})

test('the exit route needs the token', async () => {
  for (const headers of [{}, { 'x-agy-native-token': 'wrong' }, { 'x-agy-native-token': 'secreT' }]) {
    const response = await fetch(base + '/__agy-native/exit', { method: 'POST', headers })
    assert.equal(response.status, 403, JSON.stringify(headers))
  }
})

test('callerRefusal names what gives a web page away', () => {
  for (const host of ['127.0.0.1:47390', 'localhost:47390', 'LOCALHOST', '[::1]:47390', '127.0.0.1'])
    assert.equal(callerRefusal({ host }), undefined, host)
  assert.equal(callerRefusal({ host: 'evil.example:47390' }), 'Host "evil.example:47390"')
  assert.equal(callerRefusal({ host: '127.0.0.1.nip.io' }), 'Host "127.0.0.1.nip.io"')
  assert.equal(callerRefusal({ host: '[::1' }), 'Host "[::1"')
  assert.equal(callerRefusal({}), 'Host ""')
  assert.equal(callerRefusal({ host: '127.0.0.1:1', origin: 'null' }), 'Origin "null"')
  assert.equal(callerRefusal({ host: '127.0.0.1:1', 'sec-fetch-site': 'cross-site' }), 'Sec-Fetch-Site "cross-site"')
  // Node's own fetch sends Sec-Fetch-Mode: that alone is no browser
  assert.equal(callerRefusal({ host: '127.0.0.1:1', 'sec-fetch-mode': 'cors' }), undefined)
})

test('a web page is refused before anything reaches Google or magpie', async () => {
  const lines = []
  const guarded = createProxy({
    stateFile, dataDir: path.join(dir, 'data-guard'), options: { upstream: googleUrl },
    log: (level, message) => lines.push(`${level} ${message}`),
  })
  const { port } = await guarded.listen(0)
  try {
    const before = { google: google.length, magpie: magpie.length }
    const turn = JSON.stringify(envelope('extra-deepseek-v4-pro'))
    const generate = '/v1internal:streamGenerateContent?alt=sse'
    for (let i = 0; i < 2; i++) {
      const { status, text } = await raw(port, generate, { origin: 'https://evil.example' }, turn)
      assert.equal(status, 403)
      assert.match(JSON.parse(text).error.message, /serves only Antigravity and agy on this computer/)
    }
    // once for each kind of caller, not for every request
    assert.equal(lines.filter(l => l.includes('refused a request with Origin "https://evil.example"')).length, 1)
    for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { host: 'evil.example' }, { host: `rebound.example:${port}` }]) {
      const { status } = await raw(port, generate, headers, turn)
      assert.equal(status, 403, JSON.stringify(headers))
    }
    assert.deepEqual({ google: google.length, magpie: magpie.length }, before)
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
      const { status } = await raw(port, '/v1internal:loadCodeAssist', { host })
      assert.equal(status, 200, host)
    }
  } finally {
    await guarded.close()
  }
})

test('the catalogue and role lines are written when they change, not at every fetch', async () => {
  const lines = []
  const quiet = createProxy({
    stateFile, dataDir: path.join(dir, 'data-log'), options: { upstream: googleUrl },
    log: (level, message) => lines.push(`${level} ${message}`),
  })
  const { port } = await quiet.listen(0)
  try {
    const ask = pathname => fetch(`http://127.0.0.1:${port}${pathname}`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }).then(r => r.text())
    for (let i = 0; i < 3; i++) {
      await ask('/v1internal:fetchAvailableModels')
      await ask('/v1internal:listExperiments')
    }
    assert.equal(lines.filter(l => l.includes('catalogue:')).length, 1)
    assert.equal(lines.filter(l => l.includes('Orchestrator roles')).length, 1)
  } finally {
    await quiet.close()
  }
})
