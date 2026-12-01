// Brings magpie-agy-native's core changes into core/.
//
// This project started from a copy of that core and develops its own copy. The
// parent's later changes are merged in three ways: the parent commit recorded in
// core/SOURCE.json is the common base, core/ is ours, the parent's latest commit is
// theirs. A file changed on one side only takes that side; a file changed on both is
// merged with `git merge-file`, and a conflict leaves git's markers in it, to be
// resolved before the next sync.
//
//   npm run sync-core     merge the parent's committed changes since the last sync
//   npm run check-core    say what a sync would do; change nothing
//   AGY_PARENT=<folder>   the parent's folder, when it isn't ..
//
// Only what the parent has committed is read: commit there first.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

// The core: the endpoint, its supervisor and their tests. magpie's agent row
// (agent.js), the plugin entry (index.mjs), the test of those two and magpie's plugin
// manifest (package.json) stay behind. Nothing here reads the manifest; a sync only
// takes the parent's name and version from it, straight from the parent's commit.
export const INCLUDE = ['daemon.mjs', 'lib', 'test']
export const EXCLUDE = new Set(['test/plugin.test.mjs'])
const PARENT_NAME = 'magpie-agy-native'
const CONFLICT = /^(<{7}|>{7}) /m

const hash = buf => crypto.createHash('sha256').update(buf).digest('hex')
const same = (a, b) => (a === null || b === null ? a === b : a.equals(b))

function git(dir, args, options = {}) {
  return execFileSync('git', ['-C', dir, ...args], { maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'], ...options })
}

function filesAt(parent, rev) {
  return git(parent, ['ls-tree', '-r', '--name-only', rev, '--', ...INCLUDE], { encoding: 'utf8' })
    .split('\n').filter(f => f && !EXCLUDE.has(f))
}

function read(file) {
  try {
    return fs.readFileSync(file)
  } catch {
    return null
  }
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

function walk(base, rel) {
  const full = path.join(base, rel)
  if (!fs.existsSync(full)) return []
  if (!fs.statSync(full).isDirectory()) return [rel]
  return fs.readdirSync(full).filter(name => name !== '.DS_Store').flatMap(name => walk(base, path.posix.join(rel, name)))
}

// What a sync would do to each core file. Nothing is written.
export function plan({ parent, core }) {
  let meta
  try {
    meta = JSON.parse(git(parent, ['show', 'HEAD:package.json'], { encoding: 'utf8' }))
  } catch {
    throw new Error(`no ${PARENT_NAME} commit in ${parent}; set AGY_PARENT to its folder`)
  }
  if (meta.name !== PARENT_NAME) throw new Error(`${parent} holds ${meta.name}, not ${PARENT_NAME}`)

  const conflicted = INCLUDE.flatMap(p => walk(core, p)).filter(f => CONFLICT.test(read(path.join(core, f)).toString('utf8')))
  if (conflicted.length) throw new Error(`core/ still has conflict markers in ${conflicted.join(', ')}; resolve them first`)

  const head = git(parent, ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const uncommitted = git(parent, ['status', '--porcelain', '--', ...INCLUDE], { encoding: 'utf8' })
    .split('\n').filter(Boolean).map(line => line.slice(3))
  const recorded = read(path.join(core, 'SOURCE.json'))
  const base = recorded ? JSON.parse(recorded.toString('utf8')).commit : null
  if (base) {
    try {
      git(parent, ['cat-file', '-e', `${base}^{commit}`])
    } catch {
      throw new Error(`the commit core/ was last synced from (${base.slice(0, 7)}) is not in ${parent}`)
    }
  }

  const theirsFiles = new Set(filesAt(parent, head))
  const baseFiles = new Set(base ? filesAt(parent, base) : [])
  const actions = []
  for (const file of [...new Set([...baseFiles, ...theirsFiles])].sort()) {
    const b = baseFiles.has(file) ? git(parent, ['show', `${base}:${file}`]) : null
    const t = theirsFiles.has(file) ? git(parent, ['show', `${head}:${file}`]) : null
    const o = read(path.join(core, file))
    let action
    if (!base) action = same(o, t) ? 'same' : 'copy'
    else if (same(t, b)) action = 'unchanged' // the parent didn't touch it: ours stands
    else if (same(o, b)) action = t === null ? 'delete' : b === null ? 'add' : 'update' // only the parent changed it
    else if (same(o, t)) action = 'same' // both made the same change
    else if (t === null) action = 'keep-ours' // deleted in the parent, changed here
    else if (o === null) action = 'keep-deleted' // changed in the parent, deleted here
    else action = 'merge'
    actions.push({ file, action, base: b, ours: o, theirs: t })
  }
  return { parent, core, head, base, version: meta.version, uncommitted, actions }
}

// Carries out a plan and records the parent commit as the next base.
export function apply(p) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-core-'))
  try {
    for (const a of p.actions) {
      const dest = path.join(p.core, a.file)
      if (a.action === 'copy' || a.action === 'add' || a.action === 'update') write(dest, a.theirs)
      else if (a.action === 'delete') fs.rmSync(dest, { force: true })
      else if (a.action === 'merge') {
        const baseFile = path.join(tmp, 'base')
        const theirsFile = path.join(tmp, 'theirs')
        fs.writeFileSync(baseFile, a.base ?? Buffer.alloc(0))
        fs.writeFileSync(theirsFile, a.theirs)
        const labels = ['-L', `core/${a.file}`, '-L', `base ${p.base.slice(0, 7)}`, '-L', `${PARENT_NAME} ${p.head.slice(0, 7)}`]
        let merged
        a.conflicts = 0
        try {
          merged = execFileSync('git', ['merge-file', '-p', ...labels, dest, baseFile, theirsFile], { maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] })
        } catch (error) {
          // The exit status counts the conflicts (up to 127); anything above is an error.
          if (!(error.status > 0 && error.status < 128 && error.stdout)) throw error
          merged = error.stdout
          a.conflicts = error.status
        }
        write(dest, merged)
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  const files = Object.fromEntries(p.actions.filter(a => a.theirs).map(a => [a.file, hash(a.theirs)]))
  write(path.join(p.core, 'SOURCE.json'), JSON.stringify({
    from: PARENT_NAME,
    version: p.version,
    commit: p.head,
    syncedAt: new Date().toISOString(),
    files,
  }, null, 2) + '\n')
  return p
}

const QUIET = new Set(['unchanged', 'same'])
const SAYS = {
  copy: 'copied',
  add: 'added',
  update: 'updated',
  delete: 'deleted',
  merge: 'merged',
  'keep-ours': 'kept ours (the parent deleted it, it was changed here)',
  'keep-deleted': 'left deleted (it was deleted here, the parent changed it)',
}

function report(p, done) {
  const from = `${PARENT_NAME} ${p.version} (${p.head.slice(0, 7)})`
  const busy = p.actions.filter(a => !QUIET.has(a.action))
  if (!busy.length) console.log(`core/ has everything from ${from}${done && p.base !== p.head ? '; recorded it as synced' : ''}`)
  else {
    console.log(`${done ? 'synced' : 'a sync would bring in'} ${from}${p.base ? `, since ${p.base.slice(0, 7)}` : ''}:`)
    for (const a of busy) console.log(`  ${a.file}: ${SAYS[a.action]}${a.conflicts ? `, ${a.conflicts} conflict${a.conflicts > 1 ? 's' : ''} to resolve` : ''}`)
  }
  if (p.uncommitted.length) console.log(`note: ${PARENT_NAME} has uncommitted changes that were left out (${p.uncommitted.join(', ')})`)
  return busy
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const options = { parent: path.resolve(root, process.env.AGY_PARENT || '..'), core: path.join(root, 'core') }
  try {
    if (process.argv.includes('--check')) {
      process.exit(report(plan(options), false).length ? 1 : 0)
    }
    const p = apply(plan(options))
    report(p, true)
    const conflicts = p.actions.filter(a => a.conflicts)
    if (conflicts.length) {
      console.log(`resolve the conflict markers in ${conflicts.map(a => `core/${a.file}`).join(', ')}, then run the tests`)
      process.exit(1)
    }
  } catch (error) {
    console.error(`sync-core: ${error.message}`)
    process.exit(1)
  }
}
