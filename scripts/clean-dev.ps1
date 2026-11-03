$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
Get-Process electron |
  Where-Object { $_.Path -like "$root\*" -or $_.Path -like '*\director-console\*' -or $_.Path -like '*\.tmp\e44\*' } |
  Stop-Process -Force
Remove-Item (Join-Path $root '.userdata') -Recurse -Force
Write-Host '已清理：项目 Electron 进程 + .userdata'
