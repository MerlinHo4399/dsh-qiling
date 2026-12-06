/**
 * Per-turn token accounting and a small DeepSeek price table.
 *
 * DSH reports exact token usage on each `assistant/message` (and on a failed
 * `assistant/attempt`), while `request/header` names the routed model. The
 * helper only renders text, so the plugin turns that into a one-line estimate
 * and appends it to the completion bubble.
 *
 * Prices are CNY per million tokens, [off-peak, peak], mirrored from DeepSeek's
 * published V4 pricing (the same table the community whale widgets use):
 *   flash: cache hit 0.02/0.04, cache miss 1/2, output 4/8
 *   pro:   cache hit 0.15/0.30, cache miss 4.5/9, output 13.5/27
 * Peak = weekdays 09:00-12:00 and 14:00-18:00 Beijing time. Weekends are
 * off-peak. These are estimates for display, not billing truth.
 */

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000

export const MODEL_PRICES = Object.freeze({
  flash: Object.freeze({
    offPeak: Object.freeze({ cacheHit: 0.02, cacheMiss: 1, output: 4 }),
    peak: Object.freeze({ cacheHit: 0.04, cacheMiss: 2, output: 8 }),
  }),
  pro: Object.freeze({
    offPeak: Object.freeze({ cacheHit: 0.15, cacheMiss: 4.5, output: 13.5 }),
    peak: Object.freeze({ cacheHit: 0.3, cacheMiss: 9, output: 27 }),
  }),
})

function number(value) {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

/** Whether `at` falls in a DeepSeek peak-priced window (Beijing time). */
export function isPeakTime(at = Date.now()) {
  const beijing = new Date(at + BEIJING_OFFSET_MS)
  const weekday = beijing.getUTCDay()
  if (weekday === 0 || weekday === 6) return false
  const hour = beijing.getUTCHours()
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18)
}

/** Price group for a model id, or undefined when the table has no entry. */
export function priceGroupFor(model) {
  const name = String(model ?? '').toLowerCase()
  if (!name) return undefined
  if (name.includes('pro') || name.includes('reasoner')) return 'pro'
  if (name.includes('flash')) return 'flash'
  return undefined
}

export function emptyUsage() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
  }
}

/** Fold a TokenUsage record into an accumulator. */
export function addUsage(total, usage) {
  if (!usage || typeof usage !== 'object') return total
  for (const field of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']) {
    total[field] = (total[field] ?? 0) + number(usage[field])
  }
  return total
}

export function usageTokens(usage) {
  return number(usage?.inputTokens)
    + number(usage?.outputTokens)
    + number(usage?.cacheReadTokens)
    + number(usage?.cacheWriteTokens)
}

/**
 * Estimate one turn's cost. `inputTokens` is the uncached prompt input
 * (DSH's TokenUsage follows the Anthropic-style split); cache writes bill as
 * normal uncached input.
 */
export function estimateCost(usage, model, at = Date.now()) {
  const group = priceGroupFor(model)
  const tokens = usageTokens(usage)
  const peak = isPeakTime(at)
  const priced = group !== undefined
  let cost = 0
  if (priced) {
    const table = MODEL_PRICES[group][peak ? 'peak' : 'offPeak']
    const miss = number(usage?.inputTokens) + number(usage?.cacheWriteTokens)
    cost = (miss * table.cacheMiss
      + number(usage?.cacheReadTokens) * table.cacheHit
      + number(usage?.outputTokens) * table.output) / 1_000_000
  }
  return {
    priced,
    group,
    model: model === undefined || model === null ? undefined : String(model),
    peak,
    tokens,
    cost: Number(cost.toFixed(6)),
    usage: { ...emptyUsage(), ...usage },
  }
}

export function formatTokens(tokens) {
  const value = number(tokens)
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(Math.round(value))
}

/** One-line completion text, or an empty string when there is nothing to say. */
export function formatCostLine(record) {
  if (!record || !(record.tokens > 0)) return ''
  const window = record.peak ? '高峰' : '空闲'
  if (!record.priced) return `本轮 ${formatTokens(record.tokens)} tokens · ${window}`
  const cost = record.cost > 0 && record.cost < 0.0001 ? '<¥0.0001' : `¥${record.cost.toFixed(4)}`
  return `本轮 ${cost} · ${formatTokens(record.tokens)} tokens · ${window}`
}

function sessionIdOf(session) {
  return String(session?.header?.id ?? session?.id ?? 'unknown-session')
}

function isSubagent(session) {
  return session?.header?.origin === 'subagent' || Number(session?.header?.delegationDepth ?? 0) > 0
}

const MAX_SESSIONS = 64

/**
 * Per-session accumulator for one turn's billed token usage.
 *
 * Feed every `session/event` through `observe`; it returns a cost record once a
 * completed turn closes. Subagent sessions are ignored: their work belongs to
 * the parent bubble, and the reducer already filters them by default.
 */
export class TurnCostTracker {
  constructor({ now = Date.now } = {}) {
    this.now = now
    this.sessions = new Map()
  }

  #record(session) {
    const id = sessionIdOf(session)
    let record = this.sessions.get(id)
    if (record) return record
    record = {
      id,
      active: false,
      turn: undefined,
      model: session?.header?.config?.model,
      provider: session?.header?.config?.provider,
      usage: emptyUsage(),
    }
    this.sessions.set(id, record)
    if (this.sessions.size > MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value
      if (oldest !== undefined && oldest !== id) this.sessions.delete(oldest)
    }
    return record
  }

  observe(session, event) {
    if (!event || typeof event.type !== 'string') return undefined
    if (isSubagent(session)) return undefined
    const record = this.#record(session)
    switch (event.type) {
      case 'request/header': {
        const config = event.data?.header?.config
        if (config?.model) record.model = String(config.model)
        if (config?.provider) record.provider = String(config.provider)
        return undefined
      }
      case 'request/context': {
        if (event.data?.model) record.model = String(event.data.model)
        if (event.data?.provider) record.provider = String(event.data.provider)
        return undefined
      }
      case 'turn/start': {
        record.active = true
        record.turn = event.data?.turn
        record.usage = emptyUsage()
        return undefined
      }
      case 'assistant/message':
      case 'assistant/attempt': {
        if (!record.active) return undefined
        addUsage(record.usage, event.data?.usage)
        return undefined
      }
      case 'turn/end': {
        if (!record.active) return undefined
        const kind = String(event.data?.reason?.kind ?? 'completed')
        const usage = record.usage
        record.active = false
        record.usage = emptyUsage()
        if (kind !== 'completed' || usageTokens(usage) === 0) return undefined
        return {
          ...estimateCost(usage, record.model, this.now()),
          turn: record.turn,
          provider: record.provider,
        }
      }
      default:
        return undefined
    }
  }

  disposeSession(session) {
    this.sessions.delete(sessionIdOf(session))
  }
}
