// The endpoint's key, kept in the login keychain through /usr/bin/security and
// nowhere else. It is handed to security on its standard input, as hex, never on a
// command line, so it doesn't show in the process list. An item that security made
// can be read back by security without a prompt, from a LaunchAgent too (checked on
// macOS 27).
import { spawnSync } from 'node:child_process'

const SECURITY = '/usr/bin/security'
// One endpoint for now; more would each get an account of their own.
const ACCOUNT = 'default'
const NOT_FOUND = 44

// Why a key can't be stored, or ''. security prints anything but printable ASCII
// back as hex, and no endpoint key has spaces in it: one that does is a bad paste.
export function keyProblem(key) {
  if (!key) return 'empty'
  if (!/^[\x21-\x7e]+$/.test(key)) return 'chars'
  if (key.length < 8) return 'short'
  return ''
}

const brief = text => String(text || '').trim().split('\n').pop().slice(0, 200)

export function readKey(service, { run = spawnSync } = {}) {
  const result = run(SECURITY, ['find-generic-password', '-s', service, '-a', ACCOUNT, '-w'], { encoding: 'utf8' })
  if (result.error) return { error: result.error.message }
  if (result.status === NOT_FOUND) return { missing: true }
  if (result.status !== 0) return { error: brief(result.stderr) || `security exited with ${result.status}` }
  const key = String(result.stdout).replace(/\r?\n$/, '')
  return key ? { key } : { missing: true }
}

export function storeKey(service, key, { run = spawnSync } = {}) {
  const problem = keyProblem(key)
  if (problem) throw new Error(`the key can't be stored (${problem})`)
  const hex = Buffer.from(key, 'utf8').toString('hex')
  const result = run(SECURITY, ['-i'], { input: `add-generic-password -U -s ${service} -a ${ACCOUNT} -l ${service} -X ${hex}\n`, encoding: 'utf8' })
  if (result.error) throw new Error(`could not run security: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`the keychain did not take the key: ${brief(result.stderr) || `security exited with ${result.status}`}`)
  const back = readKey(service, { run })
  if (back.key !== key) throw new Error(`the keychain did not keep the key${back.error ? `: ${back.error}` : ''}`)
}

// true when an item was deleted, false when there was none.
export function deleteKey(service, { run = spawnSync } = {}) {
  const result = run(SECURITY, ['delete-generic-password', '-s', service, '-a', ACCOUNT], { encoding: 'utf8' })
  if (result.error) throw new Error(`could not run security: ${result.error.message}`)
  if (result.status === NOT_FOUND) return false
  if (result.status !== 0) throw new Error(`could not delete the key: ${brief(result.stderr) || `security exited with ${result.status}`}`)
  return true
}
