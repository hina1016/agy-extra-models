// scripts/sync-core.mjs against a throwaway parent repository: every way a file can
// change on one side, on both, or go away.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { plan, apply } from '../scripts/sync-core.mjs'

function parentRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-parent-'))
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'test')
  git('config', 'user.email', 'test@example.invalid')
  return {
    dir,
    put(file, text) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
      fs.writeFileSync(path.join(dir, file), text)
    },
    remove(file) {
      fs.rmSync(path.join(dir, file))
    },
    commit(message) {
      git('add', '-A')
      git('commit', '-q', '-m', message)
      return git('rev-parse', 'HEAD').trim()
    },
  }
}

const lines = (...xs) => xs.join('\n') + '\n'
const ten = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`)
const read = (core, file) => fs.readFileSync(path.join(core, file), 'utf8')
const exists = (core, file) => fs.existsSync(path.join(core, file))
const byFile = p => Object.fromEntries(p.actions.map(a => [a.file, a]))

function startingPoint() {
  const parent = parentRepo()
  parent.put('package.json', JSON.stringify({ name: 'magpie-agy-native', version: '1.0.0' }))
  parent.put('daemon.mjs', 'daemon\n')
  parent.put('agent.js', 'magpie row\n')
  parent.put('test/plugin.test.mjs', 'magpie entry test\n')
  parent.put('test/core.test.mjs', 'core test\n')
  for (const name of ['a', 'b', 'c', 'e', 'f', 'g']) parent.put(`lib/${name}.mjs`, lines(...ten))
  const first = parent.commit('1.0.0')
  const core = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-core-'))
  return { parent, core, first }
}

test('the first sync copies the core alone and records the commit', () => {
  const { parent, core, first } = startingPoint()
  const p = apply(plan({ parent: parent.dir, core }))
  assert.ok(p.actions.every(a => a.action === 'copy'))
  assert.equal(read(core, 'lib/a.mjs'), lines(...ten))
  assert.equal(exists(core, 'agent.js'), false, "magpie's row stays behind")
  assert.equal(exists(core, 'test/plugin.test.mjs'), false, "and so does its entry's test")
  assert.equal(exists(core, 'package.json'), false, "and magpie's plugin manifest")
  assert.equal(JSON.parse(read(core, 'SOURCE.json')).commit, first)
})

test('a later sync merges the parent into a copy changed here', () => {
  const { parent, core } = startingPoint()
  apply(plan({ parent: parent.dir, core }))

  // here: b changed, c's line 2 changed, f changed, g deleted, h added
  fs.writeFileSync(path.join(core, 'lib/b.mjs'), lines('ours', ...ten.slice(1)))
  fs.writeFileSync(path.join(core, 'lib/c.mjs'), lines(ten[0], 'line 2 changed here', ...ten.slice(2)))
  fs.writeFileSync(path.join(core, 'lib/f.mjs'), lines(...ten, 'kept here'))
  fs.rmSync(path.join(core, 'lib/g.mjs'))
  fs.writeFileSync(path.join(core, 'lib/h.mjs'), 'standalone only\n')

  // the parent: a changed, c's line 9 changed, d added, e and f deleted, g changed
  parent.put('lib/a.mjs', lines(...ten.slice(0, 9), 'line 10 from the parent'))
  parent.put('lib/c.mjs', lines(...ten.slice(0, 8), 'line 9 from the parent', ten[9]))
  parent.put('lib/d.mjs', 'new in the parent\n')
  parent.remove('lib/e.mjs')
  parent.remove('lib/f.mjs')
  parent.put('lib/g.mjs', lines(...ten, 'changed in the parent'))
  parent.put('package.json', JSON.stringify({ name: 'magpie-agy-native', version: '1.1.0' }))
  const second = parent.commit('1.1.0')

  const p = apply(plan({ parent: parent.dir, core }))
  const did = byFile(p)
  assert.equal(did['lib/a.mjs'].action, 'update')
  assert.equal(read(core, 'lib/a.mjs'), lines(...ten.slice(0, 9), 'line 10 from the parent'))
  assert.equal(did['lib/b.mjs'].action, 'unchanged')
  assert.equal(read(core, 'lib/b.mjs'), lines('ours', ...ten.slice(1)))
  assert.equal(did['lib/c.mjs'].action, 'merge')
  assert.equal(did['lib/c.mjs'].conflicts, 0)
  assert.equal(read(core, 'lib/c.mjs'), lines(ten[0], 'line 2 changed here', ...ten.slice(2, 8), 'line 9 from the parent', ten[9]))
  assert.equal(did['lib/d.mjs'].action, 'add')
  assert.equal(read(core, 'lib/d.mjs'), 'new in the parent\n')
  assert.equal(did['lib/e.mjs'].action, 'delete')
  assert.equal(exists(core, 'lib/e.mjs'), false)
  assert.equal(did['lib/f.mjs'].action, 'keep-ours')
  assert.equal(read(core, 'lib/f.mjs'), lines(...ten, 'kept here'))
  assert.equal(did['lib/g.mjs'].action, 'keep-deleted')
  assert.equal(exists(core, 'lib/g.mjs'), false)
  assert.equal(read(core, 'lib/h.mjs'), 'standalone only\n', 'a file of this project alone is left alone')
  assert.equal(JSON.parse(read(core, 'SOURCE.json')).commit, second)
  assert.equal(JSON.parse(read(core, 'SOURCE.json')).version, '1.1.0')

  const again = plan({ parent: parent.dir, core })
  assert.ok(again.actions.every(a => a.action === 'unchanged' || a.action === 'same'), 'a second sync has nothing left to do')
})

test('a conflict leaves markers, and the next sync waits until they are resolved', () => {
  const { parent, core } = startingPoint()
  apply(plan({ parent: parent.dir, core }))
  fs.writeFileSync(path.join(core, 'lib/a.mjs'), lines(...ten.slice(0, 4), 'line 5 here', ...ten.slice(5)))
  parent.put('lib/a.mjs', lines(...ten.slice(0, 4), 'line 5 in the parent', ...ten.slice(5)))
  const head = parent.commit('both change line 5')

  const p = apply(plan({ parent: parent.dir, core }))
  const a = byFile(p)['lib/a.mjs']
  assert.equal(a.action, 'merge')
  assert.equal(a.conflicts, 1)
  const text = read(core, 'lib/a.mjs')
  assert.match(text, /^<<<<<<< core\/lib\/a\.mjs$/m)
  assert.match(text, /line 5 here/)
  assert.match(text, /line 5 in the parent/)
  assert.match(text, new RegExp(`^>>>>>>> magpie-agy-native ${head.slice(0, 7)}$`, 'm'))
  assert.throws(() => plan({ parent: parent.dir, core }), /conflict markers in lib\/a\.mjs/)

  fs.writeFileSync(path.join(core, 'lib/a.mjs'), lines(...ten.slice(0, 4), 'line 5 settled', ...ten.slice(5)))
  const after = plan({ parent: parent.dir, core })
  assert.equal(byFile(after)['lib/a.mjs'].action, 'unchanged', 'once resolved, the parent commit is the new base')
})

test('a plan changes nothing, and only committed parent files count', () => {
  const { parent, core } = startingPoint()
  apply(plan({ parent: parent.dir, core }))
  const before = read(core, 'SOURCE.json')
  parent.put('lib/a.mjs', 'not committed yet\n')
  const p = plan({ parent: parent.dir, core })
  assert.ok(p.actions.every(x => x.action === 'unchanged'))
  assert.deepEqual(p.uncommitted, ['lib/a.mjs'])
  assert.equal(read(core, 'SOURCE.json'), before)
  assert.equal(read(core, 'lib/a.mjs'), lines(...ten))
})

test('a folder that is not magpie-agy-native is refused', () => {
  const other = parentRepo()
  other.put('package.json', JSON.stringify({ name: 'something-else' }))
  other.commit('other')
  assert.throws(() => plan({ parent: other.dir, core: fs.mkdtempSync(path.join(os.tmpdir(), 'sync-core-')) }), /something-else, not magpie-agy-native/)
})
