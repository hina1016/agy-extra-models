// Runs in magpie's plugin host: keeps the endpoint daemon running and the shell
// profile block written while the agent row is switched on, and takes the block out
// when it is switched off. The daemon is a process of its own, so a plugin host that
// restarts (a plugin installed, updated or switched) never takes it down; it winds
// itself down once the row is off, or its supervisor has gone, and nothing has used it
// for a while. A daemon of another version, or with other options, hands over to a
// new one without cutting a request (handover.mjs).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { NAME, MAGPIE_NAME, VERSION, HEALTH_PATH, EXIT_PATH, HANDOVER_PATH, SUPERVISOR_HEADER, stateFile, dataDir, readJSON, writeJSON, optionsOf, connected } from './paths.mjs'
import { waitingSuccessor } from './handover.mjs'
import { blockFor, profilesFor, allProfiles, applyBlock, loginShellOf } from './shell.mjs'
import { askLocal } from './local.mjs'

const CHECK_EVERY = 30 * 1000
const SPAWN_GAP = 10 * 1000

async function health(port) {
  const reply = await askLocal(port, HEALTH_PATH, { headers: { [SUPERVISOR_HEADER]: '1' } })
  if (!reply) return undefined
  if (reply.status < 200 || reply.status > 299) return { other: true }
  return reply.json?.name === NAME ? reply.json : { other: true, name: reply.json?.name }
}

// -1, 0 or 1 as version a is older than, the same as or newer than b.
export function compareVersions(a, b) {
  const parts = v => String(v).split(/[.-]/).map(n => (Number.isFinite(Number(n)) ? Number(n) : 0))
  const x = parts(a)
  const y = parts(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1
  }
  return 0
}

function gatewayModeFiles(home) {
  return [path.join(home, '.gemini', 'config', 'config.json'), path.join(home, '.antigravity', 'settings.json')]
}

export function startSupervisor({
  options: rawOptions = {},
  log = () => {},
  env = process.env,
  home = os.homedir(),
  execPath = process.execPath,
  daemonPath = fileURLToPath(new URL('../daemon.mjs', import.meta.url)),
  platform = process.platform,
  loginShell = loginShellOf(env, { platform }),
  checkEvery = CHECK_EVERY,
} = {}) {
  if (globalThis.__agyNativeSupervisor) return globalThis.__agyNativeSupervisor
  const options = optionsOf(rawOptions)
  const file = stateFile(env, home)
  const dir = dataDir(env, home)
  const optionsFile = path.join(dir, 'options.json')
  let lastSpawn = 0
  let running = false
  let again = false
  let warned = ''
  let stopped = false
  let handingOver = ''

  function writeOptions() {
    if (JSON.stringify(readJSON(optionsFile, null)) !== JSON.stringify(options)) writeJSON(optionsFile, options)
  }

  // execPath is the node this process runs on with links resolved, so an upgrade that
  // removes that version leaves nothing there to start. The child's 'error' is left
  // unhandled on purpose: it takes the supervisor down, and launchd starts it again with
  // the node the LaunchAgent names (src/launchd.mjs nodeFor), a link the upgrade keeps
  // pointing at a node that is there.
  function startDaemon(what = `the ${NAME} endpoint`) {
    if (Date.now() - lastSpawn < SPAWN_GAP) return
    lastSpawn = Date.now()
    const child = spawn(execPath, [daemonPath], {
      detached: true,
      stdio: 'ignore',
      env: { ...env, AGY_NATIVE_STATE: file, AGY_NATIVE_DATA: dir },
    })
    child.unref()
    log('info', `started ${what} (pid ${child.pid}) on 127.0.0.1:${options.port}`)
  }

  function control(route) {
    let token = ''
    try {
      token = fs.readFileSync(path.join(dir, 'control.token'), 'utf8').trim()
    } catch {}
    return askLocal(options.port, route, { method: 'POST', headers: { 'x-agy-native-token': token, 'content-length': '0' } })
  }

  async function ensureDaemon() {
    const now = await health(options.port)
    if (now?.other) {
      log('error', now.name === MAGPIE_NAME
        ? `port ${options.port} is held by ${MAGPIE_NAME}'s endpoint: switch its row off in magpie first, the two can't run at once`
        : `port ${options.port} is used by another program; set another port in ${NAME}'s config`)
      return
    }
    if (now && now.version === VERSION && now.optionsKey === JSON.stringify(options)) return
    // A newer endpoint is left alone: an older plugin host, still running until magpie
    // starts it again, must not take it back down.
    if (now && compareVersions(now.version, VERSION) > 0) return
    if (now?.handover) {
      // An older version, or options changed: it goes once the new endpoint waits for
      // the port and no request is in flight, so nothing it is serving is cut.
      if (!now.leaving) await control(HANDOVER_PATH)
      const change = now.version === VERSION ? `${VERSION}, options changed` : `${now.version} → ${VERSION}`
      if (handingOver !== change) {
        handingOver = change
        log('info', `updating the endpoint (${change}): the new one takes over once no request is in flight`)
      }
      if (!waitingSuccessor(dir)) startDaemon('the new endpoint')
      return
    }
    if (now) {
      // Before 0.1.8 an endpoint knew only how to stop at once.
      await control(EXIT_PATH)
      for (let i = 0; i < 20 && (await health(options.port)); i++) await new Promise(r => setTimeout(r, 150))
      log('info', `restarting the endpoint (was ${now.version}, now ${VERSION})`)
      lastSpawn = 0
    }
    startDaemon()
  }

  function applyShell(on) {
    const scope = on ? options.shell : 'off'
    const backups = path.join(dir, 'backups')
    const wanted = scope === 'off' ? [] : profilesFor(home, loginShell, env, { platform, scope })
    const keep = new Set(wanted.map(p => p.file))
    for (const p of wanted) {
      try {
        if (applyBlock(p.file, blockFor(p.kind, options.port, scope), backups)) log('info', `CLOUD_CODE_URL block written to ${p.file}`)
      } catch (error) {
        log('error', `could not write ${p.file}: ${error.message}`)
      }
    }
    for (const p of allProfiles(home, env)) {
      if (keep.has(p.file)) continue
      try {
        if (applyBlock(p.file, undefined, backups)) log('info', `CLOUD_CODE_URL block taken out of ${p.file}`)
      } catch (error) {
        log('error', `could not update ${p.file}: ${error.message}`)
      }
    }
  }

  function checkGatewayMode() {
    const on = gatewayModeFiles(home).filter(f => readJSON(f, {})?.gateway?.enabled === true)
    const key = on.join(',')
    if (key && key !== warned) {
      log('warn', `Antigravity is on a gateway (gateway.enabled in ${key}): it then asks Google for nothing, so its own models and ${NAME}'s are not listed. Turn Antigravity's gateway off (in magpie, that is its built-in Antigravity row).`)
    }
    warned = key
  }

  async function ensure() {
    if (stopped) return
    if (running) {
      again = true
      return
    }
    running = true
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeOptions()
      const on = connected(readJSON(file, {}), env)
      if (on) {
        await ensureDaemon()
        checkGatewayMode()
      }
      applyShell(on)
    } catch (error) {
      log('error', `supervisor: ${error.message}`)
    } finally {
      running = false
      if (again) {
        again = false
        ensure()
      }
    }
  }

  let debounce
  const schedule = () => {
    clearTimeout(debounce)
    debounce = setTimeout(ensure, 300)
  }
  let watcher
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    watcher = fs.watch(path.dirname(file), (event, name) => {
      if (!name || String(name) === path.basename(file)) schedule()
    })
    watcher.unref?.()
  } catch {}
  const timer = setInterval(ensure, checkEvery)
  timer.unref?.()
  const supervisor = {
    ensure,
    stop() {
      stopped = true
      clearInterval(timer)
      clearTimeout(debounce)
      watcher?.close()
      delete globalThis.__agyNativeSupervisor
    },
  }
  globalThis.__agyNativeSupervisor = supervisor
  ensure()
  return supervisor
}
