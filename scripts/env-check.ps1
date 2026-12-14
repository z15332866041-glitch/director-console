$ErrorActionPreference = 'Continue'
$results = [System.Collections.Generic.List[object]]::new()

function Add-Check([string]$name, [scriptblock]$test) {
  try {
    $detail = & $test
    $results.Add([pscustomobject]@{ Item = $name; Status = 'PASS'; Detail = "$detail" })
  } catch {
    $results.Add([pscustomobject]@{ Item = $name; Status = 'FAIL'; Detail = $_.Exception.Message })
  }
}

Add-Check 'Node >= 22' {
  $v = (node --version)
  if ([int]($v.TrimStart('v').Split('.')[0]) -lt 22) { throw "需要 Node >= 22，当前 $v" }
  $v
}
Add-Check 'pnpm' { pnpm --version }
Add-Check 'Git' { git --version }
Add-Check 'Python 3.12' {
  $cands = @()
  $uv = Get-Command uv -ErrorAction SilentlyContinue
  if ($uv) {
    $p = (& uv python find 3.12 2>$null)
    if ($p) { $cands += $p }
  }
  $py = Get-Command py -ErrorAction SilentlyContinue
  if ($py) {
    $p = (& py -3.12 -c "import sys;print(sys.executable)" 2>$null)
    if ($p) { $cands += $p }
  }
  $pattern = Join-Path $env:APPDATA 'uv\python\cpython-3.12*\python.exe'
  $cands += (Get-ChildItem $pattern -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
  $exe = $cands | Select-Object -First 1
  if (-not $exe) { throw '未找到 Python 3.12（uv / py -3.12 / uv 目录均未命中）' }
  (& $exe --version) + " @ $exe"
}
Add-Check '工作区可写' {
  $f = Join-Path (Get-Location) '.write-test'
  Set-Content -Path $f -Value 'ok' -Encoding utf8
  Remove-Item $f
  'ok'
}
Add-Check '语料目录' {
  $p = 'D:\工作\短剧素材\示例项目\素材'
  if (-not (Test-Path $p)) { throw "缺少语料目录 $p" }
  $n = (Get-ChildItem $p -Recurse -File).Count
  "$n files"
}

$results | Format-Table -AutoSize
if ($results.Status -contains 'FAIL') { exit 1 }
