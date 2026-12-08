import assert from 'node:assert/strict'
import test from 'node:test'
import { CompanionReducer } from '../src/companion-reducer.js'
import { CompanionState } from '../src/protocol.js'

const session = { header: { id: 'session-bubble-copy' } }

function event(type, data = {}, seq = 0) {
  return { type, data, seq, time: Date.now() }
}

function reasoning(text, seq) {
  return event('assistant/chunk', { chunk: { type: 'reasoning-delta', index: 0, text } }, seq)
}

function textDelta(text, seq) {
  return event('assistant/chunk', { chunk: { type: 'text-delta', index: 1, text } }, seq)
}

test('the bubble first line follows the reasoning text', () => {
  const reducer = new CompanionReducer({ reasoningThrottleMs: 0 })
  reducer.handle(session, event('turn/start', { turn: 1 }, 1))

  const [thinking] = reducer.handle(session, reasoning('Let me check status-copy.js first.', 2))
  assert.equal(thinking.state, CompanionState.THINKING)
  assert.equal(thinking.message, '在翻 status-copy.js 看看')
  assert.equal(thinking.detail, '分析阶段')
})

test('a plain text delta does not replace the reasoning line', () => {
  const reducer = new CompanionReducer({ reasoningThrottleMs: 0 })
  reducer.handle(session, event('turn/start', { turn: 1 }, 1))
  reducer.handle(session, reasoning('I need to update the panel in helper.py.', 2))

  assert.deepEqual(reducer.handle(session, textDelta('好的，我这就改', 3)), [])
})

test('repeated deltas that read the same do not emit again', () => {
  const reducer = new CompanionReducer({ reasoningThrottleMs: 0 })
  reducer.handle(session, event('turn/start', { turn: 1 }, 1))
  reducer.handle(session, reasoning('Let me check status-copy.js first.', 2))

  assert.deepEqual(reducer.handle(session, reasoning(' Let me check status-copy.js again.', 3)), [])
})

test('updates are throttled so the helper does not repaint per token', () => {
  const reducer = new CompanionReducer({ reasoningThrottleMs: 60000 })
  reducer.handle(session, event('turn/start', { turn: 1 }, 1))
  reducer.handle(session, reasoning('Let me check status-copy.js first.', 2))

  // Different sentence, but inside the throttle window.
  assert.deepEqual(reducer.handle(session, reasoning(' maybe update helper.py too', 3)), [])
})

test('leaving thinking resets the thought', () => {
  const reducer = new CompanionReducer({ reasoningThrottleMs: 0 })
  reducer.handle(session, event('turn/start', { turn: 1 }, 1))
  reducer.handle(session, reasoning('Let me check status-copy.js first.', 2))

  const working = reducer.handle(session, event('tool/call', {
    turn: 1,
    step: 1,
    callId: 'call-1',
    name: 'pwsh',
  }, 3))[0]
  assert.equal(working.state, CompanionState.WORKING)

  reducer.handle(session, event('tool/result', {
    turn: 1,
    step: 1,
    message: { toolCallId: 'call-1' },
  }, 4))

  const [next] = reducer.handle(session, reasoning('The tests fail on reducer.test.js', 5))
  assert.equal(next.state, CompanionState.THINKING)
  assert.equal(next.message, '在琢磨 reducer.test.js 哪儿不对')
})

test('the derived line wins, a custom thinking copy is only the fallback', () => {
  const reducer = new CompanionReducer({
    copyOverrides: '{"thinking":"我在想呢"}',
    reasoningThrottleMs: 0,
  })
  reducer.handle(session, event('turn/start', { turn: 1 }, 1))

  const [thinking] = reducer.handle(session, reasoning('Let me check status-copy.js first.', 2))
  assert.equal(thinking.message, '在翻 status-copy.js 看看')

  // No reasoning text at all: the user's own line is still used.
  const tidy = new CompanionReducer({
    copyOverrides: '{"thinking":"我在想呢"}',
    reasoningThrottleMs: 0,
  })
  tidy.handle(session, event('turn/start', { turn: 2 }, 1))
  const [fallback] = tidy.handle(session, event('assistant/message', {
    message: { content: 'hi' },
  }, 2))
  assert.equal(fallback.message, '我在想呢')
})
