import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { collectDiagnostics, createDiagnosticsHandler, helperCacheRoot } from '../src/diagnostics.js'

async function withSandbox(run) {
  const directory = await mkdtemp(join(tmpdir(), 'qiling-diagnostics-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('collectDiagnostics reports the helper, log tail and actionable hints', async () => {
  await withSandbox(async (directory) => {
    const packageDir = join(directory, 'package')
    const helper = join(packageDir, 'runtime', 'bin', 'win32-x64', 'dsh-qiling-helper.exe')
    await mkdir(join(packageDir, 'runtime', 'bin', 'win32-x64'), { recursive: true })
    await writeFile(helper, Buffer.alloc(123, 1))
    const logPath = join(directory, 'helper.log')
    await writeFile(logPath, Array.from({ length: 50 }, (_, index) => {
      if (index === 49) return 'ERROR failed to start with sk-abcdefgh1234 and Bearer secret-token'
      return `line ${index}`
    }).join('\n'), 'utf8')

    const report = collectDiagnostics({
      packageDir,
      version: '1.2.3',
      platform: 'win32',
      arch: 'x64',
      environment: { LOCALAPPDATA: join(directory, 'localappdata') },
      home: directory,
      helperLogPath: logPath,
      usageFile: join(directory, 'usage.json'),
      userSettingsFile: join(directory, 'user-settings.json'),
      settingsWritable: false,
      settingsNamespace: 'dsh-qiling',
      balance: { status: 'not-configured', source: null, summary: '余额未配置' },
      dshVersion: '0.2.1-rc.2',
      dshHome: directory,
    })

    assert.equal(report.plugin.version, '1.2.3')
    assert.equal(report.helper.exists, true)
    assert.equal(report.helper.size, 123)
    assert.equal(report.helper.logTail.length, 40)
    assert.ok(report.helper.logTail.every((line) => !line.includes('sk-abcdefgh1234')))
    assert.ok(report.helper.logTail.every((line) => !line.includes('secret-token')))
    assert.equal(report.helper.cacheRoot, helperCacheRoot('1.2.3', {
      platform: 'win32',
      environment: { LOCALAPPDATA: join(directory, 'localappdata') },
      home: directory,
    }))
    assert.ok(report.hints.some((hint) => hint.includes('EPERM')))
    assert.ok(report.hints.some((hint) => hint.includes('只读')))
    assert.ok(report.hints.some((hint) => hint.includes('余额未配置')))
    assert.ok(report.hints.some((hint) => hint.includes('启动失败')))
  })
})

test('a missing helper produces a reinstall hint instead of throwing', async () => {
  await withSandbox(async (directory) => {
    const report = collectDiagnostics({
      packageDir: join(directory, 'missing'),
      version: '0.0.1',
      platform: 'win32',
      environment: { LOCALAPPDATA: join(directory, 'localappdata') },
      home: directory,
      settingsWritable: true,
    })
    assert.equal(report.helper.exists, false)
    assert.equal(report.helper.logTail.length, 0)
    assert.ok(report.hints.some((hint) => hint.includes('不存在')))
  })
})

test('the diagnostics endpoint is local-only and read-only', async () => {
  const handler = createDiagnosticsHandler(() => ({ ok: true }))
  const call = async ({ method = 'GET', address = '127.0.0.1', host = '127.0.0.1:3080' } = {}) => {
    let status
    let body
    await handler(
      { method, socket: { remoteAddress: address }, headers: { host } },
      { writeHead: (code) => { status = code }, end: (value) => { body = value } },
    )
    return { status, body }
  }
  assert.equal((await call()).status, 200)
  assert.deepEqual(JSON.parse((await call()).body), { ok: true })
  assert.equal((await call({ address: '10.0.0.1' })).status, 403)
  assert.equal((await call({ host: 'evil.example' })).status, 403)
  assert.equal((await call({ method: 'POST' })).status, 405)
})
