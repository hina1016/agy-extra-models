// on, off, status, remove and uninstall, and what setup does once the configuration
// is written: load the LaunchAgent and wait for the endpoint to come up.
import fs from 'node:fs'
import path from 'node:path'
import { NAME, MAGPIE_NAME, VERSION, DEFAULT_PORT, HEALTH_PATH, EXIT_PATH, readJSON, writeJSON } from '../core/lib/paths.mjs'
import { BEGIN, allProfiles, applyBlock } from '../core/lib/shell.mjs'
import { askLocal } from '../core/lib/local.mjs'
import { readConfig, saveConfig } from './config.mjs'

// The first line of magpie-agy-native's own block, as its lib/shell.mjs writes it
// (the same in every version since 0.1.8).
const MAGPIE_BEGIN = '# >>> magpie agy-native >>>'
// Everything of ours in the data folder, for uninstall to delete by name.
const OUR_FILES = ['config.json', 'state.json', 'options.json', 'control.token', 'daemon.pid', 'daemon.log', 'daemon.log.1',
  'supervisor.log', 'placeholders.json', 'slots.json', 'signature-vault.json', 'successor.lock', 'models.dev.json']

const T = {
  zh: {
    magpieHolds: port => `127.0.0.1:${port} 被 magpie-agy-native 的端点占着：请先在 magpie 的 Agents 页面关掉它那一行，两者不能同时开。`,
    portTaken: port => `127.0.0.1:${port} 被别的程序占着：请在配置文件里把 port 改成别的端口。`,
    loaded: (label, atLogin) => (atLogin ? `已装好开机自启的看护进程（${label}），正在启动本地端点…` : `已启动看护进程（${label}；数据目录不是默认的，所以不随登录启动），正在启动本地端点…`),
    running: label => `看护进程（${label}）已在运行，它会自己读取新的配置…`,
    notUp: log => `本地端点还没起来。稍后用 agy-extra-models status 看看，日志在 ${log}。`,
    up: (version, port, n) => `本地端点 ${version} 已在 127.0.0.1:${port} 运行，带着 ${n} 个模型。`,
    block: files => `已在 ${files.join('、')} 里写入本项目的那段代码。`,
    noBlock: 'shell 配置里还没有本项目的那段代码，稍后用 agy-extra-models status 看看。',
    shellOff: '配置里 shell 是 off，没有写 shell 配置：Antigravity 要你自己设置 CLOUD_CODE_URL 才会经过本地端点。',
    magpieBlock: files => `注意：${files.join('、')} 里还有 magpie-agy-native 的代码段，请在 magpie 里关掉它那一行。`,
    restart: '重启 Antigravity，你的模型就会排在 Google 模型后面；用 agy 的话，新开一个终端。',
    needSetup: '还没有配置，请先运行 agy-extra-models setup。',
    badConfig: error => `配置文件读不出来：${error}`,
    noKey: service => `钥匙串里没有 key（项目名 ${service}），请重新运行 agy-extra-models setup。`,
    off: '已关掉：开机不再启动。',
    offAfter: '重启 Antigravity 就回到直连 Google；agy 要新开终端。已经开着的 Antigravity 仍由本地端点服务，它闲置 10 分钟后会自己退出。',
    blocksOut: files => `已从 ${files.join('、')} 删掉本项目的那段代码。`,
    unknown: ids => `配置里没有这些模型：${ids.join('、')}`,
    removed: (ids, n) => `已删掉 ${ids.join('、')}，还剩 ${n} 个模型。`,
    removeWhich: '要删掉哪些模型？用法：agy-extra-models remove <模型 id> …',
    restartNote: '重启 Antigravity 后生效；agy 要新开一个终端。',
    uninstallAsk: `这会关掉 ${NAME}，并删掉钥匙串里的 key。继续吗？[y/N] `,
    cancelled: '没有改动。',
    keyDeleted: '已删掉钥匙串里的 key。',
    noKeyThere: '钥匙串里本来就没有 key。',
    wipeAsk: dir => `也删掉数据目录 ${dir} 吗？里面有配置、日志和 shell 配置的备份。删掉的话，本地端点会马上退出，已经开着的 Antigravity 要重启才能连上 Google。[y/N] `,
    wiped: dir => `已删掉 ${dir} 里本项目的文件。`,
    kept: dir => `数据目录留着：${dir}`,
    uninstalled: '卸载完成。重启 Antigravity；命令本身用 npm uninstall -g agy-extra-models 删除。',
    statusTitle: `${NAME} ${VERSION}`,
    configAt: file => `配置：${file}`,
    noConfig: '还没有配置：运行 agy-extra-models setup。',
    endpointLine: url => `端点：${url}`,
    keyIn: service => `key：在钥匙串里（项目名 ${service}）`,
    keyMissing: service => `key：钥匙串里没有（项目名 ${service}）`,
    keyError: error => `key：读不出（${error}）`,
    modelsTitle: n => `模型（${n} 个）：`,
    fields: { context: '窗口', output: '最大输出', levels: '档位' },
    from: { endpoint: '端点', 'models.dev': 'models.dev', you: '你填的' },
    source: what => `（${what}）`,
    noLevels: '无',
    checkedOn: date => `检查于 ${date}`,
    switch: on => `开关：${on ? '开着' : '关着'}`,
    job: { running: pid => `看护进程：在运行（pid ${pid}）`, idle: exit => `看护进程：已加载，但没在运行${exit ? `（上次退出：${exit}）` : ''}`, none: '看护进程：没有加载' },
    endpointUp: h => `本地端点：${h.version} 在 127.0.0.1:${h.port}（pid ${h.pid}），${h.connected ? `已连接，${h.models} 个模型` : '没有连接（关着，或者没有 key）'}`,
    endpointDown: port => `本地端点：127.0.0.1:${port} 上没有在运行`,
    shellLine: files => (files.length ? `shell 配置：${files.join('、')} 里有本项目的那段代码` : 'shell 配置：没有本项目的那段代码'),
    recent: '最近的问题：',
    yes: /^(y|yes|是|好|对)/i,
  },
  en: {
    magpieHolds: port => `127.0.0.1:${port} is held by magpie-agy-native's endpoint: switch its row off on magpie's Agents page first, the two can't run at once.`,
    portTaken: port => `127.0.0.1:${port} is taken by another program: set another port in the configuration.`,
    loaded: (label, atLogin) => (atLogin ? `The supervisor that starts at login is installed (${label}); starting the local endpoint…` : `The supervisor is started (${label}; the data folder isn't the default one, so it doesn't start at login); starting the local endpoint…`),
    running: label => `The supervisor (${label}) is running and takes the new configuration by itself…`,
    notUp: log => `The local endpoint isn't up yet. Check again shortly with agy-extra-models status; the log is ${log}.`,
    up: (version, port, n) => `The local endpoint ${version} runs on 127.0.0.1:${port}, with ${n} models.`,
    block: files => `This project's block is written to ${files.join(', ')}.`,
    noBlock: "This project's block isn't in your shell profile yet; check again shortly with agy-extra-models status.",
    shellOff: "shell is off in the configuration, so no shell profile is written: Antigravity goes through the local endpoint only with CLOUD_CODE_URL set by you.",
    magpieBlock: files => `Note: ${files.join(', ')} still has magpie-agy-native's block; switch its row off in magpie.`,
    restart: "Restart Antigravity: your models then come after Google's. For agy, open a new terminal.",
    needSetup: 'Not set up yet: run agy-extra-models setup first.',
    badConfig: error => `The configuration can't be read: ${error}`,
    noKey: service => `No key in the keychain (item ${service}): run agy-extra-models setup again.`,
    off: 'Switched off: it no longer starts at login.',
    offAfter: 'Restart Antigravity to go straight to Google again; for agy, open a new terminal. An Antigravity that is open now is still served by the local endpoint, which exits by itself after 10 idle minutes.',
    blocksOut: files => `This project's block is taken out of ${files.join(', ')}.`,
    unknown: ids => `Not in the configuration: ${ids.join(', ')}`,
    removed: (ids, n) => `Removed ${ids.join(', ')}; ${n} models left.`,
    removeWhich: 'Which models? Usage: agy-extra-models remove <model id> …',
    restartNote: 'It takes effect once Antigravity is restarted; for agy, open a new terminal.',
    uninstallAsk: `This switches ${NAME} off and deletes its key from the keychain. Go on? [y/N] `,
    cancelled: 'Nothing was changed.',
    keyDeleted: 'The key is deleted from the keychain.',
    noKeyThere: 'There was no key in the keychain.',
    wipeAsk: dir => `Delete the data folder ${dir} too? It holds the configuration, the logs and the shell profile backups. If so, the local endpoint stops now, and an Antigravity that is open needs a restart to reach Google. [y/N] `,
    wiped: dir => `This project's files are deleted from ${dir}.`,
    kept: dir => `The data folder stays: ${dir}`,
    uninstalled: 'Uninstalled. Restart Antigravity; the command itself goes with npm uninstall -g agy-extra-models.',
    statusTitle: `${NAME} ${VERSION}`,
    configAt: file => `Configuration: ${file}`,
    noConfig: 'Not set up yet: run agy-extra-models setup.',
    endpointLine: url => `Endpoint: ${url}`,
    keyIn: service => `Key: in the keychain (item ${service})`,
    keyMissing: service => `Key: not in the keychain (item ${service})`,
    keyError: error => `Key: can't be read (${error})`,
    modelsTitle: n => `Models (${n}):`,
    fields: { context: 'window', output: 'max output', levels: 'levels' },
    from: { endpoint: 'endpoint', 'models.dev': 'models.dev', you: 'typed in' },
    source: what => ` (${what})`,
    noLevels: 'none',
    checkedOn: date => `checked ${date}`,
    switch: on => `Switch: ${on ? 'on' : 'off'}`,
    job: { running: pid => `Supervisor: running (pid ${pid})`, idle: exit => `Supervisor: loaded, not running${exit ? ` (last exit: ${exit})` : ''}`, none: 'Supervisor: not loaded' },
    endpointUp: h => `Local endpoint: ${h.version} on 127.0.0.1:${h.port} (pid ${h.pid}), ${h.connected ? `connected, ${h.models} models` : 'not connected (switched off, or no key)'}`,
    endpointDown: port => `Local endpoint: not running on 127.0.0.1:${port}`,
    shellLine: files => (files.length ? `Shell profile: this project's block is in ${files.join(', ')}` : "Shell profile: this project's block isn't there"),
    recent: 'Recent problems:',
    yes: /^(y|yes)/i,
  },
}

function stampOf(health) {
  try {
    return JSON.parse(health.optionsKey || '{}').keyStamp
  } catch {
    return undefined
  }
}

// Asked over node:http (askLocal), as the supervisor asks: the endpoint refuses Node's
// fetch, which adds Sec-Fetch-Mode, as a browser's request.
export async function endpointHealth(port, ask = askLocal) {
  const reply = await ask(port, HEALTH_PATH)
  if (!reply) return undefined
  if (reply.status < 200 || reply.status > 299) return { other: true }
  return reply.json && typeof reply.json === 'object' ? { ...reply.json, port } : { other: true }
}

// Asks the endpoint to stop now, and waits until it has.
export async function stopEndpoint(ctx, port) {
  let token = ''
  try {
    token = fs.readFileSync(path.join(ctx.places.dir, 'control.token'), 'utf8').trim()
  } catch {}
  await ctx.askLocal(port, EXIT_PATH, { method: 'POST', headers: { 'x-agy-native-token': token, 'content-length': '0' } })
  return ctx.waitFor(async () => !(await ctx.health(port)), 6000)
}

// Why setup or on can't go ahead on this port, or ''.
export async function conflictOf(ctx, port = DEFAULT_PORT) {
  const t = T[ctx.io.lang]
  const health = await ctx.health(port)
  if (health?.name === MAGPIE_NAME) return t.magpieHolds(port)
  if (health && health.name !== NAME) return t.portTaken(port)
  return ''
}

function profilesWith(ctx, marker) {
  return allProfiles(ctx.places.home, ctx.io.env).map(p => p.file).filter(file => {
    try {
      return fs.readFileSync(file, 'utf8').includes(marker)
    } catch {
      return false
    }
  })
}

function takeBlocksOut(ctx) {
  const changed = []
  for (const p of allProfiles(ctx.places.home, ctx.io.env)) {
    try {
      if (applyBlock(p.file, undefined, path.join(ctx.places.dir, 'backups'))) changed.push(p.file)
    } catch (error) {
      ctx.io.err(`${p.file}: ${error.message}`)
    }
  }
  return changed
}

function loadConfig(ctx) {
  const t = T[ctx.io.lang]
  const result = readConfig(ctx.places)
  if (result.error) ctx.io.err(t.badConfig(result.error))
  else if (result.missing) ctx.io.err(t.needSetup)
  return result.config
}

// Loads the LaunchAgent, which starts the supervisor, and waits for the endpoint.
export async function startUp(ctx, config) {
  const { io } = ctx
  const t = T[io.lang]
  let how
  try {
    how = ctx.launchd.install(ctx.job)
  } catch (error) {
    io.err(error.message)
    return 1
  }
  io.out(how === 'running' ? t.running(ctx.job.label) : t.loaded(ctx.job.label, ctx.places.standard))
  // Up with this configuration's key: after a new key, that is the endpoint the old
  // one hands over to.
  const up = await ctx.waitFor(async () => {
    const health = await ctx.health(config.port)
    return health?.name === NAME && health.connected && stampOf(health) === config.keyStamp ? health : undefined
  }, 15000)
  if (!up) {
    io.out(t.notUp(path.join(ctx.places.dir, 'daemon.log')))
    return 1
  }
  io.out(t.up(up.version, config.port, up.models))
  if (config.shell === 'off') io.out(t.shellOff)
  else {
    const files = await ctx.waitFor(() => {
      const found = profilesWith(ctx, BEGIN)
      return found.length ? found : undefined
    }, 5000)
    io.out(files ? t.block(files) : t.noBlock)
  }
  const magpie = profilesWith(ctx, MAGPIE_BEGIN)
  if (magpie.length) io.out(t.magpieBlock(magpie))
  io.out(t.restart)
  return 0
}

export async function on(ctx) {
  const t = T[ctx.io.lang]
  const config = loadConfig(ctx)
  if (!config) return 1
  const stored = ctx.keychain.read(ctx.places.service)
  if (!stored.key) {
    ctx.io.err(stored.missing ? t.noKey(ctx.places.service) : stored.error)
    return 1
  }
  const blocked = await conflictOf(ctx, config.port)
  if (blocked) {
    ctx.io.err(blocked)
    return 1
  }
  return startUp(ctx, saveConfig(ctx.places, { ...config, on: true }))
}

function switchOff(ctx) {
  const result = readConfig(ctx.places)
  if (result.config) saveConfig(ctx.places, { ...result.config, on: false })
  else {
    // a configuration that can't be read still gets switched off
    const state = readJSON(ctx.places.state, null)
    if (state) writeJSON(ctx.places.state, { ...state, enabled: false })
  }
  const changed = takeBlocksOut(ctx)
  ctx.launchd.remove(ctx.job)
  return changed
}

export async function off(ctx) {
  const t = T[ctx.io.lang]
  const changed = switchOff(ctx)
  ctx.io.out(t.off)
  if (changed.length) ctx.io.out(t.blocksOut(changed))
  ctx.io.out(t.offAfter)
  return 0
}

export async function remove(ctx, ids) {
  const t = T[ctx.io.lang]
  if (!ids.length) {
    ctx.io.err(t.removeWhich)
    return 2
  }
  const config = loadConfig(ctx)
  if (!config) return 1
  const unknown = ids.filter(id => !config.models.some(m => m.id === id))
  if (unknown.length) ctx.io.err(t.unknown(unknown))
  const gone = ids.filter(id => !unknown.includes(id))
  if (!gone.length) return 1
  const saved = saveConfig(ctx.places, { ...config, models: config.models.filter(m => !gone.includes(m.id)) })
  ctx.io.out(t.removed(gone, saved.models.length))
  ctx.io.out(t.restartNote)
  return unknown.length ? 1 : 0
}

async function confirm(ctx, question) {
  return T[ctx.io.lang].yes.test((await ctx.io.ask(question)).trim())
}

export async function uninstall(ctx, flags = {}) {
  const { io, places } = ctx
  const t = T[io.lang]
  if (!flags.yes && !(await confirm(ctx, t.uninstallAsk))) {
    io.out(t.cancelled)
    return 1
  }
  const port = readConfig(places).config?.port ?? DEFAULT_PORT
  const changed = switchOff(ctx)
  io.out(t.off)
  if (changed.length) io.out(t.blocksOut(changed))
  io.out(ctx.keychain.delete(places.service) ? t.keyDeleted : t.noKeyThere)
  const wipe = flags.purge ?? (await confirm(ctx, t.wipeAsk(places.dir)))
  if (wipe) {
    if ((await ctx.health(port))?.name === NAME) await stopEndpoint(ctx, port)
    for (const file of OUR_FILES) fs.rmSync(path.join(places.dir, file), { force: true })
    fs.rmSync(path.join(places.dir, 'backups'), { recursive: true, force: true })
    try {
      fs.rmdirSync(places.dir)
    } catch {}
    io.out(t.wiped(places.dir))
  } else io.out(t.kept(places.dir))
  io.out(t.uninstalled)
  return 0
}

function recentProblems(file, count = 5) {
  let text = ''
  try {
    const size = fs.statSync(file).size
    const fd = fs.openSync(file, 'r')
    const length = Math.min(size, 64 * 1024)
    const buffer = Buffer.alloc(length)
    fs.readSync(fd, buffer, 0, length, size - length)
    fs.closeSync(fd)
    text = buffer.toString('utf8')
  } catch {
    return []
  }
  return text.split('\n').filter(line => / (error|warn) /.test(line)).slice(-count)
}

export async function status(ctx) {
  const { io, places } = ctx
  const t = T[io.lang]
  io.out(t.statusTitle)
  const result = readConfig(places)
  if (result.error) io.out(t.badConfig(result.error))
  if (result.missing) io.out(t.noConfig)
  const config = result.config
  const port = config?.port ?? DEFAULT_PORT
  if (config) {
    io.out(t.configAt(places.config))
    io.out(t.endpointLine(config.endpoint))
    const stored = ctx.keychain.read(places.service)
    io.out(stored.key ? t.keyIn(places.service) : stored.missing ? t.keyMissing(places.service) : t.keyError(stored.error))
    io.out(t.modelsTitle(config.models.length))
    for (const m of config.models) {
      const bits = ['context', 'output', 'levels'].map(field => {
        const value = field === 'levels' ? (m.levels.length ? m.levels.join(', ') : t.noLevels) : m[field] ?? '?'
        const from = m.from[field] ? t.source(t.from[m.from[field]]) : ''
        return `${t.fields[field]} ${value}${from}`
      })
      if (m.checked) bits.push(t.checkedOn(m.checked.slice(0, 10)))
      io.out(`  ${m.id}  ${bits.join(' · ')}`)
    }
    io.out(t.switch(config.on))
  }
  const job = ctx.launchd.state(ctx.job)
  io.out(job.loaded ? (job.pid ? t.job.running(job.pid) : t.job.idle(job.lastExit)) : t.job.none)
  const health = await ctx.health(port)
  if (health?.name === NAME) io.out(t.endpointUp(health))
  else if (health?.name === MAGPIE_NAME) io.out(t.magpieHolds(port))
  else if (health) io.out(t.portTaken(port))
  else io.out(t.endpointDown(port))
  io.out(t.shellLine(profilesWith(ctx, BEGIN)))
  const magpie = profilesWith(ctx, MAGPIE_BEGIN)
  if (magpie.length) io.out(t.magpieBlock(magpie))
  const problems = recentProblems(places.log)
  if (problems.length) {
    io.out(t.recent)
    for (const line of problems) io.out(`  ${line}`)
  }
  return 0
}
