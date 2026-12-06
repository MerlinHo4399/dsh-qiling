import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

const BASE_REACT = {
  createElement(type, props, ...children) {
    return { type, props: { ...(props || {}), children: children.filter((child) => child !== null && child !== undefined && child !== false) } }
  },
  useEffect() {},
  useRef(initial) { return { current: initial } },
  useState(initial) { return [initial, () => {}] },
}

const readSource = () => readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

function loadClient(fetchImpl, source, extras = {}) {
  let client
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load({ factory }) {
          client = factory((id) => {
            if (id === 'react') return extras.React ?? BASE_REACT
            throw new Error(`unexpected require: ${id}`)
          })
        },
      },
    },
    console,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
    ...extras,
  }
  runInNewContext(source, sandbox)
  return { client, sandbox }
}

function clip(name, count, extra = {}) {
  return { frames: Array.from({ length: count }, (_, index) => `${name}/${index}.webp`), frameMs: 100, ...extra }
}

// Interaction clips are one frame long here: the hit zones and cooldowns are
// what these tests cover, and a one-frame clip finishes on the next tick.
const MANIFEST = {
  clips: {
    idle: clip('idle', 5),
    thinking: clip('thinking', 5),
    command: clip('command', 5),
    success: clip('success', 10, { loop: false }),
    error: clip('error', 5, { loop: false }),
    head_pat: clip('head_pat', 1, { loop: false }),
    poke: clip('poke', 1, { loop: false }),
    tail: clip('tail', 1, { loop: false }),
  },
  stateMap: { IDLE: 'idle', THINKING: 'thinking', WORKING: 'command', SUCCESS: 'success', ERROR: 'error' },
  workingActivityMap: { commanding: 'command' },
}

function createRuntime(client, options = {}) {
  const clock = { now: 0 }
  const runtime = client.createOverlayRuntime(MANIFEST, { now: () => clock.now, ...options })
  return { runtime, clock }
}

// --- registration -----------------------------------------------------------

test('client overlay registration follows the webOverlay setting', async () => {
  const source = await readSource()

  const calls = []
  const ctx = {
    slots: {
      inject(name, register) {
        calls.push(['inject', name])
        register()
      },
      register(options) { calls.push(['register', options.name, options.id]); return {} },
    },
  }

  const enabled = loadClient(async (url) => ({
    ok: true,
    json: async () => (url.endsWith('/config') ? { webOverlay: true, balanceEnabled: true } : {}),
  }), source)
  enabled.client.apply(ctx)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(
    calls.filter(([kind, name]) => kind === 'register' && name === 'shell.overlay').map(([, , id]) => id),
    ['dsh-qiling-overlay'],
  )

  calls.length = 0
  const disabled = loadClient(async (url) => ({
    ok: true,
    json: async () => (url.endsWith('/config') ? { webOverlay: false } : {}),
  }), source)
  disabled.client.apply(ctx)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.some((entry) => entry[1] === 'shell.overlay'), false)
})

test('client overlay stays silent when the endpoints or fetch are unavailable', async () => {
  const source = await readSource()
  const ctx = {
    slots: {
      inject(name) { throw new Error(`slot ${name} unavailable`) },
      register() { return {} },
    },
  }

  // No fetch in the sandbox at all (older host): apply must not throw.
  const noFetch = loadClient(undefined, source)
  noFetch.client.apply(ctx)
  await new Promise((resolve) => setImmediate(resolve))

  // Fetch rejects: still no throw, no overlay.
  const failing = loadClient(async () => { throw new Error('offline') }, source)
  failing.client.apply(ctx)
  await new Promise((resolve) => setImmediate(resolve))
})

// --- runtime ----------------------------------------------------------------

test('overlay runtime starts on the first frame and advances with elapsed time', async () => {
  const source = await readSource()
  const { client } = loadClient(null, source)
  const { runtime } = createRuntime(client)
  runtime.start()
  assert.equal(runtime.snapshot().frame, 'idle/0.webp')

  runtime.handleMessage({ kind: 'state', state: 'WORKING', activity: 'commanding' })
  assert.equal(runtime.snapshot().clip, 'command')
  assert.equal(runtime.snapshot().frame, 'command/0.webp')

  runtime.advance(1000)
  runtime.advance(1200)
  assert.equal(runtime.snapshot().frame, 'command/2.webp')

  // Repeated snapshots of the same work must not restart the clip.
  runtime.handleMessage({ kind: 'state', state: 'WORKING', activity: 'commanding' })
  runtime.advance(1300)
  assert.equal(runtime.snapshot().frame, 'command/3.webp')
})

test('overlay runtime plays a full completion clip and then yields to new work', async () => {
  const source = await readSource()
  const { client } = loadClient(null, source)
  const { runtime, clock } = createRuntime(client)

  runtime.handleMessage({ kind: 'pulse', state: 'SUCCESS', ttlMs: 200, resumeState: 'IDLE' })
  assert.equal(runtime.snapshot().frame, 'success/0.webp')

  runtime.advance(0)
  clock.now = 300
  runtime.advance(300)
  // The short ttl does not truncate a ten-frame completion clip.
  assert.equal(runtime.snapshot().frame, 'success/3.webp')

  runtime.handleMessage({ kind: 'state', state: 'IDLE' })
  assert.equal(runtime.snapshot().frame, 'success/3.webp')

  clock.now = 1001
  runtime.advance(1001)
  assert.equal(runtime.snapshot().frame, 'idle/0.webp')

  runtime.handleMessage({ kind: 'pulse', state: 'SUCCESS', ttlMs: 200, resumeState: 'IDLE' })
  runtime.handleMessage({ kind: 'state', state: 'THINKING' })
  assert.equal(runtime.snapshot().frame, 'thinking/0.webp')
})

test('overlay runtime holds the final error pose and honours reduced motion', async () => {
  const source = await readSource()
  const { client } = loadClient(null, source)
  const { runtime, clock } = createRuntime(client)

  runtime.handleMessage({ kind: 'state', state: 'ERROR' })
  runtime.advance(0)
  clock.now = 600
  runtime.advance(600)
  assert.equal(runtime.snapshot().frame, 'error/4.webp')
  clock.now = 1200
  runtime.advance(1200)
  assert.equal(runtime.snapshot().frame, 'error/4.webp')

  runtime.handleMessage({ kind: 'state', state: 'WORKING', activity: 'commanding' })
  runtime.handleMessage({ kind: 'config', reducedMotion: true })
  clock.now = 1800
  runtime.advance(1800)
  assert.equal(runtime.snapshot().frame, 'command/0.webp')

  runtime.handleMessage({ kind: 'config', reducedMotion: false })
  clock.now = 1900
  runtime.advance(1900)
  assert.equal(runtime.snapshot().frame, 'command/1.webp')
})

test('overlay bubble mirrors the status text and lingers briefly after idle', async () => {
  const source = await readSource()
  const { client } = loadClient(null, source)
  const { runtime, clock } = createRuntime(client)
  runtime.start()
  assert.equal(runtime.snapshot().bubble, null)

  runtime.handleMessage({ kind: 'state', state: 'THINKING', message: '正在认真想下一步呢', detail: '本轮 ¥0.0039' })
  // Objects created inside the sandbox context have a foreign prototype, so the
  // fields are compared rather than the objects.
  assert.equal(runtime.snapshot().bubble.text, '正在认真想下一步呢')
  assert.equal(runtime.snapshot().bubble.detail, '本轮 ¥0.0039')

  runtime.handleMessage({ kind: 'state', state: 'IDLE' })
  assert.ok(runtime.snapshot().bubble, 'idle keeps the last line briefly')

  clock.now = 3200
  runtime.advance(3200)
  assert.equal(runtime.snapshot().bubble, null)
})

test('overlay click hit zones match the native helper and respect the cooldown', async () => {
  const source = await readSource()
  const { client } = loadClient(null, source)
  const { runtime, clock } = createRuntime(client)
  runtime.start()

  assert.equal(runtime.click({ xRatio: 0.5, yRatio: 0.8 }), true)
  assert.equal(runtime.snapshot().clip, 'poke')
  assert.equal(runtime.snapshot().bubble.text, '戳我干嘛，任务还在跑呢')

  // The cooldown blocks the animation but never the answer.
  assert.equal(runtime.click({ xRatio: 0.5, yRatio: 0.8 }), false)
  assert.equal(runtime.snapshot().bubble.text, '戳我干嘛，任务还在跑呢')

  clock.now = 1400
  runtime.advance(1400)
  assert.equal(runtime.snapshot().clip, 'idle')
  assert.equal(runtime.click({ yRatio: 0.1 }), true)
  assert.equal(runtime.snapshot().clip, 'head_pat')
  assert.equal(runtime.snapshot().bubble.text, '摸摸也不能让我少干活哦~')

  clock.now = 2700
  runtime.advance(2700)
  assert.equal(runtime.click({ xRatio: 0.9, yRatio: 0.8 }), true)
  assert.equal(runtime.snapshot().clip, 'tail')
  assert.equal(runtime.snapshot().bubble.text, '尾巴不是进度条啦！')

  clock.now = 4000
  runtime.advance(4000)
  assert.equal(runtime.click({ double: true }), true)
  assert.equal(runtime.snapshot().clip, 'head_pat')
  assert.equal(runtime.snapshot().bubble.text, '好啦好啦，知道你喜欢我~')
})

test('overlay click with reduced motion answers without animating', async () => {
  const source = await readSource()
  const { client } = loadClient(null, source)
  const { runtime } = createRuntime(client, { reducedMotion: true })
  runtime.start()

  assert.equal(runtime.click({ xRatio: 0.5, yRatio: 0.8 }), false)
  assert.equal(runtime.snapshot().clip, 'idle')
  assert.equal(runtime.snapshot().bubble.text, '戳我干嘛，任务还在跑呢')
})

test('overlay balance chip uses the localized summary and refreshes on demand', async () => {
  const source = await readSource()
  const calls = []
  const { client } = loadClient(async (url, init) => {
    calls.push([url, init?.method ?? 'GET'])
    return { ok: true, json: async () => ({ summary: 'API 余额 ¥9.00' }) }
  }, source)
  const { runtime } = createRuntime(client)

  runtime.handleMessage({ kind: 'balance', summary: 'API 余额 ¥12.34 · 今日已用 ¥1.20' })
  assert.equal(runtime.snapshot().balance, 'API 余额 ¥12.34 · 今日已用 ¥1.20')

  // A host that only sends structured rows still gets a readable chip.
  runtime.handleMessage({ kind: 'balance', balances: [{ currency: 'CNY', total: '3.5' }] })
  assert.match(runtime.snapshot().balance, /¥3\.50/)

  assert.equal(await runtime.refreshBalance(), 'API 余额 ¥9.00')
  assert.equal(runtime.snapshot().balance, 'API 余额 ¥9.00')
  assert.deepEqual(calls, [['/plugins/dsh-qiling/balance', 'GET']])

  await runtime.refreshBalance(true)
  assert.deepEqual(calls.at(-1), ['/plugins/dsh-qiling/balance', 'POST'])
})

// --- component wiring -------------------------------------------------------

function createReactHarness() {
  const hooks = []
  const pending = []
  let index = 0
  const React = {
    createElement(type, props, ...children) {
      return { type, props: { ...(props || {}), children: children.filter((child) => child !== null && child !== undefined && child !== false) } }
    },
    useState(initial) {
      const slot = index++
      if (!hooks[slot]) hooks[slot] = { value: typeof initial === 'function' ? initial() : initial }
      return [hooks[slot].value, (next) => {
        hooks[slot].value = typeof next === 'function' ? next(hooks[slot].value) : next
        dirty = true
      }]
    },
    useRef(initial) {
      const slot = index++
      if (!hooks[slot]) hooks[slot] = { current: initial }
      return hooks[slot]
    },
    useEffect(effect, deps) {
      pending.push({ slot: index++, effect, deps })
    },
  }
  let dirty = false
  let tree = null
  let props = null
  const render = () => {
    index = 0
    tree = props.component(props.value)
    // Effects queued by this render run after it, like React's commit phase.
    const queue = pending.splice(0)
    for (const entry of queue) {
      const previous = hooks[entry.slot]
      const same = previous && previous.deps && entry.deps
        && previous.deps.length === entry.deps.length
        && entry.deps.every((value, position) => Object.is(value, previous.deps[position]))
      if (same) continue
      previous?.cleanup?.()
      const cleanup = entry.effect()
      hooks[entry.slot] = { deps: entry.deps, cleanup: typeof cleanup === 'function' ? cleanup : null }
    }
    dirty = false
    return tree
  }
  return {
    React,
    mount(component, value) {
      props = { component, value }
      return render()
    },
    async flush() {
      // Effects resolve endpoints through promises, so always yield a few
      // macrotasks and re-render whenever a setter fired.
      for (let step = 0; step < 10; step += 1) {
        await new Promise((resolve) => setImmediate(resolve))
        if (dirty) render()
      }
      return tree
    },
    get tree() { return tree },
  }
}

function walk(node, visit) {
  if (!node) return
  if (typeof node === 'string') { visit(node); return }
  visit(node)
  for (const child of node.props?.children ?? []) walk(child, visit)
}

function find(node, predicate) {
  let match = null
  walk(node, (child) => {
    if (!match && typeof child !== 'string' && predicate(child)) match = child
  })
  return match
}

function textOf(node) {
  if (!node) return ''
  if (typeof node === 'string') return node
  return (node.props?.children ?? []).map(textOf).join(' ')
}

test('overlay component renders the frame, bubble, balance chip and click wiring', async () => {
  const source = await readSource()
  const harness = createReactHarness()
  const requests = []
  const clock = { now: 0 }
  let stream = null
  let frameCallback = null

  const { client } = loadClient(async (url, init) => {
    requests.push([url, init?.method ?? 'GET'])
    if (url.endsWith('/manifest')) return { ok: true, json: async () => MANIFEST }
    if (url.endsWith('/balance')) return { ok: true, json: async () => ({ summary: 'API 余额 ¥12.34' }) }
    return { ok: true, json: async () => ({}) }
  }, source, {
    React: harness.React,
    Date: { now: () => clock.now },
    EventSource: class {
      constructor() { stream = this }
      close() { stream = null }
    },
    requestAnimationFrame(callback) { frameCallback = callback; return 1 },
    cancelAnimationFrame() { frameCallback = null },
  })

  let tree = harness.mount(client.PetOverlay, { config: { scale: 1, balanceEnabled: true } })
  tree = await harness.flush()

  const image = find(tree, (node) => node.type === 'img')
  assert.ok(image, 'expected the sprite image')
  assert.equal(decodeURIComponent(image.props.src.split('?frame=')[1]), 'idle/0.webp')
  assert.equal(image.props.style.width, 132)
  assert.equal(requests.some(([url, method]) => url.endsWith('/balance') && method === 'GET'), true)

  // A live status snapshot opens the bubble with the same text the helper shows.
  stream.onmessage({ data: JSON.stringify({ kind: 'state', state: 'WORKING', activity: 'commanding', message: '正在执行项目命令呢', detail: '本轮 ¥0.0039' }) })
  tree = await harness.flush()
  assert.match(textOf(tree), /正在执行项目命令呢/)
  assert.match(textOf(tree), /本轮 ¥0\.0039/)

  // The balance message fills the chip.
  stream.onmessage({ data: JSON.stringify({ kind: 'balance', summary: 'API 余额 ¥12.34 · 今日已用 ¥1.20' }) })
  tree = await harness.flush()
  assert.match(textOf(tree), /API 余额 ¥12\.34/)

  // Clicking the sprite body pokes the pet and answers in the bubble.
  const sprite = find(tree, (node) => node.props?.role === 'button')
  const before = requests.length
  sprite.props.onClick({
    currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) },
    clientX: 50, clientY: 80,
  })
  tree = await harness.flush()
  assert.match(textOf(tree), /戳我干嘛/)
  assert.equal(requests.length, before)

  // Clicking the balance chip forces a POST refresh.
  const chip = find(tree, (node) => node.type === 'button')
  chip.props.onClick({ stopPropagation() {} })
  await harness.flush()
  assert.deepEqual(requests.at(-1), ['/plugins/dsh-qiling/balance', 'POST'])

  // Frames keep animating off the requestAnimationFrame clock.
  assert.ok(frameCallback, 'expected an animation frame')
  clock.now = 1000
  frameCallback(1000)
  frameCallback = null
})
