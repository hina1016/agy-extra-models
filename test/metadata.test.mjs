import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fromGeminiList, fromOpenAIList, listModels, slimModelsDev, publicFigures, loadModelsDev } from '../src/metadata.mjs'

const KEY = 'sk-list-0123456789'

async function serve(handler) {
  const seen = []
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization })
    const reply = handler(req)
    res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' })
    res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, seen, close: () => server.close() }
}

test('entries of both lists, in the shapes gateways give them', () => {
  assert.deepEqual(fromGeminiList({ name: 'models/gemini-3-pro', displayName: 'Gemini 3 Pro', inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ['generateContent'] }),
    { id: 'gemini-3-pro', name: 'Gemini 3 Pro', context: 1048576, output: 65536 })
  assert.equal(fromGeminiList({ name: 'models/text-embedding', supportedGenerationMethods: ['embedContent'] }), undefined)
  // magpie's gateway
  assert.deepEqual(fromOpenAIList({ id: 'kimi/k3.1-pro', display_name: 'Kimi K3.1 Pro', context_window: 1048576, max_output_tokens: 1048576, reasoning_levels: ['low', 'high'], modalities: { input: ['text', 'image'] } }),
    { id: 'kimi/k3.1-pro', name: 'Kimi K3.1 Pro', context: 1048576, output: 1048576, levels: ['low', 'high'], images: true })
  // AxonHub: limits, no levels
  assert.deepEqual(fromOpenAIList({ id: 'deepseek-v4-flash', object: 'model', context_length: 1000000, max_output_tokens: 384000, capabilities: { vision: false } }),
    { id: 'deepseek-v4-flash', name: undefined, context: 1000000, output: 384000, levels: undefined, images: false })
  // OpenRouter-like
  assert.deepEqual(fromOpenAIList({ id: 'x/y', name: 'Y', context_length: 200000, top_provider: { max_completion_tokens: 32000 }, architecture: { input_modalities: ['text'] } }),
    { id: 'x/y', name: 'Y', context: 200000, output: 32000, levels: undefined, images: false })
})

test("the Gemini list names the models, page by page; the OpenAI list beside it adds what it knows", async t => {
  const server = await serve(req => {
    if (req.url.startsWith('/gemini/v1beta/models')) {
      return req.url.includes('pageToken=p2')
        ? { body: { models: [{ name: 'models/gpt-6.1-sol' }] } }
        : { body: { models: [{ name: 'models/deepseek-v4-flash', inputTokenLimit: 999 }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }], nextPageToken: 'p2' } }
    }
    // only at the origin, as AxonHub serves it beside /gemini
    if (req.url === '/v1/models') return { body: { data: [{ id: 'deepseek-v4-flash', context_length: 1000000, max_output_tokens: 384000 }, { id: 'not-in-gemini' }] } }
    return { status: 404, body: { error: { message: 'not found' } } }
  })
  t.after(server.close)
  const listed = await listModels({ endpoint: `${server.url}/gemini`, key: KEY })
  assert.deepEqual(listed.models, [
    { id: 'deepseek-v4-flash', context: 1000000, output: 384000 },
    { id: 'gpt-6.1-sol' },
  ])
  assert.equal(listed.refused, false)
  assert.ok(server.seen.every(s => s.auth === `Bearer ${KEY}`))
  assert.deepEqual(server.seen.map(s => s.url.split('?')[0]), ['/gemini/v1beta/models', '/gemini/v1beta/models', '/gemini/v1/models', '/v1/models'])
})

test('without a Gemini list the OpenAI one names the models; a refused key is told apart', async t => {
  const open = await serve(req => (req.url === '/v1/models' ? { body: { data: [{ id: 'a' }, { id: 'b', context_window: 128000 }] } } : { status: 404, body: 'nope' }))
  t.after(open.close)
  const listed = await listModels({ endpoint: open.url, key: KEY })
  assert.deepEqual(listed.models, [{ id: 'a' }, { id: 'b', context: 128000 }])
  assert.equal(listed.gemini.status, 404)
  const shut = await serve(() => ({ status: 401, body: { error: { message: `bad key ${KEY}` } } }))
  t.after(shut.close)
  const refused = await listModels({ endpoint: shut.url, key: KEY })
  assert.equal(refused.refused, true)
  assert.equal(refused.gemini.error.includes(KEY), false, 'the key is not repeated back')
})

const CATALOGUE = {
  deepseek: { id: 'deepseek', models: { 'deepseek-v4-flash': { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', canonical_model_id: 'deepseek/deepseek-v4-flash', reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max'] }], modalities: { input: ['text'] }, limit: { context: 1000000, output: 384000 } } } },
  reseller: { id: 'reseller', models: {
    'deepseek/deepseek-v4-flash': { id: 'deepseek/deepseek-v4-flash', name: 'DS Flash', canonical_model_id: 'deepseek/deepseek-v4-flash', reasoning: true, reasoning_options: [{ type: 'effort', values: ['none', 'high'] }], modalities: { input: ['text'] }, limit: { context: 1048576, output: 393216 } },
    'kimi-k3.1-pro': { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro', canonical_model_id: 'moonshotai/kimi-k3.1-pro', reasoning: true, reasoning_options: [{ type: 'toggle' }], modalities: { input: ['text', 'image'] }, limit: { context: 262144, output: 262144 } },
    'kimi-k3.1-pro-highspeed': { id: 'kimi-k3.1-pro-highspeed', name: 'Kimi K3.1 Pro Highspeed', canonical_model_id: 'moonshotai/kimi-k3.1-pro', reasoning: true, modalities: { input: ['text'] }, limit: { context: 131072, output: 8192 } },
  } },
  other: { id: 'other', models: { 'deepseek-v4-flash': { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', canonical_model_id: 'deepseek/deepseek-v4-flash', reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max'] }], modalities: { input: ['text'] }, limit: { context: 1048576, output: 384000 } } } },
}

test("each figure is the one most providers give, a tie going to the vendor's own entry", () => {
  const slim = slimModelsDev(CATALOGUE)
  const flash = publicFigures(slim, 'deepseek-v4-flash')
  assert.equal(flash.entries, 3)
  assert.equal(flash.canonical, 'deepseek/deepseek-v4-flash')
  assert.equal(flash.context, 1048576, 'two of three')
  assert.equal(flash.output, 384000, 'two of three')
  assert.deepEqual(flash.levels, ['low', 'high', 'max'])
  assert.equal(flash.images, false)
  assert.equal(flash.name, 'DeepSeek V4 Flash', "the vendor's own name")
  const tie = publicFigures(slimModelsDev({ deepseek: CATALOGUE.deepseek, reseller: { id: 'reseller', models: { a: CATALOGUE.reseller.models['deepseek/deepseek-v4-flash'] } } }), 'deepseek-v4-flash')
  assert.equal(tie.context, 1000000, 'one each: the vendor wins')
})

test('a provider prefix is tried joined on, ids come before canonical relatives, and nothing is guessed', () => {
  const slim = slimModelsDev(CATALOGUE)
  const kimi = publicFigures(slim, 'kimi/k3.1-pro')
  assert.equal(kimi.entries, 1, 'not the -highspeed relative')
  assert.deepEqual([kimi.name, kimi.context, kimi.levels, kimi.images], ['Kimi K3.1 Pro', 262144, [], true])
  assert.equal(publicFigures(slim, 'nothing-like-it'), undefined)
})

test('models.dev is fetched at most once a day; an older copy stands in when it is down', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-extra-dev-'))
  const cacheFile = path.join(dir, 'models.dev.json')
  let fetches = 0
  const up = async () => {
    fetches++
    return new Response(JSON.stringify(CATALOGUE), { status: 200 })
  }
  const down = async () => {
    throw new Error('offline')
  }
  const first = await loadModelsDev({ cacheFile, fetchImpl: up, now: 1000 })
  assert.equal(first.models.length, 5)
  await loadModelsDev({ cacheFile, fetchImpl: up, now: 1000 + 3600e3 })
  assert.equal(fetches, 1)
  const stale = await loadModelsDev({ cacheFile, fetchImpl: down, now: 1000 + 48 * 3600e3 })
  assert.equal(stale.stale, true)
  assert.equal(stale.models.length, 5)
  assert.deepEqual(await loadModelsDev({ cacheFile: path.join(dir, 'none.json'), fetchImpl: down }), { error: 'offline' })
})
