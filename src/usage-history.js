import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { isLocalRequest, jsonResponse } from './local-http.js'

export const USAGE_ENDPOINT = '/plugins/dsh-qiling/usage'

const RANGES = new Set(['today', '7d', 'all'])
const DAY_MS = 24 * 60 * 60 * 1000

function localDay(ms) {
  const date = new Date(ms)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function startOfDay(ms) {
  const date = new Date(ms)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function number(value) {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

function round(value) {
  return Number(value.toFixed(6))
}

export function defaultHistoryFile(environment = process.env) {
  const home = environment.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'storages', 'dsh-qiling', 'history.json')
}

/**
 * Bounded per-turn cost history. One record is one completed turn:
 * `{ at, cost, tokens, model, provider, peak }`.
 */
export class UsageHistory {
  constructor({ file, now = Date.now, maxEntries = 20_000, maxAgeDays = 365 } = {}) {
    this.file = file
    this.now = now
    this.maxEntries = maxEntries
    this.maxAgeDays = maxAgeDays
    this.entries = []
    this.#load()
  }

  #load() {
    if (!this.file) return
    let document
    try {
      document = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch {
      return
    }
    const rows = Array.isArray(document) ? document : document?.entries
    if (!Array.isArray(rows)) return
    this.entries = rows
      .map((row) => this.#normalize(row))
      .filter(Boolean)
  }

  #normalize(row) {
    if (row === null || typeof row !== 'object') return undefined
    const at = number(row.at)
    const cost = number(row.cost)
    const tokens = number(row.tokens)
    if (at === undefined || cost === undefined || tokens === undefined) return undefined
    return {
      at: Math.trunc(at),
      cost: round(cost),
      tokens: Math.round(tokens),
      model: typeof row.model === 'string' ? row.model.slice(0, 120) : undefined,
      provider: typeof row.provider === 'string' ? row.provider.slice(0, 120) : undefined,
      peak: row.peak === true,
    }
  }

  #save() {
    if (!this.file) return
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const temporary = `${this.file}.${process.pid}.tmp`
      writeFileSync(temporary, `${JSON.stringify({ version: 1, entries: this.entries })}\n`, 'utf8')
      renameSync(temporary, this.file)
    } catch {
      // History is best-effort; a read-only home must not break the companion.
    }
  }

  record(entry = {}) {
    const normalized = this.#normalize({
      at: entry.at ?? this.now(),
      cost: entry.cost,
      tokens: entry.tokens,
      model: entry.model,
      provider: entry.provider,
      peak: entry.peak,
    })
    if (!normalized) return undefined
    this.entries.push(normalized)
    this.#prune()
    this.#save()
    return normalized
  }

  #prune() {
    const oldest = this.now() - this.maxAgeDays * DAY_MS
    this.entries = this.entries.filter((entry) => entry.at >= oldest)
    if (this.entries.length > this.maxEntries) {
      this.entries.sort((left, right) => left.at - right.at)
      this.entries = this.entries.slice(this.entries.length - this.maxEntries)
    }
  }

  summary({ range = '7d', now = this.now() } = {}) {
    const selectedRange = RANGES.has(range) ? range : '7d'
    const start = selectedRange === 'today'
      ? startOfDay(now)
      : selectedRange === '7d' ? startOfDay(now) - 6 * DAY_MS : 0
    const selected = this.entries.filter((entry) => entry.at >= start)
    const totals = { cost: 0, tokens: 0, turns: 0 }
    const models = new Map()
    const days = new Map()
    for (const entry of selected) {
      totals.cost += entry.cost
      totals.tokens += entry.tokens
      totals.turns += 1
      const modelKey = entry.model || 'unknown'
      const model = models.get(modelKey) ?? { model: modelKey, cost: 0, tokens: 0, turns: 0 }
      model.cost += entry.cost
      model.tokens += entry.tokens
      model.turns += 1
      models.set(modelKey, model)
      const dayKey = localDay(entry.at)
      const day = days.get(dayKey) ?? { date: dayKey, cost: 0, tokens: 0, turns: 0 }
      day.cost += entry.cost
      day.tokens += entry.tokens
      day.turns += 1
      days.set(dayKey, day)
    }
    const modelRows = [...models.values()]
      .map((row) => ({
        ...row,
        cost: round(row.cost),
        share: totals.cost > 0 ? round(row.cost / totals.cost) : 0,
      }))
      .sort((left, right) => right.cost - left.cost || right.tokens - left.tokens)
    const dayRows = [...days.values()]
      .map((row) => ({ ...row, cost: round(row.cost) }))
      .sort((left, right) => right.date.localeCompare(left.date))
    const recent = [...selected]
      .sort((left, right) => left.at - right.at)
      .slice(-20)
      .reverse()
      .map((entry) => ({ ...entry }))
    return {
      generatedAt: new Date(now).toISOString(),
      range: selectedRange,
      currency: 'CNY',
      totals: { ...totals, cost: round(totals.cost) },
      models: modelRows,
      days: dayRows,
      recent,
    }
  }
}

export function createUsageHandler(history) {
  return (req, res) => {
    if (!isLocalRequest(req)) {
      jsonResponse(res, 403, { error: 'local access only' })
      return
    }
    if (req.method !== 'GET') {
      jsonResponse(res, 405, { error: 'method not allowed' })
      return
    }
    let range = '7d'
    try {
      range = new URL(req.url ?? '', 'http://dsh.local').searchParams.get('range') ?? '7d'
    } catch {
      range = '7d'
    }
    jsonResponse(res, 200, history.summary({ range }))
  }
}
