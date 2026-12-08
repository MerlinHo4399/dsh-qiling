import assert from 'node:assert/strict'
import test from 'node:test'
import { clipReasoning, reasoningCopy } from '../src/reasoning-copy.js'

test('names the file and what it is doing with it', () => {
  assert.equal(
    reasoningCopy('Let me check status-copy.js first.'),
    '在翻 status-copy.js 看看',
  )
  assert.equal(
    reasoningCopy('Need to update the panel height in helper.py, then rebuild the exe.'),
    '在想怎么改 helper.py',
  )
})

test('falls back to the kind of problem instead of the file name', () => {
  assert.equal(
    reasoningCopy('The helper crashed while saving the snapshot.'),
    '在找哪里卡住了',
  )
  assert.equal(
    reasoningCopy('这里的状态没起来，得看看 companion-reducer.js'),
    '在琢磨 companion-reducer.js 哪儿不对',
  )
})

test('handles tests, searches and user questions without a file name', () => {
  assert.equal(reasoningCopy('I should add a test for the reducer.'), '在想测试怎么写')
  assert.equal(reasoningCopy('Where does the todos.json live?'), '在找 todos.json 在哪儿')
  assert.equal(
    reasoningCopy('The user asked for a human translation of the first bubble line.'),
    '在想你提的这件事',
  )
})

test('stays silent when there is no concrete signal', () => {
  assert.equal(reasoningCopy(''), '')
  assert.equal(reasoningCopy('```js\nconst x = 1\n```'), '')
  assert.equal(reasoningCopy('嗯。'), '')
  assert.equal(reasoningCopy(undefined), '')
})

test('keeps long subjects inside the bubble', () => {
  const line = reasoningCopy('I need to read an-extremely-long-helper-binary-name.py please.')
  assert.ok(line.length <= 40, line)
  assert.match(line, /^在翻 .*….* 看看$/)
})

test('is deterministic for the same reasoning', () => {
  const text = 'Maybe I should change the reducer to emit the line.'
  assert.equal(reasoningCopy(text), reasoningCopy(text))
})

test('clipReasoning keeps only the tail of a long think', () => {
  const long = 'a'.repeat(5000)
  const clipped = clipReasoning(long)
  assert.equal(clipped.length, 4000)
  assert.equal(clipped, long.slice(-4000))
  assert.equal(clipReasoning('short'), 'short')
})
