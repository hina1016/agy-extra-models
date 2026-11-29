// The agy-extra-models command. For now: doctor, which checks an endpoint's models
// before they are added. Output follows LANG (Chinese for zh*, else English).
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import { checkModel, ORDER } from './doctor.mjs'

const KEY_ENV = 'AGY_EXTRA_MODELS_KEY'

const NAMES = {
  zh: { format: 'Gemini 格式', usage: '用量回报', tools: '工具调用', ids: '调用 id', history: '工具结果回传', levels: '档位', thoughts: '思考内容' },
  en: { format: "Gemini's format", usage: 'Usage reports', tools: 'Tool calls', ids: 'Call ids', history: 'Tool results sent back', levels: 'Reasoning levels', thoughts: 'Thoughts' },
}
const MARKS = { pass: '✓', fail: '✗', warn: '!', skip: '–' }

const status = r => (r.http ? `HTTP ${r.http} ` : '') + (r.error || '')

const SAY = {
  zh: {
    format: { pass: r => `${r.chunks} 个分块，${r.ms} ms`, fail: r => `${status(r)}。这个地址可能只认 OpenAI 格式，需要在前面加一个能接收 Gemini 格式的网关` },
    usage: {
      pass: ({ usage: u }) => `输入 ${u.promptTokenCount ?? '?'}，输出 ${u.candidatesTokenCount ?? '?'}${u.thoughtsTokenCount ? `，思考 ${u.thoughtsTokenCount}` : ''}`,
      fail: () => '回包里没有 usageMetadata。长对话不会按时压缩，最后会超窗报错',
    },
    tools: { pass: r => `${r.calls.length} 个调用：${r.calls.join('、')}`, fail: r => `${status(r)}。Antigravity 读写文件全靠工具` },
    ids: { pass: () => '每个调用都带 id', warn: () => '有调用没带 id，一轮里有多个调用时，结果可能对应错' },
    history: {
      pass: () => '按语言服务的写法送回工具结果，端点能接着回答',
      fail: r => `${status(r)}。工具调用之后的每一轮都会出错${r.standardPasses ? '；改成标准写法（工具结果放在 user 里）就能通过，需要本项目先做这处修正' : ''}`,
    },
    levels: {
      pass: r => `${r.low.level} ${r.low.thoughts} / ${r.high.level} ${r.high.thoughts} 个思考 token`,
      warn: r => (r.refused
        ? `${r.refused.map(x => `${x.level} 被拒（${status(x)}）`).join('；')}。被拒的档位不放进选择器`
        : `${r.low.level} ${r.low.thoughts} / ${r.high.level} ${r.high.thoughts} 个思考 token，没有差别，档位可能不起作用`),
    },
    thoughts: { pass: r => `${r.count} 段思考`, warn: () => '没有返回思考内容。看不到思考过程，缓存效果可能变差' },
    skip: '跳过',
    usable: model => `${model}：可以添加`,
    unusable: (model, names) => `${model}：不能添加（${names.join('、')}不通过）`,
    noKey: `没有 key：设置环境变量 ${KEY_ENV}，或用 --key-file 指定一个只存着 key 的文件`,
    help: `用法：
  agy-extra-models doctor --endpoint <地址> --model <模型> [--model <模型> …]
      [--key-file <文件>] [--levels low,high | none] [--lang zh|en] [--json]

  检查一个能接收 Gemini 格式的端点，看它的模型能不能加进 Antigravity。
  --endpoint 是 /v1beta 前面的那部分地址。key 从环境变量 ${KEY_ENV} 读，或用 --key-file。
  检查会发几个很小的请求，花一点额度。前四项（格式、用量、工具调用、工具结果回传）不过就不能添加。`,
  },
  en: {
    format: { pass: r => `${r.chunks} chunks, ${r.ms} ms`, fail: r => `${status(r)}. The address may speak OpenAI's format only; it needs a gateway in front that takes Gemini's` },
    usage: {
      pass: ({ usage: u }) => `${u.promptTokenCount ?? '?'} in, ${u.candidatesTokenCount ?? '?'} out${u.thoughtsTokenCount ? `, ${u.thoughtsTokenCount} thinking` : ''}`,
      fail: () => 'No usageMetadata in the reply. Long conversations would not be compacted in time and would overflow the window',
    },
    tools: { pass: r => `${r.calls.length} calls: ${r.calls.join(', ')}`, fail: r => `${status(r)}. Antigravity reads and writes files through tools` },
    ids: { pass: () => 'Every call has an id', warn: () => 'Some calls have no id: with several calls in a turn, results may be matched to the wrong call' },
    history: {
      pass: () => 'Tool results sent back the way the language server sends them get an answer',
      fail: r => `${status(r)}. Every turn after a tool call would fail${r.standardPasses ? '; written the standard way (tool results in a user turn) it passes, which needs that fix in this project first' : ''}`,
    },
    levels: {
      pass: r => `${r.low.level} ${r.low.thoughts} / ${r.high.level} ${r.high.thoughts} thinking tokens`,
      warn: r => (r.refused
        ? `${r.refused.map(x => `${x.level} refused (${status(x)})`).join('; ')}. Refused levels stay out of the picker`
        : `${r.low.level} ${r.low.thoughts} / ${r.high.level} ${r.high.thoughts} thinking tokens, no difference: the levels may do nothing`),
    },
    thoughts: { pass: r => `${r.count} thought parts`, warn: () => "No thoughts returned. The model's reasoning isn't shown, and caching may suffer" },
    skip: 'skipped',
    usable: model => `${model}: can be added`,
    unusable: (model, names) => `${model}: can't be added (${names.join(', ')} failed)`,
    noKey: `No key: set ${KEY_ENV}, or point --key-file at a file that holds only the key`,
    help: `Usage:
  agy-extra-models doctor --endpoint <address> --model <model> [--model <model> …]
      [--key-file <file>] [--levels low,high | none] [--lang zh|en] [--json]

  Checks an endpoint that takes Gemini's format, to see whether its models can go into Antigravity.
  --endpoint is the address in front of /v1beta. The key comes from ${KEY_ENV}, or --key-file.
  The checks send a few tiny requests, which use a little quota. A model failing any of the first
  four (format, usage, tool calls, tool results sent back) can't be added.`,
  },
}

export function languageOf(env, chosen) {
  if (chosen === 'zh' || chosen === 'en') return chosen
  return /^zh/i.test(env.LC_ALL || env.LC_MESSAGES || env.LANG || '') ? 'zh' : 'en'
}

export function render(report, lang) {
  const say = SAY[lang]
  const lines = [`== ${report.model}`]
  for (const id of ORDER) {
    const r = report.results[id]
    if (!r) continue
    const detail = r.status === 'skip' ? say.skip : say[id][r.status](r)
    lines.push(`${MARKS[r.status]} ${NAMES[lang][id]}${lang === 'zh' ? '：' : ': '}${detail}`)
  }
  lines.push(report.usable ? say.usable(report.model) : say.unusable(report.model, report.failed.map(id => NAMES[lang][id])))
  return lines.join('\n')
}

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
    io.err(SAY[languageOf(io.env)].help)
    return 2
  }
  const lang = languageOf(io.env, values.lang)
  if (!values.endpoint || !values.model?.length) {
    io.err(SAY[lang].help)
    return 2
  }
  const key = values['key-file'] ? fs.readFileSync(values['key-file'], 'utf8').trim() : (io.env[KEY_ENV] || '').trim()
  if (!key) {
    io.err(SAY[lang].noKey)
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

export async function main(argv, io = {}) {
  io = { env: process.env, out: line => process.stdout.write(line + '\n'), err: line => process.stderr.write(line + '\n'), ...io }
  const [command, ...rest] = argv
  if (command === 'doctor') return doctor(rest, io)
  const help = !command || ['help', '--help', '-h'].includes(command)
  ;(help ? io.out : io.err)(SAY[languageOf(io.env)].help)
  return help ? 0 : 2
}
