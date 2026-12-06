#!/usr/bin/env node
// Print the install plan as JSON so shell wrappers and humans share one source
// of truth. Read-only: it never installs, exits DSH or writes settings.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildInstallPlan,
  defaultPackageFile,
  detectDshCli,
  detectProfile,
  probeProcesses,
  readInstalledVersion,
} from '../src/install-guard.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const argument = (name) => {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : undefined
}

function fail(message) {
  process.stderr.write(`install-plan: ${message}\n`)
  process.exit(2)
}

let packageVersion
try {
  packageVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
} catch (error) {
  fail(`无法读取插件版本：${error instanceof Error ? error.message : String(error)}`)
}
if (typeof packageVersion !== 'string' || !packageVersion) fail('插件 package.json 缺少 version')

const profile = argument('--profile') ?? detectProfile()
const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const plan = buildInstallPlan({
  profile,
  // Nothing is loaded here: this runs from a terminal while DSH is closed.
  loadedVersion: null,
  installedVersion: readInstalledVersion(join(home, 'profiles', profile)),
  packageVersion,
  packageFile: defaultPackageFile(packageVersion),
  dshCli: argument('--dsh-cli') ?? detectDshCli(),
  running: probeProcesses(),
  scriptPath: resolve(root, 'scripts', 'upgrade.ps1'),
})

process.stdout.write(`${serialize(plan, argv.includes('--ascii'))}\n`)

/**
 * Windows PowerShell 5.1 decodes a native command's stdout with the console code
 * page (GBK/936 on Chinese Windows), which can eat the quote characters inside
 * UTF-8 Chinese text and make `ConvertFrom-Json` fail at the first non-ASCII
 * field. `--ascii` emits \uXXXX escapes so the bytes are encoding-agnostic.
 */
function serialize(value, asciiOnly) {
  const text = JSON.stringify(value, null, 2)
  if (!asciiOnly) return text
  return text.replace(/[\u007f-\uffff]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`)
}
