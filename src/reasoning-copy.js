// Squeeze the agent's raw reasoning into one short, human first line for the
// companion bubble.
//
// This is deliberately a rule table, not a model call: the reducer sees the
// reasoning as a token stream, so the line has to be cheap to recompute on
// every chunk, deterministic for the same text, and silent ('') whenever it
// has nothing concrete to say — the caller then keeps its ordinary copy.

const MAX_REASONING_CHARS = 4000
const MAX_SUBJECT_CHARS = 28
const MAX_LINE_CHARS = 40
const ANALYSE_TAIL_CHARS = 1500

const FILE_PATTERN = /([A-Za-z0-9_@.-]+\.(?:js|mjs|cjs|ts|tsx|jsx|py|json|jsonl|md|yml|yaml|ps1|lua|css|html|swift|toml|ini|txt|tgz|zst|png))\b/g

const SIGNALS = {
  problem: /(报错|出错|失败|不对|异常|卡住|没起来|\berror\b|\bfail(?:s|ed|ing|ure)?\b|\bbroken\b|\bcrash(?:es|ed|ing)?\b|\bbug\b|\bwrong\b|\bnot working\b|\bdoes not work\b|\bstuck\b)/i,
  test: /(\btest(?:s|ing)?\b|\bspec\b|\bassert(?:s|ion|ions)?\b|\bverify\b|\bvalidate\b|测试|验证|断言)/i,
  edit: /(\bfix(?:es|ed|ing)?\b|\bchange(?:s|d|ing)?\b|\bupdate(?:s|d|ing)?\b|\bedit(?:s|ed|ing)?\b|\badd(?:s|ed|ing)?\b|\bremove(?:s|d|ing)?\b|\brewrite\b|\bimplement(?:s|ed|ing)?\b|\brefactor(?:s|ed|ing)?\b|\brename\b|\bmove\b|改|修|加|删|重写|实现|调整)/i,
  read: /(\bread(?:s|ing)?\b|\bopen(?:s|ed)?\b|\binspect(?:s|ed)?\b|\blook(?:s|ed)? at\b|\bcheck(?:s|ed|ing)?\b|\breview(?:s|ed)?\b|\bshow(?:s|ed)?\b|\bprint(?:s|ed)?\b|看|读|翻)/i,
  search: /(\bsearch(?:es|ed|ing)?\b|\bgrep\b|\bfind(?:s|ing)?\b|\blook for\b|\blocate\b|\bwhere\b|找|搜|在哪)/i,
  decide: /(\bshould\b|\bmaybe\b|\bperhaps\b|\bwhether\b|\bdecide(?:s|d)?\b|\bchoose\b|\bprefer\b|\bworth\b|要不要|是不是|是否|应该|更合适)/i,
  plan: /(\bnext\b|\bfirst\b|\bthen\b|\bplan\b|\bapproach\b|\bstrategy\b|\bstep\b|下一步|先|方案|思路)/i,
  user: /(\bthe user\b|\buser asks?\b|\buser wants?\b|\bthey asked\b|\btheir request\b|你提|用户提|你要)/i,
}

const TOOL_PATTERN = /\b(pnpm|npm|node|py|python|pytest|vitest|git|cargo|make|pwsh|powershell|bash|pyside6|ruff|eslint)\b/i

function normalize(text) {
  return String(text ?? '')
    // Fenced code is noise for intent detection; inline code often carries the
    // file or command name, so only the backticks go.
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/[*_>#~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tail(text, size) {
  const value = normalize(text)
  return value.length > size ? value.slice(-size) : value
}

function shortName(name) {
  if (name.length <= MAX_SUBJECT_CHARS) return name
  return `${name.slice(0, 14)}…${name.slice(-10)}`
}

function lastFile(text) {
  const pattern = new RegExp(FILE_PATTERN.source, FILE_PATTERN.flags)
  let match
  let last
  while ((match = pattern.exec(text)) !== null) last = match[1]
  if (!last) return ''
  const base = last.split(/[\\/]/u).pop() ?? last
  return shortName(base)
}

function finish(line) {
  return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS - 1)}…` : line
}

/**
 * Keep the reasoning buffer bounded: the line only ever looks at the tail, so
 * dropping the oldest text is safe and keeps a long think cheap.
 */
export function clipReasoning(text) {
  const value = typeof text === 'string' ? text : String(text ?? '')
  return value.length <= MAX_REASONING_CHARS ? value : value.slice(-MAX_REASONING_CHARS)
}

/**
 * Return one short Chinese line describing what the reasoning is about, or ''
 * when the text has no concrete signal. Same input always yields the same
 * output, so the bubble does not flicker.
 */
export function reasoningCopy(rawText) {
  const text = tail(rawText, ANALYSE_TAIL_CHARS)
  if (!text) return ''
  if (!/[A-Za-z\u4e00-\u9fff]/.test(text)) return ''

  const file = lastFile(text)
  const has = (name) => SIGNALS[name].test(text)
  const problem = has('problem')
  const test = has('test')
  const edit = has('edit')
  const read = has('read')
  const search = has('search')
  const decide = has('decide')
  const plan = has('plan')
  const user = has('user')

  if (file) {
    if (problem) return finish(`在琢磨 ${file} 哪儿不对`)
    if (edit) return finish(`在想怎么改 ${file}`)
    if (test && decide) return finish(`在想要不要给 ${file} 补测试`)
    if (read) return finish(`在翻 ${file} 看看`)
    if (search) return finish(`在找 ${file} 在哪儿`)
    if (decide) return finish(`在纠结要不要动 ${file}`)
    return finish(`在心里过一遍 ${file}`)
  }

  if (problem) return finish('在找哪里卡住了')
  if (test) return finish('在想测试怎么写')
  if (search) return finish('在翻着找那段代码')
  if (user) return finish('在想你提的这件事')
  if (edit) return finish('在想这段该怎么改')

  const tool = text.match(TOOL_PATTERN)?.[1]
  if (tool) return finish(`在想 ${tool} 那边怎么弄`)
  if (decide || plan) return finish('在想下一步怎么走')
  return ''
}
