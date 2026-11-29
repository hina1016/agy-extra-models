// `setup` and `add`: questions and answers, not a full-screen interface. setup asks
// for the endpoint and its key, then both pick models: what the endpoint says about
// each comes first, the user is asked for the rest with models.dev's public figures
// offered, each model is checked (doctor.mjs), and only models that pass go in.
import fs from 'node:fs'
import { NAME } from '../core/lib/paths.mjs'
import { LEVEL, normalizeEndpoint, readConfig, saveConfig } from './config.mjs'
import { keyProblem } from './keychain.mjs'
import { FIELDS, publicFigures } from './metadata.mjs'
import { NAMES, render } from './report.mjs'
import { conflictOf, startUp } from './manage.mjs'

const T = {
  zh: {
    macOnly: '目前只支持 macOS。',
    badConfig: error => `配置文件读不出来：${error}\n改好它，或者删掉它重新 setup。`,
    intro: `${NAME} 会把你自备端点上的模型加进 Antigravity 的模型列表。先填端点地址和 key，再选模型。`,
    askEndpoint: before => (before ? `端点地址（回车沿用 ${before}）：` : '端点地址（/v1beta 前面那部分，比如 https://gateway.example.com）：'),
    badEndpoint: '这不是一个 http(s) 地址，请重新填。',
    plainHttp: '注意：这个地址不是 https，key 会明文经过网络。',
    replacing: (old, n) => `换了端点：原来 ${old} 上的 ${n} 个模型会换成这次选的。`,
    askKey: kept => (kept ? 'key（输入时不显示；回车沿用钥匙串里的那个）：' : 'key（输入时不显示，粘贴后回车）：'),
    keyRead: n => `读到 ${n} 个字符。`,
    badKey: problem => ({ empty: '没有读到 key。', chars: 'key 里只能有可打印的 ASCII 字符，不能有空格：请检查是不是多粘贴了东西。', short: 'key 太短了，请检查是不是没粘贴完整。' })[problem],
    keyFile: file => `读不出 ${file}。`,
    listing: endpoint => `正在读取 ${endpoint} 的模型列表…`,
    keyRefused: '端点拒绝了这个 key（HTTP 401/403）。',
    found: n => `端点上有 ${n} 个模型：`,
    added: '（已添加）',
    pick: '要添加哪些？填编号或模型 id，用空格或逗号隔开，可以写 3-5：',
    pickOrKeep: '要添加哪些？填编号或模型 id；回车只保留已添加的：',
    badPick: '没看懂，请填列表里的编号或模型 id。',
    noList: (g, o) => `端点没给出模型列表（Gemini 列表：${g}；OpenAI 列表：${o}）。`,
    emptyList: '空的',
    colon: '：',
    typeIds: '请直接填模型 id，用空格或逗号隔开：',
    publicNote: '端点没报的数值，可以用 models.dev 的公开数据（回车采用），但它不一定和你的端点完全一致。',
    devOffline: why => `models.dev 暂时读不到（${why}），端点没报的数值需要你自己填。`,
    devStale: '用的是之前保存的 models.dev 数据。',
    labels: { context: '窗口', output: '最大输出', levels: '档位', images: '图片输入' },
    fromEndpoint: '（端点报的）',
    fromDev: '（models.dev 的公开数据）',
    fromYou: '（你填的）',
    ask: (label, offer) => (offer !== undefined ? `  ${label}：端点没报，models.dev 是 ${offer}。回车采用，或者自己填：` : `  ${label}：端点没报，models.dev 也没有。请填：`),
    askOptional: (label, offer) => (offer !== undefined ? `  ${label}：端点没报，models.dev 是 ${offer}。回车采用，或者自己填（填 - 表示不设）：` : `  ${label}：端点没报，models.dev 也没有。填一个数，或者回车不设（由端点决定）：`),
    askLevels: offer => (offer !== undefined ? `  档位：端点没报，models.dev 是 ${offer.length ? offer.join(', ') : '没有档位'}。回车采用，或者自己填（逗号隔开，填 - 表示没有档位）：` : '  档位：端点没报，models.dev 也没有。填档位名（逗号隔开，比如 low, high），或者回车表示没有档位：'),
    contextNeeded: '  窗口必须填：Antigravity 按它决定什么时候压缩对话。',
    badNumber: '  请填一个正整数，可以写 200K、1M。',
    badLevels: '  档位名只能有小写字母、数字、- 和 _。',
    tookDev: value => `  → 用 models.dev 的公开数据：${value}`,
    noLevels: '没有档位',
    imagesLine: (value, from) => `  图片输入：${value ? '支持' : '不支持'}${from}`,
    checking: id => `正在检查 ${id}（会花一点额度）…`,
    notAdded: (id, names) => `✗ ${id} 不添加：${names.join('、')}不通过。`,
    dropLevels: levels => `  被拒的档位不放进选择器：${levels.join(', ')}`,
    keepLevels: '  各档位的思考量没有差别，档位可能不起作用。仍然分档位列出吗？[y/N] ',
    oneEntry: '  只列一个条目，不分档位。',
    willAdd: id => `✓ ${id} 可以添加。`,
    nothing: '没有可以添加的模型，什么都没有改。',
    saved: (n, file) => `已写入配置：${n} 个模型（${file}）。`,
    keyStored: service => `key 已存进钥匙串（项目名 ${service}）。`,
    needSetup: '还没有配置，请先运行 agy-extra-models setup。',
    noKey: service => `钥匙串里没有 key（项目名 ${service}），请重新运行 agy-extra-models setup。`,
    keyUnreadable: error => `读不出钥匙串里的 key：${error}`,
    addedNote: '重启 Antigravity 后生效；agy 要新开一个终端。',
    yes: /^(y|yes|是|好|对)/i,
  },
  en: {
    macOnly: 'Only macOS is supported for now.',
    badConfig: error => `The configuration can't be read: ${error}\nFix it, or delete it and run setup again.`,
    intro: `${NAME} adds the models on an endpoint you bring to Antigravity's model list. First the endpoint's address and key, then the models.`,
    askEndpoint: before => (before ? `Endpoint address (Enter keeps ${before}): ` : 'Endpoint address (the part in front of /v1beta, such as https://gateway.example.com): '),
    badEndpoint: "That's not an http(s) address; please try again.",
    plainHttp: "Note: this address isn't https, so the key crosses the network in the clear.",
    replacing: (old, n) => `A new endpoint: the ${n} models of ${old} are replaced by the ones picked now.`,
    askKey: kept => (kept ? "Key (not shown as you type; Enter keeps the one in the keychain): " : 'Key (not shown as you type; paste it and press Enter): '),
    keyRead: n => `Read ${n} characters.`,
    badKey: problem => ({ empty: 'No key was read.', chars: 'A key holds printable ASCII only, with no spaces: check that nothing else was pasted along.', short: 'That key is too short: check that all of it was pasted.' })[problem],
    keyFile: file => `Can't read ${file}.`,
    listing: endpoint => `Reading the model list of ${endpoint}…`,
    keyRefused: 'The endpoint refused the key (HTTP 401/403).',
    found: n => `The endpoint has ${n} models:`,
    added: ' (added)',
    pick: 'Which to add? Numbers or model ids, separated by spaces or commas; 3-5 works too: ',
    pickOrKeep: 'Which to add? Numbers or model ids; Enter keeps only the ones added before: ',
    badPick: "Didn't get that: use the numbers or model ids from the list.",
    noList: (g, o) => `The endpoint gave no model list (Gemini list: ${g}; OpenAI list: ${o}).`,
    emptyList: 'empty',
    colon: ': ',
    typeIds: 'Type the model ids, separated by spaces or commas: ',
    publicNote: "For figures the endpoint doesn't report, models.dev's public figures can be used (press Enter), but they may not match your endpoint exactly.",
    devOffline: why => `models.dev can't be reached right now (${why}): figures the endpoint doesn't report need typing in.`,
    devStale: 'Using an earlier copy of models.dev.',
    labels: { context: 'Window', output: 'Maximum output', levels: 'Levels', images: 'Image input' },
    fromEndpoint: ' (from the endpoint)',
    fromDev: " (models.dev's public figure)",
    fromYou: ' (typed in)',
    ask: (label, offer) => (offer !== undefined ? `  ${label}: not reported; models.dev says ${offer}. Enter takes it, or type your own: ` : `  ${label}: not reported, and not on models.dev. Please type it: `),
    askOptional: (label, offer) => (offer !== undefined ? `  ${label}: not reported; models.dev says ${offer}. Enter takes it, or type your own (- for none): ` : `  ${label}: not reported, and not on models.dev. Type a number, or press Enter to leave it to the endpoint: `),
    askLevels: offer => (offer !== undefined ? `  Levels: not reported; models.dev says ${offer.length ? offer.join(', ') : 'no levels'}. Enter takes it, or type your own (comma-separated, - for no levels): ` : '  Levels: not reported, and not on models.dev. Type level names (comma-separated, such as low, high), or press Enter for no levels: '),
    contextNeeded: '  The window is needed: Antigravity compacts a conversation by it.',
    badNumber: '  Please type a whole number; 200K and 1M work too.',
    badLevels: '  Level names hold lowercase letters, digits, - and _ only.',
    tookDev: value => `  → models.dev's public figure: ${value}`,
    noLevels: 'no levels',
    imagesLine: (value, from) => `  Image input: ${value ? 'yes' : 'no'}${from}`,
    checking: id => `Checking ${id} (this uses a little quota)…`,
    notAdded: (id, names) => `✗ ${id} is not added: ${names.join(', ')} failed.`,
    dropLevels: levels => `  Refused levels stay out of the picker: ${levels.join(', ')}`,
    keepLevels: '  The levels made no difference to the thinking: they may do nothing. List them as separate entries anyway? [y/N] ',
    oneEntry: '  One entry, without levels.',
    willAdd: id => `✓ ${id} can be added.`,
    nothing: 'No model can be added; nothing was changed.',
    saved: (n, file) => `Configuration written: ${n} models (${file}).`,
    keyStored: service => `Key stored in the keychain (item ${service}).`,
    needSetup: 'Not set up yet: run agy-extra-models setup first.',
    noKey: service => `No key in the keychain (item ${service}): run agy-extra-models setup again.`,
    keyUnreadable: error => `Can't read the key from the keychain: ${error}`,
    addedNote: 'It takes effect once Antigravity is restarted; for agy, open a new terminal.',
    yes: /^(y|yes)/i,
  },
}

// 1048576, 1,048,576, 1M, 1.5m, 200K, 200k. K and M are thousands and millions.
export function parseTokens(text) {
  const m = /^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(String(text).trim().replace(/[,_，]/g, ''))
  if (!m) return undefined
  const n = Math.round(Number(m[1]) * ({ k: 1000, m: 1000000 }[m[2].toLowerCase()] || 1))
  return Number.isInteger(n) && n > 0 ? n : undefined
}

const compact = n => (n >= 1e6 ? `${+(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}K` : String(n))

function describe(m) {
  const bits = []
  if (m.context) bits.push(`${compact(m.context)}`)
  if (m.output) bits.push(`↑${compact(m.output)}`)
  if (m.levels?.length) bits.push(m.levels.join('/'))
  return bits.length ? `  ${bits.join(' · ')}` : ''
}

// The ids a pick names: numbers and ranges from the list, or ids as they are.
export function parsePick(answer, listed) {
  const ids = []
  for (const token of String(answer).split(/[\s,，、]+/).filter(Boolean)) {
    const range = /^(\d+)-(\d+)$/.exec(token)
    if (range) {
      const [a, b] = [Number(range[1]), Number(range[2])]
      if (a < 1 || b > listed.length || a > b) return undefined
      for (let i = a; i <= b; i++) ids.push(listed[i - 1].id)
    } else if (/^\d+$/.test(token)) {
      const i = Number(token)
      if (i < 1 || i > listed.length) return undefined
      ids.push(listed[i - 1].id)
    } else ids.push(token)
  }
  return [...new Set(ids)]
}

async function confirm(ctx, question) {
  return T[ctx.io.lang].yes.test((await ctx.io.ask(question)).trim())
}

async function askEndpoint(ctx, before) {
  const t = T[ctx.io.lang]
  for (;;) {
    const answer = (await ctx.io.ask(t.askEndpoint(before))).trim()
    const endpoint = normalizeEndpoint(answer || before || '')
    if (endpoint) return endpoint
    ctx.io.out(t.badEndpoint)
  }
}

async function askKey(ctx, kept) {
  const t = T[ctx.io.lang]
  for (;;) {
    const answer = (await ctx.io.ask(t.askKey(Boolean(kept)), { hidden: true })).trim()
    if (!answer && kept) return { key: kept, fresh: false }
    const problem = keyProblem(answer)
    if (!problem) {
      ctx.io.out(t.keyRead(answer.length))
      return { key: answer, fresh: true }
    }
    ctx.io.out(t.badKey(problem))
  }
}

async function askNumber(ctx, label, offer, { required }) {
  const t = T[ctx.io.lang]
  for (;;) {
    const answer = (await ctx.io.ask(required ? t.ask(label, offer) : t.askOptional(label, offer))).trim()
    if (!answer) {
      if (offer !== undefined) {
        ctx.io.out(t.tookDev(offer))
        return { value: offer, from: 'models.dev' }
      }
      if (!required) return { value: undefined }
      ctx.io.out(t.contextNeeded)
      continue
    }
    if (!required && answer === '-') return { value: undefined }
    const value = parseTokens(answer)
    if (value) return { value, from: 'you' }
    ctx.io.out(t.badNumber)
  }
}

async function askLevels(ctx, offer) {
  const t = T[ctx.io.lang]
  for (;;) {
    const answer = (await ctx.io.ask(t.askLevels(offer))).trim()
    if (!answer) {
      if (offer !== undefined) {
        ctx.io.out(t.tookDev(offer.length ? offer.join(', ') : t.noLevels))
        return { value: offer, from: 'models.dev' }
      }
      return { value: [] }
    }
    if (answer === '-') return { value: [], from: 'you' }
    const levels = [...new Set(answer.toLowerCase().split(/[\s,，、]+/).filter(Boolean))]
    if (levels.every(l => LEVEL.test(l))) return { value: levels, from: 'you' }
    ctx.io.out(t.badLevels)
  }
}

// One model's figures: the endpoint's, then the user's answers, models.dev's offered.
async function figuresFor(ctx, listed, dev) {
  const t = T[ctx.io.lang]
  const pub = dev?.models ? publicFigures(dev.models, listed.id) : undefined
  const model = { id: listed.id, name: listed.name || pub?.name || listed.id, from: {} }
  ctx.io.out(`\n${listed.id}${model.name !== listed.id ? ` · ${model.name}` : ''}`)
  for (const field of ['context', 'output']) {
    const label = t.labels[field]
    if (listed[field] !== undefined) {
      model[field] = listed[field]
      model.from[field] = 'endpoint'
      ctx.io.out(`  ${label}${t.colon}${listed[field]}${t.fromEndpoint}`)
      continue
    }
    const { value, from } = await askNumber(ctx, label, pub?.[field], { required: field === 'context' })
    if (value !== undefined) {
      model[field] = value
      model.from[field] = from
    }
  }
  if (listed.levels !== undefined) {
    model.levels = listed.levels
    model.from.levels = 'endpoint'
    ctx.io.out(`  ${t.labels.levels}${t.colon}${listed.levels.length ? listed.levels.join(', ') : t.noLevels}${t.fromEndpoint}`)
  } else {
    const { value, from } = await askLevels(ctx, pub?.levels)
    model.levels = value
    if (from) model.from.levels = from
  }
  if (listed.images !== undefined) {
    model.images = listed.images
    model.from.images = 'endpoint'
  } else if (pub?.images !== undefined) {
    model.images = pub.images
    model.from.images = 'models.dev'
  } else model.images = false
  ctx.io.out(t.imagesLine(model.images, model.from.images === 'endpoint' ? t.fromEndpoint : model.from.images === 'models.dev' ? t.fromDev : ''))
  return model
}

// Picks models from the endpoint, fills in their figures and checks them. The
// models that can go in, with the time they were checked.
async function chooseModels(ctx, { endpoint, key, listed, existing, flags }) {
  const t = T[ctx.io.lang]
  const { io } = ctx
  let ids = flags.models?.length ? flags.models : undefined
  if (!ids && listed.models.length) {
    io.out(t.found(listed.models.length))
    listed.models.forEach((m, i) => io.out(`  ${String(i + 1).padStart(3)}  ${m.id}${describe(m)}${existing.has(m.id) ? t.added : ''}`))
    for (;;) {
      const answer = await io.ask(existing.size ? t.pickOrKeep : t.pick)
      if (!answer.trim() && existing.size) return []
      ids = parsePick(answer, listed.models)
      if (ids?.length) break
      io.out(t.badPick)
    }
  } else if (!ids) {
    const why = r => (r.error ? `${r.status ? `HTTP ${r.status} ` : ''}${r.error}` : t.emptyList)
    io.out(t.noList(why(listed.gemini), why(listed.openai)))
    for (;;) {
      ids = (await io.ask(t.typeIds)).split(/[\s,，、]+/).filter(Boolean)
      if (ids.length) break
    }
  }
  const byId = new Map(listed.models.map(m => [m.id, m]))
  const wanted = ids.map(id => byId.get(id) || { id })
  let dev
  if (wanted.some(m => FIELDS.some(f => m[f] === undefined))) {
    dev = await ctx.loadModelsDev()
    io.out(dev.error ? t.devOffline(dev.error) : t.publicNote)
    if (dev.stale) io.out(t.devStale)
  }
  const chosen = []
  for (const listedModel of wanted) {
    const model = await figuresFor(ctx, listedModel, dev)
    io.out(t.checking(model.id))
    const report = await ctx.checkModel({ endpoint, key, model: model.id, levels: model.levels })
    io.out(render(report, io.lang, { verdict: false, indent: '  ' }))
    if (!report.usable) {
      io.out(t.notAdded(model.id, report.failed.map(id => NAMES[io.lang][id])))
      continue
    }
    const levels = report.results.levels
    if (levels?.refused?.length) {
      const refused = levels.refused.map(r => r.level)
      model.levels = model.levels.filter(l => !refused.includes(l))
      io.out(t.dropLevels(refused))
    }
    if (levels?.same && model.levels.length > 1 && !(await confirm(ctx, t.keepLevels))) {
      model.levels = []
      model.from.levels = 'you'
      io.out(t.oneEntry)
    }
    model.checked = ctx.now().toISOString()
    io.out(t.willAdd(model.id))
    chosen.push(model)
  }
  return chosen
}

function merged(before, added) {
  const ids = new Set(added.map(m => m.id))
  return [...before.filter(m => !ids.has(m.id)), ...added]
}

function keyFromFile(ctx, file) {
  try {
    return fs.readFileSync(file, 'utf8').trim()
  } catch {
    ctx.io.err(T[ctx.io.lang].keyFile(file))
    return undefined
  }
}

export async function setup(ctx, flags = {}) {
  const { io, places } = ctx
  const t = T[io.lang]
  if (ctx.platform !== 'darwin') {
    io.err(t.macOnly)
    return 1
  }
  const current = readConfig(places)
  if (current.error) {
    io.err(t.badConfig(current.error))
    return 1
  }
  const before = current.config
  const blocked = await conflictOf(ctx, before?.port)
  if (blocked) {
    io.err(blocked)
    return 1
  }
  io.out(t.intro)
  const endpoint = flags.endpoint !== undefined ? normalizeEndpoint(flags.endpoint) : await askEndpoint(ctx, before?.endpoint)
  if (!endpoint) {
    io.err(t.badEndpoint)
    return 2
  }
  if (new URL(endpoint).protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint).hostname)) io.out(t.plainHttp)
  const same = before?.endpoint === endpoint
  if (before?.models.length && !same) io.out(t.replacing(before.endpoint, before.models.length))
  const stored = ctx.keychain.read(places.service)
  let key
  let fresh
  let listed
  for (let attempt = 0; ; attempt++) {
    if (flags.keyFile) {
      key = keyFromFile(ctx, flags.keyFile)
      if (!key) return 2
      const problem = keyProblem(key)
      if (problem) {
        io.err(t.badKey(problem))
        return 2
      }
      fresh = key !== stored.key
    } else ({ key, fresh } = await askKey(ctx, attempt === 0 ? stored.key : undefined))
    io.out(t.listing(endpoint))
    listed = await ctx.listModels({ endpoint, key })
    if (!listed.refused) break
    io.out(t.keyRefused)
    if (flags.keyFile || attempt >= 2) return 1
  }
  const existing = new Set(same ? before.models.map(m => m.id) : [])
  const added = await chooseModels(ctx, { endpoint, key, listed, existing, flags })
  const models = same ? merged(before.models, added) : added
  if (!models.length) {
    io.out(t.nothing)
    return 1
  }
  if (fresh) {
    ctx.keychain.store(places.service, key)
    io.out(t.keyStored(places.service))
  }
  const config = saveConfig(places, {
    ...(before || {}),
    endpoint,
    on: true,
    models,
    keyStamp: fresh || !before?.keyStamp ? ctx.now().toISOString() : before.keyStamp,
  })
  io.out(t.saved(config.models.length, places.config))
  return startUp(ctx, config)
}

export async function add(ctx, flags = {}) {
  const { io, places } = ctx
  const t = T[io.lang]
  const current = readConfig(places)
  if (current.error) {
    io.err(t.badConfig(current.error))
    return 1
  }
  if (current.missing) {
    io.err(t.needSetup)
    return 1
  }
  const before = current.config
  const stored = ctx.keychain.read(places.service)
  if (!stored.key) {
    io.err(stored.missing ? t.noKey(places.service) : t.keyUnreadable(stored.error))
    return 1
  }
  io.out(t.listing(before.endpoint))
  const listed = await ctx.listModels({ endpoint: before.endpoint, key: stored.key })
  if (listed.refused) {
    io.err(t.keyRefused)
    return 1
  }
  const added = await chooseModels(ctx, { endpoint: before.endpoint, key: stored.key, listed, existing: new Set(before.models.map(m => m.id)), flags })
  if (!added.length) {
    io.out(t.nothing)
    return 1
  }
  const config = saveConfig(places, { ...before, models: merged(before.models, added) })
  io.out(t.saved(config.models.length, places.config))
  io.out(t.addedNote)
  return 0
}
