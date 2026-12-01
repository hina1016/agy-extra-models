// The plugin's local Cloud Code endpoint, run as a process of its own (by magpie's
// Bun, started from index.mjs). `node daemon.mjs` runs it by hand; AGY_NATIVE_STATE
// and AGY_NATIVE_DATA move its files, AGY_NATIVE_PORT its port, AGY_NATIVE_ECHO=1
// copies its log to stderr, and AGY_NATIVE_CHECK_MS shortens its minute between
// checks of the row (for tests).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { createProxy } from './lib/proxy.mjs'
import { claimSuccession, waitingSuccessor, DRAIN_MS } from './lib/handover.mjs'
import { allProfiles, applyBlock } from './lib/shell.mjs'
import { askLocal } from './lib/local.mjs'
import { NAME, MAGPIE_NAME, VERSION, HEALTH_PATH, stateFile, dataDir, readJSON, makeLogger, connected, optionsOf } from './lib/paths.mjs'

const IDLE_MS = 10 * 60 * 1000
const CHECK_MS = Number(process.env.AGY_NATIVE_CHECK_MS) > 0 ? Number(process.env.AGY_NATIVE_CHECK_MS) : 60 * 1000
// How often a successor tries the port while the endpoint in place finishes.
const RETRY_MS = 50
const dir = dataDir()
const file = stateFile()
fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
const log = makeLogger(dir, { echo: process.env.AGY_NATIVE_ECHO === '1' })
const options = optionsOf(readJSON(path.join(dir, 'options.json'), {}))
if (process.env.AGY_NATIVE_PORT) options.port = Number(process.env.AGY_NATIVE_PORT)

const tokenFile = path.join(dir, 'control.token')
let token = ''
try {
  token = fs.readFileSync(tokenFile, 'utf8').trim()
} catch {}
if (!token) {
  token = randomBytes(24).toString('hex')
  fs.writeFileSync(tokenFile, token, { mode: 0o600 })
}

let stopping = false
let handingOver = 0
const proxy = createProxy({
  stateFile: file, dataDir: dir, options, log, token,
  onExit: () => stop('asked to make way'),
  onHandover: startHandover,
  onIdle: () => handOver(),
})

function stop(why) {
  if (stopping) return
  stopping = true
  log('info', `stopping: ${why}`)
  setTimeout(() => process.exit(0), 3000).unref()
  proxy.close().finally(() => process.exit(0))
}

// Asked to hand over (handover.mjs): go once the successor waits and no request is
// in flight. Until then, every request is served as before.
function startHandover() {
  if (handingOver || stopping) return
  handingOver = Date.now()
  log('info', `asked to hand over: going once the new endpoint is waiting and no request is in flight (${proxy.inFlight} now)`)
  setInterval(handOver, 250)
  handOver()
}

function handOver() {
  if (!handingOver || stopping) return
  const next = waitingSuccessor(dir)
  if (!next) return
  if (proxy.inFlight === 0) {
    stop(`handing over to ${next.version} (pid ${next.pid})`)
  } else if (Date.now() - handingOver > DRAIN_MS) {
    stop(`handing over to ${next.version} (pid ${next.pid}) after ${DRAIN_MS / 60000} minutes, with ${proxy.inFlight} requests still in flight`)
  }
}

function holderOf(port) {
  return askLocal(port, HEALTH_PATH).then(reply => reply?.json)
}

// The endpoint on the port is handing over: wait for the port as its successor.
async function takeOver(from) {
  const claim = claimSuccession(dir, { pid: process.pid, version: VERSION })
  if (!claim) {
    log('info', `${VERSION} (pid ${process.pid}): another endpoint already waits to take over 127.0.0.1:${options.port}`)
    process.exit(0)
  }
  log('info', `${NAME} ${VERSION} (pid ${process.pid}) waits for 127.0.0.1:${options.port}: ${from.version} (pid ${from.pid}) goes once its requests finish`)
  const until = Date.now() + DRAIN_MS + 2 * 60 * 1000
  let asked = Date.now()
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, RETRY_MS))
    try {
      await proxy.listen(options.port)
      claim.release()
      return
    } catch (error) {
      if (error.code !== 'EADDRINUSE') {
        claim.release()
        throw error
      }
    }
    if (!claim.held() || Date.now() > until) break
    if (Date.now() - asked > 2000) {
      asked = Date.now()
      // someone else serves the port now and isn't going: nothing to take over
      const holder = await holderOf(options.port)
      if (holder && !(holder.name === NAME && holder.leaving)) break
    }
  }
  claim.release()
  log('info', `${VERSION} (pid ${process.pid}) stopped waiting for 127.0.0.1:${options.port}`)
  process.exit(0)
}

let from
try {
  await proxy.listen(options.port)
} catch (error) {
  if (error.code !== 'EADDRINUSE') {
    log('error', `could not listen on 127.0.0.1:${options.port}: ${error.message}`)
    process.exit(1)
  }
  const other = await holderOf(options.port)
  if (other?.name !== NAME) {
    log('error', other?.name === MAGPIE_NAME
      ? `127.0.0.1:${options.port} is held by ${MAGPIE_NAME}'s endpoint: switch its row off in magpie first, the two can't run at once`
      : `127.0.0.1:${options.port} is taken by another program; set another port in ${NAME}'s config`)
    process.exit(1)
  }
  if (!other.leaving) {
    log('info', `${NAME} ${other.version} (pid ${other.pid}) already serves 127.0.0.1:${options.port}`)
    process.exit(0)
  }
  from = other
  try {
    await takeOver(other)
  } catch (failure) {
    log('error', `could not listen on 127.0.0.1:${options.port}: ${failure.message}`)
    process.exit(1)
  }
}
log('info', `${NAME} ${VERSION} (pid ${process.pid}) on 127.0.0.1:${options.port}, Google at ${options.upstream}` +
  (from ? `, taking over from ${from.version} (pid ${from.pid})` : ''))
fs.writeFileSync(path.join(dir, 'daemon.pid'), String(process.pid))

// Takes the shell block that points at this endpoint out of the profiles. The
// supervisor does that as soon as the row goes off, but it isn't there to do it when
// the plugin is removed and magpie's plugin host starts again first.
function takeOutBlocks() {
  const backups = path.join(dir, 'backups')
  for (const { file: profile } of allProfiles(os.homedir(), process.env)) {
    try {
      if (applyBlock(profile, undefined, backups, { port: options.port })) log('info', `switched off: CLOUD_CODE_URL block taken out of ${profile}`)
    } catch (error) {
      log('error', `could not update ${profile}: ${error.message}`)
    }
  }
}

// Switched off in magpie: keep serving language servers started before, then go. The
// block goes once the row has been off for two checks in a row, or as the endpoint
// goes, whichever is first.
let offChecks = 0
setInterval(() => {
  if (connected(readJSON(file, {}))) {
    offChecks = 0
    return
  }
  offChecks++
  const idle = Date.now() - Math.max(proxy.stats.lastRequest, proxy.stats.started)
  if (offChecks === 2 || idle > IDLE_MS) takeOutBlocks()
  if (idle > IDLE_MS) stop('switched off, and idle')
}, CHECK_MS)
process.on('SIGTERM', () => stop('SIGTERM'))
process.on('SIGINT', () => stop('SIGINT'))
