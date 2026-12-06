import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { UsageHistory, createUsageHandler } from '../src/usage-history.js'

const NOW = new Date(2026, 11, 6, 15, 0, 0).getTime()
const TODAY = new Date(2026, 11, 6, 10, 0, 0).getTime()
const TODAY_LATER = new Date(2026, 11, 6, 11, 0, 0).getTime()
const THREE_DAYS_AGO = new Date(2026, 11, 3, 9, 0, 0).getTime()
const TEN_DAYS_AGO = new Date(2026, 10, 26, 9, 0, 0).getTime()

async function withHistory(run) {
  const directory = await mkdtemp(join(tmpdir(), 'qiling-history-'))
  try {
    await run(join(directory, 'history.json'))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function seed(history) {
  history.record({ at: TODAY, cost: 0.01, tokens: 1000, model: 'deepseek-flash', peak: true })
  history.record({ at: TODAY_LATER, cost: 0.02, tokens: 2000, model: 'deepseek-v4-pro', peak: true })
  history.record({ at: THREE_DAYS_AGO, cost: 0.03, tokens: 3000, model: 'deepseek-flash', peak: false })
  history.record({ at: TEN_DAYS_AGO, cost: 0.04, tokens: 4000, model: 'unknown-model', peak: false })
}

test('summary ranges aggregate today, seven days and all history', async () => {
  await withHistory(async (file) => {
    const history = new UsageHistory({ file, now: () => NOW })
    seed(history)

    const today = history.summary({ range: 'today' })
    assert.deepEqual(today.totals, { cost: 0.03, tokens: 3000, turns: 2 })
    assert.equal(today.days.length, 1)
    assert.equal(today.models.length, 2)

    const week = history.summary({ range: '7d' })
    assert.deepEqual(week.totals, { cost: 0.06, tokens: 6000, turns: 3 })
    assert.equal(week.days.length, 2)

    const all = history.summary({ range: 'all' })
    assert.deepEqual(all.totals, { cost: 0.1, tokens: 10_000, turns: 4 })
    assert.equal(all.models.length, 3)
    assert.equal(all.days.length, 3)
    assert.equal(all.recent[0].at, TODAY_LATER)
  })
})

test('model shares are proportional to cost and days are newest first', async () => {
  await withHistory(async (file) => {
    const history = new UsageHistory({ file, now: () => NOW })
    seed(history)
    const all = history.summary({ range: 'all' })
    const share = all.models.reduce((total, row) => total + row.share, 0)
    assert.ok(Math.abs(share - 1) < 1e-6)
    assert.deepEqual(all.days.map((row) => row.date), ['2026-12-06', '2026-12-03', '2026-11-26'])
  })
})

test('history persists, reloads and survives a corrupt file', async () => {
  await withHistory(async (file) => {
    const history = new UsageHistory({ file, now: () => NOW })
    history.record({ at: TODAY, cost: 0.01, tokens: 1000, model: 'deepseek-flash' })
    const reloaded = new UsageHistory({ file, now: () => NOW })
    assert.equal(reloaded.summary({ range: 'all' }).totals.turns, 1)
    const document = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(document.entries.length, 1)

    await writeFile(file, 'not json', 'utf8')
    const broken = new UsageHistory({ file, now: () => NOW })
    assert.equal(broken.summary({ range: 'all' }).totals.turns, 0)
    broken.record({ at: TODAY, cost: 0.02, tokens: 200, model: 'deepseek-flash' })
    assert.equal(broken.summary({ range: 'all' }).totals.turns, 1)
  })
})

test('history is bounded by maxEntries', async () => {
  await withHistory(async (file) => {
    const history = new UsageHistory({ file, now: () => NOW, maxEntries: 2 })
    for (let index = 0; index < 5; index += 1) {
      history.record({ at: TODAY + index * 1000, cost: 0.001, tokens: 10, model: 'deepseek-flash' })
    }
    const all = history.summary({ range: 'all' })
    assert.equal(all.totals.turns, 2)
    assert.equal(all.recent[0].at, TODAY + 4000)
  })
})

test('invalid records are ignored', async () => {
  await withHistory(async (file) => {
    const history = new UsageHistory({ file, now: () => NOW })
    assert.equal(history.record({ cost: 'nope', tokens: 1 }), undefined)
    assert.equal(history.record({ cost: 0.1, tokens: -1 }), undefined)
    assert.equal(history.summary({ range: 'today' }).totals.turns, 0)
  })
})

test('the usage endpoint is local-only and defaults to seven days', async () => {
  const summary = { range: '7d', totals: { cost: 0 } }
  const handler = createUsageHandler({ summary: () => summary })
  const call = async ({ method = 'GET', address = '127.0.0.1', url = '/plugins/dsh-qiling/usage', host = '127.0.0.1:3080' } = {}) => {
    let status
    let body
    await handler(
      { method, url, socket: { remoteAddress: address }, headers: { host } },
      { writeHead: (code) => { status = code }, end: (value) => { body = value } },
    )
    return { status, body }
  }
  assert.equal((await call()).status, 200)
  assert.deepEqual(JSON.parse((await call()).body), summary)
  assert.equal((await call({ address: '10.0.0.1' })).status, 403)
  assert.equal((await call({ method: 'POST' })).status, 405)
})
