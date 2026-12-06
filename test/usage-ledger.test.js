import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { UsageLedger, createLedgerHandler, defaultUsageFile } from '../src/usage-ledger.js'

const DAY_ONE = new Date(2026, 9, 24, 10, 0, 0).getTime()
const DAY_TWO = new Date(2026, 9, 25, 9, 0, 0).getTime()

function snapshot(total, currency = 'CNY', status = 'ready') {
  return { status, balances: [{ currency, total }] }
}

async function withTemporaryFile(run) {
  const directory = await mkdtemp(join(tmpdir(), 'qiling-usage-'))
  try {
    await run(join(directory, 'usage.json'))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('usage accumulates balance drops and ignores top-ups', async () => {
  await withTemporaryFile(async (file) => {
    let clock = DAY_ONE
    const ledger = new UsageLedger({ file, now: () => clock })
    ledger.record(snapshot('10.00'))
    clock += 60_000
    ledger.record(snapshot('9.50'))
    assert.equal(ledger.amounts().CNY, 0.5)

    // A top-up resets the baseline but must not create negative usage.
    clock += 60_000
    ledger.record(snapshot('19.50'))
    assert.equal(ledger.amounts().CNY, 0.5)

    clock += 60_000
    ledger.record(snapshot('19.10'))
    assert.equal(ledger.amounts().CNY, 0.9)
  })
})

test('usage resets on a new local day instead of carrying yesterday over', async () => {
  await withTemporaryFile(async (file) => {
    let clock = DAY_ONE
    const ledger = new UsageLedger({ file, now: () => clock })
    ledger.record(snapshot('10.00'))
    clock += 60_000
    ledger.record(snapshot('9.00'))
    assert.equal(ledger.amounts().CNY, 1)

    clock = DAY_TWO
    ledger.record(snapshot('8.90'))
    assert.deepEqual(ledger.amounts(), {})
    clock += 60_000
    ledger.record(snapshot('8.80'))
    assert.equal(ledger.amounts().CNY, 0.1)
  })
})

test('a single oversized balance drop is treated as a platform adjustment', async () => {
  await withTemporaryFile(async (file) => {
    let clock = DAY_ONE
    const ledger = new UsageLedger({ file, now: () => clock })
    ledger.record(snapshot('50.00'))
    clock += 60_000
    ledger.record(snapshot('10.00'))
    assert.deepEqual(ledger.amounts(), {})
    clock += 60_000
    ledger.record(snapshot('9.90'))
    assert.equal(ledger.amounts().CNY, 0.1)
  })
})

test('usage survives a reload from disk and ignores unreadable files', async () => {
  await withTemporaryFile(async (file) => {
    let clock = DAY_ONE
    const ledger = new UsageLedger({ file, now: () => clock })
    ledger.record(snapshot('10.00'))
    clock += 60_000
    ledger.record(snapshot('9.25'))

    const reloaded = new UsageLedger({ file, now: () => clock })
    assert.equal(reloaded.amounts().CNY, 0.75)
    assert.match(reloaded.summary(), /今日已用/)
    const document = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(document.day, '2026-10-24')

    await writeFile(file, 'not json', 'utf8')
    const broken = new UsageLedger({ file, now: () => clock })
    assert.deepEqual(broken.amounts(), {})
    assert.equal(broken.summary(), '')
  })
})

test('failed or non-ready snapshots do not change the ledger', async () => {
  await withTemporaryFile(async (file) => {
    const clock = DAY_ONE
    const ledger = new UsageLedger({ file, now: () => clock })
    ledger.record(snapshot('10.00'))
    ledger.record({ status: 'error', balances: [] })
    ledger.record({ status: 'not-configured', balances: [] })
    ledger.record({ status: 'ready', balances: [] })
    assert.deepEqual(ledger.amounts(), {})
  })
})

test('summary formats currencies and stays empty without spending', async () => {
  await withTemporaryFile(async (file) => {
    let clock = DAY_ONE
    const ledger = new UsageLedger({ file, now: () => clock })
    assert.equal(ledger.summary(), '')

    ledger.record(snapshot('10.00'))
    clock += 60_000
    ledger.record(snapshot('9.50'))
    assert.equal(ledger.summary(), '今日已用 ¥0.50')

    clock += 60_000
    ledger.record(snapshot('9.40'))
    ledger.record({ status: 'ready', balances: [
      { currency: 'CNY', total: '9.40' },
      { currency: 'USD', total: '5.00' },
    ] })
    clock += 60_000
    ledger.record({ status: 'ready', balances: [
      { currency: 'CNY', total: '9.30' },
      { currency: 'USD', total: '4.80' },
    ] })
    assert.match(ledger.summary(), /今日已用 ¥0\.70 \/ US\$0\.20/)
  })
})

test('the default usage file follows DSH_HOME when one is configured', () => {
  assert.equal(
    defaultUsageFile({ DSH_HOME: 'D:\\dsh-home' }),
    join('D:\\dsh-home', 'storages', 'dsh-qiling', 'usage.json'),
  )
  assert.match(defaultUsageFile({}), /[\\/]\.dsh[\\/]storages[\\/]dsh-qiling[\\/]usage\.json$/)
})

test('a correction just after midnight lands on the new day', async () => {
  await withTemporaryFile(async (file) => {
    let clock = DAY_ONE
    const ledger = new UsageLedger({ file, now: () => clock })
    ledger.record(snapshot('10.00'))
    clock += 60_000
    ledger.record(snapshot('9.00'))
    assert.equal(ledger.amounts().CNY, 1)

    // Yesterday's total must not absorb a correction made today.
    clock = DAY_TWO
    ledger.correct({ currency: 'CNY', kind: 'consume', amount: 2 })
    assert.equal(ledger.view().day, '2026-10-25')
    assert.equal(ledger.amounts().CNY, 2)
    assert.equal(ledger.view().entries.length, 1)
  })
})

test('every balance difference becomes a classified ledger entry', async () => {
  await withTemporaryFile(async (file) => {
    let clock = DAY_ONE
    const ledger = new UsageLedger({ file, now: () => clock })
    ledger.record(snapshot('50.00'))
    clock += 60_000
    ledger.record(snapshot('49.40'))
    clock += 60_000
    ledger.record(snapshot('10.00'))
    clock += 60_000
    ledger.record(snapshot('30.00'))

    const view = ledger.view()
    assert.deepEqual(view.entries.map((entry) => [entry.kind, entry.amount]), [
      ['recharge', 20],
      ['adjust', 39.4],
      ['consume', 0.6],
    ])
    // Only the small decrease counts as usage.
    assert.equal(ledger.amounts().CNY, 0.6)
    assert.match(view.entries[1].note, /平台调整/)
    assert.equal(view.entries[1].source, 'auto')
  })
})

test('a manual correction raises or leaves today spend alone by kind', async () => {
  await withTemporaryFile(async (file) => {
    const clock = DAY_ONE
    const ledger = new UsageLedger({ file, now: () => clock })
    ledger.record(snapshot('20.00'))
    ledger.correct({ currency: 'CNY', kind: 'consume', amount: 2.5, note: '补记' })
    assert.equal(ledger.amounts().CNY, 2.5)
    ledger.correct({ currency: 'CNY', kind: 'recharge', amount: 100 })
    ledger.correct({ currency: 'CNY', kind: 'adjust', amount: 30 })
    assert.equal(ledger.amounts().CNY, 2.5)
    const manual = ledger.view().entries.filter((entry) => entry.source === 'manual')
    assert.equal(manual.length, 3)
    assert.equal(manual.at(-1).note, '补记')

    // Lower-case codes are normalized; anything that is not a currency is not.
    ledger.correct({ currency: 'usd', kind: 'consume', amount: 1 })
    assert.equal(ledger.amounts().USD, 1)
    assert.throws(() => ledger.correct({ currency: 'EURO', kind: 'consume', amount: 1 }), /币种/)
    assert.throws(() => ledger.correct({ currency: 'CNY', kind: 'gift', amount: 1 }), /类型/)
    assert.throws(() => ledger.correct({ currency: 'CNY', kind: 'consume', amount: 0 }), /金额/)
    assert.throws(() => ledger.correct({ currency: 'CNY', kind: 'consume', amount: 'nope' }), /金额/)
  })
})

test('reclassifying an automatic adjustment decides whether it was usage', async () => {
  await withTemporaryFile(async (file) => {
    let clock = DAY_ONE
    const ledger = new UsageLedger({ file, now: () => clock })
    ledger.record(snapshot('60.00'))
    clock += 60_000
    ledger.record(snapshot('20.00'))
    assert.deepEqual(ledger.amounts(), {})
    const entry = ledger.view().entries[0]
    assert.equal(entry.kind, 'adjust')

    ledger.reclassify({ id: entry.id, kind: 'consume' })
    assert.equal(ledger.amounts().CNY, 40)
    assert.equal(ledger.view().entries[0].source, 'manual')

    ledger.reclassify({ id: entry.id, kind: 'adjust' })
    assert.deepEqual(ledger.amounts(), {})

    assert.throws(() => ledger.reclassify({ id: 'missing', kind: 'consume' }), /找不到/)
    assert.throws(() => ledger.reclassify({ id: entry.id, kind: 'nope' }), /类型/)
  })
})

test('corrections and their totals survive a reload', async () => {
  await withTemporaryFile(async (file) => {
    const clock = DAY_ONE
    const ledger = new UsageLedger({ file, now: () => clock })
    ledger.record(snapshot('30.00'))
    ledger.correct({ currency: 'CNY', kind: 'consume', amount: 1.25 })

    const reloaded = new UsageLedger({ file, now: () => clock })
    assert.equal(reloaded.amounts().CNY, 1.25)
    const entries = reloaded.view().entries
    assert.equal(entries.length, 1)
    assert.equal(entries[0].source, 'manual')
  })
})

test('pruned entries keep their amounts through the carried totals', async () => {
  await withTemporaryFile(async (file) => {
    let clock = DAY_ONE
    const ledger = new UsageLedger({ file, now: () => clock, maxEntries: 2 })
    ledger.record(snapshot('10.00'))
    for (const total of ['9.50', '9.00', '8.50']) {
      clock += 60_000
      ledger.record(snapshot(total))
    }
    assert.equal(ledger.view().entries.length, 2)
    assert.equal(ledger.amounts().CNY, 1.5)

    const reloaded = new UsageLedger({ file, now: () => clock, maxEntries: 2 })
    assert.equal(reloaded.amounts().CNY, 1.5)
  })
})

test('a ledger file from before entries existed is migrated, not discarded', async () => {
  await withTemporaryFile(async (file) => {
    const clock = DAY_ONE
    await writeFile(file, JSON.stringify({
      day: '2026-10-24', spent: { CNY: 1.5 }, baseline: { CNY: 8.5 }, updatedAt: clock,
    }), 'utf8')
    const ledger = new UsageLedger({ file, now: () => clock })
    assert.equal(ledger.amounts().CNY, 1.5)
    const entries = ledger.view().entries
    assert.equal(entries.length, 1)
    assert.equal(entries[0].kind, 'consume')
    assert.match(entries[0].note, /升级前/)
  })
})

test('the ledger endpoint serves the day, applies corrections and is local-only', async () => {
  await withTemporaryFile(async (file) => {
    const clock = DAY_ONE
    const ledger = new UsageLedger({ file, now: () => clock })
    ledger.record(snapshot('10.00'))
    ledger.record(snapshot('9.00'))
    const changes = []
    const handler = createLedgerHandler(ledger, { onChange: (view) => changes.push(view) })
    const call = async ({ method = 'GET', address = '127.0.0.1', body } = {}) => {
      let status
      let payload
      const req = Readable.from(body === undefined ? [] : [Buffer.from(body)])
      req.method = method
      req.url = '/plugins/dsh-qiling/ledger'
      req.socket = { remoteAddress: address }
      req.headers = { host: '127.0.0.1:3080' }
      await handler(req, {
        writeHead: (code) => { status = code },
        end: (value) => { payload = value },
      })
      return { status, body: payload ? JSON.parse(payload) : undefined }
    }

    const listed = await call()
    assert.equal(listed.status, 200)
    assert.equal(listed.body.spent.CNY, 1)
    assert.deepEqual(listed.body.kinds, ['consume', 'recharge', 'adjust'])

    const corrected = await call({ method: 'POST', body: JSON.stringify({ currency: 'CNY', kind: 'consume', amount: 3 }) })
    assert.equal(corrected.status, 200)
    assert.equal(corrected.body.spent.CNY, 4)
    assert.equal(changes.length, 1)

    const auto = listed.body.entries[0]
    const reclassified = await call({ method: 'POST', body: JSON.stringify({ id: auto.id, kind: 'adjust' }) })
    assert.equal(reclassified.status, 200)
    assert.equal(reclassified.body.spent.CNY, 3)

    assert.equal((await call({ method: 'POST', body: '{"currency":"CNY","kind":"gift","amount":1}' })).status, 400)
    assert.equal((await call({ method: 'POST', body: 'not json' })).status, 400)
    assert.equal((await call({ address: '10.0.0.1' })).status, 403)
    assert.equal((await call({ method: 'PUT' })).status, 405)
  })
})

test('the settings page wires the ledger panel to the local endpoint', async () => {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(source, /\/plugins\/dsh-qiling\/ledger/u)
  assert.match(source, /今日账本/u)
  assert.match(source, /React\.createElement\(LedgerPanel\)/u)
  assert.match(source, /今日账本[\s\S]{0,4000}记一笔/u)
})
