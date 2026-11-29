// `agy-extra-models run`, what the LaunchAgent starts at login: the core's supervisor
// (core/lib/supervisor.mjs) with this project's configuration, the way magpie's
// plugin host runs it for magpie-agy-native. Besides, it
// - keeps state.json in step with config.json, which may be edited by hand: a
//   configuration that can't be read leaves the last good state in place, and none
//   at all switches the endpoint off;
// - reads the key from the keychain and hands it to the endpoint in its environment,
//   trying again while the keychain is locked or the item is missing;
// - starts the supervisor again when the options or the key change, which has the
//   endpoint hand over to a new one;
// - exits once the package on disk has been updated, for launchd to start the new
//   version, whose endpoint then takes over without cutting a request.
import fs from 'node:fs'
import path from 'node:path'
import { startSupervisor } from '../core/lib/supervisor.mjs'
import { KEY_ENV, VERSION, readJSON, writeJSON, makeLogger } from '../core/lib/paths.mjs'
import { placesOf, readConfig, writeState, optionsOf } from './config.mjs'
import { readKey as keychainRead } from './keychain.mjs'

const CHECK_EVERY = 30 * 1000
const PACKAGE = new URL('../package.json', import.meta.url)

function installedVersion() {
  try {
    return JSON.parse(fs.readFileSync(PACKAGE, 'utf8')).version
  } catch {
    return undefined // halfway through an update: try again on the next check
  }
}

export function runSupervisor({
  env = process.env,
  home,
  log,
  readKey = keychainRead,
  start = startSupervisor,
  checkEvery = CHECK_EVERY,
  versionOnDisk = installedVersion,
  onUpdated = () => process.exit(0),
} = {}) {
  const places = placesOf(env, home)
  fs.mkdirSync(places.dir, { recursive: true, mode: 0o700 })
  const write = log || makeLogger(places.dir)
  const said = new Map()
  const say = (topic, level, message) => {
    if (said.get(topic) === message) return
    said.set(topic, message)
    if (message) write(level, `supervisor: ${message}`)
  }
  let supervisor
  let running = '' // the options the supervisor was started with
  let keyFor = '' // the key stamp the key in env was read for
  let stopped = false

  function stopSupervisor() {
    supervisor?.stop()
    supervisor = undefined
    running = ''
  }

  function loadKey(config) {
    const stamp = config.keyStamp || ''
    if (env[KEY_ENV] && keyFor === stamp) return
    const result = readKey(places.service)
    if (result.key) {
      env[KEY_ENV] = result.key
      keyFor = stamp
      say('key', 'info', '')
      if (said.get('key-read') !== stamp) {
        said.set('key-read', stamp)
        write('info', 'supervisor: key read from the keychain')
      }
      return
    }
    delete env[KEY_ENV]
    keyFor = ''
    say('key', result.missing ? 'error' : 'warn', result.missing
      ? `no key in the keychain (item ${places.service}): run agy-extra-models setup`
      : `could not read the key from the keychain, trying again: ${result.error}`)
  }

  function check() {
    if (stopped) return
    const version = versionOnDisk()
    if (version && version !== VERSION) {
      write('info', `supervisor: ${VERSION} updated to ${version} on disk, starting again`)
      stop()
      onUpdated()
      return
    }
    const result = readConfig(places)
    if (result.missing) {
      say('config', 'error', `no configuration at ${places.config}: the endpoint is switched off until agy-extra-models setup is run`)
      const state = readJSON(places.state, null)
      if (state && state.enabled !== false) writeJSON(places.state, { ...state, enabled: false })
      // still supervised, so the shell block comes out
      if (supervisor) supervisor.ensure()
      else startWith({})
      return
    }
    if (result.error) {
      say('config', 'error', `${result.error}; the last configuration that could be read stays in use`)
      return
    }
    say('config', 'info', '')
    const { config } = result
    const hadKey = Boolean(env[KEY_ENV])
    if (config.on) loadKey(config)
    writeState(places, config)
    const options = optionsOf(config)
    if (JSON.stringify(options) !== running) startWith(options)
    // the keychain was locked or the item missing until now: no need to wait for the next check
    else if (!hadKey && env[KEY_ENV]) supervisor?.ensure()
  }

  function startWith(options) {
    stopSupervisor()
    supervisor = start({ options, log: (level, message) => write(level, `supervisor: ${message}`), env, home })
    running = JSON.stringify(options)
  }

  let debounce
  let watcher
  try {
    watcher = fs.watch(places.dir, (event, name) => {
      if (name && String(name) !== path.basename(places.config)) return
      clearTimeout(debounce)
      debounce = setTimeout(check, 300)
    })
  } catch {}
  const timer = setInterval(check, checkEvery)

  function stop() {
    stopped = true
    clearInterval(timer)
    clearTimeout(debounce)
    watcher?.close()
    stopSupervisor()
  }

  write('info', `supervisor: ${VERSION} (pid ${process.pid}) started, data in ${places.dir}`)
  check()
  return { check, stop }
}
