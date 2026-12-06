param(
  [string]$Profile,
  [string]$Dsh,
  [switch]$Check,
  [switch]$Yes,
  [int]$WaitSeconds = 20
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  throw 'Node.js was not found on PATH; run scripts/install-plan.mjs yourself or install Node.js.'
}

function Get-InstallPlan {
  param([string]$ProfileName)
  # --ascii keeps the JSON pure ASCII: Windows PowerShell 5.1 decodes native
  # stdout with the console code page and otherwise corrupts UTF-8 Chinese text
  # (and the quotes around it), which broke ConvertFrom-Json.
  $arguments = @((Join-Path $PSScriptRoot 'install-plan.mjs'), '--ascii')
  if ($ProfileName) {
    $arguments += @('--profile', $ProfileName)
  }
  $json = & $node.Source @arguments
  if ($LASTEXITCODE -ne 0) {
    throw "install-plan.mjs failed with exit code $LASTEXITCODE"
  }
  return ($json -join "`n") | ConvertFrom-Json
}

function Resolve-DshCli {
  param([string]$Explicit, [object]$Plan)
  $candidates = @()
  if ($Explicit) { $candidates += $Explicit }
  if ($env:DSH_CLI) { $candidates += $env:DSH_CLI }
  if ($Plan -and $Plan.dshCli) { $candidates += $Plan.dshCli }
  $onPath = Get-Command dsh -ErrorAction SilentlyContinue
  if ($onPath) { $candidates += $onPath.Source }

  # An Electron install records its root here, which is how the CLI is found on
  # machines where DSH was never added to PATH.
  $uninstallKeys = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )
  foreach ($entry in (Get-ItemProperty $uninstallKeys -ErrorAction SilentlyContinue)) {
    if ($entry.DisplayName -like '*DeepSeek Harness*' -and $entry.InstallLocation) {
      $candidates += (Join-Path $entry.InstallLocation 'resources\runtime\cli\bin\dsh.cmd')
    }
  }
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) {
      return $candidate
    }
  }
  return $null
}

$plan = Get-InstallPlan $Profile
$Profile = $plan.profile

# Installing while the host is alive is exactly what produces EPERM, so wait a
# little for the user to finish quitting instead of failing immediately.
$deadline = (Get-Date).AddSeconds($WaitSeconds)
while ($plan.state -eq 'blocked' -and -not $Check -and (Get-Date) -lt $deadline) {
  Write-Host 'DSH is still running - waiting for it to exit (Ctrl+C to abort)...'
  Start-Sleep -Seconds 3
  $plan = Get-InstallPlan $Profile
}

Write-Host ''
Write-Host ('Profile     : ' + $plan.profile)
Write-Host ('Installed   : ' + $(if ($plan.installedVersion) { $plan.installedVersion } else { '(none)' }))
Write-Host ('Target      : ' + $plan.packageVersion)
Write-Host ('State       : ' + $plan.state)
foreach ($reason in $plan.reasons) { Write-Host ('  - ' + $reason) }
foreach ($step in $plan.steps) { Write-Host ('  > ' + $step) }

if ($plan.state -eq 'blocked') {
  Write-Host ''
  Write-Host 'Refusing to install while DSH or the Qiling helper is running.'
  Write-Host 'Quit DSH from the tray (including the tray icon), then run this script again.'
  exit 1
}

if ($plan.state -eq 'up-to-date') {
  Write-Host ''
  if ($plan.restartPending) {
    Write-Host 'The profile already has this version; restart DSH for it to take effect.'
  } else {
    Write-Host 'Nothing to do.'
  }
  exit 0
}

if ($Check) {
  Write-Host ''
  Write-Host 'Check passed; run without -Check to install.'
  exit 0
}

$cli = Resolve-DshCli -Explicit $Dsh -Plan $plan
if (-not $cli) {
  Write-Host ''
  Write-Host 'Could not find the DSH CLI. Pass -Dsh <path to dsh.cmd> or set DSH_CLI.'
  exit 1
}

Write-Host ''
Write-Host ('Command: & ''' + $cli + ''' plugin --profile ' + $plan.profile + ' add ''' + $plan.packageFile + '''')
if (-not $Yes) {
  $answer = Read-Host 'Continue? [y/N]'
  if ($answer -notin @('y', 'Y', 'yes', 'YES')) {
    Write-Host 'Aborted.'
    exit 1
  }
}

& $cli plugin --profile $plan.profile add $plan.packageFile
if ($LASTEXITCODE -ne 0) {
  Write-Host ('Install failed with exit code ' + $LASTEXITCODE + '.')
  Write-Host ('Rollback: & ''' + $cli + ''' plugin --profile ' + $plan.profile + ' add dsh-qiling@0.1.23')
  exit $LASTEXITCODE
}

# Verify the profile actually carries the target version instead of trusting the
# exit code: an interrupted copy leaves a half-updated tree.
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME '.dsh' }
$installedFile = Join-Path $dshHome ('profiles\' + $plan.profile + '\node_modules\dsh-qiling\package.json')
if (-not (Test-Path -LiteralPath $installedFile)) {
  Write-Host 'Installed, but the profile package.json was not found to verify the version.'
  exit 1
}
$installedVersion = (Get-Content -LiteralPath $installedFile -Raw | ConvertFrom-Json).version
Write-Host ('Installed version: ' + $installedVersion)
if ($installedVersion -ne $plan.packageVersion) {
  Write-Host ('Expected ' + $plan.packageVersion + '. Restart is not safe until this matches.')
  exit 1
}

Write-Host ''
Write-Host 'Version verified. Start DSH again; the helper is copied into its cache on first launch.'
Write-Host ('Rollback: & ''' + $cli + ''' plugin --profile ' + $plan.profile + ' add dsh-qiling@0.1.23')
exit 0
