import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
  buildInstallPlan,
  classifyProcesses,
  createInstallHandler,
  detectDshCli,
  detectProfile,
  parseProcessList,
  probeProcesses,
  readInstalledVersion,
} from '../src/install-guard.js'

const CSV = [
  '"DeepSeek Harness.exe","1234","Console","1","120,000 K"',
  '"DeepSeek Harness.exe","1235","Console","1","80,000 K"',
  '"dsh-qiling-helper-46992821.exe","2222","Console","1","30,000 K"',
  '"dsh-qiling-helper-46992821.exe","2223","Console","1","12,000 K"',
  '"explorer.exe","900","Console","1","40,000 K"',
].join('\r\n')

async function withTemporaryDirectory(run) {
  const directory = await mkdtemp(join(tmpdir(), 'qiling-install-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('process listings are parsed into executable names per platform', () => {
  assert.deepEqual(parseProcessList(CSV, 'win32'), [
    'DeepSeek Harness.exe',
    'DeepSeek Harness.exe',
    'dsh-qiling-helper-46992821.exe',
    'dsh-qiling-helper-46992821.exe',
    'explorer.exe',
  ])
  assert.deepEqual(parseProcessList('/usr/bin/dsh\n/opt/Qiling/helper\n', 'linux'), ['/usr/bin/dsh', '/opt/Qiling/helper'])
  assert.deepEqual(parseProcessList('', 'win32'), [])
})

test('helper processes never count as the DSH host', () => {
  const classified = classifyProcesses(parseProcessList(CSV, 'win32'))
  assert.equal(classified.dsh, 2)
  assert.equal(classified.helpers, 2)
  // Names are deduplicated for display while the counts stay per process.
  assert.deepEqual(classified.names, ['DeepSeek Harness.exe', 'dsh-qiling-helper-46992821.exe'])
})

test('a failing process probe is reported instead of thrown', () => {
  const ok = probeProcesses({ platform: 'win32', run: () => CSV })
  assert.equal(ok.ok, true)
  assert.equal(ok.dsh, 2)
  assert.equal(ok.helpers, 2)

  const failed = probeProcesses({ platform: 'win32', run: () => { throw new Error('tasklist missing') } })
  assert.equal(failed.ok, false)
  assert.match(failed.error, /tasklist missing/u)
  assert.equal(failed.dsh, 0)
})

test('the installed version is read from the profile on disk', async () => {
  await withTemporaryDirectory(async (directory) => {
    assert.equal(readInstalledVersion(join(directory, 'profile')), undefined)
    const packageDir = join(directory, 'profile', 'node_modules', 'dsh-qiling')
    await mkdir(packageDir, { recursive: true })
    await writeFile(join(packageDir, 'package.json'), JSON.stringify({ version: '0.1.23-local.11' }), 'utf8')
    assert.equal(readInstalledVersion(join(directory, 'profile')), '0.1.23-local.11')
  })
})

test('the profile is detected from the DSH home, with an explicit override', async () => {
  await withTemporaryDirectory(async (directory) => {
    const home = join(directory, 'home')
    await mkdir(join(home, '.dsh', 'profiles', 'desktop'), { recursive: true })
    assert.equal(detectProfile({ home }), 'desktop')
    await mkdir(join(home, '.dsh', 'profiles', 'web'), { recursive: true })
    // Two profiles are ambiguous, so the documented default is used.
    assert.equal(detectProfile({ home }), 'desktop')
    assert.equal(detectProfile({ home, environment: { DSH_PROFILE: 'web' } }), 'web')
  })
})

test('the DSH CLI is found from the host binary, the environment or a known install', () => {
  const expected = resolve('C:\\app\\resources\\runtime\\cli\\bin\\dsh.cmd')
  assert.equal(
    detectDshCli({ execPath: 'C:\\app\\DeepSeek Harness.exe', environment: {}, exists: (path) => resolve(path) === expected }),
    expected,
  )
  assert.equal(
    detectDshCli({ execPath: 'C:\\app\\DeepSeek Harness.exe', environment: { DSH_CLI: 'C:\\custom\\dsh.cmd' }, exists: () => true }),
    resolve('C:\\custom\\dsh.cmd'),
  )
  assert.equal(detectDshCli({ execPath: 'C:\\app\\DeepSeek Harness.exe', environment: {}, exists: () => false }), undefined)
})

test('an install is blocked while DSH or the helper is alive', () => {
  const plan = buildInstallPlan({
    profile: 'desktop',
    installedVersion: '0.1.23-local.10',
    packageVersion: '0.1.23-local.11',
    packageFile: 'C:\\home\\.dsh\\plugin-packages\\dsh-qiling-0.1.23-local.11.tgz',
    dshCli: 'C:\\app\\resources\\runtime\\cli\\bin\\dsh.cmd',
    running: { ok: true, dsh: 6, helpers: 2, names: ['DeepSeek Harness.exe'] },
  })
  assert.equal(plan.state, 'blocked')
  assert.equal(plan.reasons.some((reason) => reason.includes('DSH 正在运行')), true)
  assert.equal(plan.reasons.some((reason) => reason.includes('Helper')), true)
  assert.equal(plan.steps.some((step) => step.includes('托盘')), true)
  // The command is still provided so it can be copied once DSH is closed.
  assert.match(plan.command, /^& "C:\\app\\resources\\runtime\\cli\\bin\\dsh\.cmd" plugin --profile desktop add "/u)
  assert.match(plan.rollbackCommand, /dsh-qiling@0\.1\.23$/u)
})

test('a clean profile is ready to install and already-current profiles report up to date', () => {
  const base = {
    profile: 'desktop',
    packageVersion: '0.1.23-local.11',
    packageFile: 'C:\\pkg\\dsh-qiling-0.1.23-local.11.tgz',
    running: { ok: true, dsh: 0, helpers: 0, names: [] },
  }
  const ready = buildInstallPlan({ ...base, installedVersion: '0.1.23-local.10' })
  assert.equal(ready.state, 'ready')
  assert.equal(ready.restartPending, false)
  assert.equal(ready.reasons.some((reason) => reason.includes('升级')), true)
  assert.equal(ready.steps.some((step) => step.includes('重新打开 DSH')), true)

  const current = buildInstallPlan({ ...base, installedVersion: '0.1.23-local.11' })
  assert.equal(current.state, 'up-to-date')
  assert.equal(current.reasons.some((reason) => reason.includes('无需重复安装')), true)

  // A hot-swapped profile is newer on disk than in memory: restart, do not reinstall.
  const pending = buildInstallPlan({ ...base, installedVersion: '0.1.23-local.11', loadedVersion: '0.1.23-local.10' })
  assert.equal(pending.restartPending, true)
  assert.equal(pending.reasons.some((reason) => reason.includes('重启 DSH')), true)
})

test('already-current profiles stay "up to date" even while DSH runs', () => {
  // The settings panel lives inside DSH, so the host is always running there.
  // Reporting "blocked" on a fully current install would look like an error.
  const plan = buildInstallPlan({
    profile: 'desktop',
    packageVersion: '0.1.23-local.11',
    installedVersion: '0.1.23-local.11',
    loadedVersion: '0.1.23-local.10',
    running: { ok: true, dsh: 6, helpers: 2, names: ['DeepSeek Harness.exe'] },
  })
  assert.equal(plan.state, 'up-to-date')
  assert.equal(plan.restartPending, true)
  assert.equal(plan.reasons.some((reason) => reason.includes('DSH 正在运行')), false)
  assert.equal(plan.reasons.some((reason) => reason.includes('重启 DSH')), true)
})

test('an unreadable process table warns but does not claim the host is gone', () => {
  const plan = buildInstallPlan({
    packageVersion: '0.1.23-local.11',
    installedVersion: '0.1.23-local.10',
    running: { ok: false, error: 'access denied', dsh: 0, helpers: 0, names: [] },
  })
  assert.equal(plan.state, 'ready')
  assert.equal(plan.reasons.some((reason) => reason.includes('无法读取进程列表')), true)
})

test('the install endpoint is local-only and rejects writes', async () => {
  const plan = { state: 'ready', command: 'dsh plugin add x' }
  const handler = createInstallHandler(() => plan)
  const call = async ({ method = 'GET', address = '127.0.0.1' } = {}) => {
    let status
    let payload
    await handler(
      { method, url: '/plugins/dsh-qiling/install-plan', socket: { remoteAddress: address }, headers: { host: '127.0.0.1:3080' } },
      { writeHead: (code) => { status = code }, end: (value) => { payload = value } },
    )
    return { status, body: payload }
  }
  const listed = await call()
  assert.equal(listed.status, 200)
  assert.equal(JSON.parse(listed.body).state, 'ready')
  assert.equal((await call({ address: '10.0.0.1' })).status, 403)
  assert.equal((await call({ method: 'POST' })).status, 405)

  const failing = createInstallHandler(() => { throw new Error('probe failed') })
  let status
  await failing(
    { method: 'GET', url: '/plugins/dsh-qiling/install-plan', socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3080' } },
    { writeHead: (code) => { status = code }, end: () => {} },
  )
  assert.equal(status, 500)
})

test('the settings page and upgrade script expose the preflight', async () => {
  const client = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(client, /\/plugins\/dsh-qiling\/install-plan/u)
  assert.match(client, /安装与升级/u)
  assert.match(client, /复制命令/u)
  assert.match(client, /React\.createElement\(InstallPanel\)/u)

  const script = await readFile(new URL('../scripts/upgrade.ps1', import.meta.url), 'utf8')
  assert.match(script, /install-plan\.mjs/u)
  assert.match(script, /Refusing to install while DSH or the Qiling helper is running/u)
  assert.match(script, /plugin --profile/u)

  const cli = await readFile(new URL('../scripts/install-plan.mjs', import.meta.url), 'utf8')
  assert.match(cli, /buildInstallPlan/u)
  assert.match(cli, /probeProcesses/u)
})

test('the packaged file list ships both preflight scripts', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  for (const entry of ['scripts/upgrade.ps1', 'scripts/install-plan.mjs']) {
    assert.ok(pkg.files.includes(entry), `package.json "files" is missing ${entry}`)
  }
})
