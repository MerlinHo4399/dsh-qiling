param(
  [string]$Python = $env:DSH_QILING_BUILD_PYTHON
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$entry = Join-Path $projectRoot 'runtime\helper.py'
$output = Join-Path $projectRoot 'runtime\bin\win32-x64'
$work = Join-Path $projectRoot '.build\helper'
$projectPython = Join-Path $projectRoot '.build\python-env\Scripts\python.exe'

if (-not $Python) {
  $Python = if (Test-Path -LiteralPath $projectPython) { $projectPython } else { 'python' }
}

New-Item -ItemType Directory -Force -Path $output, $work | Out-Null

& $Python -c "import PyInstaller, PySide6; print(f'PyInstaller {PyInstaller.__version__}; PySide6 {PySide6.__version__}')"
if ($LASTEXITCODE -ne 0) {
  throw "The selected Python cannot import both PyInstaller and PySide6. Install requirements into the same interpreter or set DSH_QILING_BUILD_PYTHON. Selected: $Python"
}

# Keep unrelated tools' DLL directories out of dependency discovery. Older
# UCRT DLLs from image tools in PATH can make the frozen QtCore fail to load.
$buildPaths = & $Python -c "import json, os, sys; from pathlib import Path; import PySide6, shiboken6; print(json.dumps([str(Path(sys.executable).parent), sys.base_prefix, os.path.join(os.environ['SystemRoot'], 'System32'), os.environ['SystemRoot'], str(Path(PySide6.__file__).parent), str(Path(shiboken6.__file__).parent)]))"
if ($LASTEXITCODE -ne 0) { throw 'Unable to resolve the isolated Helper build paths' }
$originalBuildPath = $env:PATH
try {
  $env:PATH = ($buildPaths | ConvertFrom-Json) -join ';'

  & $Python -m PyInstaller `
    --noconfirm `
    --clean `
    --onefile `
    --console `
    --name dsh-qiling-helper `
    --distpath $output `
    --workpath $work `
    --specpath $work `
    --runtime-tmpdir "%LOCALAPPDATA%\dsh-qiling\tmp" `
    --paths (Join-Path $projectRoot 'runtime') `
    $entry
  $buildExit = $LASTEXITCODE
} finally {
  $env:PATH = $originalBuildPath
}

if ($buildExit -ne 0) {
  throw "PyInstaller failed with exit code $buildExit"
}

$executable = Join-Path $output 'dsh-qiling-helper.exe'

# PyInstaller's one-file bootloader is sensitive to the executable path length
# on Windows; this repository can live deeper than the production cache path.
# Smoke-test a short-path copy with the assets beside it, exactly like the
# plugin's %LOCALAPPDATA% cache layout.
$smokeRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('dsh-qiling-smoke-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $smokeRoot | Out-Null
try {
  $smokeExe = Join-Path $smokeRoot 'dsh-qiling-helper.exe'
  Copy-Item -LiteralPath $executable -Destination $smokeExe
  Copy-Item -LiteralPath (Join-Path $projectRoot 'assets') -Destination (Join-Path $smokeRoot 'assets') -Recurse
  & node (Join-Path $PSScriptRoot 'test-packaged-helper.mjs') --executable $smokeExe --timeout-ms 45000
  if ($LASTEXITCODE -ne 0) {
    throw "Packaged helper visual smoke test failed with exit code $LASTEXITCODE"
  }
} finally {
  Remove-Item -LiteralPath $smokeRoot -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Output $executable
