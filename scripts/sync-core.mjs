// Copies the core this project shares with magpie-agy-native into core/, and records
// the parent commit it came from in core/SOURCE.json.
//
// This folder sits inside magpie-agy-native's working folder (and in its .gitignore).
// The parent is the one place the core changes: an edit made under core/ is refused
// here rather than overwritten, so that it can be made in the parent first.
//
//   npm run sync-core              copy the parent's core into core/
//   npm run check-core             say whether core/ matches the parent; change nothing
//   AGY_PARENT=<folder>            the parent's folder, when it isn't ..
//   --allow-dirty                  copy even when the parent's core has uncommitted changes
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const parent = path.resolve(root, process.env.AGY_PARENT || '..')
const core = path.join(root, 'core')
const sourceFile = path.join(core, 'SOURCE.json')
const args = new Set(process.argv.slice(2))

// The core: the endpoint, its supervisor and their tests. magpie's agent row
// (agent.js), the plugin entry (index.mjs) and the test of those two stay behind.
const INCLUDE = ['package.json', 'daemon.mjs', 'lib', 'test']
const EXCLUDE = new Set(['test/plugin.test.mjs'])

function fail(message) {
  console.error(`sync-core: ${message}`)
  process.exit(1)
}

const git = (...a) => execFileSync('git', ['-C', parent, ...a], { encoding: 'utf8' }).trim()
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

function walk(base, rel) {
  const full = path.join(base, rel)
  if (!fs.existsSync(full)) return []
  if (!fs.statSync(full).isDirectory()) return [rel]
  return fs.readdirSync(full, { withFileTypes: true })
    .filter(entry => entry.name !== '.DS_Store')
    .flatMap(entry => walk(base, path.posix.join(rel, entry.name)))
}

const filesOf = base => INCLUDE.flatMap(p => walk(base, p)).filter(f => !EXCLUDE.has(f)).sort()

let meta
try {
  meta = JSON.parse(fs.readFileSync(path.join(parent, 'package.json'), 'utf8'))
} catch {
  fail(`no package.json in ${parent}; set AGY_PARENT to magpie-agy-native's folder`)
}
if (meta.name !== 'magpie-agy-native') fail(`${parent} holds ${meta.name}, not magpie-agy-native`)

const commit = git('rev-parse', 'HEAD')
const dirty = git('status', '--porcelain', '--', ...INCLUDE).split('\n').filter(Boolean).map(line => line.slice(3))
const wanted = filesOf(parent)
const have = filesOf(core)
const recorded = fs.existsSync(sourceFile) ? JSON.parse(fs.readFileSync(sourceFile, 'utf8')) : { files: {} }

const changed = wanted.filter(f => !have.includes(f) || hash(path.join(core, f)) !== hash(path.join(parent, f)))
const removed = have.filter(f => !wanted.includes(f))

if (args.has('--check')) {
  const same = !changed.length && !removed.length
  console.log(same
    ? `core/ matches magpie-agy-native ${meta.version} (${commit.slice(0, 7)})`
    : `core/ differs from magpie-agy-native ${meta.version} (${commit.slice(0, 7)}): ${changed.length} to update, ${removed.length} to remove`)
  if (recorded.commit) console.log(`last synced from ${recorded.commit.slice(0, 7)} at ${recorded.syncedAt}`)
  process.exit(same ? 0 : 1)
}

// Files changed under core/ since the last sync belong in the parent.
const edited = have.filter(f => recorded.files[f] && hash(path.join(core, f)) !== recorded.files[f])
const added = have.filter(f => !recorded.files[f])
if (Object.keys(recorded.files).length && (edited.length || added.length)) {
  fail(`core/ was changed here (${[...edited, ...added].join(', ')}). Make the change in magpie-agy-native, commit it, then sync.`)
}
if (dirty.length && !args.has('--allow-dirty')) {
  fail(`magpie-agy-native has uncommitted core changes (${dirty.join(', ')}). Commit them first, or pass --allow-dirty.`)
}

for (const f of removed) fs.rmSync(path.join(core, f))
for (const f of changed) {
  fs.mkdirSync(path.dirname(path.join(core, f)), { recursive: true })
  fs.copyFileSync(path.join(parent, f), path.join(core, f))
}
fs.writeFileSync(sourceFile, JSON.stringify({
  from: 'magpie-agy-native',
  version: meta.version,
  commit,
  dirty,
  syncedAt: new Date().toISOString(),
  files: Object.fromEntries(wanted.map(f => [f, hash(path.join(core, f))])),
}, null, 2) + '\n')
console.log(`core/ ← magpie-agy-native ${meta.version} (${commit.slice(0, 7)})${dirty.length ? ' with uncommitted changes' : ''}: ` +
  `${changed.length} updated, ${removed.length} removed, ${wanted.length} in all`)
