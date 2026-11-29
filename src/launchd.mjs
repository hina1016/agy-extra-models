// The LaunchAgent that starts the supervisor (runner.mjs) at login and keeps it
// running. The supervisor starts the endpoint as a process of its own, in a session
// of its own, so restarting or unloading the job leaves the endpoint up (checked on
// macOS 27); the endpoint winds down by itself once switched off and idle.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const LAUNCHCTL = '/bin/launchctl'
export const SCRIPT = fileURLToPath(new URL('../bin/agy-extra-models.mjs', import.meta.url))
// What the supervisor needs from the environment of the shell setup runs in: where
// the data folder is when it isn't the default, where the shell profiles are, and the
// proxy Google is reached through when the configuration names none (upstream.mjs).
const PASSED = ['AGY_NATIVE_DATA', 'AGY_NATIVE_STATE', 'ZDOTDIR', 'XDG_CONFIG_HOME', 'HTTPS_PROXY', 'https_proxy']

// The node to run under launchd: one on PATH that is this same node, as a link such
// as /opt/homebrew/bin/node still works after an upgrade; else this one.
export function nodeFor({ env = process.env, execPath = process.execPath } = {}) {
  let real
  try {
    real = fs.realpathSync(execPath)
  } catch {
    return execPath
  }
  for (const dir of String(env.PATH || '').split(':').filter(Boolean)) {
    const candidate = path.join(dir, 'node')
    try {
      if (fs.realpathSync(candidate) === real) return candidate
    } catch {}
  }
  return execPath
}

const xml = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function plistFor({ label, args, env = {}, log }) {
  const vars = Object.entries(env).filter(([, value]) => value)
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key><string>${xml(label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...args.map(arg => `    <string>${xml(arg)}</string>`),
    '  </array>',
    ...(vars.length ? ['  <key>EnvironmentVariables</key>', '  <dict>', ...vars.map(([k, v]) => `    <key>${xml(k)}</key><string>${xml(v)}</string>`), '  </dict>'] : []),
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><true/>',
    // Every request Antigravity makes waits on the endpoint, so it gets an app's
    // priority, as it does under magpie, rather than a background job's.
    '  <key>ProcessType</key><string>Interactive</string>',
    `  <key>StandardOutPath</key><string>${xml(log)}</string>`,
    `  <key>StandardErrorPath</key><string>${xml(log)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n')
}

export function jobOf(places, { env = process.env, execPath = process.execPath, uid = process.getuid() } = {}) {
  const passed = {}
  for (const name of PASSED) if (env[name]) passed[name] = env[name]
  return {
    label: places.label,
    plist: places.plist,
    target: `gui/${uid}/${places.label}`,
    domain: `gui/${uid}`,
    args: [nodeFor({ env, execPath }), SCRIPT, 'run'],
    env: passed,
    log: path.join(places.dir, 'supervisor.log'),
  }
}

const brief = result => String(result.stderr || result.stdout || '').trim().split('\n').pop().slice(0, 200) || `exit ${result.status}`

// Whether the job is loaded, and its pid while it runs.
export function jobState(job, { run = spawnSync } = {}) {
  const result = run(LAUNCHCTL, ['print', job.target], { encoding: 'utf8' })
  if (result.status !== 0) return { loaded: false }
  const pid = /^\s*pid = (\d+)/m.exec(result.stdout)?.[1]
  const lastExit = /^\s*last exit code = (.+)$/m.exec(result.stdout)?.[1]
  return { loaded: true, pid: pid ? Number(pid) : undefined, lastExit }
}

const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

// Writes the job and loads it, which starts the supervisor. A job that is loaded as
// it is written is left running: the supervisor takes a changed configuration or key
// from config.json by itself. A changed one is unloaded first, and loaded again once
// launchd has let go of it, which takes a moment. 'loaded', 'reloaded' or 'running'.
export function installJob(job, { run = spawnSync, wait = pause } = {}) {
  const xml = plistFor(job)
  let before = ''
  try {
    before = fs.readFileSync(job.plist, 'utf8')
  } catch {}
  const loaded = jobState(job, { run }).loaded
  if (loaded && before === xml) return 'running'
  fs.mkdirSync(path.dirname(job.plist), { recursive: true })
  fs.mkdirSync(path.dirname(job.log), { recursive: true, mode: 0o700 })
  fs.writeFileSync(job.plist, xml, { mode: 0o644 })
  if (loaded) {
    run(LAUNCHCTL, ['bootout', job.target], { encoding: 'utf8' })
    for (let i = 0; i < 50 && jobState(job, { run }).loaded; i++) wait(100)
  }
  let result
  for (let attempt = 0; attempt < 5; attempt++) {
    result = run(LAUNCHCTL, ['bootstrap', job.domain, job.plist], { encoding: 'utf8' })
    if (result.status === 0 || jobState(job, { run }).loaded) return loaded ? 'reloaded' : 'loaded'
    wait(400)
  }
  throw new Error(`launchctl could not load ${job.plist} (${brief(result)}). ` +
    'If background items are switched off for it in System Settings > General > Login Items, switch it on there.')
}

export function restartJob(job, { run = spawnSync } = {}) {
  const result = run(LAUNCHCTL, ['kickstart', '-k', job.target], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`launchctl could not restart ${job.label} (${brief(result)})`)
}

// Unloads the job, which stops the supervisor, and deletes it. true when it was there.
export function removeJob(job, { run = spawnSync } = {}) {
  const loaded = jobState(job, { run }).loaded
  if (loaded) {
    const result = run(LAUNCHCTL, ['bootout', job.target], { encoding: 'utf8' })
    if (result.status !== 0 && jobState(job, { run }).loaded) throw new Error(`launchctl could not unload ${job.label} (${brief(result)})`)
  }
  let existed = false
  try {
    fs.unlinkSync(job.plist)
    existed = true
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  return loaded || existed
}
