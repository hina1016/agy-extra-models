// /usr/bin/security stood in for: what is asked of it, and that the key never goes
// on a command line.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { keyProblem, readKey, storeKey, deleteKey } from '../src/keychain.mjs'

const KEY = 'sk-test_KEY.123-abc'

function fakeSecurity() {
  const items = new Map()
  const calls = []
  const run = (cmd, args, options = {}) => {
    calls.push({ cmd, args, input: options.input })
    assert.equal(cmd, '/usr/bin/security')
    if (args[0] === '-i') {
      const m = /^add-generic-password -U -s (\S+) -a (\S+) -l \S+ -X ([0-9a-f]+)\n$/.exec(options.input)
      if (!m) return { status: 2, stdout: '', stderr: 'bad command' }
      items.set(`${m[1]}/${m[2]}`, Buffer.from(m[3], 'hex').toString('utf8'))
      return { status: 0, stdout: '', stderr: '' }
    }
    const service = args[args.indexOf('-s') + 1]
    const account = args[args.indexOf('-a') + 1]
    const id = `${service}/${account}`
    if (args[0] === 'find-generic-password') {
      return items.has(id) ? { status: 0, stdout: items.get(id) + '\n', stderr: '' } : { status: 44, stdout: '', stderr: 'could not be found' }
    }
    if (args[0] === 'delete-generic-password') {
      return items.delete(id) ? { status: 0, stdout: '', stderr: '' } : { status: 44, stdout: '', stderr: 'could not be found' }
    }
    return { status: 1, stdout: '', stderr: 'unknown' }
  }
  return { run, calls, items }
}

test('a key goes in through standard input, as hex, and comes back the same', () => {
  const security = fakeSecurity()
  assert.deepEqual(readKey('agy-extra-models', security), { missing: true })
  storeKey('agy-extra-models', KEY, security)
  assert.deepEqual(readKey('agy-extra-models', security), { key: KEY })
  for (const call of security.calls) {
    assert.equal(call.args.join(' ').includes(KEY), false, 'never on a command line')
  }
  const add = security.calls.find(c => c.args[0] === '-i')
  assert.equal(add.input.includes(KEY), false)
  assert.ok(add.input.includes(Buffer.from(KEY).toString('hex')))
  assert.equal(deleteKey('agy-extra-models', security), true)
  assert.equal(deleteKey('agy-extra-models', security), false)
})

test('a key the keychain did not keep is an error, as is security failing', () => {
  const security = fakeSecurity()
  const forgetful = (cmd, args, options) => (args[0] === 'find-generic-password' ? { status: 44, stdout: '', stderr: '' } : security.run(cmd, args, options))
  assert.throws(() => storeKey('agy-extra-models', KEY, { run: forgetful }), /did not keep/)
  assert.throws(() => storeKey('agy-extra-models', KEY, { run: () => ({ status: 2, stdout: '', stderr: 'add-generic-password: returned 2' }) }), /did not take the key: add-generic-password: returned 2/)
  assert.deepEqual(readKey('x', { run: () => ({ status: 36, stdout: '', stderr: 'User interaction is not allowed.' }) }), { error: 'User interaction is not allowed.' })
  assert.deepEqual(readKey('x', { run: () => ({ error: new Error('spawn ENOENT') }) }), { error: 'spawn ENOENT' })
})

test('keys that are empty, short, or hold spaces or non-ASCII are refused before the keychain', () => {
  assert.equal(keyProblem(''), 'empty')
  assert.equal(keyProblem('short'), 'short')
  assert.equal(keyProblem('two words here'), 'chars')
  assert.equal(keyProblem('sk-中文-0123456789'), 'chars')
  assert.equal(keyProblem(KEY), '')
  assert.throws(() => storeKey('agy-extra-models', 'has space in it', fakeSecurity()), /can't be stored/)
})
