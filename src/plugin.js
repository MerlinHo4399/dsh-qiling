import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Schema from '@deepseek-ai/schemastery'
import { CompanionReducer } from './companion-reducer.js'
import { HelperProcess } from './helper-process.js'
import { createSettingsScope } from './settings-scope.js'
import { createHelperLog, defaultHelperLogPath } from './helper-log.js'
import { createUserSettingsStore, defaultUserSettingsPath } from './user-settings.js'
import { resolveClientTarget } from './client-target.js'
import { isLocalRequest, jsonResponse } from './local-http.js'
import { BALANCE_ENDPOINT, createBalanceQuery, createBalanceMonitor, createBalanceHandler, balanceProviderNamespace, balanceTier } from './balance.js'
import { UsageLedger, defaultUsageFile, LEDGER_ENDPOINT, createLedgerHandler } from './usage-ledger.js'
import { TurnCostTracker, formatCostLine } from './turn-cost.js'
import { SpendAlertMonitor } from './alerts.js'
import { DIAGNOSTICS_ENDPOINT, collectDiagnostics, createDiagnosticsHandler } from './diagnostics.js'
import { UsageHistory, defaultHistoryFile, USAGE_ENDPOINT, createUsageHandler } from './usage-history.js'
import {
  INSTALL_ENDPOINT,
  buildInstallPlan,
  createInstallHandler,
  defaultPackageFile,
  detectDshCli,
  detectProfile,
  probeProcesses,
  readInstalledVersion,
} from './install-guard.js'
import {
  CompanionMessageKind,
  CompanionState,
  createMessage,
} from './protocol.js'

const require = createRequire(import.meta.url)
const pkg = require('../package.json')

export const name = 'dsh-qiling'
// The plugin's feature is built on session events, and mounting requires the
// settings service (used to read live config). Keep the declared inject in
// sync with those real hard dependencies instead of listing a service that
// is never consumed directly.
export const inject = ['sessions', 'settings']
export const CONFIG_ENDPOINT = '/plugins/dsh-qiling/config'
export const EVENTS_ENDPOINT = '/plugins/dsh-qiling/events'
export const MANIFEST_ENDPOINT = '/plugins/dsh-qiling/manifest'
export const FRAME_ENDPOINT = '/plugins/dsh-qiling/frame'
export { BALANCE_ENDPOINT }

const here = dirname(fileURLToPath(import.meta.url))
const assetsRoot = resolve(here, '..', 'assets')
export const Config = Schema.object({
  enabled: Schema.boolean().default(true).description('启用桌面器灵'),
  scale: Schema.number().min(0.55).max(1.4).step(0.05).default(1).role('slider').description('角色大小'),
  bubbleScale: Schema.number().min(0.8).max(1.2).step(0.05).default(1).role('slider').description('气泡大小'),
  activityLevel: Schema.union([
    Schema.const('quiet').description('安静'),
    Schema.const('normal').description('标准'),
    Schema.const('lively').description('活泼'),
  ]).default('normal').description('空闲微动作频率'),
  reducedMotion: Schema.boolean().default(false).description('减少走动、循环帧和程序化晃动'),
  wander: Schema.boolean().default(true).description('空闲时随机走动（60—120 px，遇屏幕边缘停步）'),
  extras: Schema.boolean().default(true).description('节日、才艺、自娱等偶尔播放的小动作'),
  performanceMode: Schema.union([
    Schema.const('normal').description('标准 24fps'),
    Schema.const('half').description('省电 12fps（帧数减半，时长不变）'),
    Schema.const('static').description('静态（不播放动画）'),
  ]).default('normal').description('角色动画的流畅度与耗电模式'),
  soundEnabled: Schema.boolean().default(true).description('任务完成或出错时播放提示音'),
  soundStates: Schema.array(Schema.union([
    Schema.const('SUCCESS').description('对话完成'),
    Schema.const('ERROR').description('工具出错'),
    Schema.const('APPROVAL').description('等待审批'),
  ])).role('checkbox').default(['SUCCESS', 'ERROR']).description('播放提示音与系统通知的场景'),
  bubbleMode: Schema.union([
    Schema.const('always').description('常驻显示'),
    Schema.const('hidden').description('完全隐藏'),
    Schema.const('custom').description('自定义显示状态'),
  ]).default('always').description('气泡显示模式'),
  bubbleStates: Schema.array(Schema.string()).default(['SUCCESS', 'ERROR', 'WAITING']).description('自定义模式下显示气泡的状态'),
  includeSubagents: Schema.boolean().default(false).description('允许子 Agent 抢占宠物状态'),
  webOverlay: Schema.boolean().default(false).description('在 DSH 页面右下角显示轻量桌宠（可与桌面窗口同时开启）'),
  clientTarget: Schema.union(['auto', 'web', 'desktop']).default('auto').description('打开 DSH 的目标客户端（自动识别 WebUI／桌面端）'),
  balanceEnabled: Schema.boolean().default(true).description('在状态气泡和设置页显示 DeepSeek 余额'),
  balanceSource: Schema.union(['auto', 'api-key', 'account']).default('auto').description('余额来源：自动优先 API Key，也可选择已登录账户'),
  showTurnCost: Schema.boolean().default(true).description('每轮完成时在气泡显示本轮 token 与估算费用'),
  copyOverrides: Schema.string().default('').description('自定义状态文案（JSON，留空使用默认）'),
  balanceAlertEnabled: Schema.boolean().default(true).description('余额低于阈值时弹提醒'),
  balanceAlertThreshold: Schema.number().min(0).max(100000).step(0.5).default(2).description('余额预警阈值（按币种原值比较）'),
  budgetAlertEnabled: Schema.boolean().default(false).description('今日已用超过预算时弹提醒'),
  dailyBudget: Schema.number().min(0).max(100000).step(1).default(20).description('每日预算（元）'),
}).description('由 DeepSeek Harness 状态驱动的桌面器灵伴侣')

// Mark fields, rather than the root object: current DSH passes each volatile
// field as a live reference, while the config object remains an object.
for (const [key, field] of Object.entries(Config.dict)) Config.dict[key] = field.volatile()

const defaults = Object.freeze({
  enabled: true,
  scale: 1,
  bubbleScale: 1,
  activityLevel: 'normal',
  reducedMotion: false,
  wander: true,
  extras: true,
  performanceMode: 'normal',
  soundEnabled: true,
  soundStates: ['SUCCESS', 'ERROR'],
  bubbleMode: 'always',
  bubbleStates: ['SUCCESS', 'ERROR', 'WAITING'],
  includeSubagents: false,
  webOverlay: false,
  clientTarget: 'auto',
  balanceEnabled: true,
  balanceSource: 'auto',
  showTurnCost: true,
  copyOverrides: '',
  balanceAlertEnabled: true,
  balanceAlertThreshold: 2,
  budgetAlertEnabled: false,
  dailyBudget: 20,
})

const SOUND_STATES = new Set(['SUCCESS', 'ERROR', 'APPROVAL'])

export function normalizeSoundStates(value) {
  if (!Array.isArray(value)) return [...defaults.soundStates]
  return [...new Set(value.filter((state) => SOUND_STATES.has(state)))]
}

const PERFORMANCE_MODES = new Set(['normal', 'half', 'static'])

export function normalizePerformanceMode(value) {
  return typeof value === 'string' && PERFORMANCE_MODES.has(value) ? value : 'normal'
}

export function publicConfig(config = {}) {
  return {
    enabled: config.enabled ?? defaults.enabled,
    scale: config.scale ?? defaults.scale,
    bubbleScale: config.bubbleScale ?? defaults.bubbleScale,
    activityLevel: config.activityLevel ?? defaults.activityLevel,
    reducedMotion: config.reducedMotion ?? defaults.reducedMotion,
    wander: config.wander !== false,
    extras: config.extras !== false,
    performanceMode: normalizePerformanceMode(config.performanceMode),
    soundEnabled: config.soundEnabled ?? defaults.soundEnabled,
    soundStates: normalizeSoundStates(config.soundStates),
    bubbleMode: config.bubbleMode ?? defaults.bubbleMode,
    bubbleStates: Array.isArray(config.bubbleStates) ? config.bubbleStates : defaults.bubbleStates,
    includeSubagents: config.includeSubagents ?? defaults.includeSubagents,
    webOverlay: config.webOverlay === true,
    clientTarget: config.clientTarget ?? defaults.clientTarget,
    balanceEnabled: config.balanceEnabled !== false,
    balanceSource: config.balanceSource ?? defaults.balanceSource,
    showTurnCost: config.showTurnCost !== false,
    copyOverrides: typeof config.copyOverrides === 'string' ? config.copyOverrides : '',
    balanceAlertEnabled: config.balanceAlertEnabled !== false,
    balanceAlertThreshold: config.balanceAlertThreshold ?? defaults.balanceAlertThreshold,
    budgetAlertEnabled: config.budgetAlertEnabled === true,
    dailyBudget: config.dailyBudget ?? defaults.dailyBudget,
  }
}

async function readPatch(req) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > 8192) throw new Error('request body is too large')
    chunks.push(chunk)
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('patch must be an object')
  const allowed = new Set(Object.keys(defaults))
  if (Object.keys(value).some((key) => !allowed.has(key))) throw new Error('patch contains an unknown setting')
  if ('soundStates' in value) {
    if (!Array.isArray(value.soundStates)) throw new Error('soundStates must be an array')
    value.soundStates = normalizeSoundStates(value.soundStates)
  }
  return value
}

export function createConfigHandler(settings) {
  return async (req, res) => {
    if (!isLocalRequest(req)) {
      jsonResponse(res, 403, { error: 'local access only' })
      return
    }
    if (req.method === 'GET') {
      jsonResponse(res, 200, settings.get())
      return
    }
    if (req.method !== 'PATCH') {
      jsonResponse(res, 405, { error: 'method not allowed' })
      return
    }
    if (typeof settings.update !== 'function') {
      jsonResponse(res, 503, { error: 'settings are read-only; restart DSH or use a supported host version' })
      return
    }
    try {
      await settings.update(await readPatch(req))
      jsonResponse(res, 200, settings.get())
    } catch (error) {
      jsonResponse(res, 400, { error: error instanceof Error ? error.message : String(error) })
    }
  }
}

// Server-sent events channel mirroring the companion protocol for in-page
// consumers (the future web overlay). Snapshot kinds are remembered so a client
// that connects late still renders the current state immediately.
export function createEventStream() {
  const clients = new Set()
  const snapshot = new Map()
  return {
    get clientCount() {
      return clients.size
    },
    broadcast(message) {
      if (message?.kind === 'hello' || message?.kind === 'state' || message?.kind === 'task'
        || message?.kind === 'tasks' || message?.kind === 'config' || message?.kind === 'balance') {
        snapshot.set(message.kind, message)
      }
      const payload = `data: ${JSON.stringify(message)}\n\n`
      for (const res of clients) {
        try {
          res.write(payload)
        } catch {
          clients.delete(res)
        }
      }
    },
    add(res) {
      clients.add(res)
      for (const message of snapshot.values()) {
        res.write(`data: ${JSON.stringify(message)}\n\n`)
      }
      return () => clients.delete(res)
    },
  }
}

export function createEventsHandler(stream) {
  return (req, res) => {
    if (!isLocalRequest(req)) {
      jsonResponse(res, 403, { error: 'local access only' })
      return
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    })
    res.write('retry: 2000\n\n')
    const remove = stream.add(res)
    req.on('close', remove)
  }
}

// Frame bytes are served only for paths the manifest declares, so the query
// parameter can never steer the reader outside assets/pet. Returns null when
// the manifest cannot be read; the overlay routes then stay unregistered.
export function createAssetRoutes() {
  let manifest
  try {
    manifest = JSON.parse(readFileSync(join(assetsRoot, 'pet-manifest.json'), 'utf8'))
  } catch {
    return null
  }
  const frames = new Set()
  for (const clip of Object.values(manifest.clips ?? {})) {
    for (const frame of clip.frames ?? []) frames.add(frame)
  }
  return {
    manifestHandler(req, res) {
      if (!isLocalRequest(req)) {
        jsonResponse(res, 403, { error: 'local access only' })
        return
      }
      jsonResponse(res, 200, manifest)
    },
    frameHandler(req, res) {
      if (!isLocalRequest(req)) {
        jsonResponse(res, 403, { error: 'local access only' })
        return
      }
      let frame
      try {
        frame = new URL(req.url ?? '', 'http://dsh.local').searchParams.get('frame')
      } catch {
        frame = null
      }
      if (!frame || !frames.has(frame)) {
        jsonResponse(res, 404, { error: 'unknown frame' })
        return
      }
      let bytes
      try {
        bytes = readFileSync(join(assetsRoot, 'pet', frame))
      } catch {
        jsonResponse(res, 404, { error: 'frame unavailable' })
        return
      }
      res.writeHead(200, {
        'content-type': 'image/webp',
        'cache-control': 'public, max-age=86400',
        'content-length': bytes.length,
      })
      res.end(bytes)
    },
  }
}

function mount(ctx, config = {}, eventCtx = ctx) {
  const logger = ctx.logger ?? console
  try {
    mountCompanion(ctx, config, eventCtx, logger)
  } catch (error) {
    // DSH treats a failing plugin activation as fatal for the whole boot
    // (dsh-app-boot rethrows init rejections). A host-side API change must
    // cost the pet its session, never the host its startup.
    logger.error?.(`dsh-qiling failed to activate and stays disabled for this session: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// The host's settings layer is authoritative while it works. The override
// store only fills in fields whose settings.update() write failed, so a
// native menu choice survives a Helper restart on hosts that cannot expose the
// bundle-patch entry (issue #95). A later host-side change clears that field's
// fallback again.
function createEffectiveSettings(host, overrides, logger) {
  const watchers = new Set()
  const current = () => overrides.apply(host.get())
  const announce = () => {
    const next = current()
    for (const callback of watchers) {
      try {
        callback(next)
      } catch (error) {
        logger.warn?.(`dsh-qiling failed to deliver settings: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  const offHost = host.watch?.(() => announce())
  return {
    namespace: host.namespace,
    describe: host.describe?.bind(host),
    get: current,
    watch(callback) {
      watchers.add(callback)
      return () => watchers.delete(callback)
    },
    ...(typeof host.update === 'function' ? {
      async update(patch) {
        await host.update(patch)
        overrides.clear(Object.keys(patch))
        announce()
      },
    } : {}),
    refresh: announce,
    dispose() {
      offHost?.()
      watchers.clear()
      host.dispose?.()
    },
  }
}

function mountCompanion(ctx, config = {}, eventCtx = ctx, logger) {
  const eventStream = createEventStream()
  const helperConfig = config.helper ?? {}
  // `helper.logFile: null` is the explicit test/custom-launch switch used by
  // HelperProcess; keep the settings diagnostics in the same file.
  const helperLogPath = helperConfig.logFile === undefined ? defaultHelperLogPath() : helperConfig.logFile
  const diagnosticsLog = createHelperLog(helperLogPath)
  const hostSettings = createSettingsScope(ctx, Config, config, publicConfig)
  const overrides = createUserSettingsStore(defaultUserSettingsPath(), {
    warn(message) {
      diagnosticsLog.write('WARN', message)
      logger.warn?.(`dsh-qiling ${message}`)
    },
  })
  const settings = createEffectiveSettings(hostSettings, overrides, logger)
  let diagnosticsLogged = false

  let bridge
  let reducer
  let restartTimer
  let lastStatus
  // The host only sees a point-in-time balance, so derive today's usage from
  // consecutive snapshots and surface it on the same one-line footer the
  // helper already renders. Tracking stays best-effort and never blocks balance.
  const usageFile = defaultUsageFile()
  const usage = new UsageLedger({ file: usageFile })
  const turnCost = new TurnCostTracker()
  const history = new UsageHistory({ file: defaultHistoryFile() })
  const spendAlerts = new SpendAlertMonitor()
  const sendSpendAlert = (alert) => {
    if (!bridge) return
    const resume = lastStatus ?? {
      state: CompanionState.IDLE,
      message: '我在这儿等新任务哦',
      detail: 'DSH · 等待下一次任务',
    }
    // The Helper already knows how to render a pulse and play the alert sound
    // for ERROR; resume fields put the pet back into its previous state.
    bridge.send(createMessage(CompanionMessageKind.PULSE, {
      state: CompanionState.ERROR,
      ttlMs: 8000,
      resumeState: resume.state,
      resumeActivity: resume.activity,
      resumeMessage: resume.message,
      resumeDetail: resume.detail ?? '',
      phase: 'spend-alert',
      message: alert.message,
      detail: alert.detail,
    }))
  }
  const withUsage = (snapshot) => {
    usage.record(snapshot)
    const summary = usage.summary()
    if (!summary) return snapshot
    return {
      ...snapshot,
      summary: snapshot.summary ? `${snapshot.summary} · ${summary}` : summary,
      todayUsage: usage.amounts(),
    }
  }
  const balance = createBalanceMonitor({
    query: createBalanceQuery(ctx),
    onChange(snapshot) {
      const next = withUsage(snapshot)
      const message = createMessage(CompanionMessageKind.BALANCE, { ...next, tier: balanceTier(next) })
      if (bridge) {
        bridge.send(message)
        if (next.status === 'ready') {
          const alert = spendAlerts.evaluate({
            balances: next.balances,
            spent: usage.amounts(),
            settings: settings.get(),
            now: Date.now(),
          })
          if (alert) sendSpendAlert(alert)
        }
      } else {
        eventStream.broadcast(message)
      }
    },
  })
  const balanceView = {
    get: () => withUsage(balance.get()),
    refresh: async (force = false) => withUsage(await balance.refresh(force)),
  }
  // A hand-made correction rewrites today's total, so re-publish the same
  // balance message the helper footer and the in-page overlay already render.
  const publishLedgerChange = () => {
    try {
      const next = balanceView.get()
      const message = createMessage(CompanionMessageKind.BALANCE, next)
      if (bridge) bridge.send(message)
      else eventStream.broadcast(message)
    } catch (error) {
      logger.warn?.(`dsh-qiling failed to publish a ledger correction: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  // The install plan is read from disk, not from the loaded module, so a
  // hot-swapped profile shows "restart pending" instead of pretending to match.
  const readOnDiskVersion = () => {
    try {
      return JSON.parse(readFileSync(resolve(here, '..', 'package.json'), 'utf8')).version ?? pkg.version
    } catch {
      return pkg.version
    }
  }
  const readInstallPlan = () => {
    const profile = detectProfile()
    const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
    const packageVersion = readOnDiskVersion()
    return buildInstallPlan({
      profile,
      loadedVersion: pkg.version,
      installedVersion: readInstalledVersion(join(dshHome, 'profiles', profile)),
      packageVersion,
      packageFile: defaultPackageFile(packageVersion),
      running: probeProcesses(),
      dshCli: detectDshCli(),
      scriptPath: resolve(here, '..', 'scripts', 'upgrade.ps1'),
    })
  }
  const dshRuntimeVersion = () => {
    try {
      return ctx.get?.('pluginPackages')
        ?.packageOf?.('@deepseek-ai/dsh-app-boot', ctx.baseUrl ?? import.meta.url)?.version
    } catch {
      return undefined
    }
  }
  const collectSelfCheck = () => collectDiagnostics({
    packageDir: resolve(here, '..'),
    version: pkg.version,
    helperLogPath,
    usageFile,
    userSettingsFile: defaultUserSettingsPath(),
    settingsWritable: typeof hostSettings.update === 'function',
    settingsNamespace: hostSettings.namespace ?? 'dsh-qiling',
    balance: balanceView.get(),
    dshVersion: dshRuntimeVersion(),
    dshHome: process.env.DSH_HOME ?? join(homedir(), '.dsh'),
  })

  const stopRuntime = (reason = 'settings-change') => {
    bridge?.stop(reason)
    bridge = undefined
    reducer = undefined
  }

  const restartRuntime = (next) => {
    stopRuntime('settings-change')
    startRuntime(next)
  }

  // `settings.describe()` lists the settings-page namespaces, not the
  // configEditor entries that `settings.update()` writes. Its absence of
  // "dsh-qiling" is not evidence of a failed write (issue #95), so it is only
  // printed on an actual failure and labelled explicitly.
  const settingsPageNamespaceList = () => {
    try {
      return (hostSettings.describe?.() ?? []).map((row) => row.ns).join(',')
    } catch {
      return ''
    }
  }

  const helperEnvironment = (resolved) => ({
    ...helperConfig.env,
    DSH_QILING_SCALE: String(resolved.scale ?? defaults.scale),
    DSH_QILING_BUBBLE_SCALE: String(resolved.bubbleScale ?? defaults.bubbleScale),
    DSH_QILING_ACTIVITY_LEVEL: String(resolved.activityLevel ?? defaults.activityLevel),
    DSH_QILING_REDUCED_MOTION: resolved.reducedMotion === true ? '1' : '0',
    DSH_QILING_WANDER: resolved.wander === false ? '0' : '1',
    DSH_QILING_EXTRAS: resolved.extras === false ? '0' : '1',
    DSH_QILING_PERFORMANCE_MODE: normalizePerformanceMode(resolved.performanceMode),
    DSH_QILING_SOUND_ENABLED: resolved.soundEnabled !== false ? '1' : '0',
    DSH_QILING_SOUND_STATES: normalizeSoundStates(resolved.soundStates).join(','),
    DSH_QILING_BUBBLE_MODE: String(resolved.bubbleMode ?? defaults.bubbleMode),
    DSH_QILING_BUBBLE_STATES: (Array.isArray(resolved.bubbleStates) ? resolved.bubbleStates : defaults.bubbleStates).join(','),
    DSH_QILING_WEBUI_URL: resolveClientTarget({ ...config, ...resolved }).url,
    DSH_QILING_OPEN_LABEL: resolveClientTarget({ ...config, ...resolved }).label,
  })

  const applyLiveSettings = (next) => {
    if (!bridge || !reducer) return
    // Keep the environment used by a later Helper spawn in sync with the live
    // config; otherwise a crashed Helper would restart with stale values until
    // the replayed CONFIG snapshot arrives.
    bridge.options.env = { ...bridge.options.env, ...helperEnvironment(next) }
    for (const message of reducer.setIncludeSubagents(next.includeSubagents === true)) bridge.send(message)
    for (const message of reducer.setCopyOverrides(next.copyOverrides)) bridge.send(message)
    bridge.send(createMessage(CompanionMessageKind.CONFIG, {
      scale: next.scale ?? defaults.scale,
      bubbleScale: next.bubbleScale ?? defaults.bubbleScale,
      activityLevel: next.activityLevel ?? defaults.activityLevel,
      reducedMotion: next.reducedMotion === true,
      wander: next.wander !== false,
      extras: next.extras !== false,
      performanceMode: normalizePerformanceMode(next.performanceMode),
      soundEnabled: next.soundEnabled !== false,
      soundStates: normalizeSoundStates(next.soundStates),
      bubbleMode: next.bubbleMode ?? defaults.bubbleMode,
      bubbleStates: Array.isArray(next.bubbleStates) ? next.bubbleStates : defaults.bubbleStates,
      openUrl: resolveClientTarget({ ...config, ...next }).url,
      openLabel: resolveClientTarget({ ...config, ...next }).label,
    }))
  }

  const scheduleRestart = (next) => {
    if (restartTimer) clearTimeout(restartTimer)
    restartTimer = setTimeout(() => {
      restartTimer = undefined
      restartRuntime(next)
    }, 400)
    restartTimer.unref?.()
  }

  const startRuntime = (resolved) => {
    if (resolved.enabled === false) {
      logger.info?.('dsh-qiling is disabled')
      return
    }
    bridge = new HelperProcess({
      ...helperConfig,
      env: helperEnvironment(resolved),
      onSettingsChange: (report) => {
        if (typeof settings.update !== 'function') return
        const patch = {}
        if (Number.isFinite(report.scale)) patch.scale = Math.min(1.4, Math.max(0.55, report.scale))
        if (Number.isFinite(report.bubbleScale)) patch.bubbleScale = Math.min(1.2, Math.max(0.8, report.bubbleScale))
        if (typeof report.reducedMotion === 'boolean') patch.reducedMotion = report.reducedMotion
        if (PERFORMANCE_MODES.has(report.performanceMode)) patch.performanceMode = report.performanceMode
        if (Object.keys(patch).length === 0) return
        // Capture the host values before the write: the fallback only applies
        // while the host still holds the same baseline.
        const hostBefore = hostSettings.get()
        // Record before the write: DSH can resolve settings.update() without
        // the profile patch actually reaching disk. The store keeps the menu
        // value while the host holds either the old baseline or that value, and
        // a later host-side change (a third value) clears it.
        overrides.record(patch, hostBefore)
        void Promise.resolve(hostSettings.update(patch)).then(() => {
          diagnosticsLog.write('INFO', `persisted native menu settings: ${JSON.stringify(patch)}; fallback retained: ${JSON.stringify(overrides.snapshot())}`)
        }).catch((error) => {
          const detail = error instanceof Error ? error.message : String(error)
          diagnosticsLog.write(
            'ERROR',
            `settings.update failed for namespace "${hostSettings.namespace ?? 'dsh-qiling'}": ${detail}; settings-page namespaces (describe, not write targets): ${settingsPageNamespaceList() || '(none)'}; kept native menu values: ${JSON.stringify(overrides.snapshot())}`,
          )
          logger.warn?.(`dsh-qiling failed to persist helper settings: ${detail}`)
        }).finally(() => {
          // The Helper already applied the menu choice locally. Re-sending the
          // effective CONFIG keeps that choice in the replay snapshot if the
          // process restarts, and updates the environment for a later spawn.
          if (bridge) applyLiveSettings(settings.get())
        })
      },
    }, logger)
    // Mirror every companion message to in-page subscribers without changing
    // what the helper receives; the wrap is per-runtime and dies with it.
    const deliver = bridge.send.bind(bridge)
    bridge.send = (message) => {
      deliver(message)
      eventStream.broadcast(message)
    }
    reducer = new CompanionReducer({
      includeSubagents: resolved.includeSubagents === true,
      copyOverrides: resolved.copyOverrides,
    })
    if (!diagnosticsLogged) {
      diagnosticsLogged = true
      diagnosticsLog.write(
        'INFO',
        `settings persistence (activation): namespace="${hostSettings.namespace ?? 'dsh-qiling'}"; update=${typeof hostSettings.update === 'function'}; native-menu fallback: ${JSON.stringify(overrides.snapshot())}`,
      )
    }
    bridge.start()
    bridge.send(createMessage(CompanionMessageKind.HELLO, {
      state: CompanionState.IDLE,
      host: 'deepseek-harness',
      pluginVersion: pkg.version,
      message: 'Qiling connected to DSH',
    }))
    const startState = createMessage(CompanionMessageKind.STATE, {
      state: CompanionState.IDLE,
      phase: 'plugin-start',
      stage: '等待任务',
      message: '我在这儿等新任务哦',
      detail: 'DSH · 等待下一次任务',
    })
    lastStatus = startState
    bridge.send(startState)
    if (balance.get().status !== 'disabled') bridge.send(createMessage(CompanionMessageKind.BALANCE, balanceView.get()))
    logger.info?.('dsh-qiling companion bridge started')
  }

  startRuntime(settings.get())
  balance.configure(settings.get().enabled !== false && settings.get().balanceEnabled, settings.get().balanceSource)

  // The companion intentionally observes every DSH session. Loader entries may
  // live inside a scoped composition, so use the unscoped root bus and dispose
  // the registrations explicitly with this plugin's lifecycle.
  // Never let an exception from this optional companion escape into the shared
  // session bus: a throw here could stop every other subscriber from seeing
  // the event, which would look exactly like "installing the pet broke other
  // plugins".
  const offEvent = eventCtx.on('session/event', (session, event) => {
    if (!bridge || !reducer) return
    try {
      const turn = turnCost.observe(session, event)
      if (turn) history.record({ at: Date.now(), ...turn })
      const messages = reducer.handle(session, event)
      const status = messages.find((message) => message.kind === CompanionMessageKind.STATE)
      if (status) lastStatus = status
      if (turn && settings.get().showTurnCost !== false) {
        const line = formatCostLine(turn)
        if (line) {
          for (const message of messages) {
            if (message.kind === CompanionMessageKind.PULSE && message.state === CompanionState.SUCCESS) {
              message.detail = line
              message.ttlMs = Math.max(Number(message.ttlMs) || 0, 5200)
            }
          }
        }
      }
      for (const message of messages) bridge.send(message)
    } catch (error) {
      logger.error?.('dsh-qiling failed to handle session event', error)
    }
  }, { global: true })
  const offDisposed = eventCtx.on('session/disposed', (session) => {
    if (!bridge || !reducer) return
    try {
      turnCost.disposeSession(session)
      for (const message of reducer.disposeSession(session)) bridge.send(message)
    } catch (error) {
      logger.error?.('dsh-qiling failed to dispose session', error)
    }
  }, { global: true })

  const unwatch = settings.watch((next) => {
    // Disabling is the only path that tears the helper down.  Every other
    // setting is applied live through a CONFIG message, so sliders never
    // restart the pet.  Starting a previously-disabled runtime is debounced
    // to avoid spawning repeatedly while settings settle.
    try {
      balance.configure(next.enabled !== false && next.balanceEnabled, next.balanceSource)
      if (next.enabled === false) {
        if (restartTimer) {
          clearTimeout(restartTimer)
          restartTimer = undefined
        }
        stopRuntime('settings-change')
        return
      }
      if (!bridge) {
        scheduleRestart(next)
        return
      }
      if (restartTimer) {
        clearTimeout(restartTimer)
        restartTimer = undefined
      }
      applyLiveSettings(next)
    } catch (error) {
      // This callback runs inside the host's settings dispatch; a throw here
      // would take the host's settings service down with the pet.
      logger.error?.(`dsh-qiling failed to apply settings: ${error instanceof Error ? error.message : String(error)}`)
    }
  })
  // A credential or account change invalidates the old display immediately.
  const refreshBalance = () => {
    const next = settings.get()
    balance.configure(next.enabled !== false && next.balanceEnabled, next.balanceSource, true)
  }
  const offCredential = eventCtx.on('credentials/reference-updated', refreshBalance, { global: true })
  const offAccount = eventCtx.on('deepseek-account/signed-out', refreshBalance, { global: true })
  const offAccountCredential = eventCtx.on('credentials/record-updated', refreshBalance, { global: true })
  const offProvider = eventCtx.on('settings/document-updated', (ns) => {
    if (['llm-deepseek', 'llm-deepseek-api-key', balanceProviderNamespace(ctx)].includes(ns)) refreshBalance()
  }, { global: true })
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (httpCtx) => {
      httpCtx.effect(
        () => httpCtx.webServer.register({ kind: 'exact', path: CONFIG_ENDPOINT, handler: createConfigHandler(settings) }),
        'dsh-qiling: local settings endpoint',
      )
      httpCtx.effect(
        () => httpCtx.webServer.register({ kind: 'exact', path: EVENTS_ENDPOINT, handler: createEventsHandler(eventStream) }),
        'dsh-qiling: local event stream',
      )
      httpCtx.effect(
        () => httpCtx.webServer.register({ kind: 'exact', path: BALANCE_ENDPOINT, handler: createBalanceHandler(balanceView) }),
        'dsh-qiling: local balance endpoint',
      )
      httpCtx.effect(
        () => httpCtx.webServer.register({ kind: 'exact', path: DIAGNOSTICS_ENDPOINT, handler: createDiagnosticsHandler(collectSelfCheck) }),
        'dsh-qiling: local diagnostics endpoint',
      )
      httpCtx.effect(
        () => httpCtx.webServer.register({ kind: 'exact', path: USAGE_ENDPOINT, handler: createUsageHandler(history) }),
        'dsh-qiling: local usage history endpoint',
      )
      httpCtx.effect(
        () => httpCtx.webServer.register({
          kind: 'exact',
          path: LEDGER_ENDPOINT,
          handler: createLedgerHandler(usage, { onChange: publishLedgerChange }),
        }),
        'dsh-qiling: local usage ledger endpoint',
      )
      httpCtx.effect(
        () => httpCtx.webServer.register({ kind: 'exact', path: INSTALL_ENDPOINT, handler: createInstallHandler(readInstallPlan) }),
        'dsh-qiling: local install plan endpoint',
      )
      const assetRoutes = createAssetRoutes()
      if (assetRoutes) {
        httpCtx.effect(
          () => httpCtx.webServer.register({ kind: 'exact', path: MANIFEST_ENDPOINT, handler: assetRoutes.manifestHandler }),
          'dsh-qiling: local manifest endpoint',
        )
        httpCtx.effect(
          () => httpCtx.webServer.register({ kind: 'exact', path: FRAME_ENDPOINT, handler: assetRoutes.frameHandler }),
          'dsh-qiling: local frame endpoint',
        )
      }
    })
  }
  ctx.effect(() => () => {
    if (restartTimer) clearTimeout(restartTimer)
    restartTimer = undefined
    offEvent?.()
    offDisposed?.()
    offCredential?.()
    offAccount?.()
    offAccountCredential?.()
    offProvider?.()
    unwatch()
    settings.dispose?.()
    balance.stop()
    stopRuntime('dsh-host-stop')
  })
}

export function apply(ctx, config = {}) {
  // Settings is already a declared dependency. Keep observers on this fiber
  // so Loader's fiber-scoped volatile updates reach them.
  mount(ctx, config)
}

export {
  CompanionMessageKind,
  CompanionReducer,
  CompanionState,
  HelperProcess,
}
