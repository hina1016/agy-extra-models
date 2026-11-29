// Compatibility checks for an endpoint: run before its models are added, and again
// by `agy-extra-models doctor`. Every request is built the way the local endpoint
// builds its own (core/lib/gemini.mjs), so a pass here means the endpoint takes
// what Antigravity's language server sends through us.
//
// Hard checks, without which a model is not added: Gemini's format, usage reports,
// tool calls, and tool results sent back the way the language server sends them.
// Soft checks only warn: call ids, reasoning levels, thoughts.
import { magpieRequest, magpiePath, SSEParser } from '../core/lib/gemini.mjs'
import { NAME, VERSION } from '../core/lib/paths.mjs'

export const ORDER = ['format', 'usage', 'tools', 'ids', 'history', 'levels', 'thoughts']
export const HARD = ['format', 'usage', 'tools', 'history']

// What the language server hands back for the endpoint's stand-in signature.
const TRANSCODED = 'skip/thought/signature/validator'
const TOOLS = [{ functionDeclarations: [{
  name: 'read_file',
  description: 'Read the contents of a text file.',
  parameters: { type: 'OBJECT', properties: { Path: { type: 'STRING', description: 'The absolute path of the file to read.' } }, required: ['Path'] },
}] }]
const ASK = { role: 'user', parts: [{ text: 'Read /work/notes.txt and /work/plan.md with read_file, calling the tool for both files in one go, then tell me in one sentence what they say.' }] }
// Hard enough that a higher level visibly thinks more.
const PUZZLE = 'How many positive integers less than 1000 are divisible by 7 or by 11, but not by both? Answer with the number only.'

function brief(text, key) {
  let message = String(text || '')
  try {
    const parsed = JSON.parse(message)
    message = parsed?.error?.message || parsed?.message || message
  } catch {}
  message = message.split(key).join('***').replace(/\s+/g, ' ').trim()
  return message.length > 300 ? message.slice(0, 300) + '…' : message
}

async function ask(target, request, effort = '') {
  const reply = { http: 0, chunks: 0, parts: [], usage: undefined, error: '', ms: 0 }
  const started = Date.now()
  let response
  try {
    response = await fetch(target.endpoint.replace(/\/+$/, '') + magpiePath(target.model, true), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${target.key}`, 'user-agent': `${NAME}/${VERSION}` },
      body: JSON.stringify(magpieRequest(request, effort)),
      signal: AbortSignal.timeout(target.timeoutMs ?? 120000),
    })
  } catch (error) {
    reply.error = brief(error.cause?.code || error.message, target.key)
    return reply
  }
  reply.http = response.status
  const text = await response.text().catch(() => '')
  reply.ms = Date.now() - started
  if (response.status !== 200) {
    reply.error = brief(text, target.key) || 'no message'
    return reply
  }
  const parser = new SSEParser()
  for (const data of [...parser.push(text), ...parser.end()]) {
    let chunk
    try {
      chunk = JSON.parse(data)
    } catch {
      continue
    }
    reply.chunks++
    if (chunk.error) reply.error = brief(JSON.stringify(chunk.error), target.key)
    if (chunk.usageMetadata) reply.usage = chunk.usageMetadata
    for (const candidate of chunk.candidates || []) reply.parts.push(...(candidate.content?.parts || []))
  }
  return reply
}

const ok = reply => reply.http === 200 && !reply.error
const said = reply => reply.parts.filter(p => typeof p.text === 'string' && !p.thought).map(p => p.text).join('')
const callsOf = reply => reply.parts.filter(p => p.functionCall)
const spent = reply => reply.usage?.thoughtsTokenCount ?? 0

// Checks one model of an endpoint. `levels` lists the reasoning levels to compare,
// lowest first; fewer than two skips the levels and thoughts checks.
export async function checkModel({ endpoint, key, model, levels = ['low', 'high'], timeoutMs }) {
  const target = { endpoint, key, model, timeoutMs }
  const results = {}
  const set = (id, status, data = {}) => {
    results[id] = { status, ...data }
  }

  const first = await ask(target, { contents: [{ role: 'user', parts: [{ text: 'Reply with the single word: pong' }] }], generationConfig: { maxOutputTokens: 512 } })
  if (!ok(first) || !first.chunks || !first.parts.length) {
    set('format', 'fail', { http: first.http, error: first.error || 'no Gemini chunks in the reply' })
    for (const id of ORDER.slice(1)) set(id, 'skip')
    return verdict(model, results)
  }
  set('format', 'pass', { chunks: first.chunks, ms: first.ms })
  set('usage', first.usage ? 'pass' : 'fail', { usage: first.usage })

  const tooled = await ask(target, { contents: [ASK], tools: TOOLS, generationConfig: { maxOutputTokens: 1024 } })
  const calls = ok(tooled) ? callsOf(tooled) : []
  if (!calls.length) {
    set('tools', 'fail', ok(tooled) ? { error: 'no functionCall in the reply' } : { http: tooled.http, error: tooled.error })
    set('ids', 'skip')
    set('history', 'skip')
  } else {
    set('tools', 'pass', { calls: calls.map(p => p.functionCall.name) })
    set('ids', calls.every(p => p.functionCall.id) ? 'pass' : 'warn', { ids: calls.map(p => p.functionCall.id ?? null) })
    const text = tooled.parts.filter(p => !p.thought && typeof p.text === 'string' && p.text)
    const answers = calls.map(p => ({ functionResponse: { id: p.functionCall.id, name: p.functionCall.name, response: { output: 'capture test file' } } }))
    // The next turn as the language server builds it: the tool results in a "model"
    // content, and on each call the transcoded stand-in signature.
    const asSent = await ask(target, {
      contents: [ASK, { role: 'model', parts: [...text, ...calls.map(p => ({ functionCall: p.functionCall, thoughtSignature: TRANSCODED }))] }, { role: 'model', parts: answers }],
      tools: TOOLS,
      generationConfig: { maxOutputTokens: 1024 },
    })
    if (ok(asSent) && said(asSent)) set('history', 'pass')
    else {
      // The same turn written the standard way, to tell what the endpoint objects to.
      const standard = await ask(target, {
        contents: [ASK, { role: 'model', parts: [...text, ...calls.map(p => (p.thoughtSignature ? { functionCall: p.functionCall, thoughtSignature: p.thoughtSignature } : { functionCall: p.functionCall }))] }, { role: 'user', parts: answers }],
        tools: TOOLS,
        generationConfig: { maxOutputTokens: 1024 },
      })
      set('history', 'fail', { http: asSent.http, error: asSent.error || 'no text in the reply', standardPasses: ok(standard) && Boolean(said(standard)) })
    }
  }

  if (levels.length < 2) {
    set('levels', 'skip')
    set('thoughts', 'skip')
    return verdict(model, results)
  }
  const low = levels[0]
  const high = levels[levels.length - 1]
  const puzzle = { contents: [{ role: 'user', parts: [{ text: PUZZLE }] }], generationConfig: { maxOutputTokens: 4096 } }
  const lo = await ask(target, puzzle, low)
  const hi = await ask(target, puzzle, high)
  const refused = [[low, lo], [high, hi]].filter(([, reply]) => !ok(reply)).map(([level, reply]) => ({ level, http: reply.http, error: reply.error }))
  if (refused.length) set('levels', 'warn', { refused })
  else set('levels', spent(hi) > spent(lo) ? 'pass' : 'warn', { low: { level: low, thoughts: spent(lo) }, high: { level: high, thoughts: spent(hi) } })
  const thoughts = [lo, hi].filter(ok).flatMap(reply => reply.parts.filter(p => p.thought === true))
  set('thoughts', thoughts.length ? 'pass' : 'warn', { count: thoughts.length })
  return verdict(model, results)
}

function verdict(model, results) {
  const failed = HARD.filter(id => results[id]?.status === 'fail')
  return { model, results, failed, usable: failed.length === 0 }
}
