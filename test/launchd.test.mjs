// The LaunchAgent: its plist, and what is asked of launchctl (stood in for).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { placesOf } from '../src/config.mjs'
import { nodeFor, plistFor, jobOf, installJob, removeJob, jobState, SCRIPT } from '../src/launchd.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-extra-launchd-'))

test('the plist is valid, runs this command, and passes only what the supervisor needs', () => {
  const dir = tmp()
  const places = placesOf({ AGY_NATIVE_DATA: dir }, dir)
  const job = jobOf(places, { env: { AGY_NATIVE_DATA: dir, ZDOTDIR: '/Users/x/zsh & co', HTTPS_PROXY: 'http://127.0.0.1:7890', OPENAI_API_KEY: 'not this', PATH: '' }, uid: 501 })
  assert.equal(job.target, `gui/501/${places.label}`)
  assert.deepEqual(job.args.slice(1), [SCRIPT, 'run'])
  assert.deepEqual(job.env, { AGY_NATIVE_DATA: dir, ZDOTDIR: '/Users/x/zsh & co' }, 'no proxy: the endpoint connects directly')
  const xml = plistFor(job)
  assert.ok(xml.includes('<string>/Users/x/zsh &amp; co</string>'))
  assert.ok(!xml.includes('not this'))
  assert.ok(xml.includes('<key>KeepAlive</key><true/>'))
  const file = path.join(dir, 'job.plist')
  fs.writeFileSync(file, xml)
  if (fs.existsSync('/usr/bin/plutil')) {
    const lint = spawnSync('/usr/bin/plutil', ['-lint', file], { encoding: 'utf8' })
    assert.equal(lint.status, 0, lint.stdout + lint.stderr)
  }
})

test('the node launchd runs is a link on PATH to this same node, so an upgrade keeps it working', () => {
  const dir = tmp()
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  fs.symlinkSync(process.execPath, path.join(bin, 'node'))
  assert.equal(nodeFor({ env: { PATH: `/nowhere:${bin}` } }), path.join(bin, 'node'))
  assert.equal(nodeFor({ env: { PATH: '/nowhere' } }), process.execPath)
})

function fakeLaunchctl() {
  const calls = []
  let loaded = false
  const run = (cmd, args) => {
    calls.push(args.join(' '))
    assert.equal(cmd, '/bin/launchctl')
    if (args[0] === 'print') return loaded ? { status: 0, stdout: 'state = running\n\tpid = 4242\n\tlast exit code = (never exited)\n' } : { status: 113, stdout: '', stderr: 'Could not find service' }
    if (args[0] === 'bootstrap') {
      if (loaded) return { status: 5, stderr: 'Bootstrap failed: 5: Input/output error' }
      loaded = true
      return { status: 0 }
    }
    if (args[0] === 'bootout') {
      loaded = false
      return { status: 0 }
    }
    return { status: 0 }
  }
  return { run, calls }
}

test('installing loads the job; the same job loaded is left running; a changed one is loaded again', () => {
  const dir = tmp()
  const places = placesOf({ AGY_NATIVE_DATA: dir }, dir)
  const job = jobOf(places, { env: {}, uid: 501 })
  const launchctl = { ...fakeLaunchctl(), wait: () => {} }
  assert.equal(installJob(job, launchctl), 'loaded')
  assert.ok(fs.existsSync(job.plist))
  assert.deepEqual(jobState(job, launchctl), { loaded: true, pid: 4242, lastExit: '(never exited)' })
  assert.equal(installJob(job, launchctl), 'running', 'the supervisor takes a new configuration or key by itself')
  const moved = jobOf(places, { env: { ZDOTDIR: '/Users/x/zsh' }, uid: 501 })
  assert.equal(installJob(moved, launchctl), 'reloaded')
  assert.deepEqual(launchctl.calls.filter(c => !c.startsWith('print')), [
    `bootstrap gui/501 ${job.plist}`, `bootout ${job.target}`, `bootstrap gui/501 ${job.plist}`,
  ])
  assert.equal(removeJob(job, launchctl), true)
  assert.equal(fs.existsSync(job.plist), false)
  assert.equal(jobState(job, launchctl).loaded, false)
  assert.equal(removeJob(job, launchctl), false)
})

test('loading again waits for launchd to let go of the old job, trying a few times', () => {
  const dir = tmp()
  const job = jobOf(placesOf({ AGY_NATIVE_DATA: dir }, dir), { env: {}, uid: 501 })
  let loaded = true
  let lingering = 3 // prints that still show the job after bootout
  let refusals = 2 // bootstraps refused while launchd tears the old one down
  const calls = []
  const run = (cmd, args) => {
    calls.push(args[0])
    if (args[0] === 'print') {
      if (!loaded && lingering-- > 0) return { status: 0, stdout: 'state = exiting\n' }
      return loaded ? { status: 0, stdout: 'state = running\n' } : { status: 113 }
    }
    if (args[0] === 'bootout') {
      loaded = false
      return { status: 0 }
    }
    if (args[0] === 'bootstrap') {
      if (refusals-- > 0) return { status: 5, stderr: 'Bootstrap failed: 5: Input/output error' }
      loaded = true
      return { status: 0 }
    }
    return { status: 0 }
  }
  fs.writeFileSync(job.plist, 'an older job')
  assert.equal(installJob(job, { run, wait: () => {} }), 'reloaded')
  assert.deepEqual(calls.filter(c => c !== 'print'), ['bootout', 'bootstrap', 'bootstrap', 'bootstrap'])
})

test('a job launchd keeps refusing to load says where background items are switched on', () => {
  const dir = tmp()
  const job = jobOf(placesOf({ AGY_NATIVE_DATA: dir }, dir), { env: {}, uid: 501 })
  const run = (cmd, args) => (args[0] === 'print' ? { status: 113 } : { status: 5, stderr: 'Bootstrap failed: 5: Input/output error' })
  assert.throws(() => installJob(job, { run, wait: () => {} }), /Input\/output error.*Login Items/)
})
