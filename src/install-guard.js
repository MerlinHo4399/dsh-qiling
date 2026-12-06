import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { isLocalRequest, jsonResponse } from './local-http.js'

export const INSTALL_ENDPOINT = '/plugins/dsh-qiling/install-plan'

// The packaged helper is renamed with its size (dsh-qiling-helper-46992411), and
// the development binary is dsh-qiling-helper.exe, so match the stem only.
const HELPER_PATTERN = /dsh-qiling-helper/i
// The desktop shell process on Windows is "DeepSeek Harness.exe"; the CLI is dsh.
// Helper names also contain "dsh-", so helpers are classified first and excluded.
const HOST_PATTERN = /deepseek[ -]?harness|(^|[\\/\s"'])dsh(\.exe|\.cmd)?(["'\s]|$)/i

const ROLLBACK_VERSION = '0.1.23'

function firstCsvField(line) {
  const match = /^"((?:[^"]|"")*)"/.exec(line.trim())
  return match ? match[1].replaceAll('""', '"') : line.trim().split(',')[0]
}

/**
 * Turn raw process listings into bare executable names.
 * Windows uses `tasklist /FO CSV /NH`; POSIX uses `ps -A -o comm=`.
 */
export function parseProcessList(output, platform = process.platform) {
  if (typeof output !== 'string') return []
  const lines = output.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)
  if (platform === 'win32') return lines.map(firstCsvField).filter(Boolean)
  return lines.map((line) => line.split(/\s+/u)[0]).filter(Boolean)
}

/** Split process names into host shells and helper processes. */
export function classifyProcesses(names) {
  const helpers = []
  const hosts = []
  for (const name of names ?? []) {
    if (typeof name !== 'string' || !name) continue
    if (HELPER_PATTERN.test(name)) helpers.push(name)
    else if (HOST_PATTERN.test(name)) hosts.push(name)
  }
  return {
    dsh: hosts.length,
    helpers: helpers.length,
    names: [...new Set([...hosts, ...helpers])].slice(0, 8),
  }
}

/**
 * Read the running process table. A failure is reported, never thrown: a missing
 * `tasklist` must not break the settings page or an install script.
 */
export function probeProcesses({ platform = process.platform, run } = {}) {
  const execute = run ?? ((file, args) => execFileSync(file, args, {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  }))
  let output
  try {
    output = platform === 'win32'
      ? execute('tasklist', ['/FO', 'CSV', '/NH'])
      : execute('ps', ['-A', '-o', 'comm='])
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      dsh: 0,
      helpers: 0,
      names: [],
    }
  }
  return { ok: true, ...classifyProcesses(parseProcessList(output, platform)) }
}

/** Read the version a profile actually has on disk, or undefined when absent. */
export function readInstalledVersion(profileDir) {
  try {
    const document = JSON.parse(readFileSync(join(profileDir, 'node_modules', 'dsh-qiling', 'package.json'), 'utf8'))
    return typeof document.version === 'string' ? document.version : undefined
  } catch {
    return undefined
  }
}

/** Pick the profile to print in install commands. One profile is unambiguous. */
export function detectProfile({ home = homedir(), environment = process.env } = {}) {
  const explicit = environment.DSH_PROFILE
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim()
  try {
    const root = join(environment.DSH_HOME || join(home, '.dsh'), 'profiles')
    const profiles = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
    if (profiles.length === 1) return profiles[0]
  } catch {
    // A missing profiles directory just means the default name is the best guess.
  }
  return 'desktop'
}

export function defaultPackageFile(version, { home = homedir(), environment = process.env } = {}) {
  const root = environment.DSH_HOME || join(home, '.dsh')
  return join(root, 'plugin-packages', `dsh-qiling-${version}.tgz`)
}

/**
 * Find the DSH CLI that owns this installation. Inside the desktop app the host
 * binary sits next to `resources/`, so its directory is the install root.
 */
export function detectDshCli({ execPath = process.execPath, environment = process.env, exists = existsSync } = {}) {
  const explicit = environment.DSH_CLI
  if (typeof explicit === 'string' && explicit.trim() && exists(explicit.trim())) return resolve(explicit.trim())
  const relative = join('resources', 'runtime', 'cli', 'bin', 'dsh.cmd')
  const candidates = [join(dirname(execPath), relative), join(dirname(execPath), '..', relative)]
  if (environment.ProgramFiles) candidates.push(join(environment.ProgramFiles, 'DeepSeek Harness', relative))
  if (environment.LOCALAPPDATA) candidates.push(join(environment.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', relative))
  for (const candidate of candidates) {
    try {
      if (exists(candidate)) return resolve(candidate)
    } catch {
      // A candidate that cannot be checked is simply skipped.
    }
  }
  return undefined
}

/**
 * Decide, without side effects, whether an install may proceed right now.
 *
 * - `blocked`: DSH or the helper is still running; installing would hit EPERM.
 * - `restart-pending`: the profile already has a newer version than the one the
 *   running process loaded (the hot-swap state) — restart instead of installing.
 * - `up-to-date`: the profile already carries the target version.
 * - `ready`: a clean install can run.
 */
export function buildInstallPlan({
  profile = 'desktop',
  loadedVersion,
  installedVersion,
  packageVersion,
  packageFile,
  dshCli,
  scriptPath,
  running = { ok: true, dsh: 0, helpers: 0, names: [] },
} = {}) {
  const reasons = []
  const steps = []
  const busy = Boolean(running && (running.dsh > 0 || running.helpers > 0))

  const upToDate = Boolean(installedVersion && packageVersion && installedVersion === packageVersion)
  const restartPending = Boolean(loadedVersion && installedVersion && loadedVersion !== installedVersion)
  // "Up to date" wins over "blocked": the panel runs inside DSH, so the host is
  // always running. Only an install that still has work to do is blocked.
  let state = 'ready'
  if (upToDate) state = 'up-to-date'
  else if (busy) state = 'blocked'

  if (running && running.ok === false) {
    reasons.push(`无法读取进程列表（${running.error ?? '未知原因'}），请自行确认 DSH 已完全退出。`)
  }
  if (state === 'blocked') {
    // Electron runs several processes under the same executable name, so the
    // count is a hint that DSH is alive, not a number of windows.
    if (running.dsh > 0) reasons.push(`DSH 正在运行（${running.dsh} 个同名进程），整个插件目录被占用。`)
    if (running.helpers > 0) reasons.push(`器灵 Helper 仍在运行（${running.helpers} 个进程），Helper 文件会被锁住。`)
    steps.push('托盘图标 → 退出，并确认任务栏和托盘里都没有 DSH 图标。')
    steps.push('在任务管理器里确认「DeepSeek Harness.exe」与「dsh-qiling-helper」都已结束。')
  }

  if (state === 'up-to-date') {
    reasons.push(`已安装版本 ${installedVersion} 与目标版本一致，无需重复安装。`)
  }
  if (restartPending) {
    reasons.push(`磁盘上已是 ${installedVersion}，但当前进程加载的是 ${loadedVersion}，需要重启 DSH 才会生效。`)
  }
  if (state === 'ready') {
    reasons.push(`将把 ${installedVersion ?? '未安装'} 升级到 ${packageVersion}。`)
    steps.push('重新打开 DSH，在「插件自检」里确认版本与 Helper 一致。')
  }

  const target = packageFile ?? defaultPackageFile(packageVersion)
  const invoke = dshCli ? `& "${dshCli}"` : 'dsh'
  return {
    state,
    reasons,
    steps,
    restartPending,
    loadedVersion: loadedVersion ?? null,
    installedVersion: installedVersion ?? null,
    packageVersion: packageVersion ?? null,
    packageFile: target,
    profile,
    running,
    dshCli: dshCli ?? null,
    command: `${invoke} plugin --profile ${profile} add "${target}"`,
    rollbackCommand: `${invoke} plugin --profile ${profile} add dsh-qiling@${ROLLBACK_VERSION}`,
    script: 'scripts/upgrade.ps1',
    scriptPath: scriptPath ?? null,
  }
}

/**
 * GET handler for the install plan. The plugin can only advise: it runs inside
 * DSH, so it cannot exit the host it is meant to replace.
 */
export function createInstallHandler(readPlan) {
  return (req, res) => {
    if (!isLocalRequest(req)) {
      jsonResponse(res, 403, { error: 'local access only' })
      return
    }
    if (req.method !== 'GET') {
      jsonResponse(res, 405, { error: 'method not allowed' })
      return
    }
    try {
      jsonResponse(res, 200, readPlan())
    } catch (error) {
      jsonResponse(res, 500, { error: error instanceof Error ? error.message : String(error) })
    }
  }
}
