import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { isLocalRequest, jsonResponse } from './local-http.js'

export const LEDGER_ENDPOINT = '/plugins/dsh-qiling/ledger'

// A single balance drop larger than this is not credible as one turn's usage, so
// it is recorded as a platform adjustment instead of silently disappearing. The
// user can reclassify it from the settings page when it really was usage.
const MAX_SINGLE_DROP = 20
const MAX_CURRENCIES = 8
const MAX_ENTRIES = 500
const MAX_AMOUNT = 1_000_000

// consume adds to today's spend; recharge and adjust are recorded for
// transparency only. A rise in balance is reported as a recharge, and both
// automatically detected and hand-made reclassifications share this shape.
export const LEDGER_KINDS = Object.freeze(['consume', 'recharge', 'adjust'])
const KIND_SET = new Set(LEDGER_KINDS)
const CURRENCY = /^[A-Z]{3}$/

const KIND_NOTES = Object.freeze({
  consume: '计为今日用量',
  recharge: '余额上升，不计入用量',
  adjust: '平台侧调整，不计入用量',
})

function localDay(now) {
  const date = new Date(now)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function finite(value) {
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) ? number : undefined
}

function rounded(value) {
  return Number(value.toFixed(6))
}

export function defaultUsageFile(environment = process.env) {
  const home = environment.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'storages', 'dsh-qiling', 'usage.json')
}

/**
 * Tracks how much balance the signed-in credential spent today.
 *
 * DSH only exposes a point-in-time balance, so usage is derived from the
 * differences between two successful snapshots. Every difference becomes an
 * explicit ledger entry, so the numbers can be explained and corrected instead
 * of being a single opaque total:
 *
 * - `consume`: a decrease small enough to be real usage; it adds to today's spend.
 * - `recharge`: a rise in balance (top-up or grant); it never reduces spend.
 * - `adjust`: a decrease too large for one turn (grant expiry, refund, account
 *   correction); recorded so it can be reclassified by hand.
 *
 * `spent` is derived from the entries, so a correction immediately changes both
 * the settings page and the helper footer. Entries are bounded; amounts from
 * pruned entries move into `carried` so the derived totals never drift.
 */
export class UsageLedger {
  constructor({ file, now = Date.now, maxEntries = MAX_ENTRIES } = {}) {
    this.file = file
    this.now = now
    this.maxEntries = Math.max(1, Math.trunc(maxEntries) || MAX_ENTRIES)
    this.state = this.#empty()
    this.#load()
  }

  #empty() {
    return { day: localDay(this.now()), spent: {}, carried: {}, baseline: {}, entries: [], nextId: 1, updatedAt: 0 }
  }

  #load() {
    if (!this.file) return
    let document
    try {
      document = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch {
      return
    }
    if (document === null || typeof document !== 'object') return
    if (typeof document.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(document.day)) return
    if (document.day !== localDay(this.now())) return
    const baseline = {}
    for (const [currency, value] of Object.entries(document.baseline ?? {})) {
      const amount = finite(value)
      if (CURRENCY.test(currency) && amount !== undefined) baseline[currency] = amount
    }
    const carried = {}
    for (const [currency, value] of Object.entries(document.carried ?? {})) {
      const amount = finite(value)
      if (CURRENCY.test(currency) && amount !== undefined && amount >= 0) carried[currency] = amount
    }
    const entries = []
    for (const row of Array.isArray(document.entries) ? document.entries : []) {
      const entry = this.#normalizeEntry(row)
      if (entry) entries.push(entry)
    }
    // Older files only stored a bare total. Keep that number visible by turning
    // it into a single synthetic entry instead of discarding it on upgrade.
    if (entries.length === 0 && Object.keys(carried).length === 0) {
      const legacySpent = document.spent ?? {}
      const at = finite(document.updatedAt) || this.now()
      for (const [currency, value] of Object.entries(legacySpent)) {
        const amount = finite(value)
        if (!CURRENCY.test(currency) || amount === undefined || amount <= 0) continue
        entries.push({
          id: `e${entries.length + 1}`, at, currency, kind: 'consume',
          amount: rounded(amount), source: 'auto', note: '升级前的累计用量',
        })
      }
    }
    let nextId = finite(document.nextId)
    nextId = nextId === undefined || nextId < 1 ? entries.length + 1 : Math.trunc(nextId)
    this.state = { day: document.day, spent: {}, carried, baseline, entries, nextId, updatedAt: finite(document.updatedAt) ?? 0 }
    this.#recompute()
  }

  #normalizeEntry(row) {
    if (row === null || typeof row !== 'object') return undefined
    const at = finite(row.at)
    const amount = finite(row.amount)
    const currency = typeof row.currency === 'string' ? row.currency.toUpperCase() : ''
    const kind = typeof row.kind === 'string' ? row.kind : ''
    if (at === undefined || amount === undefined || amount < 0) return undefined
    if (!CURRENCY.test(currency) || !KIND_SET.has(kind)) return undefined
    const id = typeof row.id === 'string' && row.id ? row.id.slice(0, 40) : `e${Math.trunc(at)}`
    return {
      id,
      at: Math.trunc(at),
      currency,
      kind,
      amount: rounded(amount),
      source: row.source === 'manual' ? 'manual' : 'auto',
      ...(typeof row.note === 'string' && row.note ? { note: row.note.slice(0, 160) } : {}),
    }
  }

  #recompute() {
    const spent = { ...this.state.carried }
    for (const entry of this.state.entries) {
      if (entry.kind !== 'consume') continue
      spent[entry.currency] = rounded((spent[entry.currency] ?? 0) + entry.amount)
    }
    this.state.spent = spent
  }

  #append({ at, currency, kind, amount, source, note }) {
    const entry = {
      id: `e${this.state.nextId++}`,
      at: Math.trunc(at),
      currency,
      kind,
      amount: rounded(amount),
      source: source ?? 'auto',
      ...(note ? { note: String(note).slice(0, 160) } : {}),
    }
    this.state.entries.push(entry)
    while (this.state.entries.length > this.maxEntries) {
      const pruned = this.state.entries.shift()
      // The audit trail is bounded, but the totals must not drift: amounts from
      // pruned consumption entries move into `carried`.
      if (pruned.kind === 'consume') {
        this.state.carried[pruned.currency] = rounded((this.state.carried[pruned.currency] ?? 0) + pruned.amount)
      }
    }
    return entry
  }

  #save() {
    if (!this.file) return
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const temporary = `${this.file}.${process.pid}.tmp`
      writeFileSync(temporary, `${JSON.stringify(this.state)}\n`, 'utf8')
      renameSync(temporary, this.file)
    } catch {
      // Usage tracking is best-effort: a read-only home directory must not
      // disturb the balance display or the helper process.
    }
  }

  // Roll to a fresh day before any write, so a correction made just after
  // midnight lands on today instead of silently updating yesterday's file.
  #rollDay() {
    const day = localDay(this.now())
    if (this.state.day === day) return false
    this.state = this.#empty()
    return true
  }

  /**
   * Fold one successful balance snapshot into the ledger.
   * @param {{ status?: string, balances?: Array<{ currency?: string, total?: string }> }} snapshot
   */
  record(snapshot) {
    if (!snapshot || snapshot.status !== 'ready' || !Array.isArray(snapshot.balances)) return this.state
    this.#rollDay()
    const at = this.now()
    const baseline = {}
    for (const row of snapshot.balances.slice(0, MAX_CURRENCIES)) {
      if (typeof row?.currency !== 'string') continue
      const currency = row.currency.toUpperCase()
      if (!CURRENCY.test(currency)) continue
      const total = finite(row.total)
      if (total === undefined) continue
      const previous = finite(this.state.baseline[currency])
      if (previous !== undefined) {
        const delta = rounded(previous - total)
        if (delta > 0 && delta <= MAX_SINGLE_DROP) {
          this.#append({ at, currency, kind: 'consume', amount: delta, source: 'auto' })
        } else if (delta > MAX_SINGLE_DROP) {
          this.#append({
            at, currency, kind: 'adjust', amount: delta, source: 'auto',
            note: `余额一次下降 ${delta}，超出单次可信范围（>${MAX_SINGLE_DROP}），先记为平台调整`,
          })
        } else if (delta < 0) {
          this.#append({
            at, currency, kind: 'recharge', amount: Math.abs(delta), source: 'auto',
            note: '余额上升，记为充值/额度重置',
          })
        }
      }
      baseline[currency] = total
    }
    this.state.baseline = baseline
    this.state.updatedAt = at
    this.#recompute()
    this.#save()
    return this.state
  }

  /**
   * Add a hand-made ledger entry. `consume` raises today's spend; `recharge` and
   * `adjust` only leave a trace the user can review.
   */
  correct(input = {}) {
    const currency = String(input.currency ?? '').toUpperCase()
    if (!CURRENCY.test(currency)) throw new Error('币种必须是 3 位大写代码，例如 CNY')
    const kind = String(input.kind ?? '')
    if (!KIND_SET.has(kind)) throw new Error(`类型必须是 ${LEDGER_KINDS.join(' / ')}`)
    const amount = finite(input.amount)
    if (amount === undefined || amount <= 0 || amount > MAX_AMOUNT) throw new Error('金额必须是 0 到 1000000 之间的正数')
    const note = typeof input.note === 'string' ? input.note.trim().slice(0, 120) : ''
    this.#rollDay()
    this.#append({ at: this.now(), currency, kind, amount, source: 'manual', note: note || undefined })
    this.state.updatedAt = this.now()
    this.#recompute()
    this.#save()
    return this.view()
  }

  /** Reclassify an existing entry, for example an automatic `adjust` that was real usage. */
  reclassify(input = {}) {
    const kind = String(input.kind ?? '')
    if (!KIND_SET.has(kind)) throw new Error(`类型必须是 ${LEDGER_KINDS.join(' / ')}`)
    const id = String(input.id ?? '')
    this.#rollDay()
    const entry = this.state.entries.find((row) => row.id === id)
    if (!entry) throw new Error('找不到这条账目，可能已被清理')
    entry.kind = kind
    entry.source = 'manual'
    this.state.updatedAt = this.now()
    this.#recompute()
    this.#save()
    return this.view()
  }

  /** Snapshot for the settings page: today's totals plus the recent audit trail. */
  view() {
    return {
      day: this.state.day,
      spent: { ...this.state.spent },
      entries: [...this.state.entries].reverse().map((entry) => ({ ...entry, label: KIND_NOTES[entry.kind] })),
      updatedAt: this.state.updatedAt,
      kinds: [...LEDGER_KINDS],
    }
  }

  /** Spent amounts for the current local day, keyed by currency. */
  amounts() {
    return { ...this.state.spent }
  }

  /** One-line text for the balance footer, or an empty string when nothing was spent. */
  summary() {
    const parts = []
    for (const [currency, value] of Object.entries(this.state.spent)) {
      if (!(value > 0)) continue
      try {
        parts.push(new Intl.NumberFormat('zh-CN', {
          style: 'currency',
          currency,
          minimumFractionDigits: 2,
          maximumFractionDigits: 4,
        }).format(value))
      } catch {
        // An unexpected currency code must not break the balance card.
      }
    }
    if (parts.length === 0) return ''
    return `今日已用 ${parts.join(' / ')}`
  }
}

async function readJsonBody(req) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > 4096) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  if (bytes === 0) return {}
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('请求体必须是 JSON 对象')
  return value
}

export function createLedgerHandler(ledger, { onChange } = {}) {
  return async (req, res) => {
    if (!isLocalRequest(req)) {
      jsonResponse(res, 403, { error: 'local access only' })
      return
    }
    if (req.method === 'GET') {
      jsonResponse(res, 200, ledger.view())
      return
    }
    if (req.method !== 'POST') {
      jsonResponse(res, 405, { error: 'method not allowed' })
      return
    }
    try {
      const body = await readJsonBody(req)
      const view = body.id !== undefined ? ledger.reclassify(body) : ledger.correct(body)
      try {
        onChange?.(view)
      } catch {
        // A failing listener must not turn a saved correction into an error.
      }
      jsonResponse(res, 200, view)
    } catch (error) {
      jsonResponse(res, 400, { error: error instanceof Error ? error.message : String(error) })
    }
  }
}
