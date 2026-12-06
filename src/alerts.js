/**
 * Low-balance and daily-budget alerts.
 *
 * Both alerts are edge-triggered: a low balance fires once until the balance
 * recovers above the threshold again, and the daily budget fires once per
 * local day. The monitor is intentionally stateful and cheap; the plugin calls
 * `evaluate` after every successful balance refresh.
 */

function toAmount(value) {
  const amount = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(amount) ? amount : undefined
}

function localDay(now) {
  const date = new Date(now)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

export function formatMoney(value, currency = 'CNY') {
  try {
    return new Intl.NumberFormat('zh-CN', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    }).format(value)
  } catch {
    return `${value} ${currency}`
  }
}

export class SpendAlertMonitor {
  constructor() {
    this.lowArmed = new Map()
    this.budgetDay = undefined
    this.budgetArmed = true
  }

  /**
   * @param {{
   *   balances?: Array<{ currency?: string, total?: string|number }>,
   *   spent?: Record<string, number>,
   *   settings?: Record<string, unknown>,
   *   now?: number,
   * }} input
   * @returns {{ kind: 'balance'|'budget', message: string, detail: string } | undefined}
   */
  evaluate({ balances = [], spent = {}, settings = {}, now = Date.now() } = {}) {
    const threshold = toAmount(settings.balanceAlertThreshold)
    const balanceEnabled = settings.balanceAlertEnabled !== false && threshold !== undefined && threshold > 0
    if (balanceEnabled) {
      for (const row of balances) {
        const total = toAmount(row?.total)
        if (total === undefined) continue
        const currency = String(row?.currency ?? 'CNY')
        if (total >= threshold) {
          this.lowArmed.set(currency, true)
          continue
        }
        const armed = this.lowArmed.get(currency) ?? true
        if (armed) {
          this.lowArmed.set(currency, false)
          return {
            kind: 'balance',
            message: '余额偏低啦',
            detail: `剩 ${formatMoney(total, currency)} · 阈值 ${formatMoney(threshold, currency)}`,
          }
        }
      }
    } else {
      this.lowArmed.clear()
    }

    const day = localDay(now)
    if (this.budgetDay !== day) {
      this.budgetDay = day
      this.budgetArmed = true
    }
    const budget = toAmount(settings.dailyBudget)
    if (settings.budgetAlertEnabled === true && budget !== undefined && budget > 0) {
      const currencies = Object.keys(spent ?? {})
      const currency = currencies.includes('CNY') ? 'CNY' : currencies[0]
      const used = currency === undefined ? 0 : (toAmount(spent[currency]) ?? 0)
      if (used >= budget) {
        if (this.budgetArmed) {
          this.budgetArmed = false
          return {
            kind: 'budget',
            message: '今日预算已用完',
            detail: `已用 ${formatMoney(used, currency ?? 'CNY')} · 预算 ${formatMoney(budget, currency ?? 'CNY')}`,
          }
        }
      } else {
        this.budgetArmed = true
      }
    }
    return undefined
  }
}
