// A model's window, maximum output, reasoning levels and image input. The endpoint's
// own figures come first. Whatever it doesn't report, the user is asked for, with
// models.dev's public figures offered to accept as they are (wizard.mjs). Nothing
// model-specific is built in, so nothing here goes stale as models change.
import { NAME, VERSION, readJSON, writeJSON } from '../core/lib/paths.mjs'
import { LEVEL } from './config.mjs'

export const MODELS_DEV = 'https://models.dev/api.json'
const DAY = 24 * 60 * 60 * 1000
export const FIELDS = ['context', 'output', 'levels', 'images']

const positive = value => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined
}
const levelList = value => (Array.isArray(value) ? [...new Set(value.filter(l => typeof l === 'string' && LEVEL.test(l)))] : undefined)
const inputs = list => (Array.isArray(list) ? list.includes('image') : undefined)

async function getJSON(url, key, { fetchImpl, timeoutMs }) {
  let response
  try {
    response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${key}`, 'user-agent': `${NAME}/${VERSION}` },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    return { status: 0, error: error.cause?.code || error.message }
  }
  const text = await response.text().catch(() => '')
  if (!response.ok) return { status: response.status, error: text.replace(/\s+/g, ' ').trim().split(key).join('***').slice(0, 200) }
  try {
    return { status: response.status, body: JSON.parse(text) }
  } catch {
    return { status: response.status, error: 'the reply is not JSON' }
  }
}

// One entry of Gemini's model list.
export function fromGeminiList(m) {
  if (!m || typeof m.name !== 'string') return undefined
  const methods = m.supportedGenerationMethods
  if (Array.isArray(methods) && !methods.some(x => x === 'generateContent' || x === 'streamGenerateContent')) return undefined
  const id = m.name.replace(/^models\//, '').trim()
  if (!id) return undefined
  return { id, name: typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : undefined, context: positive(m.inputTokenLimit), output: positive(m.outputTokenLimit) }
}

// One entry of an OpenAI-style /v1/models list, in the shapes gateways give it.
export function fromOpenAIList(m) {
  if (!m || typeof m.id !== 'string' || !m.id.trim()) return undefined
  const name = [m.display_name, m.name].find(x => typeof x === 'string' && x.trim() && x.trim() !== m.id)
  const images = inputs(m.modalities?.input) ?? inputs(m.architecture?.input_modalities) ?? inputs(m.input_modalities) ??
    (typeof m.capabilities?.vision === 'boolean' ? m.capabilities.vision : undefined)
  return {
    id: m.id.trim(),
    name: name?.trim(),
    context: positive(m.context_length ?? m.context_window ?? m.max_context_length ?? m.top_provider?.context_length ?? m.context),
    output: positive(m.max_output_tokens ?? m.max_completion_tokens ?? m.top_provider?.max_completion_tokens ?? m.output),
    levels: levelList(m.reasoning_levels ?? m.efforts),
    images,
  }
}

// The models the endpoint serves in Gemini's format, with what it says about them.
// Its Gemini list names the models; an OpenAI-style list beside it, which gateways
// fill in better, adds the figures. Without a Gemini list, the other one names them.
export async function listModels({ endpoint, key, fetchImpl = fetch, timeoutMs = 20000 }) {
  const get = url => getJSON(url, key, { fetchImpl, timeoutMs })
  const gemini = []
  let geminiReply
  let token = ''
  for (let page = 0; page < 20; page++) {
    geminiReply = await get(`${endpoint}/v1beta/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`)
    if (!geminiReply.body) break
    for (const m of Array.isArray(geminiReply.body.models) ? geminiReply.body.models : []) {
      const entry = fromGeminiList(m)
      if (entry) gemini.push(entry)
    }
    token = typeof geminiReply.body.nextPageToken === 'string' ? geminiReply.body.nextPageToken : ''
    if (!token) break
  }
  const urls = [`${endpoint}/v1/models`]
  const origin = new URL(endpoint).origin
  if (origin !== endpoint) urls.push(`${origin}/v1/models`)
  let openaiReply
  const openai = []
  for (const url of urls) {
    openaiReply = await get(url)
    if (Array.isArray(openaiReply.body?.data)) {
      for (const m of openaiReply.body.data) {
        const entry = fromOpenAIList(m)
        if (entry) openai.push(entry)
      }
      break
    }
  }
  const extra = new Map(openai.map(m => [m.id, m]))
  const named = gemini.length ? gemini : openai
  const models = []
  const seen = new Set()
  for (const m of named) {
    if (seen.has(m.id)) continue
    seen.add(m.id)
    const more = extra.get(m.id) || {}
    const entry = { id: m.id }
    for (const field of ['name', ...FIELDS]) {
      const value = more[field] ?? m[field]
      if (value !== undefined) entry[field] = value
    }
    models.push(entry)
  }
  const refused = [geminiReply, openaiReply].some(r => r?.status === 401 || r?.status === 403)
  return {
    models,
    refused: refused && !models.length,
    gemini: { status: geminiReply?.status ?? 0, count: gemini.length, error: geminiReply?.error },
    openai: { status: openaiReply?.status ?? 0, count: openai.length, error: openaiReply?.error },
  }
}

// models.dev's catalogue cut down to what is looked up here.
export function slimModelsDev(catalogue) {
  const out = []
  for (const provider of Object.values(catalogue || {})) {
    for (const m of Object.values(provider?.models || {})) {
      if (!m || typeof m.id !== 'string') continue
      const effort = Array.isArray(m.reasoning_options) ? m.reasoning_options.find(o => o?.type === 'effort') : undefined
      out.push({
        provider: provider.id,
        id: m.id,
        canonical: typeof m.canonical_model_id === 'string' ? m.canonical_model_id : undefined,
        name: typeof m.name === 'string' ? m.name : undefined,
        context: positive(m.limit?.context),
        output: positive(m.limit?.output),
        // a model that reasons without named levels (on, off, or a budget) gets none
        levels: levelList(effort?.values) ?? (typeof m.reasoning === 'boolean' ? [] : undefined),
        images: inputs(m.modalities?.input),
      })
    }
  }
  return out
}

// models.dev, fetched at most once a day (it is several megabytes); an older copy
// stands in while it can't be reached.
export async function loadModelsDev({ cacheFile, fetchImpl = fetch, now = Date.now(), timeoutMs = 30000 } = {}) {
  const cached = cacheFile ? readJSON(cacheFile, null) : null
  const usable = Array.isArray(cached?.models) && Number.isFinite(cached.fetchedAt)
  if (usable && now - cached.fetchedAt < DAY) return cached
  try {
    const response = await fetchImpl(MODELS_DEV, { headers: { 'user-agent': `${NAME}/${VERSION}` }, signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const value = { fetchedAt: now, models: slimModelsDev(await response.json()) }
    if (cacheFile) writeJSON(cacheFile, value, 0o644)
    return value
  } catch (error) {
    return usable ? { ...cached, stale: true } : { error: error.cause?.code || error.message }
  }
}

function tally(values) {
  const counts = new Map()
  for (const value of values) {
    const key = JSON.stringify(value)
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  const best = Math.max(0, ...counts.values())
  return [...counts].filter(([, n]) => n === best).map(([key]) => key)
}

// models.dev's figures for one of the endpoint's models. A model is listed under
// every provider that offers it, by its own id or by its canonical id (such as
// "deepseek/deepseek-v4-flash"); each figure is the one most of them give, and a
// tie goes to the vendor's own entry (the provider the canonical id names). An id
// such as "kimi/k3.1-pro" is also looked up as "kimi-k3.1-pro".
export function publicFigures(slim, id) {
  if (!Array.isArray(slim) || typeof id !== 'string') return undefined
  const want = id.trim().toLowerCase()
  const parts = want.split('/')
  const bare = parts[parts.length - 1]
  const keys = new Set([want, bare])
  if (parts.length > 1) keys.add(`${parts[parts.length - 2]}-${bare}`)
  const last = text => text.split('/').pop()
  const byId = m => keys.has(m.id.toLowerCase()) || keys.has(last(m.id.toLowerCase()))
  const byCanonical = m => Boolean(m.canonical) && (keys.has(m.canonical.toLowerCase()) || keys.has(last(m.canonical.toLowerCase())))
  // Entries under the same id first: a canonical id also covers variants such as
  // "-highspeed", whose names and figures may differ.
  let hits = slim.filter(byId)
  if (!hits.length) hits = slim.filter(byCanonical)
  if (!hits.length) return undefined
  const canonical = tally(hits.map(h => h.canonical?.toLowerCase()).filter(Boolean)).map(k => JSON.parse(k))[0]
  const vendor = canonical?.includes('/') ? canonical.split('/')[0] : undefined
  const own = vendor ? hits.find(h => h.provider === vendor) : undefined
  const pick = field => {
    const values = hits.map(h => h[field]).filter(v => v !== undefined)
    if (!values.length) return undefined
    const tied = tally(values)
    const ownKey = own?.[field] !== undefined ? JSON.stringify(own[field]) : undefined
    return JSON.parse(tied.includes(ownKey) ? ownKey : tied[0])
  }
  const figures = { entries: hits.length, canonical, name: own?.name ?? pick('name') }
  for (const field of FIELDS) {
    const value = pick(field)
    if (value !== undefined) figures[field] = value
  }
  return figures
}
