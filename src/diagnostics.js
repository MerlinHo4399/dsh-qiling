import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isLocalRequest, jsonResponse } from './local-http.js'

export const DIAGNOSTICS_ENDPOINT = '/plugins/dsh-qiling/diagnostics'

const MAX_LOG_LINES = 40
const MAX_LOG_BYTES = 8192

export function bundledHelperPath(packageDir, platform = process.platform, arch = process.arch) {
  if (platform === 'win32') {
    return join(packageDir, 'runtime', 'bin', 'win32-x64', 'dsh-qiling-helper.exe')
  }
  if (platform === 'linux') {
    const folder = arch === 'arm64' ? 'linux-arm64' : 'linux-x64'
    return join(packageDir, 'runtime', 'bin', folder, 'dsh-qiling-helper')
  }
  if (platform === 'darwin') {
    return join(packageDir, 'runtime', 'bin', 'darwin', 'dsh-qiling-helper.app', 'Contents', 'MacOS', 'dsh-qiling-helper')
  }
  return undefined
}

export function helperCacheRoot(version, { platform = process.platform, environment = process.env, home = homedir() } = {}) {
  const safeVersion = String(version || 'unknown').replaceAll(/[^a-zA-Z0-9._-]/g, '_')
  if (platform === 'win32') {
    const base = environment.LOCALAPPDATA || join(home, 'AppData', 'Local')
    return join(base, 'dsh-qiling', safeVersion)
  }
  if (platform === 'linux') {
    const base = environment.XDG_CACHE_HOME || join(home, '.cache')
    return join(base, 'dsh-qiling', safeVersion)
  }
  return undefined
}

/** Remove obvious credential shapes from a diagnostic log tail. */
export function redact(text) {
  return String(text ?? '')
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer ***')
    .replace(/((?:api[_-]?key|token)\s*[=:]\s*)[^\s"',]+/gi, '$1***')
}

export function readLogTail(file, { maxLines = MAX_LOG_LINES, maxBytes = MAX_LOG_BYTES } = {}) {
  if (!file) return []
  try {
    const size = statSync(file).size
    if (!size) return []
    const start = Math.max(0, size - maxBytes)
    const length = size - start
    const buffer = Buffer.alloc(length)
    const fd = openSync(file, 'r')
    try {
      readSync(fd, buffer, 0, length, start)
    } finally {
      closeSync(fd)
    }
    return buffer.toString('utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-maxLines)
      .map(redact)
  } catch {
    return []
  }
}

/**
 * Build the self-check report used by the settings page and the local
 * diagnostics endpoint. Every filesystem read is best-effort: a broken or
 * unreadable installation must still produce a useful report.
 */
export function collectDiagnostics({
  packageDir,
  version,
  platform = process.platform,
  arch = process.arch,
  environment = process.env,
  home = homedir(),
  helperLogPath,
  usageFile,
  userSettingsFile,
  settingsWritable = false,
  settingsNamespace,
  balance = {},
  dshVersion,
  dshHome,
} = {}) {
  const bundledPath = bundledHelperPath(packageDir, platform, arch)
  let helperExists = false
  let helperSize
  try {
    if (bundledPath) {
      const stat = statSync(bundledPath)
      helperExists = stat.isFile()
      helperSize = stat.size
    }
  } catch {
    helperExists = false
  }
  const logTail = readLogTail(helperLogPath)
  const hints = []
  if (!bundledPath) {
    hints.push('当前平台没有随包 Helper，插件会回退到 Python 运行。')
  } else if (!helperExists) {
    hints.push('Helper 可执行文件不存在：安装包可能不完整，建议重新安装同一版本。')
  } else if (helperSize === 0) {
    hints.push('Helper 可执行文件为空：安装包可能不完整，建议重新安装同一版本。')
  }
  if (settingsWritable === false) {
    hints.push('设置服务当前为只读：重启 DSH 后再尝试修改设置。')
  }
  if (balance.status === 'not-configured') {
    hints.push('余额未配置：请在 DSH 中配置 DeepSeek API Key，或登录 DeepSeek 账户。')
  }
  if (logTail.some((line) => /failed to start|giving up|readiness timed out/i.test(line))) {
    hints.push('Helper 日志显示启动失败或超时，请结合日志尾部和 DSH 终端输出排查。')
  }
  hints.push('升级或卸载插件前请完全退出 DSH（含托盘）；Windows 上 Helper 占用会让 pnpm 报 EPERM。')

  return {
    generatedAt: new Date().toISOString(),
    plugin: { version, packageDir },
    runtime: {
      platform,
      arch,
      node: process.version,
      dshHome,
      dshVersion,
    },
    helper: {
      bundledPath,
      exists: helperExists,
      size: helperSize,
      cacheRoot: helperCacheRoot(version, { platform, environment, home }),
      logPath: helperLogPath,
      logTail,
    },
    data: { usageFile, userSettingsFile },
    settings: { writable: settingsWritable, namespace: settingsNamespace },
    balance: {
      status: balance.status,
      source: balance.source ?? null,
      summary: balance.summary ?? '',
    },
    hints,
  }
}

export function createDiagnosticsHandler(collect) {
  return (req, res) => {
    if (!isLocalRequest(req)) {
      jsonResponse(res, 403, { error: 'local access only' })
      return
    }
    if (req.method !== 'GET') {
      jsonResponse(res, 405, { error: 'method not allowed' })
      return
    }
    let report
    try {
      report = collect()
    } catch (error) {
      jsonResponse(res, 500, { error: error instanceof Error ? error.message : String(error) })
      return
    }
    jsonResponse(res, 200, report)
  }
}
