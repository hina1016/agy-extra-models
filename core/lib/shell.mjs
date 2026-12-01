// The marked block in the user's shell profiles that points Antigravity at the
// plugin's endpoint.
//
// Antigravity's app starts its language server with the environment of the user's
// login shell, read again at every start (`$SHELL -ilc env`, with
// ANTIGRAVITY_RESOLVING_ENVIRONMENT=1 set), so CLOUD_CODE_URL set there reaches it
// without touching the app. The block sets it only while the plugin's own endpoint
// answers on the port, as its health reply names it: with the endpoint down, or
// another program on the port, Antigravity goes straight to Google as before, and its
// Google token goes to no one else.
//
// Taking the block out puts the profile back as it was: the block is added after one
// line break and taken out with it, and a profile the plugin made is deleted again
// once nothing else is in it.
import fs from 'node:fs'
import path from 'node:path'
import { NAME, HEALTH_PATH } from './paths.mjs'

export const BEGIN = '# >>> agy-extra-models >>>'
export const END = '# <<< agy-extra-models <<<'
const NOTE = [
  '# Added by agy-extra-models, and taken out when it is switched off:',
  "# Antigravity and agy reach Google through its local endpoint, which adds your endpoint's models to their list.",
]
// In the endpoint's health reply, and in no other program's.
const MARK = `"name":"${NAME}"`

// sh: the reply is matched with `case`, not piped to grep, so a profile that sets
// pipefail doesn't make the check fail. fish has no pipefail.
export function blockFor(kind, port, scope = 'all') {
  const url = `http://127.0.0.1:${port}`
  const ask = `curl -fsS -m 1 ${url}${HEALTH_PATH} 2>/dev/null`
  if (kind === 'fish') {
    const guard = scope === 'app' ? 'set -q ANTIGRAVITY_RESOLVING_ENVIRONMENT; and ' : ''
    return [BEGIN, ...NOTE,
      `if ${guard}command -q curl; and ${ask} | grep -q '${MARK}'`,
      `    set -gx CLOUD_CODE_URL ${url}`,
      'end', END, ''].join('\n')
  }
  const guard = scope === 'app' ? '[ -n "$ANTIGRAVITY_RESOLVING_ENVIRONMENT" ] && ' : ''
  return [BEGIN, ...NOTE,
    `if ${guard}command -v curl >/dev/null 2>&1; then`,
    `  case "$(${ask})" in`,
    `    *'${MARK}'*) export CLOUD_CODE_URL=${url} ;;`,
    '  esac',
    'fi', END, ''].join('\n')
}

function exists(file) {
  try {
    fs.accessSync(file)
    return true
  } catch {
    return false
  }
}

// The profiles an interactive login shell reads, for the login shell and for any
// other shell whose profile is there.
export function profilesFor(home, loginShell = '', env = process.env) {
  const shell = path.basename(loginShell)
  const out = []
  const zshrc = path.join(env.ZDOTDIR || home, '.zshrc')
  if (shell === 'zsh' || exists(zshrc)) out.push({ file: zshrc, kind: 'sh' })
  const bashProfiles = ['.bash_profile', '.bash_login', '.profile'].map(f => path.join(home, f))
  const bash = bashProfiles.find(exists)
  if (shell === 'bash' || exists(bashProfiles[0])) out.push({ file: bash || bashProfiles[0], kind: 'sh' })
  const fish = path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'fish', 'config.fish')
  if (shell === 'fish' || exists(fish)) out.push({ file: fish, kind: 'fish' })
  return out
}

// Every profile a block may have been written to, to take it out of.
export function allProfiles(home, env = process.env) {
  return [
    { file: path.join(env.ZDOTDIR || home, '.zshrc'), kind: 'sh' },
    ...['.bash_profile', '.bash_login', '.profile', '.bashrc'].map(f => ({ file: path.join(home, f), kind: 'sh' })),
    { file: path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'fish', 'config.fish'), kind: 'fish' },
  ]
}

// Each whole block in the text, as [start, end): from the start of its BEGIN line to
// the end of its END line, line break included. A BEGIN line left without its END
// isn't part of the block that follows it.
function blockRanges(text) {
  const ranges = []
  let open = -1
  for (let start = 0; start < text.length;) {
    const lineEnd = text.indexOf('\n', start)
    const next = lineEnd < 0 ? text.length : lineEnd + 1
    const line = text.slice(start, lineEnd < 0 ? text.length : lineEnd).trim()
    if (line === BEGIN) {
      open = start
    } else if (line === END && open >= 0) {
      ranges.push([open, next])
      open = -1
    }
    start = next
  }
  return ranges
}

// The text without text[start, end), and without the line break the block was added
// after (withBlock) when nothing follows the block or that break makes an empty line.
// Anything put after the block keeps the line it is on.
function cut(text, start, end) {
  const before = text.slice(0, start)
  const after = text.slice(end)
  if (!before.endsWith('\n')) return before + after
  if (!after || before.endsWith('\n\n')) return before.slice(0, -1) + after
  return before + after
}

function pointsAt(block, port) {
  return new RegExp(`http://127\\.0\\.0\\.1:${port}(?![0-9])`).test(block)
}

// The text without the block, or with `port`, without only a block that points at
// that port.
export function withoutBlock(text, port) {
  let out = text
  for (const [start, end] of blockRanges(text).reverse()) {
    if (port === undefined || pointsAt(text.slice(start, end), port)) out = cut(out, start, end)
  }
  return out
}

// The text with the block: rewritten where it is, or added after one line break,
// which leaves an empty line before it when the text ends with a line break.
export function withBlock(text, block) {
  if (!block) return withoutBlock(text)
  const ranges = blockRanges(text)
  if (!ranges.length) return text ? `${text}\n${block}` : block
  let out = text
  for (const [start, end] of ranges.slice(1).reverse()) out = cut(out, start, end)
  const [start, end] = ranges[0]
  return out.slice(0, start) + block + out.slice(end)
}

// Writes the block into a profile, or takes it out (block undefined; with `port`, only
// a block that points at that port). A profile that is a link is written where it
// points. The first change of a file is backed up into backupDir, and a profile the
// plugin makes is marked there, so it can be deleted again once it is empty.
export function applyBlock(file, block, backupDir, { port } = {}) {
  let real = file
  try {
    real = fs.realpathSync(file)
  } catch {}
  let before = ''
  let mode = 0o644
  let made = false
  try {
    before = fs.readFileSync(real, 'utf8')
    mode = fs.statSync(real).mode & 0o777
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    if (!block) return false
    made = true
  }
  const after = block ? withBlock(before, block) : withoutBlock(before, port)
  if (after === before) return false
  const name = `${path.basename(real).replace(/^\.+/, '')}.${path.basename(path.dirname(real))}`
  const madeMark = backupDir && path.join(backupDir, `${name}.made-by-agy-native`)
  if (!block && !after && madeMark && exists(madeMark)) {
    fs.rmSync(real, { force: true })
    fs.rmSync(madeMark, { force: true })
    return true
  }
  if (backupDir && before) {
    const backup = path.join(backupDir, `${name}.before-agy-native`)
    if (!exists(backup)) {
      fs.mkdirSync(backupDir, { recursive: true })
      fs.writeFileSync(backup, before, { mode: 0o600 })
    }
  }
  if (made && madeMark) {
    fs.mkdirSync(backupDir, { recursive: true })
    fs.writeFileSync(madeMark, '', { mode: 0o600 })
  }
  fs.mkdirSync(path.dirname(real), { recursive: true })
  const tmp = `${real}.agy-native.${process.pid}.tmp`
  fs.writeFileSync(tmp, after, { mode })
  fs.renameSync(tmp, real)
  return true
}
