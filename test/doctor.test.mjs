// doctor against a fake endpoint that speaks Gemini's format, its manners set per
// test: one that does everything, and one for each way an endpoint falls short.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { checkModel } from '../src/doctor.mjs'
import { main } from '../src/cli.mjs'

let server
let endpoint
let manners = {}
let seen = []

function reply(res, chunks) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\r\n\r\n`)
  res.end()
}
function refuse(res, status, message) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: { message } }))
}
const usage = extra => (manners.noUsage ? {} : { usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5, totalTokenCount: 25, ...extra } })
const say = (parts, extra) => ({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }], ...usage(extra) })

before(async () => {
  server = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => (body += chunk))
    req.on('end', () => {
      const request = JSON.parse(body || '{}')
      seen.push({ url: req.url, headers: req.headers, body: request })
      if (manners.openaiOnly || !/^\/v1beta\/models\/[^:]+:streamGenerateContent\?alt=sse$/.test(req.url)) return refuse(res, 404, 'not found')
      const answered = (request.contents || []).flatMap(c => (c.parts || []).filter(p => p.functionResponse).map(() => c.role))
      const level = request.generationConfig?.thinkingConfig?.thinkingLevel
      if (answered.length) {
        if (manners.strictRoles && answered.includes('model')) return refuse(res, 400, 'a function response must come in a user turn')
        if (manners.refuseResults) return refuse(res, 400, 'function responses are not supported')
        const signatures = (request.contents || []).flatMap(c => (c.parts || []).filter(p => p.functionCall).map(p => p.thoughtSignature))
        // as Gemini does: a signature it did not issue is refused
        if (manners.strictSignatures && signatures.some(s => s !== undefined && !/^sig-\d+$/.test(s))) return refuse(res, 400, 'Corrupted thought signature.')
        return reply(res, [say([{ text: 'Both say capture test file.' }])])
      }
      if (request.tools) {
        const call = (n, file) => ({ functionCall: { ...(manners.noIds ? {} : { id: `call_${n}` }), name: 'read_file', args: { Path: file } }, ...(manners.noSignatures ? {} : { thoughtSignature: `sig-${n}` }) })
        return reply(res, [{ candidates: [{ content: { role: 'model', parts: [{ text: 'Reading both.' }] } }] }, say([call(1, '/work/notes.txt'), call(2, '/work/plan.md')])])
      }
      if (level) {
        if (manners.refuse === level) return refuse(res, 400, `unknown thinking level ${level}`)
        const thinking = manners.levelsIgnored ? 30 : level === 'high' ? 140 : 90
        return reply(res, [say([...(manners.noThoughts ? [] : [{ text: 'Count the multiples.', thought: true }]), { text: '208' }], { thoughtsTokenCount: thinking })])
      }
      reply(res, [say([{ text: 'pong' }])])
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  endpoint = `http://127.0.0.1:${server.address().port}`
})
after(() => server.close())

function run(withManners = {}, extra = {}) {
  manners = withManners
  seen = []
  return checkModel({ endpoint, key: 'test-key', model: 'acme/chat-1', ...extra })
}
const statuses = report => Object.fromEntries(Object.entries(report.results).map(([id, r]) => [id, r.status]))

test('an endpoint that does everything passes, asked just as the local endpoint asks', async () => {
  const report = await run()
  assert.deepEqual(statuses(report), { format: 'pass', usage: 'pass', tools: 'pass', ids: 'pass', history: 'pass', levels: 'pass', thoughts: 'pass' })
  assert.equal(report.usable, true)
  const [first, tools, history, low, high] = seen
  assert.equal(first.url, '/v1beta/models/acme/chat-1:streamGenerateContent?alt=sse', "the model's slash stays in the path")
  assert.equal(first.headers.authorization, 'Bearer test-key')
  assert.match(first.headers['user-agent'], /^agy-extra-models\//)
  assert.deepEqual(Object.keys(first.body).sort(), ['contents', 'generationConfig'])
  assert.equal(tools.body.tools[0].functionDeclarations[0].parameters.type, 'OBJECT', "tool schemas as the language server writes them")
  assert.equal(history.body.contents[2].role, 'user', 'tool results from the user, as the local endpoint passes them on')
  assert.deepEqual(history.body.contents[1].parts.filter(p => p.functionCall).map(p => p.thoughtSignature), ['sig-1', 'sig-2'], "each call with its own signature again, not the language server's stand-in")
  assert.deepEqual(low.body.generationConfig.thinkingConfig, { thinkingLevel: 'low', includeThoughts: true })
  assert.deepEqual(high.body.generationConfig.thinkingConfig, { thinkingLevel: 'high', includeThoughts: true })
})

test('an endpoint that speaks only OpenAI fails the first check, and the rest are skipped', async () => {
  const report = await run({ openaiOnly: true })
  assert.equal(report.results.format.status, 'fail')
  assert.equal(report.results.format.http, 404)
  assert.ok(['usage', 'tools', 'ids', 'history', 'levels', 'thoughts'].every(id => report.results[id].status === 'skip'))
  assert.deepEqual(report.failed, ['format'])
  assert.equal(seen.length, 1, 'one request, and no more')
})

test('without usage reports a model is not added', async () => {
  const report = await run({ noUsage: true })
  assert.equal(report.results.usage.status, 'fail')
  assert.equal(report.usable, false)
})

test('calls without ids only warn', async () => {
  const report = await run({ noIds: true })
  assert.equal(report.results.ids.status, 'warn')
  assert.deepEqual(report.results.ids.ids, [null, null])
  assert.equal(report.usable, true)
})

test('an endpoint that checks roles and signatures takes the tool results as they are passed on', async () => {
  const strict = await run({ strictRoles: true, strictSignatures: true })
  assert.equal(strict.results.history.status, 'pass')
  assert.equal(strict.usable, true)
  // calls that came without signatures go back without: the stand-in is never sent
  const unsigned = await run({ strictRoles: true, strictSignatures: true, noSignatures: true })
  assert.equal(unsigned.results.history.status, 'pass')
  const history = seen.find(s => s.body.contents?.some(c => c.parts?.some(p => p.functionResponse)))
  assert.ok(history.body.contents[1].parts.filter(p => p.functionCall).every(p => !('thoughtSignature' in p)))
})

test('an endpoint refusing the tool results is a hard fail', async () => {
  const report = await run({ refuseResults: true })
  assert.equal(report.results.history.status, 'fail')
  assert.equal(report.results.history.http, 400)
  assert.deepEqual(report.failed, ['history'])
})

test('a refused level and missing thoughts each warn; levels that spend the same thinking only report it', async () => {
  const refused = await run({ refuse: 'high' })
  assert.equal(refused.results.levels.status, 'warn')
  assert.deepEqual(refused.results.levels.refused.map(r => [r.level, r.http]), [['high', 400]])
  const flat = await run({ levelsIgnored: true, noThoughts: true })
  assert.equal(flat.results.levels.status, 'pass', 'too noisy to judge a level by')
  assert.deepEqual([flat.results.levels.low.thoughts, flat.results.levels.high.thoughts], [30, 30])
  assert.equal(flat.results.thoughts.status, 'warn')
  assert.equal(flat.usable, true)
  const skipped = await run({}, { levels: [] })
  assert.equal(skipped.results.levels.status, 'skip')
})

test('every level is tried, so a refused one in the middle is found too', async () => {
  const report = await run({ refuse: 'medium' }, { levels: ['low', 'medium', 'high'] })
  assert.equal(report.results.levels.status, 'warn')
  assert.deepEqual(report.results.levels.refused.map(r => r.level), ['medium'])
  assert.deepEqual(report.results.levels.answered, ['low', 'high'])
  assert.deepEqual([report.results.levels.low.level, report.results.levels.high.level], ['low', 'high'])
  assert.deepEqual(seen.map(s => s.body?.generationConfig?.thinkingConfig?.thinkingLevel).filter(Boolean), ['low', 'medium', 'high'], 'one puzzle per level')
})

test('the doctor command speaks the language of LANG, hides the key, and exits 1 on a hard fail', async () => {
  const say = env => {
    const lines = []
    const io = { env, out: line => lines.push(line), err: line => lines.push(line) }
    return { lines, io }
  }
  const zh = say({ LANG: 'zh_CN.UTF-8', AGY_EXTRA_MODELS_KEY: 'secret-key-123' })
  manners = { noUsage: true }
  assert.equal(await main(['doctor', '--endpoint', endpoint, '--model', 'acme/chat-1'], zh.io), 1)
  const text = zh.lines.join('\n')
  assert.match(text, /✗ 用量回报：回包里没有 usageMetadata/)
  assert.match(text, /acme\/chat-1：不能添加（用量回报不通过）/)
  assert.ok(!text.includes('secret-key-123'), 'the key never shows')

  const en = say({ LANG: 'en_US.UTF-8', AGY_EXTRA_MODELS_KEY: 'secret-key-123' })
  manners = {}
  assert.equal(await main(['doctor', '--endpoint', endpoint, '--model', 'acme/chat-1', '--levels', 'none'], en.io), 0)
  assert.match(en.lines.join('\n'), /✓ Tool calls: 2 calls: read_file, read_file/)
  assert.match(en.lines.join('\n'), /acme\/chat-1: can be added/)
})

test('the doctor command explains itself when the endpoint, model or key is missing', async () => {
  const lines = []
  const io = { env: { LANG: 'zh_CN.UTF-8' }, out: line => lines.push(line), err: line => lines.push(line) }
  assert.equal(await main(['doctor'], io), 2)
  assert.match(lines.join('\n'), /用法：/)
  lines.length = 0
  assert.equal(await main(['doctor', '--endpoint', endpoint, '--model', 'x'], io), 2)
  assert.match(lines.join('\n'), /没有 key/)
})
