<#
  dsh-superagent.ps1 — Windows 版 dsh-superagent 控制脚本

  替代官方 scripts/dsh-superagent（Python 3 + tmux + fcntl + ps + SIGINT）。
  这里用 Windows 原语：Start-Process 后台托管、taskkill 进程树、HTTP 探活。

  用法：
    powershell -ExecutionPolicy Bypass -File dsh-superagent.ps1 start
    powershell -ExecutionPolicy Bypass -File dsh-superagent.ps1 stop
    powershell -ExecutionPolicy Bypass -File dsh-superagent.ps1 restart
    powershell -ExecutionPolicy Bypass -File dsh-superagent.ps1 status
    powershell -ExecutionPolicy Bypass -File dsh-superagent.ps1 logs

  退出码（对齐官方 status 语义）：
    0 正常
    1 没在跑 / 重复实例 / 不应答 / runtime 报错
    2 非 runtime 组件报错
    3 等待 setup
#>
[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [ValidateSet('start', 'stop', 'restart', 'status', 'logs')]
  [string]$Action = 'status',
  # Deployment root holding home/, logs/, npm-global/ and repo/. Set DSH_SUPERAGENT_ROOT
  # instead of passing this switch when wrapping the script from another launcher.
  [string]$Root = $(if ($env:DSH_SUPERAGENT_ROOT) { $env:DSH_SUPERAGENT_ROOT } else { 'D:\dsh-superagent' }),
  # Keeps the elevated wrapper alive so the hidden service is not torn down with its
  # short-lived launcher console. Used only by the elevation branch below.
  [switch]$Supervise,
  # Removes the lock under the elevated token after a stop; a Medium-integrity parent
  # cannot delete a lock directory owned by the elevated service.
  [switch]$CleanLock
)

$ErrorActionPreference = 'Stop'

# ---- 部署根目录（其余路径都相对它） ----
$HomeDir  = Join-Path $Root 'home'
$NpmGlobal = Join-Path $Root 'npm-global'
$LogDir   = Join-Path $Root 'logs'
$PidFile  = Join-Path $LogDir 'superagent.pid'
$OutLog   = Join-Path $LogDir 'superagent-out.log'
$ErrLog   = Join-Path $LogDir 'superagent-err.log'
# Node and Git normally come from the machine-wide installs; fall back to PATH so the
# script also works on a host that keeps them elsewhere.
$NodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $NodeExe) { $NodeExe = 'C:\Program Files\nodejs\node.exe' }
$NodeDir = Split-Path $NodeExe -Parent
$GitExe  = (Get-Command git -ErrorAction SilentlyContinue).Source
$GitDir  = if ($GitExe) { Split-Path $GitExe -Parent } else { 'C:\Program Files\Git\cmd' }
# executor.prepare 走 `sh -c`，sh.exe 在 Git\bin（不在 Git\cmd），必须单独前置
$GitBin   = Join-Path (Split-Path $GitDir -Parent) 'bin'
$TaskKill = Join-Path $env:SystemRoot 'System32\taskkill.exe'
$Profile  = 'superagent'

# ---- 从 profile 读端口，读不到用 3808 ----
$Patch = Join-Path $HomeDir "profiles\$Profile\cordis.patch.yml"
$Port = 3808
if (Test-Path -LiteralPath $Patch) {
  $m = Select-String -LiteralPath $Patch -Pattern 'port:\s*(\d+)' | Select-Object -First 1
  if ($m) { $Port = [int]$m.Matches[0].Groups[1].Value }
}
$BaseUrl = "http://127.0.0.1:$Port"

# ---- stateDir 与锁路径 ----
# The plugin locks the whole state directory, so the lock sits beside machineDir,
# not inside its superagent/ subdirectory.
$StateDir = Join-Path $HomeDir 'state\superagent'
$LockFile = Join-Path (Split-Path $StateDir -Parent) 'superagent.lock'
if (Test-Path -LiteralPath $Patch) {
  $sm = Select-String -LiteralPath $Patch -Pattern 'stateDir:\s*[''"]?([^''"\r\n]+)' | Select-Object -First 1
  if ($sm) { $StateDir = $sm.Matches[0].Groups[1].Value.Trim() }
}

# ---- 环境 ----
function Set-DshEnv {
  $env:DSH_HOME = $HomeDir
  # 系统 PATH 里没有 nodejs，也没有 Git，必须自己前置
  $env:PATH = "$NodeDir;$NpmGlobal;$GitDir;$GitBin;" + $env:PATH
  # gh / git 的 ~ 落到 D 盘，agent 账号的 gh 配置也隔离在这里
  $env:HOME = $HomeDir
  $env:GH_CONFIG_DIR = Join-Path $HomeDir 'gh-agent'
  # worker 会话要模型凭据。DSH 支持从启动环境读 DEEPSEEK_API_KEY；本 profile 的 credentials
  # 只有面板会话授权，没有这个 key，所以从桌面版 .dsh 的 refs 段取。
  if (-not $env:DEEPSEEK_API_KEY) {
    foreach ($cred in @('C:\Users\Admin\.dsh\.credentials.yaml', (Join-Path $HomeDir '.credentials.yaml'))) {
      if (-not (Test-Path -LiteralPath $cred)) { continue }
      $line = Get-Content -LiteralPath $cred | Where-Object { $_ -match '^\s*DEEPSEEK_API_KEY\s*:\s*' } | Select-Object -First 1
      if ($line) {
        $env:DEEPSEEK_API_KEY = (($line -replace '^\s*DEEPSEEK_API_KEY\s*:\s*', '') -replace "['" + [char]34 + ']', '').Trim()
        break
      }
    }
  }
}

function Get-ApiState {
  param([int]$TimeoutSec = 10)
  try {
    $r = Invoke-WebRequest -Uri "$BaseUrl/orchestrator/api/state" `
      -Headers @{ 'x-orchestrator-request' = '1' } `
      -UseBasicParsing -TimeoutSec $TimeoutSec -ErrorAction Stop
    return ($r.Content | ConvertFrom-Json)
  } catch {
    return $null
  }
}

function Get-ListenerPid {
  $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { return [int]$c.OwningProcess }
  return $null
}

# ---- 动作 ----
function Invoke-Status {
  $api = Get-ApiState
  $listenPid = Get-ListenerPid
  if (-not $api) {
    Write-Host "dsh-superagent: 没有应答（$BaseUrl）" -ForegroundColor Red
    if ($listenPid) { Write-Host "  端口 $Port 被 PID $listenPid 占着，但 API 不应答" -ForegroundColor Yellow }
    else            { Write-Host "  端口 $Port 没有监听" -ForegroundColor Yellow }
    return 1
  }

  $runtime = $api.health.runtime
  $setup   = $api.setup

  Write-Host "dsh-superagent: 在跑" -ForegroundColor Green
  Write-Host "  URL        $BaseUrl"
  Write-Host "  PID        $listenPid"
  Write-Host "  stateDir   $($api.setup.machine.stateDir)"
  Write-Host "  负载       运行 $($api.load.running) / 排队 $($api.load.queued) / 上限 $($api.load.maxWorkers)"
  Write-Host "  暂停       $($api.paused)"
  Write-Host "  runtime    $($runtime.state) — $($runtime.detail)"

  # 未就绪组件
  foreach ($k in $api.health.PSObject.Properties.Name) {
    $h = $api.health.$k
    if ($h.state -ne 'ready' -and $k -ne 'runtime') {
      Write-Host "  $k  $($h.state) — $($h.detail)" -ForegroundColor Yellow
    }
  }

  if ($setup.problem) {
    Write-Host "  待配置     [$($setup.problem.place)] $($setup.problem.code)：$($setup.problem.detail)" -ForegroundColor Yellow
  }

  if ($runtime.code -eq 'setupPending') { return 3 }
  if ($runtime.state -ne 'ready')       { return 1 }
  if ($setup.problem)                   { return 2 }
  return 0
}

# 工单分支合回主仓库。没有 GitHub remote 时原版只在分支上留下 commit，主干永远不动，
# 等于没修。这里把 work\ 下每个 worktree 的 HEAD 分支合进它所属的主仓库；
# 已合并的分支 git 会返回 up-to-date，所以可以反复跑。冲突一律 abort，保留分支不动。
function Invoke-Merge {
  $Work = Join-Path $Root 'work'
  if (-not (Test-Path -LiteralPath $Work)) { return }
  foreach ($dir in Get-ChildItem -LiteralPath $Work -Directory -Force) {
    $gitFile = Join-Path $dir.FullName '.git'
    # 主仓库的 .git 是目录，worktree 的 .git 是文件；只处理后者
    if (-not (Test-Path -LiteralPath $gitFile -PathType Leaf)) { continue }
    $line = (Get-Content -LiteralPath $gitFile -Raw).Trim()
    if ($line -notmatch '^gitdir:\s*(.+)$') { continue }
    $link = $Matches[1].Trim()
    $repoGit = $link -replace '(?i)[\\/]worktrees[\\/][^\\/]+$', ''
    $repo = Split-Path -Parent $repoGit
    if (-not (Test-Path -LiteralPath $repo)) { continue }
    $branch = (& git -C $dir.FullName rev-parse --abbrev-ref HEAD 2>$null)
    if (-not $branch) { continue }
    $branch = $branch.Trim()
    if ($branch -match '^(HEAD|detached)$') { continue }
    $dirty = (& git -C $repo status --porcelain 2>$null)
    if ($dirty) { Write-Host "  merge skipped: $repo has uncommitted changes" -ForegroundColor Yellow; continue }
    & git -C $repo merge --no-ff $branch -m "merge $branch" 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) { Write-Host "  merged $branch -> $(Split-Path -Leaf $repo)" }
    else {
      & git -C $repo merge --abort 2>&1 | Out-Null
      Write-Host "  merge conflict on $branch, aborted (branch kept)" -ForegroundColor Yellow
    }
  }
}

function Invoke-Start {
  # 每轮 start（含计划任务）先把已完成工单的分支合回主干，再判断服务是否需要拉起
  Invoke-Merge
  # 中文成员名依赖安装包里的名字规则补丁；dsh 升级会覆盖该文件，所以每次拉起前幂等重打一次，失败不阻断启动
  $namePatch = Join-Path (Split-Path $PSScriptRoot -Parent) 'scripts\patch-agent-team-names.mjs'
  if (Test-Path -LiteralPath $namePatch) {
    & $NodeExe $namePatch (Join-Path $Root 'home\profiles') 2>&1 | ForEach-Object { Write-Host "dsh-superagent: $_" }
    if ($LASTEXITCODE -ne 0) { Write-Host "dsh-superagent: 成员名补丁未应用成功，继续启动" -ForegroundColor Yellow }
  }
  $existing = Get-ApiState -TimeoutSec 15
  if ($existing) {
    Write-Host "dsh-superagent: 已经在跑（$BaseUrl），不重复启动" -ForegroundColor Yellow
    Remove-ExtraQQHosts -Keep ([int](Get-ListenerPid))
    return 0
  }

  # 端口已有人监听但探活没通过：多半是服务正忙、探活超时。此时绝不能再起第二个实例——第二个实例
  # 会在初始化阶段再种一遍主会话、再投一遍老简报，白白烧掉一整轮上下文。等两秒补探一次再说。
  $listenPid = Get-ListenerPid
  if ($listenPid) {
    Start-Sleep -Seconds 2
    $existing = Get-ApiState -TimeoutSec 15
    if ($existing) {
      Write-Host "dsh-superagent: 已经在跑（$BaseUrl，补探成功），不重复启动" -ForegroundColor Yellow
      Remove-ExtraQQHosts -Keep ([int]$listenPid)
      return 0
    }
    Write-Host "dsh-superagent: 端口 $Port 已被 PID $listenPid 占用且 API 不应答，先停掉它或用别的端口" -ForegroundColor Red
    return 1
  }

  New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
  Set-DshEnv

  $cmd = "`"$NpmGlobal\dsh.cmd`" --profile $Profile --no-open"
  $p = Start-Process -FilePath 'cmd.exe' `
    -ArgumentList '/c', $cmd `
    -RedirectStandardOutput $OutLog `
    -RedirectStandardError  $ErrLog `
    -WindowStyle Hidden -PassThru

  Set-Content -LiteralPath $PidFile -Value $p.Id -Encoding ascii
  Write-Host "dsh-superagent: 已启动，PID $($p.Id)，等它就绪…"

  # 等服务起来（最多 45 秒）
  for ($i = 0; $i -lt 45; $i++) {
    Start-Sleep -Seconds 1
    if (Get-ApiState -TimeoutSec 3) {
      $token = ''
      if (Test-Path -LiteralPath $OutLog) {
        $mm = Select-String -LiteralPath $OutLog -Pattern 'token=([A-Za-z0-9_\-]+)' | Select-Object -Last 1
        if ($mm) { $token = $mm.Matches[0].Groups[1].Value }
      }
      Write-Host "dsh-superagent: 就绪" -ForegroundColor Green
      if ($token) { Write-Host "  面板 $BaseUrl/?token=$token" }
      else        { Write-Host "  面板 $BaseUrl" }
      Remove-ExtraQQHosts -Keep ([int](Get-ListenerPid))
      if ($Supervise) {
        $servicePid = Get-ListenerPid
        if ($servicePid) { Wait-Process -Id $servicePid } else { Wait-Process -Id $p.Id }
      }
      return 0
    }
  }

  Write-Host "dsh-superagent: 45 秒内没有就绪，看日志：$ErrLog" -ForegroundColor Red
  if (Test-Path -LiteralPath $ErrLog) {
    Get-Content -LiteralPath $ErrLog -Tail 30 | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkYellow }
  }
  return 1
}

# 端口之外的残留：一个丢掉端口的旧宿主仍会连着 QQ 机器人网关，同一次按钮点击就会被两个实例
# 各回一条，其中旧实例的回执看着像"审批找不到"。启动和停止之后都把当前实例之外的这类连接收掉。
function Remove-ExtraQQHosts {
  param([int]$Keep = 0)
  $ips = @(Resolve-DnsName -Name 'api.sgroup.qq.com' -Type A -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress } | ForEach-Object { $_.IPAddress })
  if (-not $ips.Count) { return }
  $owners = @(Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue |
    Where-Object { $_.RemotePort -eq 443 -and $ips -contains $_.RemoteAddress -and $_.OwningProcess -ne 0 -and $_.OwningProcess -ne $Keep } |
    Select-Object -ExpandProperty OwningProcess | Sort-Object -Unique)
  foreach ($owner in $owners) {
    $proc = Get-Process -Id $owner -ErrorAction SilentlyContinue
    if (-not $proc -or $proc.ProcessName -ne 'node') { continue }
    & $TaskKill /PID $owner /T /F 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) { Write-Host "  收掉重复的机器人在线实例 PID $owner" -ForegroundColor Yellow }
  }
}

function Invoke-Stop {
  $stopped = $false

  # 顺序很重要：先杀真正占端口的 node 本体，再杀 pidfile 里的 cmd 外包。
  # 反过来的话，cmd 被杀后 node 变成孤儿继续占端口，留下 superagent.lock。
  $listenPid = Get-ListenerPid
  $targets = @()
  if ($listenPid) { $targets += [int]$listenPid }

  if (Test-Path -LiteralPath $PidFile) {
    $pidValue = (Get-Content -LiteralPath $PidFile -Raw).Trim()
    if ($pidValue -match '^\d+$') { $targets += [int]$pidValue }
    Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
  }

  foreach ($tp in $targets) {
    & $TaskKill /PID $tp /T /F 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) { $stopped = $true }
  }

  # 等进程真的消失，而不只是端口释放：旧 node 可能在端口释放后仍握着 proper-lockfile 的锁，
  # 这时清锁并启动新实例，旧进程会把锁重建回来，新实例随即报 "Lock file is already being held"。
  foreach ($tp in $targets) {
    for ($i = 0; $i -lt 20; $i++) {
      if (-not (Get-Process -Id $tp -ErrorAction SilentlyContinue)) { break }
      Start-Sleep -Milliseconds 500
    }
  }

  # 等端口真的释放，最多 10 秒
  for ($i = 0; $i -lt 10; $i++) {
    Start-Sleep -Seconds 1
    if (-not (Get-ListenerPid)) { break }
  }

  # 兜底：端口仍被占就再杀一次
  $listenPid = Get-ListenerPid
  if ($listenPid) {
    & $TaskKill /PID $listenPid /T /F 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) { $stopped = $true }
    Start-Sleep -Seconds 2
  }

  # Every process we targeted is gone; delete the lock even if the TCP table still shows a
  # draining listener. Waiting on the process, not the port, is what makes this reliable.
  $alive = @($targets | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
  if ($alive.Count -eq 0) {
    $lock = $LockFile
    Start-Sleep -Seconds 2
    for ($k = 0; $k -lt 3; $k++) {
      if (-not (Test-Path -LiteralPath $lock)) { break }
      $removed = $false
      try { Remove-Item -LiteralPath $lock -Recurse -Force -ErrorAction Stop; $removed = $true } catch { }
      if (-not $removed) {
        try { [IO.Directory]::Delete($lock, $true); $removed = $true } catch { }
      }
      if ($removed) { Write-Host "  已清残留锁 $lock" }
      Start-Sleep -Milliseconds 700
    }
    if (Test-Path -LiteralPath $lock) {
      Write-Host "  残留锁清不掉：$lock，先不要启动，否则新实例会报 Lock file is already being held" -ForegroundColor Red
      return 2
    }
  }

  if ($stopped) { Remove-ExtraQQHosts; Write-Host 'dsh-superagent: 已停止' -ForegroundColor Green; return 0 }
  Remove-ExtraQQHosts
  Write-Host 'dsh-superagent: 没在跑' -ForegroundColor Yellow
  return 1
}

function Test-Admin {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  return (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Wait-DshGone {
  for ($i = 0; $i -lt 25; $i++) {
    $live = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine -match '--profile[ =]''?superagent\b' })
    if ($live.Count -eq 0) { return $true }
    if ($i -eq 20) {
      foreach ($p in $live) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
    }
    Start-Sleep -Seconds 1
  }
  return $false
}

function Remove-StaleLock {
  param([int]$MinimumSeconds = 0)
  $lock = $LockFile
  $started = Get-Date
  # The elevated child keeps working after Start-Process returns, so require three consecutive
  # quiet seconds (no DSH node, no lock) and an optional minimum window before declaring clean.
  $quiet = 0
  for ($i = 0; $i -lt 50; $i++) {
    $live = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine -match '--profile[ =]''?superagent\b' })
    if ($live.Count -gt 0) { $quiet = 0; Start-Sleep -Seconds 1; continue }
    if (Test-Path -LiteralPath $lock) {
      try { Remove-Item -LiteralPath $lock -Recurse -Force -ErrorAction Stop } catch { }
      if (Test-Path -LiteralPath $lock) { try { [IO.Directory]::Delete($lock, $true) } catch { } }
    }
    if (Test-Path -LiteralPath $lock) {
      $quiet = 0
    } else {
      $quiet++
      $elapsed = ((Get-Date) - $started).TotalSeconds
      if ($quiet -ge 3 -and $elapsed -ge $MinimumSeconds) { return $true }
    }
    Start-Sleep -Seconds 1
  }
  return $false
}

Set-DshEnv
try {
  [IO.File]::AppendAllText((Join-Path $LogDir 'control.log'),
    "$(Get-Date -Format o) action=$Action clean=$CleanLock supervise=$Supervise admin=$(Test-Admin) pid=$PID`r`n")
} catch { }

# The DSH host's Windows sandbox (windows-acl) lowers the workspace integrity label,
# which a Medium-integrity token cannot do. Run the service elevated so workspace-write
# confinement actually materialises instead of failing closed on every command.
if ($Action -in @('start', 'stop', 'restart') -and -not (Test-Admin)) {
  Write-Host 'dsh-superagent: 需要管理员权限启动沙箱，正在提权…' -ForegroundColor Yellow
  if ($Action -eq 'restart') {
    # Restart is stop (synchronous) then a fresh start. Running it as one elevated action
    # makes the parent mistake the old listener for the new one.
    $stop = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -PassThru -Wait `
      -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath, '-Root', $Root, 'stop', '-CleanLock')
    for ($i = 0; $i -lt 15; $i++) {
      if (-not (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) { break }
      Start-Sleep -Seconds 1
    }
    if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
      Write-Host 'dsh-superagent: 旧实例还占着端口，未启动新实例' -ForegroundColor Red
      exit 1
    }
    if (-not (Remove-StaleLock -MinimumSeconds 12)) {
      Write-Host 'dsh-superagent: 残留锁清不掉，未启动新实例' -ForegroundColor Red
      exit 1
    }
    $start = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -PassThru `
      -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath, '-Root', $Root, 'start', '-Supervise')
    for ($i = 0; $i -lt 90; $i++) {
      Start-Sleep -Seconds 1
      $api = Get-ApiState -TimeoutSec 3
      if ($api -and $api.health.runtime.state -eq 'ready') { break }
      if ($start.HasExited -and $start.ExitCode -ne 0) { break }
    }
    exit (Invoke-Status)
  }
  # A fresh start owns no lock; remove any leftover from a killed host before booting.
  if ($Action -eq 'start' -and -not (Get-ListenerPid)) {
    if (-not (Remove-StaleLock)) {
      Write-Host 'dsh-superagent: 残留锁清不掉，未启动实例' -ForegroundColor Red
      exit 2
    }
  }
  # Do not use -Wait for start: it would also wait for the detached node service.
  $extra = @()
  if ($Action -eq 'start') { $extra += '-Supervise' }
  if ($Action -eq 'stop') { $extra += '-CleanLock' }
  $elevated = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -PassThru `
    -ArgumentList (@('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath, '-Root', $Root, $Action) + $extra)
  if ($Action -eq 'stop') {
    $elevated.WaitForExit(60000) | Out-Null
    if (-not (Remove-StaleLock -MinimumSeconds 12)) {
      Write-Host 'dsh-superagent: 残留锁清不掉' -ForegroundColor Red
      exit 2
    }
    if (Get-ListenerPid) { exit 1 }
    exit 0
  }
  # The elevated child starts the service and exits; wait for runtime=ready, not merely a listener.
  for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 1
    $api = Get-ApiState -TimeoutSec 3
    if ($api -and $api.health.runtime.state -eq 'ready') { break }
    if ($elevated.HasExited -and $elevated.ExitCode -ne 0) { break }
  }
  exit (Invoke-Status)
}

switch ($Action) {
  'start'   { exit (Invoke-Start) }
  'stop' {
    $code = Invoke-Stop
    if ($CleanLock -and -not (Get-ListenerPid)) {
      # The dying host can re-create the lock for a moment after the port closes.
      Start-Sleep -Seconds 3
      $lock = $LockFile
      for ($k = 0; $k -lt 4; $k++) {
        if (-not (Test-Path -LiteralPath $lock)) { break }
        try { Remove-Item -LiteralPath $lock -Recurse -Force -ErrorAction Stop } catch { }
        if (Test-Path -LiteralPath $lock) { try { [IO.Directory]::Delete($lock, $true) } catch { } }
        Start-Sleep -Milliseconds 700
      }
      if (Test-Path -LiteralPath $lock) { Write-Host "  残留锁仍清不掉：$lock" -ForegroundColor Red; exit 2 }
      exit 0
    }
    exit $code
  }
  'restart' {
    Invoke-Stop | Out-Null
    # A killed host can still answer one in-flight request after its socket closes. Do not
    # let Invoke-Start mistake that stale answer for a live instance and skip the new start.
    for ($i = 0; $i -lt 15; $i++) {
      if (-not (Get-ListenerPid) -and -not (Get-ApiState -TimeoutSec 2)) { break }
      Start-Sleep -Seconds 1
    }
    if (Get-ApiState -TimeoutSec 2) {
      Write-Host 'dsh-superagent: 旧实例仍在应答，拒绝启动第二个实例' -ForegroundColor Red
      exit 1
    }
    exit (Invoke-Start)
  }
  'status'  { exit (Invoke-Status) }
  'logs'    {
    Write-Host "=== $OutLog ===" -ForegroundColor Cyan
    if (Test-Path -LiteralPath $OutLog) { Get-Content -LiteralPath $OutLog -Tail 40 }
    Write-Host "=== $ErrLog ===" -ForegroundColor Cyan
    if (Test-Path -LiteralPath $ErrLog) { Get-Content -LiteralPath $ErrLog -Tail 40 }
    exit 0
  }
}
