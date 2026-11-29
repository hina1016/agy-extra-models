// How one endpoint makes way for the next (a plugin update, or changed options)
// without cutting a request. The supervisor asks the endpoint in place to hand over
// and starts the new one, which waits for the port. The endpoint in place goes at the
// first moment it has no request in flight, and only while its successor is waiting,
// so a new endpoint that fails to start never leaves Antigravity without one.
//
// The waiting successor holds a lock file in the plugin's data folder and touches it
// every second; a lock that isn't touched, or whose process is gone, is stale.
import fs from 'node:fs'
import path from 'node:path'

export const SUCCESSOR_LOCK = 'successor.lock'
// After this long the endpoint in place goes even with requests in flight, so a
// connection that never ends can't hold an update back for good.
export const DRAIN_MS = 30 * 60 * 1000
const BEAT_MS = 1000
const STALE_MS = 5000

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

function readLock(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

// {pid, version} of the successor waiting for the port, if one is.
export function waitingSuccessor(dir, now = Date.now()) {
  const file = path.join(dir, SUCCESSOR_LOCK)
  try {
    if (now - fs.statSync(file).mtimeMs > STALE_MS) return undefined
  } catch {
    return undefined
  }
  const info = readLock(file)
  return Number.isInteger(info?.pid) && alive(info.pid) ? info : undefined
}

// Makes this process the waiting successor, unless another one is waiting already.
// The claim keeps the lock fresh until released; held() turns false if another
// successor took the lock over, which happens only to a claim that went stale.
export function claimSuccession(dir, info, { beatEvery = BEAT_MS } = {}) {
  const file = path.join(dir, SUCCESSOR_LOCK)
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, JSON.stringify(info), { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (error.code !== 'EEXIST' || waitingSuccessor(dir)) return undefined
      try {
        fs.unlinkSync(file)
      } catch {}
      continue
    }
    const held = () => readLock(file)?.pid === info.pid
    const timer = setInterval(() => {
      if (!held()) return
      const now = new Date()
      try {
        fs.utimesSync(file, now, now)
      } catch {}
    }, beatEvery)
    return {
      held,
      release() {
        clearInterval(timer)
        if (held()) {
          try {
            fs.unlinkSync(file)
          } catch {}
        }
      },
    }
  }
  return undefined
}
