import assert from 'node:assert/strict'
import test from 'node:test'
import {
  TurnCostTracker,
  estimateCost,
  formatCostLine,
  formatTokens,
  isPeakTime,
  priceGroupFor,
} from '../src/turn-cost.js'

const mondayPeak = Date.parse('2026-12-07T01:00:00Z') // 09:00 Beijing
const mondayNoon = Date.parse('2026-12-07T04:00:00Z') // 12:00 Beijing
const mondayAfternoon = Date.parse('2026-12-07T06:00:00Z') // 14:00 Beijing
const mondayEvening = Date.parse('2026-12-07T10:00:00Z') // 18:00 Beijing
const saturdayMorning = Date.parse('2026-12-05T02:00:00Z') // 10:00 Beijing, Saturday

test('peak windows follow Beijing weekdays', () => {
  assert.equal(isPeakTime(mondayPeak), true)
  assert.equal(isPeakTime(mondayNoon), false)
  assert.equal(isPeakTime(mondayAfternoon), true)
  assert.equal(isPeakTime(mondayEvening), false)
  assert.equal(isPeakTime(saturdayMorning), false)
})

test('model ids map to the flash and pro price groups', () => {
  assert.equal(priceGroupFor('deepseek-flash'), 'flash')
  assert.equal(priceGroupFor('DeepSeek-V4.1-Flash'), 'flash')
  assert.equal(priceGroupFor('deepseek-v4-pro'), 'pro')
  assert.equal(priceGroupFor('deepseek-reasoner'), 'pro')
  assert.equal(priceGroupFor('unknown-model'), undefined)
})

test('flash peak cost uses cache-hit, cache-miss and output buckets', () => {
  const cost = estimateCost({ inputTokens: 1000, outputTokens: 500, cacheReadTokens: 2000 }, 'deepseek-flash', mondayPeak)
  assert.equal(cost.priced, true)
  assert.equal(cost.peak, true)
  assert.equal(cost.tokens, 3500)
  // 1000*2 + 2000*0.04 + 500*8 = 6080 CNY per million
  assert.ok(Math.abs(cost.cost - 0.00608) < 1e-9)
})

test('pro off-peak cost applies the weekend table and counts cache writes as input', () => {
  const cost = estimateCost({
    inputTokens: 1000,
    outputTokens: 500,
    cacheReadTokens: 2000,
    cacheWriteTokens: 1000,
  }, 'deepseek-v4-pro', saturdayMorning)
  assert.equal(cost.peak, false)
  assert.equal(cost.tokens, 4500)
  // (1000+1000)*4.5 + 2000*0.15 + 500*13.5 = 16050 CNY per million
  assert.ok(Math.abs(cost.cost - 0.01605) < 1e-9)
})

test('unknown models still report tokens without inventing a price', () => {
  const cost = estimateCost({ inputTokens: 1200, outputTokens: 300 }, 'mystery', mondayPeak)
  assert.equal(cost.priced, false)
  assert.equal(cost.cost, 0)
  assert.equal(cost.tokens, 1500)
  assert.equal(formatCostLine(cost), '本轮 1.5k tokens · 高峰')
})

test('cost lines format the window, amount and token count', () => {
  const cost = estimateCost({ inputTokens: 1000, outputTokens: 500, cacheReadTokens: 2000 }, 'deepseek-flash', mondayPeak)
  assert.equal(formatCostLine(cost), '本轮 ¥0.0061 · 3.5k tokens · 高峰')
  assert.equal(formatTokens(999), '999')
  assert.equal(formatTokens(10_100), '10.1k')
  assert.equal(formatTokens(2_500_000), '2.50M')
})

test('the tracker sums every step of a completed turn and resets afterwards', () => {
  const tracker = new TurnCostTracker({ now: () => mondayPeak })
  const session = { header: { id: 's1', config: { model: 'deepseek-flash', provider: 'deepseek-official' } } }
  assert.equal(tracker.observe(session, { type: 'turn/start', data: { turn: 1 } }), undefined)
  tracker.observe(session, { type: 'assistant/message', data: { turn: 1, usage: { inputTokens: 1000, outputTokens: 100 } } })
  tracker.observe(session, { type: 'assistant/message', data: { turn: 1, usage: { inputTokens: 500, outputTokens: 50, cacheReadTokens: 200 } } })
  const record = tracker.observe(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(record.tokens, 1850)
  assert.equal(record.model, 'deepseek-flash')
  assert.equal(record.turn, 1)
  assert.ok(record.cost > 0)

  // A new turn starts from zero; closing it without usage yields no record.
  tracker.observe(session, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(tracker.observe(session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } }), undefined)
})

test('request/header updates the routed model and subagents are ignored', () => {
  const tracker = new TurnCostTracker({ now: () => mondayPeak })
  const session = { header: { id: 's2' } }
  tracker.observe(session, { type: 'request/header', data: { header: { config: { model: 'deepseek-v4-pro', provider: 'deepseek-official' } } } })
  tracker.observe(session, { type: 'turn/start', data: { turn: 1 } })
  tracker.observe(session, { type: 'assistant/message', data: { usage: { inputTokens: 1000, outputTokens: 100 } } })
  const record = tracker.observe(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  assert.equal(record.model, 'deepseek-v4-pro')

  const subagent = { header: { id: 's3', origin: 'subagent' } }
  tracker.observe(subagent, { type: 'turn/start', data: { turn: 1 } })
  tracker.observe(subagent, { type: 'assistant/message', data: { usage: { inputTokens: 1000, outputTokens: 100 } } })
  assert.equal(tracker.observe(subagent, { type: 'turn/end', data: { reason: { kind: 'completed' } } }), undefined)
})

test('aborted turns report no completion cost', () => {
  const tracker = new TurnCostTracker({ now: () => mondayPeak })
  const session = { header: { id: 's4', config: { model: 'deepseek-flash' } } }
  tracker.observe(session, { type: 'turn/start', data: { turn: 1 } })
  tracker.observe(session, { type: 'assistant/message', data: { usage: { inputTokens: 1000, outputTokens: 100 } } })
  assert.equal(tracker.observe(session, { type: 'turn/end', data: { reason: { kind: 'aborted' } } }), undefined)
})
