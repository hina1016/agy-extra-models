// The configuration: config.json in the data folder, the one file of ours a user
// edits. The endpoint reads state.json, made from it here (stateOf); the key is in
// the keychain only (keychain.mjs).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { NAME, DEFAULT_PORT, dataDir, stateFile, readJSON, writeJSON } from '../core/lib/paths.mjs'

export const LEVEL = /^[a-z0-9_-]{1,20}$/
export const SHELLS = ['all', 'app', 'off']
export const ROLES = ['both', 'executors', 'off']
const SOURCES = ['endpoint', 'you', 'models.dev']
// The options passed on to the core as they are, for anyone who needs them.
const ADVANCED = ['upstream', 'proxy', 'maxEntries', 'apiProvider', 'sessionHeader']

// Where everything of one installation lives. A data folder other than the default
// (tests, trials) gets a job and a keychain item of its own, and its job is not
// started at login.
export function placesOf(env = process.env, home = os.homedir()) {
  const dir = dataDir(env, home)
  const standard = path.resolve(dir) === path.join(home, '.config', NAME)
  const suffix = standard ? '' : `.${createHash('sha256').update(path.resolve(dir)).digest('hex').slice(0, 8)}`
  return {
    home,
    dir,
    standard,
    config: path.join(dir, 'config.json'),
    state: stateFile(env, home),
    log: path.join(dir, 'daemon.log'),
    label: NAME + suffix,
    service: NAME + suffix,
    plist: standard ? path.join(home, 'Library', 'LaunchAgents', `${NAME}.plist`) : path.join(dir, `${NAME}${suffix}.plist`),
  }
}

// The address in front of /v1beta, as a user may paste it: with a trailing slash, or
// with /v1beta (and more) still on.
export function normalizeEndpoint(raw) {
  const text = String(raw ?? '').trim().replace(/\/+$/, '').replace(/\/v1beta(\/.*)?$/i, '').replace(/\/+$/, '')
  let url
  try {
    url = new URL(text)
  } catch {
    return undefined
  }
  if (!/^https?:$/.test(url.protocol) || url.search || url.hash || url.username || url.password) return undefined
  return text
}

const positive = value => (Number.isInteger(value) && value > 0 ? value : undefined)

export function normalizeConfigModel(m) {
  if (!m || typeof m.id !== 'string' || !m.id.trim()) return undefined
  const from = {}
  for (const field of ['context', 'output', 'levels', 'images']) {
    if (SOURCES.includes(m.from?.[field])) from[field] = m.from[field]
  }
  return {
    id: m.id.trim(),
    name: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : m.id.trim(),
    context: positive(m.context),
    output: positive(m.output),
    levels: Array.isArray(m.levels) ? [...new Set(m.levels.filter(l => typeof l === 'string' && LEVEL.test(l)))] : [],
    images: m.images === true,
    from,
    checked: typeof m.checked === 'string' ? m.checked : undefined,
  }
}

// The configuration with every field checked, or the reason it can't be used.
export function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'not a JSON object' }
  const endpoint = normalizeEndpoint(raw.endpoint)
  if (!endpoint) return { error: 'endpoint is missing or not an http(s) address' }
  const port = raw.port === undefined ? DEFAULT_PORT : raw.port
  if (!Number.isInteger(port) || port <= 1024 || port >= 65536) return { error: 'port must be a whole number between 1025 and 65535' }
  if (raw.shell !== undefined && !SHELLS.includes(raw.shell)) return { error: `shell must be one of ${SHELLS.join(', ')}` }
  if (raw.orchestrator !== undefined && !ROLES.includes(raw.orchestrator)) return { error: `orchestrator must be one of ${ROLES.join(', ')}` }
  if (raw.models !== undefined && !Array.isArray(raw.models)) return { error: 'models must be a list' }
  const models = []
  const seen = new Set()
  for (const entry of raw.models || []) {
    const m = normalizeConfigModel(entry)
    if (!m) return { error: 'every model needs an id' }
    if (seen.has(m.id)) continue
    seen.add(m.id)
    models.push(m)
  }
  const config = {
    endpoint,
    on: raw.on !== false,
    port,
    shell: raw.shell ?? 'all',
    orchestrator: raw.orchestrator ?? 'both',
    models,
    keyStamp: typeof raw.keyStamp === 'string' ? raw.keyStamp : undefined,
  }
  for (const key of ADVANCED) if (raw[key] !== undefined) config[key] = raw[key]
  return { config }
}

export function readConfig(places) {
  let text
  try {
    text = fs.readFileSync(places.config, 'utf8')
  } catch (error) {
    return error.code === 'ENOENT' ? { missing: true } : { error: error.message }
  }
  let raw
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return { error: `${places.config} is not valid JSON (${error.message})` }
  }
  const result = normalizeConfig(raw)
  return result.error ? { error: `${places.config}: ${result.error}` } : result
}

// The state file has the shape magpie's agent row writes in magpie-agy-native
// (its agent.js connect): the endpoint, the models, and whether it is on.
export function stateOf(config) {
  const state = {
    enabled: config.on !== false,
    gatewayUrl: config.endpoint,
    models: config.models.map(m => ({
      id: m.id, name: m.name, context: m.context, output: m.output, images: m.images, efforts: m.levels,
    })),
  }
  if (typeof config.sessionHeader === 'string' && config.sessionHeader) state.sessionHeader = config.sessionHeader
  return state
}

// The options the supervisor and the endpoint take (core/lib/paths.mjs optionsOf).
export function optionsOf(config) {
  const options = { port: config.port, shell: config.shell, orchestrator: config.orchestrator, keyStamp: config.keyStamp }
  for (const key of ['upstream', 'proxy', 'maxEntries', 'apiProvider']) if (config[key] !== undefined) options[key] = config[key]
  return options
}

// What is written: the normalized configuration without its empty fields.
function stored(config) {
  const models = config.models.map(m => ({
    ...m, levels: m.levels.length ? m.levels : undefined, images: m.images || undefined, from: Object.keys(m.from).length ? m.from : undefined,
  }))
  return JSON.parse(JSON.stringify({ ...config, models }))
}

export function saveConfig(places, config) {
  const result = normalizeConfig(config)
  if (result.error) throw new Error(result.error)
  writeJSON(places.config, stored(result.config))
  writeState(places, result.config)
  return result.config
}

// Written only when it changes, so the endpoint isn't sent to read it again for nothing.
export function writeState(places, config) {
  const state = stateOf(config)
  if (JSON.stringify(readJSON(places.state, null)) !== JSON.stringify(state)) writeJSON(places.state, state)
  return state
}
