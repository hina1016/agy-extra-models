// setup, add and the commands around them, with scripted answers and everything
// outside the process stood in for: the endpoint, models.dev, the checks, the
// keychain, launchd and the local endpoint's health.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { main } from '../src/cli.mjs'
import { placesOf, readConfig, saveConfig } from '../src/config.mjs'
import { jobOf } from '../src/launchd.mjs'
import { slimModelsDev } from '../src/metadata.mjs'
import { scriptedPrompter, terminalPrompter } from '../src/prompt.mjs'
import { parsePick, parseTokens } from '../src/wizard.mjs'
import { NAME, MAGPIE_NAME, VERSION } from '../core/lib/paths.mjs'
import { BEGIN, blockFor, withBlock } from '../core/lib/shell.mjs'

const KEY = 'sk-wizard-0123456789'
const DEV = slimModelsDev({
  deepseek: { id: 'deepseek', models: { 'deepseek-v4-flash': { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', canonical_model_id: 'deepseek/deepseek-v4-flash', reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max'] }], modalities: { input: ['text'] }, limit: { context: 1000000, output: 384000 } } } },
  openai: { id: 'openai', models: { 'gpt-6.1-sol': { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', canonical_model_id: 'openai/gpt-6.1-sol', reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }], modalities: { input: ['text', 'image'] }, limit: { context: 1050000, output: 128000 } } } },
})

const pass = { status: 'pass' }
function report(model, { levels, hardFail } = {}) {
  const results = { format: pass, usage: { status: 'pass', usage: {} }, tools: { status: 'pass', calls: ['read_file'] }, ids: pass, history: pass, levels: levels || { status: 'skip' }, thoughts: { status: 'skip' } }
  if (hardFail) results[hardFail] = { status: 'fail', http: 400, error: 'nope' }
  const failed = hardFail ? [hardFail] : []
  return { model, results, failed, usable: !failed.length }
}

function harness({ answers, listed, checks = {}, health, refusedKeys = [] } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-extra-wizard-'))
  const env = { HOME: home, AGY_NATIVE_DATA: path.join(home, 'data'), LANG: 'en_US.UTF-8' }
  const places = placesOf(env, home)
  const out = []
  const keychain = new Map()
  const calls = []
  let installed = false
  const prompter = scriptedPrompter(answers || [])
  const io = { env, out: line => out.push(line), err: line => out.push(`ERR ${line}`), ask: (q, o) => prompter.ask(q, o) }
  const overrides = {
    places,
    job: jobOf(places, { env, uid: 501 }),
    platform: 'darwin',
    keychain: {
      read: service => (keychain.has(service) ? { key: keychain.get(service) } : { missing: true }),
      store: (service, key) => (calls.push(['store', service]), keychain.set(service, key)),
      delete: service => (calls.push(['delete', service]), keychain.delete(service)),
    },
    launchd: {
      install: () => (calls.push(['install']), (installed = true)),
      remove: () => (calls.push(['remove']), (installed = false)),
      state: () => ({ loaded: installed, pid: installed ? 4242 : undefined }),
    },
    health: async port => {
      if (health) return health(port, installed)
      const config = readConfig(places).config
      return installed ? { name: NAME, version: VERSION, port, pid: 99, connected: true, models: config?.models.length ?? 0, optionsKey: JSON.stringify({ port, keyStamp: config?.keyStamp }) } : undefined
    },
    listModels: async ({ key }) => (calls.push(['list', key === KEY ? 'KEY' : key]), refusedKeys.includes(key) ? { models: [], refused: true, gemini: { status: 401 }, openai: { status: 401 } } : listed || { models: [], refused: false, gemini: { status: 404, error: 'not found' }, openai: { status: 404, error: 'not found' } }),
    loadModelsDev: async () => ({ models: DEV }),
    checkModel: async ({ model, levels, key }) => (calls.push(['check', model, levels.join(','), key === KEY ? 'KEY' : key]), checks[model] ? checks[model]({ model, levels }) : report(model)),
    now: () => new Date('2026-11-29T12:00:00.000Z'),
    async waitFor(probe) {
      for (let i = 0; i < 3; i++) {
        const value = await probe()
        if (value) return value
      }
      return undefined
    },
  }
  return { home, env, places, out, keychain, calls, prompter, io, overrides, run: argv => main(argv, io, overrides) }
}

test('setup: the endpoint, the key, the models; figures from the endpoint, models.dev and the user; checks decide', async () => {
  const h = harness({
    answers: [
      'https://gw.example.com/v1beta/', // pasted with /v1beta
      KEY,
      '1 2',
      '', // deepseek: levels from models.dev
      '922K', // gpt: window typed in
      '', // gpt: output from models.dev
      'low, high', // gpt: levels typed in
      'n', // the levels made no difference: one entry
    ],
    listed: { models: [{ id: 'deepseek-v4-flash', context: 1000000, output: 384000 }, { id: 'gpt-6.1-sol' }], refused: false, gemini: { status: 200 }, openai: { status: 200 } },
    checks: {
      'deepseek-v4-flash': ({ model }) => report(model, { levels: { status: 'warn', refused: [{ level: 'max', http: 400, error: 'unknown level' }], answered: ['low', 'high'], low: { level: 'low', thoughts: 90 }, high: { level: 'high', thoughts: 140 }, same: false } }),
      'gpt-6.1-sol': ({ model }) => report(model, { levels: { status: 'warn', refused: [], answered: ['low', 'high'], low: { level: 'low', thoughts: 30 }, high: { level: 'high', thoughts: 30 }, same: true } }),
    },
  })
  assert.equal(await h.run(['setup']), 0, h.out.join('\n'))
  assert.equal(h.prompter.asked[1].hidden, true, 'the key is asked for without echo')
  assert.equal(h.keychain.get(h.places.service), KEY)
  const config = JSON.parse(fs.readFileSync(h.places.config, 'utf8'))
  assert.deepEqual(config, {
    endpoint: 'https://gw.example.com', on: true, port: 47390, shell: 'all', orchestrator: 'both', keyStamp: '2026-11-29T12:00:00.000Z',
    models: [
      { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', context: 1000000, output: 384000, levels: ['low', 'high'], from: { context: 'endpoint', output: 'endpoint', levels: 'models.dev', images: 'models.dev' }, checked: '2026-11-29T12:00:00.000Z' },
      { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', context: 922000, output: 128000, images: true, from: { context: 'you', output: 'models.dev', levels: 'you', images: 'models.dev' }, checked: '2026-11-29T12:00:00.000Z' },
    ],
  })
  assert.equal(JSON.stringify(config).includes(KEY), false)
  assert.deepEqual(h.calls.filter(c => c[0] === 'check').map(c => c.slice(1)), [['deepseek-v4-flash', 'low,high,max', 'KEY'], ['gpt-6.1-sol', 'low,high', 'KEY']])
  assert.deepEqual(h.calls.map(c => c[0]), ['list', 'check', 'check', 'store', 'install'])
  const text = h.out.join('\n')
  assert.match(text, /models\.dev's public figures can be used/)
  assert.match(text, /Refused levels stay out of the picker: max/)
  assert.match(text, /The local endpoint .* runs on 127\.0\.0\.1:47390, with 2 models/)
  assert.match(text, /Restart Antigravity/)
})

test('setup stops before anything when magpie-agy-native holds the port', async () => {
  const h = harness({ health: port => ({ name: MAGPIE_NAME, port }) })
  assert.equal(await h.run(['setup']), 1)
  assert.match(h.out.join('\n'), /held by magpie-agy-native's endpoint/)
  assert.equal(fs.existsSync(h.places.config), false)
  assert.deepEqual(h.calls, [])
})

test('a key the endpoint refuses is asked for again, and only the one that works is stored', async () => {
  const h = harness({ answers: ['https://gw.example.com', 'sk-wrong-0123456789', KEY, 'acme/chat-1', '200K', '-', ''], refusedKeys: ['sk-wrong-0123456789'] })
  assert.equal(await h.run(['setup']), 0, h.out.join('\n'))
  assert.match(h.out.join('\n'), /refused the key/)
  assert.equal(h.keychain.get(h.places.service), KEY)
  // no list: the id was typed in; no public figures for it, so the window had to be typed
  const [model] = readConfig(h.places).config.models
  assert.deepEqual([model.id, model.context, model.output, model.levels], ['acme/chat-1', 200000, undefined, []])
})

test('a model failing a hard check is not added; with none left, nothing is written', async () => {
  const h = harness({
    answers: ['https://gw.example.com', KEY, '1', '', '', ''],
    listed: { models: [{ id: 'gpt-6.1-sol' }], refused: false, gemini: { status: 200 }, openai: { status: 200 } },
    checks: { 'gpt-6.1-sol': ({ model }) => report(model, { hardFail: 'history' }) },
  })
  assert.equal(await h.run(['setup']), 1)
  assert.match(h.out.join('\n'), /gpt-6\.1-sol is not added: Tool results sent back failed/)
  assert.equal(fs.existsSync(h.places.config), false)
  assert.equal(h.keychain.size, 0)
})

test('add puts models beside the ones there, with the key from the keychain', async () => {
  const h = harness({
    answers: ['2'],
    listed: { models: [{ id: 'a', context: 128000 }, { id: 'b', context: 256000, output: 32000, levels: [] }], refused: false, gemini: { status: 200 }, openai: { status: 200 } },
  })
  h.keychain.set(h.places.service, KEY)
  saveConfig(h.places, { endpoint: 'https://gw.example.com', keyStamp: 'one', models: [{ id: 'a', context: 128000 }] })
  assert.equal(await h.run(['add']), 0, h.out.join('\n'))
  assert.deepEqual(readConfig(h.places).config.models.map(m => m.id), ['a', 'b'])
  assert.equal(readConfig(h.places).config.keyStamp, 'one')
  assert.deepEqual(h.calls.map(c => c[0]), ['list', 'check'], 'no new key, no reload')
  assert.match(h.out.join('\n'), / {3}1 {2}a {2}128K \(added\)/)
})

test('off switches off and takes the block out; on loads it again; remove drops a model', async () => {
  const h = harness()
  h.keychain.set(h.places.service, KEY)
  saveConfig(h.places, { endpoint: 'https://gw.example.com', models: [{ id: 'a', context: 128000 }, { id: 'b', context: 128000 }] })
  const zshrc = path.join(h.home, '.zshrc')
  fs.writeFileSync(zshrc, withBlock('# mine\n', blockFor('sh', 47390)))
  assert.equal(await h.run(['off']), 0)
  assert.equal(fs.readFileSync(zshrc, 'utf8'), '# mine\n')
  assert.equal(readConfig(h.places).config.on, false)
  assert.equal(JSON.parse(fs.readFileSync(h.places.state, 'utf8')).enabled, false)
  assert.deepEqual(h.calls.map(c => c[0]), ['remove'])
  assert.equal(await h.run(['on']), 0, h.out.join('\n'))
  assert.equal(readConfig(h.places).config.on, true)
  assert.equal(await h.run(['remove', 'a', 'zzz']), 1)
  assert.deepEqual(readConfig(h.places).config.models.map(m => m.id), ['b'])
  assert.match(h.out.join('\n'), /Not in the configuration: zzz/)
  assert.equal(await h.run(['status']), 0)
  const text = h.out.join('\n')
  assert.match(text, /Key: in the keychain/)
  assert.match(text, /Supervisor: running \(pid 4242\)/)
  assert.match(text, /connected, 1 models/)
})

// The block magpie-agy-native 0.1.11 writes, byte for byte (its blockFor('sh', 47390)).
const MAGPIE_BLOCK = `# >>> magpie agy-native >>>
# Added by the magpie plugin magpie-agy-native, and taken out when its row is switched off:
# Antigravity and agy reach Google through its local endpoint, which adds magpie's models to their list.
if command -v curl >/dev/null 2>&1; then
  case "$(curl -fsS -m 1 http://127.0.0.1:47390/__agy-native/health 2>/dev/null)" in
    *'"name":"magpie-agy-native"'*) export CLOUD_CODE_URL=http://127.0.0.1:47390 ;;
  esac
fi
# <<< magpie agy-native <<<
`

test("on and status point out magpie-agy-native's block in a profile", async () => {
  const h = harness()
  h.keychain.set(h.places.service, KEY)
  saveConfig(h.places, { endpoint: 'https://gw.example.com', models: [{ id: 'a', context: 128000 }] })
  const zshrc = path.join(h.home, '.zshrc')
  fs.writeFileSync(zshrc, withBlock('# mine\n', MAGPIE_BLOCK))
  assert.equal(await h.run(['on']), 0, h.out.join('\n'))
  assert.equal(await h.run(['status']), 0)
  const notes = h.out.filter(line => line.includes("still has magpie-agy-native's block"))
  assert.deepEqual(notes, Array(2).fill(`Note: ${zshrc} still has magpie-agy-native's block; switch its row off in magpie.`), h.out.join('\n'))
  assert.equal(fs.readFileSync(zshrc, 'utf8'), withBlock('# mine\n', MAGPIE_BLOCK), 'its block is left alone')
})

test('uninstall deletes the key and, when asked, only our files in the data folder', async () => {
  const h = harness({ answers: ['y', 'y'] })
  h.keychain.set(h.places.service, KEY)
  saveConfig(h.places, { endpoint: 'https://gw.example.com', models: [] })
  fs.writeFileSync(path.join(h.places.dir, 'notes-of-mine.txt'), 'keep me')
  fs.mkdirSync(path.join(h.places.dir, 'backups'))
  fs.writeFileSync(path.join(h.places.dir, 'backups', 'zshrc.before'), 'x')
  assert.equal(await h.run(['uninstall']), 0, h.out.join('\n'))
  assert.equal(h.keychain.size, 0)
  assert.deepEqual(fs.readdirSync(h.places.dir), ['notes-of-mine.txt'])
  const kept = harness({ answers: ['y', 'n'] })
  saveConfig(kept.places, { endpoint: 'https://gw.example.com', models: [] })
  assert.equal(await kept.run(['uninstall']), 0)
  assert.equal(readConfig(kept.places).config.on, false)
})

test('picks and token counts as typed', () => {
  const listed = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd-1' }]
  assert.deepEqual(parsePick('1, 3-4 b', listed), ['a', 'c', 'd-1', 'b'])
  assert.deepEqual(parsePick('acme/x 2', listed), ['acme/x', 'b'])
  assert.equal(parsePick('9', listed), undefined)
  assert.equal(parsePick('3-1', listed), undefined)
  assert.deepEqual(['1048576', '1,048,576', '1M', '1.5m', '200K', '0', 'lots'].map(parseTokens), [1048576, 1048576, 1000000, 1500000, 200000, undefined, undefined])
})

test('answers piped in are read a line at a time, the key too', async () => {
  const input = new PassThrough()
  const output = new PassThrough()
  const prompter = terminalPrompter({ input, output })
  input.write(`https://gw.example.com\n${KEY}\n`)
  assert.equal(await prompter.ask('Endpoint: '), 'https://gw.example.com')
  assert.equal(await prompter.ask('Key: ', { hidden: true }), KEY)
  const later = prompter.ask('More: ')
  input.end('1 2\n')
  assert.equal(await later, '1 2')
  await assert.rejects(prompter.ask('Again: '), /input ended/)
})
