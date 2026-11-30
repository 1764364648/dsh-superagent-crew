# 把仓库里的流程/岗位技能包装进数字员工真正加载的技能目录（~/.dsh/skills）。
# 仓库 skills/ 是源，~/.dsh/skills 是员工运行时读盘的地方；只改源不同步，员工看到的还是旧正文。
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File scripts\sync-skills.ps1 [-WhatIf]
param([switch]$WhatIf)

$ErrorActionPreference = 'Stop'
$source = Join-Path (Split-Path -Parent $PSScriptRoot) 'skills'
if ($env:DSH_HOME) { $root = $env:DSH_HOME } else { $root = Join-Path (Split-Path -Parent $PSScriptRoot) 'home' }
$target = Join-Path $root 'skills'
if (-not (Test-Path -LiteralPath $source)) { throw "skill source not found: $source" }
if (-not (Test-Path -LiteralPath $target)) { New-Item -ItemType Directory -Path $target | Out-Null }

# 上游导入包：与 flow/role 包一样，仓库是唯一源，安装到员工目录时不许留旧副本。
$imported = @('defect-loop-standard', 'module-regression', 'verification-loop', 'orch-fix-defect', 'requesting-code-review', 'receiving-code-review')
$packages = Get-ChildItem -LiteralPath $source -Directory |
  Where-Object { $_.Name -like 'flow-*' -or $_.Name -like 'role-*-evidence' -or $imported -contains $_.Name }
if (-not $packages) { throw "no flow/role packages under $source" }

$copied = 0
foreach ($package in $packages) {
  $manifest = Join-Path $package.FullName 'SKILL.md'
  if (-not (Test-Path -LiteralPath $manifest)) { Write-Warning "skip $($package.Name): no SKILL.md"; continue }
  $destination = Join-Path $target $package.Name
  if ($WhatIf) { Write-Host "would sync $($package.Name) -> $destination"; continue }
  Copy-Item -LiteralPath $package.FullName -Destination $target -Recurse -Force
  $copied++
}
if (-not $WhatIf) {
  $verified = $packages | Where-Object { Test-Path -LiteralPath (Join-Path (Join-Path $target $_.Name) 'SKILL.md') }
  Write-Host "synced $copied package(s) into $target; verified $($verified.Count)/$($packages.Count) with SKILL.md"
  if ($verified.Count -ne $packages.Count) { throw 'some packages did not land; check permissions on the target directory' }
}
