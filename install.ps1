# Installs the VSCode layout for Herdr on Windows: layouts\vscode.json and mods\vscode.
# Herdr keeps its settings on Windows also when it runs through WSL, so this is the installer for both.
# Run install.cmd, or: powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1
# Anything it replaces is kept in %LOCALAPPDATA%\herdr-vscode-backups\<time>\.
$ErrorActionPreference = 'Stop'

$Herdr = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $HOME '.config\herdr-app' }
$Src = $PSScriptRoot
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$Backup = Join-Path $env:LOCALAPPDATA "herdr-vscode-backups\$Stamp"

if (-not (Test-Path -LiteralPath $Herdr -PathType Container)) {
  Write-Host "Herdr not found: $Herdr (start Herdr at least once, or set HERDR_APP_HOME)" -ForegroundColor Red
  exit 1
}
$Mods = Join-Path $Herdr 'mods'
$Layouts = Join-Path $Herdr 'layouts'
New-Item -ItemType Directory -Force -Path $Mods, $Layouts | Out-Null
$ModDst = Join-Path $Mods 'vscode'
$LayoutDst = Join-Path $Layouts 'vscode.json'

# Keep what is replaced.
if ((Test-Path -LiteralPath $ModDst) -or (Test-Path -LiteralPath $LayoutDst)) {
  New-Item -ItemType Directory -Force -Path $Backup | Out-Null
  if (Test-Path -LiteralPath $ModDst) { Move-Item -LiteralPath $ModDst -Destination (Join-Path $Backup 'mod-vscode') }
  if (Test-Path -LiteralPath $LayoutDst) { Copy-Item -LiteralPath $LayoutDst -Destination (Join-Path $Backup 'vscode.json') }
  Write-Host "The previous version is saved in $Backup"
}

# The mod folder appears whole (mod.json included), so Herdr never sees half of it.
$Tmp = Join-Path $Herdr ".vscode-install-$PID"
if (Test-Path -LiteralPath $Tmp) { Remove-Item -LiteralPath $Tmp -Recurse -Force }
Copy-Item -LiteralPath (Join-Path $Src 'mods\vscode') -Destination $Tmp -Recurse
Move-Item -LiteralPath $Tmp -Destination $ModDst

Copy-Item -LiteralPath (Join-Path $Src 'layouts\vscode.json') -Destination $LayoutDst

# What the panels run. With WSL they run in the distro, as on Linux.
$Wsl = $null
try { $Wsl = (Get-Content -LiteralPath (Join-Path $Herdr 'settings.json') -Raw -Encoding UTF8 | ConvertFrom-Json).wsl } catch { }
if ($Wsl) {
  Write-Host "Herdr runs through WSL ($Wsl): git and ripgrep are needed inside the distribution."
} else {
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host 'Warning: git not found. Install Git for Windows: https://git-scm.com/download/win' -ForegroundColor Yellow
  }
  if (-not (Get-Command rg -ErrorAction SilentlyContinue)) {
    Write-Host 'ripgrep (rg) not found: search will use git grep. To install it: winget install BurntSushi.ripgrep.MSVC'
  }
}

Write-Host ''
if (Get-Command herdr-app -ErrorAction SilentlyContinue) {
  & herdr-app check $ModDst
  Write-Host ''
  Write-Host 'Done. Switch to the layout with Ctrl+Shift+L or:'
  Write-Host '  herdr-app do layout.switch --name vscode'
} else {
  Write-Host 'Done. In Herdr, choose the VSCode layout: Ctrl+Shift+L or Settings > Look.'
}
