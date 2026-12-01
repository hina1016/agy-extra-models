// The core as this project changed it and runs it, tested against what the language
// server was seen to do (captured with agy on 2026-11-29, measured on 2026-11-30).
// magpie-agy-native took two of the fixes in 0.1.10, the re-encoded stand-in and tool
// results in a "model" turn, and its tests in core/test cover them. Left here are the
// declared output, which moves an entry's compaction point and is this project's own,
// and those two fixes run through the local endpoint with the key only in the
// environment, the way this project runs it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PLACEHOLDER_SIGNATURE } from '../core/lib/signatures.mjs'
import { injectCatalogue, MAX_DECLARED_OUTPUT } from '../core/lib/catalog.mjs'
import { groupsFor } from '../core/lib/models.mjs'
import { PlaceholderPool } from '../core/lib/placeholders.mjs'
import { createProxy } from '../core/lib/proxy.mjs'
import { request } from '../core/test/request.mjs'

// What the language server hands back for the stand-in: the same bytes, in standard base64.
const RE_ENCODED = 'skip/thought/signature/validator'
const call = (id, name = 'read_file', args = { Path: `/w/${id}` }) => ({ id, name, args })

test('an entry declares its own output up to 64K and half its window', () => {
  const families = groupsFor([
    { id: 'acme/grok-4.7', name: 'Grok 4.7', context: 500000, output: 500000 },
    { id: 'acme/kimi', name: 'Kimi', context: 1048576, output: 1048576 },
    { id: 'acme/sol', name: 'Sol', context: 1000000, output: 128000 },
    { id: 'acme/flash', name: 'Flash', context: 1000000, output: 32768 },
    { id: 'acme/small', name: 'Small', context: 100000, output: 64000 },
  ])
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-extra-fixes-'))
  const { catalogue } = injectCatalogue({ models: {} }, families, new PlaceholderPool(path.join(dir, 'placeholders.json')))
  const declared = id => catalogue.models[id].maxOutputTokens
  // the compaction point is the window less this, or less 40000 when it is smaller
  const at = id => catalogue.models[id].maxTokens - Math.max(declared(id), 40000)
  assert.equal(MAX_DECLARED_OUTPUT, 65536)
  assert.deepEqual([declared('extra-acme-grok-4.7'), at('extra-acme-grok-4.7')], [65536, 434464])
  assert.deepEqual([declared('extra-acme-kimi'), at('extra-acme-kimi')], [65536, 983040])
  assert.deepEqual([declared('extra-acme-sol'), at('extra-acme-sol')], [65536, 934464])
  assert.deepEqual([declared('extra-acme-flash'), at('extra-acme-flash')], [32768, 960000], "as the parent's measurement")
  assert.deepEqual([declared('extra-acme-small'), at('extra-acme-small')], [50000, 50000], 'a small window keeps half for the conversation')
})

test('through the local endpoint: the re-encoded stand-in and a "model" turn of results reach the endpoint fixed', async t => {
  const seen = []
  const gateway = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => (body += c))
    req.on('end', () => {
      const request = JSON.parse(body || '{}')
      seen.push(request)
      const answered = (request.contents || []).some(c => (c.parts || []).some(p => p.functionResponse))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const parts = answered ? [{ text: 'done' }] : [{ functionCall: call('c1'), thoughtSignature: 'REAL-SIG' }]
      res.end(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1 } })}\r\n\r\n`)
    })
  })
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-extra-fixes-'))
  const stateFile = path.join(dir, 'state.json')
  fs.writeFileSync(stateFile, JSON.stringify({ enabled: true, gatewayUrl: `http://127.0.0.1:${gateway.address().port}`, models: [{ id: 'acme/chat', name: 'Chat', context: 200000, output: 8192 }] }))
  const proxy = createProxy({ stateFile, dataDir: path.join(dir, 'data'), options: { upstream: 'http://127.0.0.1:9' }, token: 't' })
  const { port } = await proxy.listen(0)
  t.after(async () => {
    await proxy.close()
    gateway.close()
  })
  process.env.AGY_EXTRA_MODELS_KEY ||= 'sk-fixes-0123456789'
  const post = turn => request(`http://127.0.0.1:${port}/v1internal:streamGenerateContent?alt=sse`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer GOOGLE' },
    body: JSON.stringify({ model: 'extra-acme-chat', project: 'p', requestType: 'agent', request: turn }),
  }).then(r => r.text())
  const first = await post({ contents: [{ role: 'user', parts: [{ text: 'read it' }] }] })
  assert.ok(first.includes(PLACEHOLDER_SIGNATURE), 'the language server is given the stand-in')
  // the next turn, as the language server sends it
  await post({
    contents: [
      { role: 'user', parts: [{ text: 'read it' }] },
      { role: 'model', parts: [{ functionCall: call('c1'), thoughtSignature: RE_ENCODED }] },
      { role: 'model', parts: [{ functionResponse: { id: 'c1', name: 'read_file', response: { output: 'x' } } }] },
    ],
  })
  const sent = seen.at(-1).contents
  assert.equal(sent[1].parts[0].thoughtSignature, 'REAL-SIG')
  assert.equal(sent[2].role, 'user')
  assert.equal(JSON.stringify(seen).includes(RE_ENCODED), false, 'the re-encoded stand-in never reaches the endpoint')
})
