// The fixes this project made to the core it took from magpie-agy-native, each against
// what the language server was seen to do (captured with agy on 2026-11-29, measured
// on 2026-11-30): the stand-in signature comes back re-encoded, tool results come in
// a "model" turn, and an entry's declared output moves its compaction point.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SignatureVault, PLACEHOLDER_SIGNATURE, isStandIn } from '../core/lib/signatures.mjs'
import { magpieRequest, toolResultsFromUser } from '../core/lib/gemini.mjs'
import { injectCatalogue, MAX_DECLARED_OUTPUT } from '../core/lib/catalog.mjs'
import { groupsFor } from '../core/lib/models.mjs'
import { PlaceholderPool } from '../core/lib/placeholders.mjs'
import { createProxy } from '../core/lib/proxy.mjs'

// What the language server hands back for the stand-in: the same bytes, in standard base64.
const RE_ENCODED = 'skip/thought/signature/validator'
const call = (id, name = 'read_file', args = { Path: `/w/${id}` }) => ({ id, name, args })

test('the stand-in is found in either spelling of base64, and nothing else is', () => {
  assert.equal(Buffer.from(PLACEHOLDER_SIGNATURE, 'base64url').toString('base64'), RE_ENCODED, 'what the language server does to it')
  for (const s of [PLACEHOLDER_SIGNATURE, RE_ENCODED, `${RE_ENCODED}==`]) assert.equal(isStandIn(s), true, s)
  for (const s of ['skip_thought_signature', 'REAL-SIG', '', undefined, 42]) assert.equal(isStandIn(s), false, String(s))
})

test('a call handed back with the re-encoded stand-in gets its own signature again', () => {
  const vault = new SignatureVault(null)
  const reply = [{ functionCall: call('c1'), thoughtSignature: 'REAL-1' }, { functionCall: call('c2') }]
  vault.hide(reply)
  assert.ok(reply.every(p => p.thoughtSignature === PLACEHOLDER_SIGNATURE))
  const history = [{ role: 'model', parts: [{ functionCall: call('c1'), thoughtSignature: RE_ENCODED }, { functionCall: call('c2'), thoughtSignature: RE_ENCODED }] }]
  assert.deepEqual(vault.restore(history), { restored: 1, dropped: 1 })
  assert.equal(history[0].parts[0].thoughtSignature, 'REAL-1')
  assert.equal('thoughtSignature' in history[0].parts[1], false, 'nothing behind it: dropped, never sent on')
  // a reply that carries the re-encoded stand-in itself is not mistaken for a signature
  vault.hide([{ functionCall: call('c3'), thoughtSignature: RE_ENCODED }])
  const again = [{ parts: [{ functionCall: call('c3'), thoughtSignature: PLACEHOLDER_SIGNATURE }] }]
  vault.restore(again)
  assert.equal('thoughtSignature' in again[0].parts[0], false)
})

test('tool results go to the endpoint from the user; the rest of the history is left as it is', () => {
  const contents = [
    { role: 'user', parts: [{ text: 'read both' }] },
    { role: 'model', parts: [{ text: 'Reading.' }, { functionCall: call('c1') }] },
    { role: 'model', parts: [{ functionResponse: { id: 'c1', name: 'read_file', response: { output: 'x' } } }] },
    { role: 'model', parts: [{ text: 'and one more' }, { functionResponse: { id: 'c2', name: 'read_file', response: { output: 'y' } } }] },
    { role: 'user', parts: [{ functionResponse: { id: 'c3', name: 'read_file', response: { output: 'z' } } }] },
  ]
  const before = structuredClone(contents)
  const out = toolResultsFromUser(contents)
  assert.deepEqual(out.map(c => [c.role, c.parts.map(p => Object.keys(p)[0]).join('+')]), [
    ['user', 'text'], ['model', 'text+functionCall'], ['user', 'functionResponse'],
    ['model', 'text'], ['user', 'functionResponse'], ['user', 'functionResponse'],
  ])
  assert.deepEqual(contents, before, 'what was passed in is not changed')
  const request = { contents: before, generationConfig: { maxOutputTokens: 100 } }
  assert.equal(magpieRequest(request).contents[2].role, 'user')
  assert.equal(request.contents[2].role, 'model')
})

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
  const post = request => fetch(`http://127.0.0.1:${port}/v1internal:streamGenerateContent?alt=sse`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer GOOGLE' },
    body: JSON.stringify({ model: 'extra-acme-chat', project: 'p', requestType: 'agent', request }),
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
