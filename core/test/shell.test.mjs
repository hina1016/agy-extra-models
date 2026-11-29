import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { blockFor, withBlock, withoutBlock, applyBlock, profilesFor, BEGIN, END } from '../lib/shell.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-shell-'))

test('the block sets CLOUD_CODE_URL only while the endpoint answers', () => {
  const sh = blockFor('sh', 47390, 'all')
  assert.ok(sh.startsWith(BEGIN) && sh.trimEnd().endsWith(END))
  assert.match(sh, /curl -fsS -m 1 -o \/dev\/null http:\/\/127\.0\.0\.1:47390\/__agy-native\/health/)
  assert.match(sh, /export CLOUD_CODE_URL=http:\/\/127\.0\.0\.1:47390/)
  assert.doesNotMatch(sh, /ANTIGRAVITY_RESOLVING_ENVIRONMENT/)
  assert.match(blockFor('sh', 47390, 'app'), /\[ -n "\$ANTIGRAVITY_RESOLVING_ENVIRONMENT" \] && /)
  assert.match(blockFor('fish', 47390, 'app'), /set -q ANTIGRAVITY_RESOLVING_ENVIRONMENT; and /)
  assert.match(blockFor('fish', 1, 'all'), /set -gx CLOUD_CODE_URL http:\/\/127\.0\.0\.1:1/)
})

test('the sh block is valid shell and exports nothing while the endpoint is down', () => {
  const dir = tmp()
  const rc = path.join(dir, 'rc.sh')
  fs.writeFileSync(rc, blockFor('sh', 9, 'all') + 'echo "url=${CLOUD_CODE_URL-unset}"\n')
  assert.equal(execFileSync('/bin/sh', [rc], { env: { PATH: process.env.PATH } }).toString().trim(), 'url=unset')
})

test('withBlock adds, replaces and withoutBlock restores the file exactly', () => {
  const original = '# mine\nexport PATH="$HOME/bin:$PATH"\n'
  const once = withBlock(original, blockFor('sh', 1))
  assert.equal(withBlock(once, blockFor('sh', 1)), once, 'writing again changes nothing')
  const moved = withBlock(once, blockFor('sh', 2))
  assert.equal(moved.split(BEGIN).length, 2, 'one block only')
  assert.match(moved, /127\.0\.0\.1:2/)
  assert.equal(withoutBlock(moved), original)
  assert.equal(withoutBlock(original), original)
})

test('applyBlock writes through a linked profile, keeps a backup, and takes the block out', () => {
  const dir = tmp()
  const real = path.join(dir, 'dotfiles', 'zshrc')
  fs.mkdirSync(path.dirname(real))
  fs.writeFileSync(real, 'alias ll="ls -l"\n', { mode: 0o640 })
  const link = path.join(dir, '.zshrc')
  fs.symlinkSync(real, link)
  const backups = path.join(dir, 'backups')
  assert.equal(applyBlock(link, blockFor('sh', 47390), backups), true)
  assert.ok(fs.lstatSync(link).isSymbolicLink(), 'the link is kept')
  assert.match(fs.readFileSync(real, 'utf8'), /CLOUD_CODE_URL/)
  assert.equal(fs.statSync(real).mode & 0o777, 0o640)
  assert.equal(applyBlock(link, blockFor('sh', 47390), backups), false)
  assert.equal(fs.readdirSync(backups).length, 1)
  assert.equal(applyBlock(link, undefined, backups), true)
  assert.equal(fs.readFileSync(real, 'utf8'), 'alias ll="ls -l"\n')
  assert.equal(applyBlock(path.join(dir, 'missing'), undefined, backups), false, 'no file is made to take a block out of')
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
