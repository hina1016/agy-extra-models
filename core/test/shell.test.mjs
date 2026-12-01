import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { blockFor, withBlock, withoutBlock, applyBlock, profilesFor, BEGIN, END } from '../lib/shell.mjs'
import { createProxy } from '../lib/proxy.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-shell-'))
const run = promisify(execFile)

test('the block sets CLOUD_CODE_URL only when the endpoint answers as itself', () => {
  const sh = blockFor('sh', 47390, 'all')
  assert.ok(sh.startsWith(BEGIN) && sh.trimEnd().endsWith(END))
  assert.match(sh, /curl -fsS -m 1 http:\/\/127\.0\.0\.1:47390\/__agy-native\/health/)
  assert.match(sh, /\*'"name":"agy-extra-models"'\*\) export CLOUD_CODE_URL=http:\/\/127\.0\.0\.1:47390/)
  assert.doesNotMatch(sh, /ANTIGRAVITY_RESOLVING_ENVIRONMENT/)
  assert.match(blockFor('sh', 47390, 'app'), /\[ -n "\$ANTIGRAVITY_RESOLVING_ENVIRONMENT" \] && /)
  const fish = blockFor('fish', 47390, 'app')
  assert.match(fish, /set -q ANTIGRAVITY_RESOLVING_ENVIRONMENT; and /)
  assert.match(fish, /\| grep -q '"name":"agy-extra-models"'/)
  assert.match(blockFor('fish', 1, 'all'), /set -gx CLOUD_CODE_URL http:\/\/127\.0\.0\.1:1/)
})

// Runs the block in a shell of its own, and says what it left CLOUD_CODE_URL as.
async function exported(shell, block, env = {}) {
  const rc = path.join(tmp(), 'rc')
  fs.writeFileSync(rc, block + 'echo "url=${CLOUD_CODE_URL-unset}"\n')
  const args = path.basename(shell) === 'zsh' ? ['-f', rc] : [rc]
  const { stdout } = await run(shell, args, { env: { PATH: process.env.PATH, ...env } })
  return stdout.trim()
}
const SHELLS = ['/bin/sh', '/bin/dash', '/bin/bash', '/bin/zsh'].filter(fs.existsSync)

test('the sh block is valid shell and exports nothing while the endpoint is down', async () => {
  for (const shell of SHELLS) assert.equal(await exported(shell, blockFor('sh', 9, 'all')), 'url=unset', shell)
  // and in a profile with errexit and pipefail on
  const strict = 'set -e\n(set -o pipefail) 2>/dev/null && set -o pipefail\n' + blockFor('sh', 9, 'all')
  for (const shell of SHELLS) assert.equal(await exported(shell, strict), 'url=unset', shell)
})

test('another program on the port gets no CLOUD_CODE_URL, and so no Google token', async t => {
  // a web dev server's catch-all route answers 200 to any path
  const others = [
    http.createServer((req, res) => res.end('<!doctype html><title>dev server</title>')),
    http.createServer((req, res) => res.end('{"ok":true,"name":"something-else"}')),
  ]
  t.after(() => others.forEach(server => server.close()))
  for (const server of others) {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    for (const shell of SHELLS) assert.equal(await exported(shell, blockFor('sh', server.address().port, 'all')), 'url=unset', shell)
  }
})

test('the endpoint itself gets CLOUD_CODE_URL set, with the scope the option asks', async t => {
  const dir = tmp()
  const stateFile = path.join(dir, 'agy-native.json')
  fs.writeFileSync(stateFile, '{}')
  const endpoint = createProxy({ stateFile, dataDir: path.join(dir, 'data'), options: { upstream: 'http://127.0.0.1:9' } })
  const { port } = await endpoint.listen(0)
  t.after(() => endpoint.close())
  const url = `url=http://127.0.0.1:${port}`
  for (const shell of SHELLS) {
    assert.equal(await exported(shell, blockFor('sh', port, 'all')), url, shell)
    assert.equal(await exported(shell, blockFor('sh', port, 'app')), 'url=unset', `${shell}: app scope, in a terminal`)
    assert.equal(await exported(shell, blockFor('sh', port, 'app'), { ANTIGRAVITY_RESOLVING_ENVIRONMENT: '1' }), url, `${shell}: app scope, for the app`)
  }
  const strict = 'set -e\n(set -o pipefail) 2>/dev/null && set -o pipefail\n' + blockFor('sh', port, 'all')
  for (const shell of SHELLS) assert.equal(await exported(shell, strict), url, `${shell} with errexit and pipefail`)
})

test('withBlock adds, replaces and withoutBlock restores the file exactly', () => {
  const original = '# mine\nexport PATH="$HOME/bin:$PATH"\n'
  const once = withBlock(original, blockFor('sh', 1))
  assert.equal(once, original + '\n' + blockFor('sh', 1), 'after an empty line')
  assert.equal(withBlock(once, blockFor('sh', 1)), once, 'writing again changes nothing')
  const moved = withBlock(once, blockFor('sh', 2))
  assert.equal(moved.split(BEGIN).length, 2, 'one block only')
  assert.match(moved, /127\.0\.0\.1:2/)
  assert.equal(withoutBlock(moved), original)
  assert.equal(withoutBlock(original), original)
})

test('taking the block out gives back the bytes there were before', () => {
  const block = blockFor('sh', 47390)
  for (const original of ['', 'a', 'a\n', 'a\n\n', 'a\n\n\n', '\n', 'a\r\n', '# >>> agy-extra-models >>>\nnot closed\n']) {
    const written = withBlock(original, block)
    assert.equal(written.split(BEGIN).length, original.split(BEGIN).length + 1, JSON.stringify(original))
    assert.equal(withoutBlock(written), original, JSON.stringify(original))
  }
  // a line added after the block stays a line of its own
  assert.equal(withoutBlock('a\n\n' + block + 'b\n'), 'a\nb\n')
  assert.equal(withoutBlock('a\n' + block + 'b\n'), 'a\nb\n')
  assert.equal(withoutBlock(block + 'b\n'), 'b\n')
  // a block in the middle is rewritten where it is
  assert.equal(withBlock('a\n\n' + blockFor('sh', 1) + 'b\n', block), 'a\n\n' + block + 'b\n')
  // a block 0.1.0–0.1.10 wrote, after the file's trailing line breaks were cut to one
  assert.equal(withoutBlock('a\n\n' + block), 'a\n')
})

test('withoutBlock with a port takes out only the block that points at it', () => {
  const text = '# mine\n\n' + blockFor('sh', 47390)
  assert.equal(withoutBlock(text, 47391), text)
  assert.equal(withoutBlock(text, 4739), text)
  assert.equal(withoutBlock(text, 47390), '# mine\n')
})

test('applyBlock writes through a linked profile, keeps a backup, and takes the block out', () => {
  const dir = tmp()
  const real = path.join(dir, 'dotfiles', 'zshrc')
  fs.mkdirSync(path.dirname(real))
  fs.writeFileSync(real, 'alias ll="ls -l"', { mode: 0o640 })
  const link = path.join(dir, '.zshrc')
  fs.symlinkSync(real, link)
  const backups = path.join(dir, 'backups')
  assert.equal(applyBlock(link, blockFor('sh', 47390), backups), true)
  assert.ok(fs.lstatSync(link).isSymbolicLink(), 'the link is kept')
  assert.match(fs.readFileSync(real, 'utf8'), /CLOUD_CODE_URL/)
  assert.equal(fs.statSync(real).mode & 0o777, 0o640)
  assert.equal(applyBlock(link, blockFor('sh', 47390), backups), false)
  assert.equal(fs.readdirSync(backups).length, 1)
  assert.equal(applyBlock(link, undefined, backups, { port: 47391 }), false, "another port's endpoint leaves it")
  assert.equal(applyBlock(link, undefined, backups), true)
  assert.equal(fs.readFileSync(real, 'utf8'), 'alias ll="ls -l"', 'no line break added at the end')
  assert.equal(applyBlock(path.join(dir, 'missing'), undefined, backups), false, 'no file is made to take a block out of')
})

test('a profile the plugin made is deleted again once the block is out', () => {
  const dir = tmp()
  const backups = path.join(dir, 'backups')
  const profile = path.join(dir, '.bash_profile')
  assert.equal(applyBlock(profile, blockFor('sh', 47390), backups), true)
  assert.equal(fs.readFileSync(profile, 'utf8'), blockFor('sh', 47390))
  assert.equal(applyBlock(profile, undefined, backups), true)
  assert.equal(fs.existsSync(profile), false, 'an empty .bash_profile would hide ~/.profile from bash')
  assert.deepEqual(fs.readdirSync(backups), [])

  // one the user has since written to is theirs: only the block goes
  applyBlock(profile, blockFor('sh', 47390), backups)
  fs.appendFileSync(profile, 'export EDITOR=vim\n')
  applyBlock(profile, undefined, backups)
  assert.equal(fs.readFileSync(profile, 'utf8'), 'export EDITOR=vim\n')

  // an empty file that was there before stays
  const empty = path.join(dir, '.zshrc')
  fs.writeFileSync(empty, '')
  applyBlock(empty, blockFor('sh', 47390), backups)
  applyBlock(empty, undefined, backups)
  assert.equal(fs.readFileSync(empty, 'utf8'), '')
})

test('profilesFor picks the login shell profile and any other shell profile that is there', () => {
  const home = tmp()
  assert.deepEqual(profilesFor(home, '/bin/zsh', {}).map(p => path.basename(p.file)), ['.zshrc'])
  fs.writeFileSync(path.join(home, '.profile'), '')
  assert.deepEqual(profilesFor(home, '/bin/bash', {}).map(p => path.basename(p.file)), ['.profile'])
  fs.mkdirSync(path.join(home, '.config', 'fish'), { recursive: true })
  fs.writeFileSync(path.join(home, '.config', 'fish', 'config.fish'), '')
  fs.writeFileSync(path.join(home, '.bash_profile'), '')
  assert.deepEqual(profilesFor(home, '/bin/zsh', {}).map(p => [path.basename(p.file), p.kind]),
    [['.zshrc', 'sh'], ['.bash_profile', 'sh'], ['config.fish', 'fish']])
})
