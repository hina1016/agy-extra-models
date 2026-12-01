import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { placesOf, normalizeEndpoint, normalizeConfig, readConfig, saveConfig, stateOf, optionsOf } from '../src/config.mjs'
import { keyOf, connected, optionsOf as coreOptionsOf, stateFile, KEY_ENV } from '../core/lib/paths.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-extra-config-'))

test('the default data folder gets the plain job and keychain names; another folder gets its own', () => {
  const home = '/Users/someone'
  const standard = placesOf({}, home)
  assert.equal(standard.dir, '/Users/someone/.config/agy-extra-models')
  assert.equal(standard.state, '/Users/someone/.config/agy-extra-models/state.json')
  assert.equal(standard.label, 'agy-extra-models')
  assert.equal(standard.service, 'agy-extra-models')
  assert.equal(standard.plist, '/Users/someone/Library/LaunchAgents/agy-extra-models.plist')
  const trial = placesOf({ AGY_NATIVE_DATA: '/tmp/trial' }, home)
  assert.match(trial.label, /^agy-extra-models\.[0-9a-f]{8}$/)
  assert.equal(trial.service, trial.label)
  assert.equal(trial.state, '/tmp/trial/state.json')
  assert.equal(trial.plist, `/tmp/trial/${trial.label}.plist`, 'not in LaunchAgents, so not started at login')
  assert.notEqual(placesOf({ AGY_NATIVE_DATA: '/tmp/other' }, home).label, trial.label)
})

test('an endpoint pasted with /v1beta or a trailing slash is the address in front of it', () => {
  assert.equal(normalizeEndpoint(' https://gw.example.com/ '), 'https://gw.example.com')
  assert.equal(normalizeEndpoint('https://gw.example.com/gemini/v1beta'), 'https://gw.example.com/gemini')
  assert.equal(normalizeEndpoint('https://gw.example.com/v1beta/models/x:streamGenerateContent'), 'https://gw.example.com')
  assert.equal(normalizeEndpoint('http://127.0.0.1:8080'), 'http://127.0.0.1:8080')
  for (const bad of ['', 'gw.example.com', 'ftp://gw.example.com', 'https://gw.example.com/?k=1', 'https://user:pw@gw.example.com']) {
    assert.equal(normalizeEndpoint(bad), undefined, bad)
  }
})

test('the configuration is checked field by field', () => {
  assert.match(normalizeConfig({}).error, /endpoint/)
  assert.match(normalizeConfig({ endpoint: 'https://x.dev', port: 80 }).error, /port/)
  assert.match(normalizeConfig({ endpoint: 'https://x.dev', shell: 'some' }).error, /shell/)
  assert.match(normalizeConfig({ endpoint: 'https://x.dev', models: [{ name: 'no id' }] }).error, /id/)
  const { config } = normalizeConfig({
    endpoint: 'https://x.dev/', proxy: 'http://127.0.0.1:7890', // dropped: there is no proxy setting
    models: [{ id: 'a', context: 1000, output: -5, levels: ['low', 'High', 'low'], from: { context: 'endpoint', output: 'guess' } }, { id: 'a' }],
  })
  assert.deepEqual(config, {
    endpoint: 'https://x.dev', on: true, port: 47390, shell: 'all', orchestrator: 'both', keyStamp: undefined,
    models: [{ id: 'a', name: 'a', context: 1000, output: undefined, levels: ['low'], images: false, from: { context: 'endpoint' }, checked: undefined }],
  })
})

test('saving writes the configuration and the state the endpoint reads; the key is in neither', () => {
  const dir = tmp()
  const places = placesOf({ AGY_NATIVE_DATA: dir }, dir)
  const config = saveConfig(places, {
    endpoint: 'https://x.dev', sessionHeader: 'x-session', maxEntries: 5, apiProvider: 'API_PROVIDER_GOOGLE_GEMINI', // dropped: not settings
    keyStamp: '2026-11-29T00:00:00.000Z',
    models: [{ id: 'kimi/k3.1-pro', name: 'Kimi K3.1 Pro', context: 1048576, output: 1048576, levels: ['low', 'high'], images: true, from: { context: 'models.dev' } }],
  })
  const state = JSON.parse(fs.readFileSync(places.state, 'utf8'))
  assert.deepEqual(state, {
    enabled: true, gatewayUrl: 'https://x.dev',
    models: [{ id: 'kimi/k3.1-pro', name: 'Kimi K3.1 Pro', context: 1048576, output: 1048576, images: true, efforts: ['low', 'high'] }],
  })
  assert.deepEqual(stateOf(config), state)
  assert.equal(fs.statSync(places.config).mode & 0o777, 0o600)
  assert.deepEqual(readConfig(places).config, config)
  assert.deepEqual(optionsOf(config), { port: 47390, shell: 'all', orchestrator: 'both', keyStamp: '2026-11-29T00:00:00.000Z' })
  // unchanged state is not written again, so the endpoint isn't sent to read it for nothing
  const earlier = new Date(Date.now() - 60000)
  fs.utimesSync(places.state, earlier, earlier)
  const before = fs.statSync(places.state).mtimeMs
  saveConfig(places, { ...config, orchestrator: 'both' })
  assert.equal(fs.statSync(places.state).mtimeMs, before)
  saveConfig(places, { ...config, on: false })
  assert.equal(JSON.parse(fs.readFileSync(places.state, 'utf8')).enabled, false)
})

test('a configuration that is not JSON says so, and a missing one is missing', () => {
  const dir = tmp()
  const places = placesOf({ AGY_NATIVE_DATA: dir }, dir)
  assert.deepEqual(readConfig(places), { missing: true })
  fs.writeFileSync(places.config, '{ "endpoint": ')
  assert.match(readConfig(places).error, /not valid JSON/)
})

test('the core takes the key from the state file, else from its environment', () => {
  const state = { enabled: true, gatewayUrl: 'https://x.dev' }
  assert.equal(keyOf(state, {}), '')
  assert.equal(connected(state, {}), false)
  assert.equal(keyOf(state, { [KEY_ENV]: ' sk-env \n' }), 'sk-env')
  assert.equal(connected(state, { [KEY_ENV]: 'sk-env' }), true)
  assert.equal(keyOf({ ...state, gatewayKey: 'sk-state' }, { [KEY_ENV]: 'sk-env' }), 'sk-state')
  assert.equal(connected({ ...state, enabled: false }, { [KEY_ENV]: 'sk-env' }), false)
  assert.equal(coreOptionsOf({ keyStamp: 'abc' }).keyStamp, 'abc')
  assert.equal(JSON.stringify(coreOptionsOf({})).includes('keyStamp'), false, 'no stamp, no change to the options key')
  assert.equal(stateFile({ AGY_NATIVE_DATA: '/tmp/d' }, '/Users/x'), '/tmp/d/state.json')
})
