import assert from 'node:assert/strict'
import test from 'node:test'
import { SpendAlertMonitor, formatMoney } from '../src/alerts.js'

const DAY_ONE = new Date(2026, 11, 6, 10, 0, 0).getTime()
const DAY_TWO = new Date(2026, 11, 7, 10, 0, 0).getTime()
const settings = {
  balanceAlertEnabled: true,
  balanceAlertThreshold: 2,
  budgetAlertEnabled: true,
  dailyBudget: 20,
}
const balance = (total, currency = 'CNY') => [{ currency, total }]

test('a low balance alerts once per crossing and re-arms after recovery', () => {
  const monitor = new SpendAlertMonitor()
  assert.equal(monitor.evaluate({ balances: balance('1.50'), settings, now: DAY_ONE }).kind, 'balance')
  assert.equal(monitor.evaluate({ balances: balance('1.40'), settings, now: DAY_ONE }), undefined)
  assert.equal(monitor.evaluate({ balances: balance('2.50'), settings, now: DAY_ONE }), undefined)
  assert.equal(monitor.evaluate({ balances: balance('1.00'), settings, now: DAY_ONE }).kind, 'balance')
})

test('balances at or above the threshold never alert', () => {
  const monitor = new SpendAlertMonitor()
  assert.equal(monitor.evaluate({ balances: balance('2.00'), settings, now: DAY_ONE }), undefined)
  assert.equal(monitor.evaluate({ balances: balance('9.00'), settings, now: DAY_ONE }), undefined)
})

test('disabling the balance alert clears its armed state', () => {
  const monitor = new SpendAlertMonitor()
  assert.equal(monitor.evaluate({ balances: balance('1.00'), settings, now: DAY_ONE }).kind, 'balance')
  assert.equal(monitor.evaluate({
    balances: balance('1.00'),
    settings: { ...settings, balanceAlertEnabled: false },
    now: DAY_ONE,
  }), undefined)
})

test('the daily budget alerts once per local day and resets on the next day', () => {
  const monitor = new SpendAlertMonitor()
  const spent = { CNY: 25 }
  assert.equal(monitor.evaluate({ balances: balance('50'), spent, settings, now: DAY_ONE }).kind, 'budget')
  assert.equal(monitor.evaluate({ balances: balance('50'), spent, settings, now: DAY_ONE }), undefined)
  assert.equal(monitor.evaluate({ balances: balance('50'), spent, settings, now: DAY_TWO }).kind, 'budget')
})

test('a budget below its limit can re-arm before crossing again', () => {
  const monitor = new SpendAlertMonitor()
  assert.equal(monitor.evaluate({ balances: balance('50'), spent: { CNY: 10 }, settings, now: DAY_ONE }), undefined)
  assert.equal(monitor.evaluate({ balances: balance('50'), spent: { CNY: 21 }, settings, now: DAY_ONE }).kind, 'budget')
  assert.equal(monitor.evaluate({ balances: balance('50'), spent: { CNY: 22 }, settings, now: DAY_ONE }), undefined)
})

test('a low foreign-currency balance uses its own currency in the message', () => {
  const monitor = new SpendAlertMonitor()
  const alert = monitor.evaluate({
    balances: [
      { currency: 'CNY', total: '50' },
      { currency: 'USD', total: '1.00' },
    ],
    settings,
    now: DAY_ONE,
  })
  assert.equal(alert.kind, 'balance')
  assert.match(alert.detail, /US\$1\.00/)
})

test('money formatting follows the currency symbol', () => {
  assert.equal(formatMoney(3.5, 'CNY'), '¥3.50')
  assert.equal(formatMoney(3.5, 'USD'), 'US$3.50')
})
