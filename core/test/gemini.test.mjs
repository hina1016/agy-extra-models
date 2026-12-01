import { test } from 'node:test'
import assert from 'node:assert/strict'
import { magpieRequest, magpiePath, SSEParser, sseEvent, errorMessage, cloudCodeError, toolResultsFromUser } from '../lib/gemini.mjs'

const REQUEST = {
  contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
  systemInstruction: { role: 'user', parts: [{ text: 'You are Antigravity.' }] },
  tools: [{ functionDeclarations: [{ name: 'view_file', description: 'Reads a file', parameters: { type: 'OBJECT' } }] }],
  labels: { a: 'b' },
  generationConfig: { maxOutputTokens: 32768, thinkingConfig: { includeThoughts: false, thinkingBudget: 0 } },
  sessionId: '-1234567890',
}

test('magpieRequest keeps the Gemini request and leaves Cloud Code fields behind', () => {
  const out = magpieRequest(REQUEST, 'high')
  assert.deepEqual(Object.keys(out).sort(), ['contents', 'generationConfig', 'systemInstruction', 'tools'])
  assert.deepEqual(out.generationConfig, { maxOutputTokens: 32768, thinkingConfig: { thinkingLevel: 'high', includeThoughts: true } })
  assert.deepEqual(REQUEST.generationConfig.thinkingConfig, { includeThoughts: false, thinkingBudget: 0 }, 'the original is not changed')
})

test("magpieRequest turns a schema's int64 strings into numbers, and nothing else", () => {
  const request = {
    contents: [{ role: 'user', parts: [{ text: '12' }] }],
    tools: [{ functionDeclarations: [{
      name: 'update_steps',
      parameters: {
        type: 'OBJECT',
        properties: {
          steps: { type: 'ARRAY', maxItems: '12', minItems: '1', items: { type: 'STRING', maxLength: '200', enum: ['1', '2'] } },
          maxItems: { type: 'INTEGER', minimum: 0, description: '12' },
        },
      },
    }] }],
  }
  const out = magpieRequest(request, '')
  const params = out.tools[0].functionDeclarations[0].parameters
  assert.equal(params.properties.steps.maxItems, 12)
  assert.equal(params.properties.steps.minItems, 1)
  assert.equal(params.properties.steps.items.maxLength, 200)
  assert.deepEqual(params.properties.steps.items.enum, ['1', '2'])
  assert.equal(params.properties.maxItems.description, '12', 'a property named like a keyword is a schema, not a number')
  assert.equal(out.contents[0].parts[0].text, '12')
  assert.equal(request.tools[0].functionDeclarations[0].parameters.properties.steps.maxItems, '12', 'the original is not changed')
})

test('magpieRequest drops the thinking budget for a model without levels', () => {
  assert.deepEqual(magpieRequest(REQUEST, '').generationConfig, { maxOutputTokens: 32768 })
  assert.equal(magpieRequest({ contents: [] }, '').generationConfig, undefined)
})

// The language server sends tool results in a content of the "model" (captured with
// agy on 2026-11-29).
test('tool results go to magpie from the user; the rest of the history is left as it is', () => {
  const result = (id, output) => ({ functionResponse: { id, name: 'read_file', response: { output } } })
  const contents = [
    { role: 'user', parts: [{ text: 'read both' }] },
    { role: 'model', parts: [{ text: 'Reading.' }, { functionCall: { id: 'c1', name: 'read_file', args: {} } }] },
    { role: 'model', parts: [result('c1', 'x')] },
    { role: 'model', parts: [{ text: 'and one more' }, result('c2', 'y')] },
    { role: 'user', parts: [result('c3', 'z')] },
  ]
  const before = structuredClone(contents)
  const out = toolResultsFromUser(contents)
  assert.deepEqual(out.map(c => [c.role, c.parts.map(p => Object.keys(p)[0]).join('+')]), [
    ['user', 'text'], ['model', 'text+functionCall'], ['user', 'functionResponse'],
    ['model', 'text'], ['user', 'functionResponse'], ['user', 'functionResponse'],
  ])
  assert.deepEqual(out[4].parts, before[3].parts.slice(1), 'a mixed content is split, its other parts first')
  assert.deepEqual(contents, before, 'what was passed in is not changed')
  const request = { contents: before, generationConfig: { maxOutputTokens: 100 } }
  assert.equal(magpieRequest(request, '').contents[2].role, 'user')
  assert.equal(request.contents[2].role, 'model')
})

test('magpiePath keeps provider slashes and names the method after the last colon', () => {
  assert.equal(magpiePath('acme/gpt-6.2-sol', true), '/v1beta/models/acme/gpt-6.2-sol:streamGenerateContent?alt=sse')
  assert.equal(magpiePath('group/daily coding', false), '/v1beta/models/group/daily%20coding:generateContent')
})

test('SSEParser reassembles events split anywhere, CRLF or LF', () => {
  const stream = 'data: {"a":1}\r\n\r\ndata: {"b":\ndata: 2}\n\ndata: [DONE]\n\n: comment\n\ndata: {"c":3}'
  const parser = new SSEParser()
  const events = []
  for (let i = 0; i < stream.length; i += 5) events.push(...parser.push(stream.slice(i, i + 5)))
  events.push(...parser.end())
  assert.deepEqual(events, ['{"a":1}', '{"b":\n2}', '{"c":3}'])
})

test('sseEvent wraps a chunk as Cloud Code streams it', () => {
  assert.equal(sseEvent({ candidates: [] }), 'data: {"response":{"candidates":[]}}\r\n\r\n')
})

test('errorMessage reads a JSON error and keeps it short', () => {
  assert.equal(errorMessage(429, '{"error":{"message":"quota used up"}}'), 'the endpoint answered 429: quota used up')
  assert.equal(errorMessage(502, ''), 'the endpoint answered 502')
  assert.ok(errorMessage(500, 'x'.repeat(2000)).length < 700)
  assert.deepEqual(JSON.parse(cloudCodeError(400, 'nope')), { error: { code: 400, message: 'nope', status: 'FAILED_PRECONDITION' } })
})
