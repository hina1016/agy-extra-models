// How the checks' results read, in Chinese for a zh* locale and in English otherwise.
import { ORDER } from './doctor.mjs'

export function languageOf(env, chosen) {
  if (chosen === 'zh' || chosen === 'en') return chosen
  return /^zh/i.test(env.LC_ALL || env.LC_MESSAGES || env.LANG || '') ? 'zh' : 'en'
}

export const NAMES = {
  zh: { format: 'Gemini 格式', usage: '用量回报', tools: '工具调用', ids: '调用 id', history: '工具结果回传', levels: '档位', thoughts: '思考内容' },
  en: { format: "Gemini's format", usage: 'Usage reports', tools: 'Tool calls', ids: 'Call ids', history: 'Tool results sent back', levels: 'Reasoning levels', thoughts: 'Thoughts' },
}
const MARKS = { pass: '✓', fail: '✗', warn: '!', skip: '–' }

const status = r => (r.http ? `HTTP ${r.http} ` : '') + (r.error || '')
const spentZh = r => (r.high ? `${r.low.level} ${r.low.thoughts} / ${r.high.level} ${r.high.thoughts} 个思考 token` : `${r.low.level} ${r.low.thoughts} 个思考 token`)
const spentEn = r => (r.high ? `${r.low.level} ${r.low.thoughts} / ${r.high.level} ${r.high.thoughts} thinking tokens` : `${r.low.level} ${r.low.thoughts} thinking tokens`)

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
      pass: r => spentZh(r),
      warn: r => [
        ...(r.refused?.length ? [`${r.refused.map(x => `${x.level} 被拒（${status(x)}）`).join('；')}。被拒的档位不放进选择器`] : []),
        ...(r.same ? [`${spentZh(r)}，没有差别，档位可能不起作用`] : []),
      ].join('；'),
    },
    thoughts: { pass: r => `${r.count} 段思考`, warn: () => '没有返回思考内容。看不到思考过程，缓存效果可能变差' },
    skip: '跳过',
    usable: model => `${model}：可以添加`,
    unusable: (model, names) => `${model}：不能添加（${names.join('、')}不通过）`,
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
      pass: r => spentEn(r),
      warn: r => [
        ...(r.refused?.length ? [`${r.refused.map(x => `${x.level} refused (${status(x)})`).join('; ')}. Refused levels stay out of the picker`] : []),
        ...(r.same ? [`${spentEn(r)}, no difference: the levels may do nothing`] : []),
      ].join('; '),
    },
    thoughts: { pass: r => `${r.count} thought parts`, warn: () => "No thoughts returned. The model's reasoning isn't shown, and caching may suffer" },
    skip: 'skipped',
    usable: model => `${model}: can be added`,
    unusable: (model, names) => `${model}: can't be added (${names.join(', ')} failed)`,
  },
}

// The lines for one model's checks; `verdict: false` leaves out the last line.
export function render(report, lang, { verdict = true, indent = '' } = {}) {
  const say = SAY[lang]
  const lines = verdict ? [`== ${report.model}`] : []
  for (const id of ORDER) {
    const r = report.results[id]
    if (!r) continue
    const detail = r.status === 'skip' ? say.skip : say[id][r.status](r)
    lines.push(`${indent}${MARKS[r.status]} ${NAMES[lang][id]}${lang === 'zh' ? '：' : ': '}${detail}`)
  }
  if (verdict) lines.push(report.usable ? say.usable(report.model) : say.unusable(report.model, report.failed.map(id => NAMES[lang][id])))
  return lines.join('\n')
}
