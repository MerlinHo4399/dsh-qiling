import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Config, normalizePerformanceMode, publicConfig } from '../src/plugin.js'

test('performance mode normalizes to the three supported values', () => {
  assert.equal(normalizePerformanceMode('normal'), 'normal')
  assert.equal(normalizePerformanceMode('half'), 'half')
  assert.equal(normalizePerformanceMode('static'), 'static')
  // Unknown, missing and non-string values fall back to the standard mode.
  assert.equal(normalizePerformanceMode('turbo'), 'normal')
  assert.equal(normalizePerformanceMode(undefined), 'normal')
  assert.equal(normalizePerformanceMode(12), 'normal')
})

test('the public config always exposes a valid performance mode', () => {
  assert.equal(publicConfig({}).performanceMode, 'normal')
  assert.equal(publicConfig({ performanceMode: 'half' }).performanceMode, 'half')
  assert.equal(publicConfig({ performanceMode: 'static' }).performanceMode, 'static')
  assert.equal(publicConfig({ performanceMode: 'bogus' }).performanceMode, 'normal')
  // Unrelated fields keep their existing behaviour beside the new one.
  assert.equal(publicConfig({}).reducedMotion, false)
})

test('the settings schema declares performance mode and rejects other values', () => {
  assert.ok(Object.keys(Config.dict).includes('performanceMode'))
  assert.throws(() => Config({ performanceMode: 'turbo' }), /performanceMode/)
  assert.doesNotThrow(() => Config({ performanceMode: 'half' }))
  assert.doesNotThrow(() => Config({ performanceMode: 'static' }))
})

test('the helper receives the mode through its environment and live config', async () => {
  const source = await readFile(new URL('../src/plugin.js', import.meta.url), 'utf8')
  assert.match(source, /DSH_QILING_PERFORMANCE_MODE: normalizePerformanceMode\(resolved\.performanceMode\)/u)
  assert.match(source, /performanceMode: normalizePerformanceMode\(next\.performanceMode\)/u)
})

test('the settings page exposes the performance mode selector', async () => {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(source, /label: '性能模式'/u)
  assert.match(source, /write\('performanceMode', event\.target\.value\)/u)
  assert.match(source, /value: 'half'/u)
  assert.match(source, /value: 'static'/u)
})
