import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeModel, groupsFor, resolveVariant, slugOf } from '../lib/models.mjs'
import { injectCatalogue, DEFAULT_API_PROVIDER, CAPPED_API_PROVIDERS } from '../lib/catalog.mjs'
import { PlaceholderPool, BAND } from '../lib/placeholders.mjs'
import { injectRoles, roleIds, keepMendelOnCloudCode } from '../lib/flags.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-catalog-'))
const pool = () => new PlaceholderPool(path.join(tmp(), 'placeholders.json'))
const numberOf = entry => Number(entry.model.slice('MODEL_PLACEHOLDER_M'.length))

function googleCatalogue() {
  return {
    models: {
      'gemini-4-neon-low': { displayName: 'Gemini 4 Neon (Low)', model: 'MODEL_PLACEHOLDER_M534', apiProvider: 'API_PROVIDER_GOOGLE_GEMINI', maxTokens: 1048576 },
      'gemini-4-neon-high': { displayName: 'Gemini 4 Neon (High)', model: 'MODEL_PLACEHOLDER_M1200', apiProvider: 'API_PROVIDER_GOOGLE_GEMINI' },
      'gpt-oss-120b-medium': { displayName: 'GPT-OSS 120B (Medium)', model: 'MODEL_OPENAI_GPT_OSS_120B_MEDIUM' },
    },
    groupedModels: { 'gemini-4-neon': { displayName: 'Gemini 4 Neon' } },
    agentModelSorts: [
      { displayName: 'Other', groups: [{ modelIds: ['gpt-oss-120b-medium'] }] },
      { displayName: 'Recommended', groups: [{ modelIds: ['gemini-4-neon-low', 'gemini-4-neon-high'] }, { modelIds: ['x'] }] },
    ],
    defaultAgentModelId: 'gemini-4-neon-high',
  }
}

const MODELS = [
  { id: 'acme/gpt-6.2-sol', name: 'GPT-6.2 Sol', context: 922000, output: 128000, images: true, efforts: ['low', 'high', 'xhigh'] },
  { id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro', context: 1048576, output: 65536, images: false, efforts: [] },
  { id: 'acme/auto/gemini-tts', name: 'TTS', context: 8192, output: 8192, efforts: [] },
]

test('normalizeModel reads the agent connect shape and /v1/models shape', () => {
  assert.deepEqual(normalizeModel(MODELS[0]), { id: 'acme/gpt-6.2-sol', name: 'GPT-6.2 Sol', context: 922000, output: 128000, images: true, efforts: ['low', 'high', 'xhigh'] })
  assert.deepEqual(normalizeModel({
    id: 'acme/grok-4.7', display_name: 'Grok 4.7', context_window: 500000, max_output_tokens: 500000,
    reasoning_levels: ['low', 'high'], modalities: { input: ['text', 'image'] },
  }), { id: 'acme/grok-4.7', name: 'Grok 4.7', context: 500000, output: 500000, images: true, efforts: ['low', 'high'] })
  assert.equal(normalizeModel({ name: 'no id' }), undefined)
})

test('groupsFor makes one family per model, one variant per level, and skips speech-sized models', () => {
  const [sol, deepseek, ...rest] = groupsFor(MODELS)
  assert.equal(rest.length, 0)
  assert.equal(sol.group, 'extra-acme-gpt-6.2-sol')
  assert.deepEqual(sol.variants.map(v => v.id), ['extra-acme-gpt-6.2-sol-low', 'extra-acme-gpt-6.2-sol-high', 'extra-acme-gpt-6.2-sol-xhigh'])
  assert.equal(sol.variants[2].label, 'GPT-6.2 Sol · acme (Extra High)')
  assert.deepEqual(deepseek.variants, [{ id: 'extra-deepseek-deepseek-v4-pro', effort: '', label: 'DeepSeek V4 Pro · deepseek' }])
})

test("groupsFor keeps magpie's own label when it names the provider", () => {
  const [grok] = groupsFor([{ id: 'acme/grok-4.7', name: "Grok 4.7 · Acme's API", context: 500000, efforts: ['high'] }])
  assert.equal(grok.label, "Grok 4.7 · Acme's API")
  assert.equal(grok.variants[0].label, "Grok 4.7 · Acme's API (High)")
})

test('groupsFor gives colliding models distinct, stable ids', () => {
  const a = groupsFor([{ id: 'a/b-c', name: 'one' }, { id: 'a-b/c', name: 'two' }])
  const b = groupsFor([{ id: 'a-b/c', name: 'two' }, { id: 'a/b-c', name: 'one' }])
  const ids = families => Object.fromEntries(families.map(f => [f.ref, f.group]))
  assert.deepEqual(ids(a), ids(b))
  assert.notEqual(ids(a)['a/b-c'], ids(a)['a-b/c'])
  assert.equal(slugOf('Acme/GPT 6.2_Sol'), 'acme-gpt-6.2-sol')
})

test('resolveVariant maps an entry back to the magpie model and level', () => {
  const families = groupsFor(MODELS)
  const sol = resolveVariant('extra-acme-gpt-6.2-sol-high', families)
  assert.deepEqual({ ref: sol.ref, effort: sol.effort }, { ref: 'acme/gpt-6.2-sol', effort: 'high' })
  assert.equal(resolveVariant('extra-deepseek-deepseek-v4-pro', families).effort, '')
  assert.equal(resolveVariant('gemini-4-neon-high', families), undefined)
  assert.equal(resolveVariant('extra-unknown', families), undefined)
})

test("injectCatalogue adds magpie entries after Google's and leaves Google's as they were", () => {
  const google = googleCatalogue()
  const before = structuredClone(google)
  const { catalogue, added } = injectCatalogue(google, groupsFor(MODELS), pool())
  assert.deepEqual(google, before, 'the catalogue passed in is not changed')
  for (const [id, entry] of Object.entries(before.models)) assert.deepEqual(catalogue.models[id], entry)
  assert.deepEqual(catalogue.groupedModels['gemini-4-neon'], before.groupedModels['gemini-4-neon'])
  assert.equal(catalogue.defaultAgentModelId, 'gemini-4-neon-high')
  assert.equal(added.length, 4)
  const entry = catalogue.models['extra-acme-gpt-6.2-sol-high']
  assert.equal(entry.apiProvider, DEFAULT_API_PROVIDER)
  assert.ok(!CAPPED_API_PROVIDERS.has(entry.apiProvider), 'the default provider is not one the 256K cap applies to')
  assert.equal(entry.maxTokens, 922000)
  assert.equal(entry.maxOutputTokens, 65536, '128K reported, 64K declared: compacted at 922000 - 65536')
  assert.equal(entry.supportsImages, true)
  assert.equal(entry.supportsThinking, true)
  assert.equal(entry.tagTitle, 'extra')
  assert.equal(catalogue.models['extra-deepseek-deepseek-v4-pro'].supportsThinking, false)
  const family = catalogue.groupedModels['extra-acme-gpt-6.2-sol']
  assert.deepEqual(family.supportedThinkingLevels.map(l => l.thinkingSuffix), ['low', 'high', 'xhigh'])
  assert.equal(family.defaultThinkingSuffix, 'high')
  // into the first group of "Recommended" only, after Google's
  assert.deepEqual(catalogue.agentModelSorts[0], before.agentModelSorts[0])
  assert.deepEqual(catalogue.agentModelSorts[1].groups[0].modelIds, ['gemini-4-neon-low', 'gemini-4-neon-high', ...added])
  assert.deepEqual(catalogue.agentModelSorts[1].groups[1], { modelIds: ['x'] })
})

test("magpie's entries take placeholder enums Google doesn't use, one each", () => {
  const { catalogue } = injectCatalogue(googleCatalogue(), groupsFor(MODELS), pool())
  const numbers = Object.values(catalogue.models).filter(e => e.tagTitle === 'extra').map(numberOf)
  assert.ok(numbers.every(n => n >= BAND.from && n <= BAND.to && n !== 1200))
  assert.equal(new Set(numbers).size, numbers.length)
})

test('an entry keeps its placeholder across restarts, and moves only off one Google starts using', () => {
  const file = path.join(tmp(), 'placeholders.json')
  const first = injectCatalogue(googleCatalogue(), groupsFor(MODELS), new PlaceholderPool(file)).catalogue
  const again = injectCatalogue(googleCatalogue(), groupsFor([...MODELS].reverse()), new PlaceholderPool(file)).catalogue
  for (const id of Object.keys(first.models).filter(id => id.startsWith('extra-'))) assert.equal(again.models[id].model, first.models[id].model)
  const taken = first.models['extra-deepseek-deepseek-v4-pro'].model
  const later = googleCatalogue()
  later.models['gemini-new'] = { model: taken }
  const moved = injectCatalogue(later, groupsFor(MODELS), new PlaceholderPool(file)).catalogue
  assert.notEqual(moved.models['extra-deepseek-deepseek-v4-pro'].model, taken)
  assert.equal(moved.models['gemini-new'].model, taken)
  assert.equal(moved.models['extra-acme-gpt-6.2-sol-low'].model, first.models['extra-acme-gpt-6.2-sol-low'].model)
})

test('PlaceholderPool takes over the bindings of the older slots.json', () => {
  const dir = tmp()
  fs.writeFileSync(path.join(dir, 'slots.json'), JSON.stringify({ 'extra-acme-gpt-6.2-sol-xhigh': 1220, 'extra-gone': 1201 }))
  const p = new PlaceholderPool(path.join(dir, 'placeholders.json'), { legacy: path.join(dir, 'slots.json') })
  assert.equal(p.bind(['extra-acme-gpt-6.2-sol-xhigh']).get('extra-acme-gpt-6.2-sol-xhigh'), 1220, 'a saved Orchestrator setting still names the same entry')
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'placeholders.json'), 'utf8'))
  assert.equal(saved.v, 1)
  assert.equal(saved.bindings['extra-gone'].n, 1201, 'an id not shown now keeps its number for when it comes back')
  assert.ok(![1220, 1201].includes(p.bind(['extra-new']).get('extra-new')))
  // once placeholders.json exists, slots.json is not read again
  fs.writeFileSync(path.join(dir, 'slots.json'), JSON.stringify({ 'extra-acme-gpt-6.2-sol-xhigh': 1300 }))
  const reopened = new PlaceholderPool(path.join(dir, 'placeholders.json'), { legacy: path.join(dir, 'slots.json') })
  assert.equal(reopened.bind(['extra-acme-gpt-6.2-sol-xhigh']).get('extra-acme-gpt-6.2-sol-xhigh'), 1220)
})

test('PlaceholderPool starts each new id at a number of its own, and reuses the stalest when full', () => {
  const a = new PlaceholderPool(undefined).bind(['extra-a', 'extra-b', 'extra-c'])
  assert.equal(new Set(a.values()).size, 3)
  assert.equal(new PlaceholderPool(undefined).bind(['extra-b']).get('extra-b'), a.get('extra-b'), 'not the next free one after the others')
  const full = new PlaceholderPool(undefined)
  full.bind(Array.from({ length: BAND.to - BAND.from + 1 }, (_, i) => `extra-${i}`))
  full.bindings['extra-0'].seen = '2000-01-01'
  const reused = full.bind(['extra-extra']).get('extra-extra')
  assert.ok(Number.isInteger(reused))
  assert.equal('extra-0' in full.bindings, false, 'the binding seen longest ago made way')
})

test('injectCatalogue skips what has no placeholder left', () => {
  const models = Array.from({ length: BAND.to - BAND.from + 1 }, (_, i) => ({ id: `p/m${String(i).padStart(3, '0')}`, name: `M${i}`, context: 100000 }))
  const { added, skipped } = injectCatalogue(googleCatalogue(), groupsFor(models), pool(), { maxEntries: 5000 })
  assert.equal(added.length, BAND.to - BAND.from, 'all but the one number Google holds in the band')
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0].why, 'placeholders')
})

test('injectCatalogue stops at maxEntries, whole models at a time', () => {
  const { added, skipped } = injectCatalogue(googleCatalogue(), groupsFor(MODELS), pool(), { maxEntries: 2 })
  assert.deepEqual(added, ['extra-deepseek-deepseek-v4-pro'])
  assert.deepEqual(skipped, [{ ref: 'acme/gpt-6.2-sol', why: 'maxEntries' }])
})

test('injectCatalogue never shadows an id Google uses', () => {
  const google = googleCatalogue()
  google.models['extra-deepseek-deepseek-v4-pro'] = { displayName: 'Google’s own', model: 'MODEL_PLACEHOLDER_M50' }
  const { catalogue, skipped } = injectCatalogue(google, groupsFor(MODELS), pool())
  assert.equal(catalogue.models['extra-deepseek-deepseek-v4-pro'].displayName, 'Google’s own')
  assert.deepEqual(skipped, [{ ref: 'deepseek/deepseek-v4-pro', why: 'clash' }])
})

test('injectCatalogue: no magpie models, or a catalogue without sorts', () => {
  const google = googleCatalogue()
  assert.equal(injectCatalogue(google, [], pool()).catalogue, google)
  const { catalogue, added } = injectCatalogue({ models: {} }, groupsFor(MODELS), pool())
  assert.equal(added.length, 4)
  assert.equal(catalogue.agentModelSorts, undefined, 'no sort is made up: the picker then lists every model')
})

const experiments = () => ({
  experimentIds: [1, 2],
  flags: [
    { name: 'enable-orchestrator-model-selection', boolValue: true },
    { name: 'orchestrator-model-roles', stringValue: JSON.stringify({ orchestrators: ['gemini-4-neon', 'claude-opus-5-5'], executors: ['gemini-4-hydrogen'] }) },
  ],
})

// The Orchestrator filter in Antigravity's UI (renderer main.js, 2.36.0).
const offered = (ids, roles) => ids.filter(id => new Set(roles).has(id.replace(/-(low|medium|high|xhigh|max)$/, '')))

test("injectRoles offers magpie's entries in both Orchestrator roles, after Google's", () => {
  const families = groupsFor([MODELS[0], MODELS[1], { id: 'x/y', name: 'Y', context: 400000, efforts: ['none', 'ultra', 'high'] }])
  const before = experiments()
  const { response, found, added } = injectRoles(before, families)
  assert.equal(found, true)
  assert.equal(added, roleIds(families).length)
  const roles = JSON.parse(response.flags[1].stringValue)
  assert.deepEqual(roles.orchestrators.slice(0, 2), ['gemini-4-neon', 'claude-opus-5-5'], "Google's own stay first")
  assert.equal(roles.executors[0], 'gemini-4-hydrogen')
  const ids = families.flatMap(f => f.variants.map(v => v.id))
  assert.deepEqual(offered(ids, roles.orchestrators), ids, 'every magpie entry passes the UI filter, -ultra and -none too')
  assert.deepEqual(offered(ids, roles.executors), ids)
  assert.deepEqual(response.flags[0], before.flags[0])
  assert.equal(JSON.parse(before.flags[1].stringValue).orchestrators.length, 2, 'the response passed in is not changed')
  assert.deepEqual(JSON.parse(injectRoles(response, families).response.flags[1].stringValue), roles, 'twice: no duplicates')
})

test('injectRoles: executors only, off, and a response without the flag', () => {
  const families = groupsFor(MODELS)
  const executorsOnly = JSON.parse(injectRoles(experiments(), families, 'executors').response.flags[1].stringValue)
  assert.deepEqual(executorsOnly.orchestrators, ['gemini-4-neon', 'claude-opus-5-5'])
  assert.ok(executorsOnly.executors.includes('extra-acme-gpt-6.2-sol'))
  const off = experiments()
  assert.equal(injectRoles(off, families, 'off').response, off)
  const none = { flags: [{ name: 'other', boolValue: true }] }
  assert.deepEqual(injectRoles(none, families), { response: none, found: false, added: 0 })
  const broken = { flags: [{ name: 'orchestrator-model-roles', stringValue: 'not json' }] }
  assert.equal(injectRoles(broken, families).response, broken)
})

test('keepMendelOnCloudCode keeps flag polls on Cloud Code and touches nothing else', () => {
  const response = { flags: [
    { name: 'use-aicode-mendel', boolValue: true },
    { name: 'shadow-call-aicode-mendel', boolValue: true },
    { name: 'orchestrator-model-roles', stringValue: '{}' },
  ] }
  const { response: out, changed } = keepMendelOnCloudCode(response)
  assert.equal(changed, true)
  assert.deepEqual(out.flags[0], { name: 'use-aicode-mendel', boolValue: false })
  assert.deepEqual(out.flags.slice(1), response.flags.slice(1))
  assert.equal(response.flags[0].boolValue, true, 'the response passed in is not changed')
  assert.equal(keepMendelOnCloudCode(out).changed, false)
  assert.equal(keepMendelOnCloudCode({ flags: [] }).changed, false)
  assert.equal(keepMendelOnCloudCode(undefined).changed, false)
})
