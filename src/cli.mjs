// The agy-extra-models command. Output follows LANG (Chinese for zh*, else English).
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { KEY_ENV, VERSION } from '../core/lib/paths.mjs'
import { askLocal } from '../core/lib/local.mjs'
import { checkModel } from './doctor.mjs'
import { languageOf, render } from './report.mjs'
import { placesOf } from './config.mjs'
import { readKey, storeKey, deleteKey } from './keychain.mjs'
import { jobOf, installJob, removeJob, jobState } from './launchd.mjs'
import { listModels, loadModelsDev } from './metadata.mjs'
import { terminalPrompter } from './prompt.mjs'
import { setup, add } from './wizard.mjs'
import { on, off, status, remove, uninstall, endpointHealth } from './manage.mjs'
import { runSupervisor } from './runner.mjs'

const HELP = {
  zh: `agy-extra-models ${VERSION}：把你自备端点上的模型追加进 Antigravity 的模型列表。

  agy-extra-models setup        填端点和 key，选模型，检查后装好开机自启
  agy-extra-models add          再加几个模型
  agy-extra-models remove <id>  删掉模型
  agy-extra-models on | off     打开、关掉
  agy-extra-models status       看现在的状态
  agy-extra-models doctor       检查一个端点的模型能不能用（不改任何配置）
  agy-extra-models uninstall    关掉，删掉 key（问你要不要删数据目录）

  选项：--lang zh|en。setup 还可以用 --endpoint <地址>、--key-file <只存着 key 的文件>、--model <模型>；
  add 可以用 --model <模型>；uninstall 可以用 --yes、--purge（连数据目录一起删）、--keep-data。`,
  en: `agy-extra-models ${VERSION}: adds the models on an endpoint you bring to Antigravity's model list.

  agy-extra-models setup        enter the endpoint and its key, pick models, check them, start at login
  agy-extra-models add          add more models
  agy-extra-models remove <id>  remove models
  agy-extra-models on | off     switch it on or off
  agy-extra-models status       show how things stand
  agy-extra-models doctor       check whether an endpoint's models can be used (changes nothing)
  agy-extra-models uninstall    switch it off and delete the key (asks about the data folder)

  Options: --lang zh|en. setup also takes --endpoint <address>, --key-file <a file holding only the key>
  and --model <model>; add takes --model <model>; uninstall takes --yes, --purge (the data folder too)
  and --keep-data.`,
}

const DOCTOR = {
  zh: {
    noKey: `没有 key：设置环境变量 ${KEY_ENV}，或用 --key-file 指定一个只存着 key 的文件`,
    help: `用法：
  agy-extra-models doctor --endpoint <地址> --model <模型> [--model <模型> …]
      [--key-file <文件>] [--levels low,high | none] [--lang zh|en] [--json]

  检查一个能接收 Gemini 格式的端点，看它的模型能不能加进 Antigravity。
  --endpoint 是 /v1beta 前面的那部分地址。key 从环境变量 ${KEY_ENV} 读，或用 --key-file。
  检查会发几个很小的请求，花一点额度；每个档位各试一次。前四项（格式、用量、工具调用、工具结果回传）不过就不能添加。`,
  },
  en: {
    noKey: `No key: set ${KEY_ENV}, or point --key-file at a file that holds only the key`,
    help: `Usage:
  agy-extra-models doctor --endpoint <address> --model <model> [--model <model> …]
      [--key-file <file>] [--levels low,high | none] [--lang zh|en] [--json]

  Checks an endpoint that takes Gemini's format, to see whether its models can go into Antigravity.
  --endpoint is the address in front of /v1beta. The key comes from ${KEY_ENV}, or --key-file.
  The checks send a few tiny requests, which use a little quota; each level is tried once. A model
  failing any of the first four (format, usage, tool calls, tool results sent back) can't be added.`,
  },
}

export { languageOf, render }

async function doctor(args, io) {
  let values
  try {
    ({ values } = parseArgs({
      args,
      options: {
        endpoint: { type: 'string' },
        model: { type: 'string', multiple: true },
        'key-file': { type: 'string' },
        levels: { type: 'string', default: 'low,high' },
        lang: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
    }))
  } catch (error) {
    io.err(error.message)
    io.err(DOCTOR[languageOf(io.env)].help)
    return 2
  }
  const lang = languageOf(io.env, values.lang)
  if (!values.endpoint || !values.model?.length) {
    io.err(DOCTOR[lang].help)
    return 2
  }
  const key = values['key-file'] ? fs.readFileSync(values['key-file'], 'utf8').trim() : (io.env[KEY_ENV] || '').trim()
  if (!key) {
    io.err(DOCTOR[lang].noKey)
    return 2
  }
  const levels = values.levels === 'none' ? [] : values.levels.split(',').map(s => s.trim()).filter(Boolean)
  const reports = []
  for (const model of values.model) {
    const report = await checkModel({ endpoint: values.endpoint, key, model, levels })
    reports.push(report)
    if (!values.json) io.out(render(report, lang))
  }
  if (values.json) io.out(JSON.stringify(reports, null, 2))
  return reports.every(report => report.usable) ? 0 : 1
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// Everything the commands reach outside this process through, so tests can stand in.
export function contextOf(io, overrides = {}) {
  const places = placesOf(io.env)
  return {
    io,
    places,
    job: jobOf(places, { env: io.env }),
    platform: process.platform,
    keychain: { read: service => readKey(service), store: (service, key) => storeKey(service, key), delete: service => deleteKey(service) },
    launchd: { install: job => installJob(job), remove: job => removeJob(job), state: job => jobState(job) },
    health: port => endpointHealth(port),
    askLocal,
    listModels: args => listModels(args),
    loadModelsDev: () => loadModelsDev({ cacheFile: path.join(places.dir, 'models.dev.json') }),
    checkModel: args => checkModel(args),
    now: () => new Date(),
    async waitFor(probe, ms) {
      const until = Date.now() + ms
      for (;;) {
        const value = await probe()
        if (value || Date.now() > until) return value
        await sleep(250)
      }
    },
    ...overrides,
  }
}

const COMMANDS = {
  setup: { options: { endpoint: { type: 'string' }, 'key-file': { type: 'string' }, model: { type: 'string', multiple: true } }, run: (ctx, v) => setup(ctx, { endpoint: v.endpoint, keyFile: v['key-file'], models: v.model }) },
  add: { options: { model: { type: 'string', multiple: true } }, run: (ctx, v) => add(ctx, { models: v.model }) },
  remove: { positionals: true, run: (ctx, v, ids) => remove(ctx, ids) },
  on: { run: ctx => on(ctx) },
  off: { run: ctx => off(ctx) },
  status: { run: ctx => status(ctx) },
  uninstall: { options: { yes: { type: 'boolean' }, purge: { type: 'boolean' }, 'keep-data': { type: 'boolean' } }, run: (ctx, v) => uninstall(ctx, { yes: v.yes, purge: v.purge ? true : v['keep-data'] ? false : undefined }) },
}

export async function main(argv, io = {}, overrides = {}) {
  io = { env: process.env, out: line => process.stdout.write(line + '\n'), err: line => process.stderr.write(line + '\n'), ...io }
  const [command, ...rest] = argv
  if (command === 'doctor') return doctor(rest, io)
  if (command === 'run') {
    const runner = runSupervisor({ env: io.env })
    const quit = () => {
      runner.stop()
      process.exit(0)
    }
    process.on('SIGTERM', quit)
    process.on('SIGINT', quit)
    return new Promise(() => {})
  }
  const spec = COMMANDS[command]
  if (!spec) {
    const help = !command || ['help', '--help', '-h'].includes(command)
    ;(help ? io.out : io.err)(HELP[languageOf(io.env)])
    return help ? 0 : 2
  }
  let parsed
  try {
    parsed = parseArgs({ args: rest, options: { lang: { type: 'string' }, ...(spec.options || {}) }, allowPositionals: Boolean(spec.positionals) })
  } catch (error) {
    io.err(error.message)
    io.err(HELP[languageOf(io.env)])
    return 2
  }
  io.lang = languageOf(io.env, parsed.values.lang)
  let prompter
  if (!io.ask) {
    prompter = terminalPrompter()
    io.ask = (question, options) => prompter.ask(question, options)
  }
  try {
    return await spec.run(contextOf(io, overrides), parsed.values, parsed.positionals)
  } catch (error) {
    io.err(error.message)
    return 1
  } finally {
    prompter?.close()
  }
}
