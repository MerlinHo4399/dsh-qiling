const COPY = Object.freeze({
  idle: [
    '我在这儿等新任务哦',
    '现在暂时没任务呢',
    '器灵正在待命中~',
  ],
  preparing: [
    '新任务正在梳理中哦~',
    '让我先看看项目呢',
    '正在理清接下来要做什么呀',
  ],
  thinking: [
    '正在认真想下一步呢',
    '正在梳理思路哦~',
    '让我整理一下刚才的结果呢',
  ],
  searching: [
    '正在帮你找相关内容呢',
    '正在项目里仔细找找哦~',
    '正在查看相关文件呢',
  ],
  editing: [
    '这部分正在修改中哦',
    '正在把改动写进去呢',
    '正在认真调整实现呢',
  ],
  testing: [
    '正在认真检查结果呢',
    '正在跑测试确认一下哦',
    '正在验证改动有没有问题呢',
  ],
  commanding: [
    '正在执行项目命令呢',
    '正在让项目跑起来哦',
    '正在看看命令执行得怎么样呢',
  ],
  working: [
    '正在继续处理任务呢',
    '这一步正在进行中哦',
    '器灵还在认真干活呢',
  ],
  result: [
    '正在整理刚才的结果呢',
    '这一步处理好了，继续看看哦',
    '正在确认下一步怎么做呢',
  ],
  waiting: [
    '需要你确认一下后续呢',
    '这里要等你看一下哦',
    '轮到你来决定下一步啦',
  ],
  approval: [
    '需要你审批一下哦',
    '这里在等你的批准呢',
    '有个权限操作要你确认一下啦',
  ],
  success: [
    '这次的任务搞定啦~',
    '这一轮顺利完成啦',
    '任务完成咯~',
  ],
  toolError: [
    '这一步好像没跑通呢',
    '刚才的操作遇到一点问题哦',
    '这里卡了一下，我再等等你呢',
  ],
  error: [
    '任务好像遇到一点问题呢',
    '这里需要回来看看啦',
    '这次没有顺利跑完呢',
  ],
  stopped: [
    '任务已经停下来啦',
    '这次任务先停在这里哦',
  ],
  limit: [
    '内容有点多，到上限啦',
    '这次输出已经到上限咯',
  ],
  // Tool-driven lines: concrete enough to feel like it is watching what I do,
  // generic enough to survive any tool name. Overridable like every other group.
  read: [
    '去翻翻那个文件呢',
    '读一下看看写的啥',
    '打开文件瞅一眼哦',
  ],
  search: [
    '到处翻找找呢',
    '搜一搜跑哪儿去了',
    '在项目里翻一遍哦',
  ],
  edit: [
    '动手改文件啦',
    '把这段修一下呢',
    '正在改代码哦',
  ],
  command: [
    '跑个命令看看',
    '让终端动起来呢',
    '正在执行命令哦',
  ],
  web: [
    '上网查一下呢',
    '去外面找找资料哦',
    '翻翻网页看',
  ],
  todo: [
    '理一下清单呢',
    '把待办排一排哦',
  ],
  agent: [
    '叫了个帮手去办',
    '分头干起来了呢',
  ],
})

function seedNumber(seed) {
  const number = Number(seed)
  if (Number.isFinite(number)) return Math.abs(Math.trunc(number))
  return [...String(seed ?? '')].reduce((total, character) => total + character.codePointAt(0), 0)
}

export function statusCopy(group, seed = 0, overrides) {
  const custom = overrides?.[group]
  const variants = Array.isArray(custom) && custom.length ? custom : (COPY[group] ?? COPY.working)
  return variants[seedNumber(seed) % variants.length]
}

export function activityCopy(activity, seed = 0, overrides) {
  return statusCopy({
    searching: 'searching',
    editing: 'editing',
    testing: 'testing',
    commanding: 'commanding',
  }[activity] ?? 'working', seed, overrides)
}

export function activityStage(activity) {
  return {
    searching: '查找阶段',
    editing: '实现阶段',
    testing: '验证阶段',
    commanding: '执行阶段',
  }[activity] ?? '处理阶段'
}

/**
 * Pick a line from the tool the agent is actually using right now, so the
 * bubble names the kind of work instead of restating the phase. Order matters:
 * web tools often contain "search", so they are matched before the generic
 * search bucket.
 */
const TOOL_GROUPS = [
  [/web|fetch|http|url|browse/, 'web'],
  [/todo|plan|checklist/, 'todo'],
  [/task|agent|subagent|delegate|spawn/, 'agent'],
  [/read|cat|head|tail|view|open/, 'read'],
  [/write|edit|patch|replace|create|move|rename|delete/, 'edit'],
  // `pwsh` is DSH's own shell tool on Windows and the most common one by far;
  // without it every command fell through to the generic working line.
  [/shell|bash|exec|command|terminal|powershell|pwsh|run/, 'command'],
  [/grep|search|find|glob|ls|list/, 'search'],
]

// Command semantics beat the generic "跑一下 git 看看": the first word is what
// the bubble already knew, the verb is what makes it feel like someone watched
// the command. Order matters — push before the generic git arms.
const COMMAND_TEMPLATES = [
  [/^git\s+push\b/, '把改动推上去啦'],
  [/^git\s+(pull|fetch)\b/, '拉一下最新代码呢'],
  [/^git\s+(commit|add)\b/, '把改动存起来啦'],
  [/^git\s+status\b/, '看看仓库现在什么样'],
  [/^git\s+(log|diff|show|blame)\b/, '翻翻提交记录呢'],
  [/^git\s+(checkout|switch|branch|merge|rebase)\b/, '理一下分支呢'],
  [/\b(npm|pnpm|yarn)\s+(test|run\s+test)\b/, '跑一下测试咯'],
  [/\b(npm|pnpm|yarn)\s+(install|i|add)\b/, '装一下依赖呢'],
  [/\b(npm|pnpm|yarn)\s+(build|run\s+build)\b/, '打个包看看呢'],
  [/\b(npm|pnpm|yarn)\s+(dev|start|run\s+dev)\b/, '把项目跑起来呢'],
  [/\b(node|python|py)\s+\S+\.(?:js|mjs|cjs|py|ts)\b/, '让脚本跑起来呢'],
  [/\b(curl|wget|invoke-webrequest)\b/, '去网上请求一下呢'],
  [/\b(tsc|eslint|ruff|prettier|lint)\b/, '查一遍代码质量呢'],
]

/** Keep the one concrete noun short enough that the bubble never stretches. */
function clipDetail(value, max = 24) {
  const text = String(value ?? '').trim()
  if (text.length <= max) return text
  return `${text.slice(0, 12)}…${text.slice(-8)}`
}

function commandOf(rawArguments) {
  let parsed = rawArguments
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return ''
    }
  }
  if (!parsed || typeof parsed !== 'object') return ''
  const command = parsed.command ?? parsed.cmd ?? parsed.script
  return typeof command === 'string' ? command.trim() : ''
}

const DETAIL_COPY = {
  read: '去翻翻 {x} 呢',
  edit: '动手改 {x} 啦',
  command: '跑一下 {x} 看看',
  search: '搜一下 {x} 呢',
  web: '上网查 {x} 呢',
}

function groupFor(toolName) {
  const value = String(toolName ?? '').toLowerCase()
  for (const [pattern, group] of TOOL_GROUPS) {
    if (pattern.test(value)) return group
  }
  return 'working'
}

/** Pull the one concrete noun the tool is acting on: file, command or query. */
function toolDetail(group, rawArguments) {
  let parsed = rawArguments
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return ''
    }
  }
  if (!parsed || typeof parsed !== 'object') return ''
  const pick = (...keys) => {
    for (const key of keys) {
      const value = parsed[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
    return ''
  }
  if (group === 'read' || group === 'edit') {
    const path = pick('file_path', 'filePath', 'path', 'filename')
    return path ? clipDetail(path.split(/[\\/]/).pop()) : ''
  }
  if (group === 'command') {
    const command = pick('command', 'cmd', 'script')
    return command ? command.split(/\s+/)[0] : ''
  }
  if (group === 'search') return clipDetail(pick('pattern', 'query', 'q'))
  if (group === 'web') {
    const url = pick('url')
    if (url) {
      try {
        return clipDetail(new URL(url).hostname.replace(/^www\./, ''))
      } catch {
        return clipDetail(url)
      }
    }
    return clipDetail(pick('query'))
  }
  return ''
}

export function toolCopy(toolName, rawArguments = null, seed = 0, overrides) {
  const group = groupFor(toolName)
  // A known command verb beats the generic first-word line, but an explicit
  // user override for the group always wins.
  if (group === 'command' && !overrides?.command) {
    const command = commandOf(rawArguments)
    if (command) {
      for (const [pattern, line] of COMMAND_TEMPLATES) {
        if (pattern.test(command)) return line
      }
    }
  }
  const detail = toolDetail(group, rawArguments)
  const template = DETAIL_COPY[group]
  // Naming the file or command is what makes the bubble feel alive; without a
  // concrete noun fall back to the plain group line.
  if (detail && template && !overrides?.[group]) return template.replace('{x}', detail)
  return statusCopy(group, seed, overrides)
}

export function taskCopy(task, overrides) {
  const value = String(task ?? '').trim().replace(/[。！？.!?]+$/u, '')
  if (!value) return statusCopy('working', 0, overrides)
  if (/^(正在|继续)/u.test(value)) {
    return `${value}呢`
  }
  if (/^(准备|检查|验证|修改|修复|测试|构建|整理|分析|梳理|查找|搜索|读取|实现)/u.test(value)) {
    return `正在${value}呢`
  }
  return `正在处理「${value}」呢`
}

export { COPY as statusCopyLibrary }

const GROUPS = new Set(Object.keys(COPY))

/**
 * Normalize the user's JSON copy overrides:
 * `{ "thinking": "正在思考", "success": ["搞定啦", "完成咯"] }`.
 * Unknown groups, empty strings and non-string values are dropped.
 */
export function normalizeCopyOverrides(value) {
  let parsed = value
  if (typeof value === 'string') {
    if (!value.trim()) return {}
    try {
      parsed = JSON.parse(value)
    } catch {
      return {}
    }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const overrides = {}
  for (const [group, raw] of Object.entries(parsed)) {
    if (!GROUPS.has(group)) continue
    const variants = (Array.isArray(raw) ? raw : [raw])
      .filter((item) => typeof item === 'string')
      .map((item) => item.trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, 10)
    if (variants.length > 0) overrides[group] = variants
  }
  return overrides
}
