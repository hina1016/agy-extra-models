// The marked block in the user's shell profiles that points Antigravity at the
// plugin's endpoint.
//
// Antigravity's app starts its language server with the environment of the user's
// login shell, read again at every start (`$SHELL -ilc env`, with
// ANTIGRAVITY_RESOLVING_ENVIRONMENT=1 set), so CLOUD_CODE_URL set there reaches it
// without touching the app. The block sets it only while the endpoint answers: with
// the endpoint down, Antigravity goes straight to Google as before.
import fs from 'node:fs'
import path from 'node:path'

export const BEGIN = '# >>> magpie agy-native >>>'
export const END = '# <<< magpie agy-native <<<'
const NOTE = [
  '# Added by the magpie plugin magpie-agy-native, and taken out when its row is switched off:',
  "# Antigravity and agy reach Google through its local endpoint, which adds magpie's models to their list.",
]

export function blockFor(kind, port, scope = 'all') {
  const url = `http://127.0.0.1:${port}`
  const health = `${url}/__agy-native/health`
  if (kind === 'fish') {
    const guard = scope === 'app' ? 'set -q ANTIGRAVITY_RESOLVING_ENVIRONMENT; and ' : ''
    return [BEGIN, ...NOTE,
      `if ${guard}command -q curl; and curl -fsS -m 1 -o /dev/null ${health} 2>/dev/null`,
      `    set -gx CLOUD_CODE_URL ${url}`,
      'end', END, ''].join('\n')
  }
  const guard = scope === 'app' ? '[ -n "$ANTIGRAVITY_RESOLVING_ENVIRONMENT" ] && ' : ''
  return [BEGIN, ...NOTE,
    `if ${guard}command -v curl >/dev/null 2>&1 && curl -fsS -m 1 -o /dev/null ${health} 2>/dev/null; then`,
    `  export CLOUD_CODE_URL=${url}`,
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

export function withoutBlock(text) {
  const lines = text.split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() !== BEGIN) {
      out.push(lines[i])
      continue
    }
    const end = lines.findIndex((line, j) => j > i && line.trim() === END)
    if (end < 0) {
      out.push(lines[i])
      continue
    }
    // the blank line the block was written after goes with it
    if (out.length && out[out.length - 1] === '') out.pop()
    i = end
  }
  return out.join('\n')
}

export function withBlock(text, block) {
  const base = withoutBlock(text)
  if (!block) return base
  const trimmed = base.replace(/\n*$/, '')
  return (trimmed ? trimmed + '\n\n' : '') + block
}

// Writes the block into a profile, or takes it out (block undefined). A profile that
// is a link is written where it points. The first change of a file is backed up.
export function applyBlock(file, block, backupDir) {
  let real = file
  try {
    real = fs.realpathSync(file)
  } catch {}
  let before = ''
  let mode = 0o644
  try {
    before = fs.readFileSync(real, 'utf8')
    mode = fs.statSync(real).mode & 0o777
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    if (!block) return false
  }
  const after = withBlock(before, block)
  if (after === before) return false
  if (backupDir && before) {
    const name = `${path.basename(real).replace(/^\.+/, '')}.${path.basename(path.dirname(real))}.before-agy-native`
    const backup = path.join(backupDir, name)
    if (!exists(backup)) {
      fs.mkdirSync(backupDir, { recursive: true })
      fs.writeFileSync(backup, before, { mode: 0o600 })
    }
  }
  fs.mkdirSync(path.dirname(real), { recursive: true })
  const tmp = `${real}.agy-native.${process.pid}.tmp`
  fs.writeFileSync(tmp, after, { mode })
  fs.renameSync(tmp, real)
  return true
}
