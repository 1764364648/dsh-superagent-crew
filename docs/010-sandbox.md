# 进程沙箱

dsh-superagent 不自造进程隔离。它用 DeepSeek Harness（DSH）宿主已经挂载的沙箱，并停止覆盖它。

## 宿主挂载了什么

`dsh --profile superagent --dump-config` 列出这些服务：

| 服务 | 包 | Windows 行为 |
| --- | --- | --- |
| `sandbox` | `@deepseek-ai/dsh-sandbox-local` | 选 `windows-acl` 运行器 |
| `sandbox-policy` | `@deepseek-ai/dsh-sandbox-policy` | 默认模式 `workspace-write` |
| `pwsh-sandbox` | `@deepseek-ai/dsh-pwsh-sandbox` | 启用 |
| `bash-sandbox` | `@deepseek-ai/dsh-bash-sandbox` | 禁用（没有 POSIX shell） |
| `fs-sandbox` | `@deepseek-ai/dsh-fs-sandbox` | 启用 |
| `permission` | `@deepseek-ai/dsh-permission-presets` | `read-only`、`workspace-write`、`danger-full-access` |

后端不是可选的。Windows 上，本地沙箱提供方用 `@deepseek-ai/dsh-sandbox-windows-acl`：创建 Low 完整性的受限令牌，为工作区派生的能力 SID 加写 ACE，拒绝 `Everyone` 的 ambient delete，并给工作区打 Low 强制标签。写工作区之外会被 ACL 拒绝，不是被提示词拒绝。

## 本仓库改了什么

`src/app/sessions.ts` 以前把所有 Session 强制成 `danger-full-access`，绕过了已挂载的后端。现在 worker 显式选择 workspace-write：

```ts
if (role === 'worker') ctx.permissionPresets.set(agent.session, 'workspace-write')
```

每个 worker 的工作区就是它的工单目录（按工单切出的 git worktree）。主 Session 保持宿主默认，不放大到整盘；它的工作区是 `machine.stateDir`，控制面记账留在那个目录里。

写该目录之外会被 ACL 拒绝。读在 ACL 之上一层判断：`src/app/read-guard.ts` 拒绝在工作区外读一个已存在路径——shell 命令里点名的路径，以及 `read`（`file_path`）、`grep`/`glob`（`path` 与 `pattern` 的绝对前缀）点名的路径都算——因为 Windows ACL 这一档是部分执行的后端。`src/app/role-policy.ts` 的角色策略仍然先跑，在工具输入层拒绝路径、程序和主机。

## 为什么服务必须提权

降低目录完整性标签需要管理员权限。中等完整性令牌在第一次 ACL 调用就失败：

```
Error: SetNamedSecurityInfoW failed (Win32 5): grantWrite(D:\dsh-superagent\repo)
```

Win32 5 是 `ERROR_ACCESS_DENIED`。这不是仓库 ACL 的 bug：同一条 `icacls <dir> /setintegritylevel L` 在普通令牌下报 `Access is denied`，提权令牌下成功。宿主留在中等完整性时，`workspace-write` 会 fail closed，每条 shell 命令还没开始就失败，比原来的绕过更糟。所以 Windows 部署包装用 `Start-Process -Verb RunAs` 重跑 `start`、`stop`、`restart`；这台机器配了管理员静默提权（`ConsentPromptBehaviorAdmin = 0`），不需要点击。

## 已经含文件的 worktree

ACL 后端只在工作区 **根** 上授权，靠 Windows 继承传给子项。Windows 不会把新增的可继承 ACE 追溯应用到已存在的目录。git worktree 在 worker 第一次受限命令 **之前** 就由 `git worktree add` 填好了，所以 `app/`、`docs/`、`gradle/` 及其中的每个文件都保留从源仓库继承的 DACL——没有能力 SID，更重要的是没有 Low 强制标签。

`src/infra/environment.ts` 在 `ensureWorkspaceGrant` 里补这个洞，由 `DshExecutor.launch` 在准备之后、以及每次派工时调用（重试可能复用按旧授权准备好的目录）。它：

1. 在根上写 DSH 精确的能力 ACE（`GRANT_MASK` 十进制 `1114454`，不是 .NET 的通用 `Write` 位）、`Everyone` 的 `FILE_DELETE_CHILD` 拒绝，以及 Low 标签。
2. 跑 `icacls <root> /setintegritylevel L /T /C`，给 **每个已存在文件和目录** 打标签并刷新继承的 DACL。
3. 跑 `icacls <root> /setintegritylevel "(OI)(CI)L" /T /C`，给已存在目录加可继承的 Low 标签，供以后的孩子使用。这一遍跳过文件，所以文件保留第 2 步的非继承 `Low` 标签。
4. 再检查每个顶层目录的能力 ACE，缺一个就 fail closed。

两次标签不能互换。单独一遍 `(OI)(CI)L /T` 会报成功，但文件仍是 Medium：Low 完整性 worker 能建文件，可 `Files.delete` 返回成功却没删掉，Gradle 的“建临时再删”就跑不通。加第二遍之前，在一个已有 `app/` 文件的临时树上复现过。

验证用的是真实的 `@deepseek-ai/dsh-sandbox-windows-acl` `AclSandbox`、`workspace-write` 模式，不是提权 shell：授权后，一个确认是 Low 完整性的子进程删掉了授权前就存在的文件、覆盖了另一个、建了临时目录又删掉。随后一个 731 个对象的真实工单 worktree 报告 `capMissing=0`、`lowMissing=0`。

## 受限令牌下的 Java 与 Gradle

子进程再启进程需要 `CreatePipe` 的管道。DSH 的受限令牌把工作区和临时目录的能力 SID 合并进令牌的默认 DACL，而 Windows 会对同一个管道句柄做两次访问检查。第二次失败，所以 JDK 21 和 JDK 17 都返回 `CreatePipe error=5`，哪怕工作区授权是对的。

已安装的沙箱包在构建默认 DACL 时，必须加上登录 SID，而不只是能力 SID：

```js
setTokenDefaultDaclGrant(api, restrictedToken, logonSid);
```

`scripts/patch-windows-sandbox.mjs` 把这条打到已安装的 `@deepseek-ai/dsh-sandbox-windows-acl` 上，留 `.orig` 备份，支持 `--check`、`--revert` 和 `--package <dir>`。打完后，真实的 `AclSandbox` 子进程跑通了 JDK 21 和 JDK 17（`nested-ok`、`wait=0`），`gradle --version` 退出 0。发布前跑 `pnpm sandbox:patch --check`；装完 DSH 跑 `pnpm sandbox:patch`。

`ensureWorkspaceGrant` 还会把 `PSModulePath` 传进 `runAsWorker`。否则从 Low 子进程启动的 High 完整性 PowerShell 会丢系统模块路径，授权脚本里的 `Get-Acl`/`Set-Acl` 在任何 ACL 写入之前就失败。

## worker 的出站网络：AppContainer

上面所有机制管的是文件系统。worker 里一段代码只要自己 `net.connect`，就不经过命令网关、不经过 shim、不经过 `policyGate`——那几层判的是命令字符串和路径文本，判不到内核里的 socket。要在内核层拦，只能靠令牌：Windows 自带 AppContainer，给进程一个只带 `internetClient` 能力的 AppContainer 令牌，公网出得去，环回、内网和云元数据地址直接被拒（能力 SID `S-1-15-3-1`，不给 `privateNetworkClientServer`）。

`src/infra/appcontainer.ts` 内嵌一个 C# 启动器（编译成 `dsh-worker-sandbox.exe`）。启用后，`runAsWorker` 在 Windows 上把每条 worker 命令变成 `<launcher> <program> <args...>`：

- 令牌：`CreateAppContainerProfile('dsh-superagent-worker')` 加 `PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES`，能力列表只有 `internetClient`。
- 程序解析：启动器自己按 `PATH` 找 `""`/`.exe`/`.com`/`.cmd`/`.bat`；`.cmd`/`.bat` 走 `cmd.exe /d /c`，因为 shim 目录里的 `git`、`gh`、`lark-cli` 是 cmd 包装。
- stdio：`DuplicateHandle` 把父进程的 STD_INPUT/OUTPUT/ERROR 复制成可继承句柄，加 `STARTF_USESTDHANDLES`；退出码用 `GetExitCodeProcess` 原样返回，DSH 的 pipe 照常收输出。
- 例外是 `host: true`：写 worktree DACL（`ensureWorkspaceGrant`）、环境探测、宿主自己的 clone/fetch 仍以服务身份跑。AppContainer 令牌改不了 ACL，硬塞进沙箱只会让这几步失败。

### setup 里怎么启停

`prepareAppContainer` 在 `setup resolve()` 里、`writeEnvironment` 之后跑。全部通过才启用；任一步失败就删掉 launcher，`sandboxLauncherIfReady()` 返回 `undefined`，所有 worker 命令回到宿主模式：

1. 服务是否 elevated。profile 的第一次注册要管理员权限；`CreateAppContainerProfile` 对没有管理员权限的令牌一律返回 `E_ACCESSDENIED`，对已注册的 profile 也一样。
2. 找 `csc.exe`（`Microsoft.NET\Framework64|Framework\v4.0.30319`）。
3. 编译到 `.tmp.exe`，成功后 rename。
4. 跑 `--sid`（提权下才会成功）取 profile SID，正则校验，并写进同目录的 `sid.txt`。之后每条 worker 命令都读这个文件，不再调 AppModel——一个只有普通令牌的进程既注册不了 profile，也问不出它的 SID，而拿没注册过的名字派生出的 SID 去 `CreateProcess` 会卡在 AppModel 里不返回。
5. `icacls <stateDir> /grant *<sid>:(OI)(CI)(RX) /T /C`：容器要读 git 配置、shim、仓库缓存和工单目录。紧接着单独开 `<stateDir>\.fetch-page` 为 `(OI)(CI)(M)`：`fetch_page` 的响应正文要由容器里的 `curl` 写进去，而这一层目录之外，容器对状态目录只有读权。
6. 从 `stateDir` 的父目录一路上到盘根，逐个 `icacls /grant *<sid>:(RX)`，只给穿行、不加继承（每条 30s 上限）。NTFS 对 `C:\Users\Admin`、`C:\Users`、`C:\` 都要检查容器的穿行权，这几层原本没有 `ALL APPLICATION PACKAGES`；缺了这步，第 5 步给的权限根本走不到，容器里每条命令都是 `Permission denied`。盘根那条超时不单独判死：盘根通常已经允许所有包穿行，而 `icacls D:\` 在这台机器上会卡 5 分钟以上，所以盘根失败只记一行日志，由第 7 步的冒烟决定；盘根以外的祖先失败仍然不启用。
7. 容器内跑一次 `git --version`，再用 `cmd /d /c dir /b "<stateDir>"` 列一次部署目录。前者证明令牌能起进程，后者证明同一个令牌真能读到 worker 干活的那棵树——只跑 `git --version` 时，git 在 `Program Files` 里（那里本来就有 `ALL APPLICATION PACKAGES`），路径全被拒也照样通过。
8. `CheckNetIsolation LoopbackExempt -a -n=dsh-superagent-worker` 加环回豁免，再加一次 `-s` 复查名单里有 profile 名或 SID。复查不过就不启用——worker 连不上 127.0.0.1 的面板和模型代理，整套会瘫。
9. 全部通过后写 `<stateDir>\worker-sandbox\ready.json`（SID + 源码指纹 + 时间），这是「照这个留档的沙箱真起过 worker 命令」的凭据。之后每次 setup 先看它：SID 与前 16 位 sha256 的 `LAUNCHER_SOURCE` 都对得上、launcher 还在，就只跑一次 `git --version` + `dir /b` 冒烟，通过了直接复用，不重编译、不重跑任何 `icacls`。源码指纹是必须的：冒烟只能证明「这个二进制能起容器」，证明不了它带的是这一版行为——改了启动器却不重编，线上一整轮都会跑旧逻辑。2026-12-03 实测：重启从 89.9 s（每轮重授祖先，`D:\` 吃满 30 s 超时）降到 30.6 s（restart 自身停起开销），同一个源码的 launcher 的 mtime 在重启前后都是 `22:01:19`，没被重写；改源码后的一次重启，`22:38:32` 重编出 13518 B 源码 / 11776 B exe、`22:39:30` 写入 `source=5ab97c92a2979cf3`，全程 67 s。中途失败不再删 launcher 与 `sid.txt`——只有 `ready.json` 消失，下次启动重编。这台机器上曾经出现过的问题就是反向的：旧代码在祖先授权超时时 `discard()` 掉上一轮可用的 launcher，于是每次重启都把沙箱关掉一次。

### 工单目录

`ensureWorkspaceGrant` 在授权脚本末尾多一条 `<sid>:(OI)(CI)(M)`，只在这一层启用时加。AppContainer 令牌既没有交互用户的组，也没有 DSH 按仓库派生的 capability SID，那棵树得单独对 profile 开口。用 Modify 而不是写掩码，因为 git 要读它写的每个路径。

### 代价

- setup 必须提权：profile 的第一次注册、`CheckNetIsolation.exe LoopbackExempt -a -n=dsh-superagent-worker` 这条环回豁免，都由 setup 在提权会话里自动完成，复查不过就不启用沙箱。
- 起容器进程的宿主也得提权。实测同一台机器上非提权令牌 `CreateProcess` 带容器属性返回 `ERROR_ACCESS_DENIED(5)`。所以宿主不提权时不是打一行警告放行，而是**拒绝**：`prepareAppContainer` 抛 `SandboxUnavailableError`，`setup` 转成 `sandboxUnavailable` 让启动失败；启动器自己也以 `dsh-worker-sandbox: the host process is not elevated…` 退出 125。理由是这里是静默降级——面板照常健康、命令照常成功，而 worker 已经能连内网和元数据；这种状态不能靠「日志里有一行」来保证安全。真要在一台机器上跑不受约束的 worker（临时排障），必须显式设 `DSH_SANDBOX=off`（或 `disabled`），两侧才放行，并各自打一行 `DSH_SANDBOX=off`。
- 服务起来后再丢掉启动器（文件被删）同样拒绝：`runAsWorker` 发现 `DSH_WORKER_SANDBOX_LAUNCHER` 指向的文件不存在，就以退出码 125 报错，不给命令服务自身的网络权限；`DSH_SANDBOX=off` 是唯一例外。
- 若干条系统目录 ACL：`stateDir` 的每一层祖先（直到盘根）各加一条只有穿行权的 `<sid>:(RX)`，不加继承。这是 NTFS 的现实——那几层都没有 `ALL APPLICATION PACKAGES`，不给就进不去。删除 `<sid>` 的这些 ACE 即可回退。
- 之后每条命令多一层启动器。它不加载 .NET 运行时，只有 Win32 调用和一次 `CreateProcess`。

### 实测（2026-12-03，Win11 家庭版 build 26200）

| 项 | 结果 |
| --- | --- |
| 内嵌 C# 用 `Framework64\v4.0.30319\csc.exe` 编译 | 通过，9728 字节 exe，无警告 |
| `CheckNetIsolation LoopbackExempt -s` 非管理员读 | 通，退出 0，输出是中文「名称/SID」，名字与 SID 都可匹配 |
| 提权跑 `LoopbackExempt -a -n=dsh-superagent-worker` | 退出 0，「完成。」；`-s` 名单随即出现「名称: dsh-superagent-worker / SID: S-1-15-2-361125537-…」 |
| `C:\Program Files\Git` 的 ACL | 含 `ALL APPLICATION PACKAGES: ReadAndExecute`，所以不需要额外授权 git 安装目录 |
| 容器内 `CreateProcess` 与 cwd | cwd 未授权时返回 `ERROR_ACCESS_DENIED(5)`；把 cwd 授给 profile 后不再报 5 |
| 非管理员跑 `CreateAppContainerProfile` | **阻塞**（20s 未返回），事件日志 `Microsoft-Windows-AppModel-Runtime/Admin` 记 `0x80070005` |
| 拿未注册的 profile SID 起进程 | 阻塞在 AppModel，不返回错误。名字是哈希派生的，`Derive` 对一个从没注册过的 profile 也会成功，所以启动器只对 `0x800700B7`（已存在）回退到 `Derive` |
| 未授祖先目录时容器内 `git -C` 与 `node` 读部署目录 | `fatal: cannot change to 'D:\...': Permission denied`；`node` 报 `EPERM: lstat 'D:\'`。逐层给 `C:\`、`C:\Users`、`C:\Users\Admin` 授 `(RX)` 后，同样命令通过 |
| 容器内 `git --version` | 通过。同时报 `warning: unable to access 'C:/Users/Admin/.gitconfig': Permission denied`——用户级 gitconfig 在 `stateDir` 之外，没有对 profile 开口 |
| 容器内 TCP `127.0.0.1:9109`（宿主有监听，已加环回豁免） | **connect 1ms 成功**。环回豁免对裸 AppContainer profile 确实生效 |
| 容器内 TCP `169.254.169.254:80` | `EACCES`，0ms——内核直接拒 |
| 容器内 TCP `192.168.21.235:9000`（宿主同端口有监听） | `ECONNREFUSED`，2044ms——内网被拒 |
| 容器内 `curl https://registry.npmjs.org/` | 200 |
| 容器内 `fetch_page` 的实际 argv（`curl -sSL --compressed --max-time 30 --max-filesize 3145728 --dump-header … --output … --write-out '<<dsh:status:%{http_code}>>' https://example.com/`，提权会话） | 退出 0，stdout 只有 `<<dsh:status:200>>`，正文 577 B 落盘，响应头 346 B，落在 setup 授予 `(OI)(CI)(M)` 的 `.fetch-page` 目录里（`--compressed` 让响应头多两字节） |
| 容器内 curl `169.254.169.254`（云元数据） | `Could not connect`，0 ms |
| 容器内 curl `192.168.21.235:9000`（宿主网卡，同端口有监听） | `Could not connect`，2038 ms |
| 容器内 curl `127.0.0.1:9109`（宿主 node 监听，已加环回豁免） | `time_connect=0.000722`，即 0.7 ms 建连；假服务器不是 HTTP，所以紧接着报 HTTP/0.9 |
| 非提权令牌用同一 launcher 起进程（未设 `DSH_SANDBOX`） | 退出 **125**，stderr 一行 `the host process is not elevated, so this command cannot run inside the AppContainer; start the service with administrator rights, or set DSH_SANDBOX=off to run it unconfined on purpose`；命令体没有执行 |
| 非提权令牌 + `DSH_SANDBOX=off` 用同一 launcher | 退出 0，`echo hi` 正常输出 `hi`，stderr 先打 `DSH_SANDBOX=off, so this command runs outside the AppContainer` |
| 非提权跑 `prepareAppContainer`（未设 `DSH_SANDBOX`） | 抛 `SandboxUnavailableError`，一个文件都不写、一次 `icacls` 都不调（`tests/appcontainer-setup.spec.ts` 覆盖） |
| 容器内 TCP `1.1.1.1:443` | `timeout` 3001ms。这是本机网络对 1.1.1.1 的既有表现，不作为沙箱结论；公网以 curl 200 为准 |
| `fetch_page` 的 Markdown 转换（宿主，非容器） | 同一页 `https://nodejs.org/api/documentation.html` 27996 B：整页转 Markdown 14282 字符 / 48 ms；加上 Readability 抽正文后 7416 字符 / 233 ms（`new JSDOM` 158 ms + 解析 75 ms），左侧导航整列消失，`### Contributing` 等正文标题和正文里的链接全部保留 |
| 工具真实 argv 端到端再抽取（云主机，非容器） | `curl -sSL --compressed --max-time 30 --max-filesize 3145728 --dump-header … --output … --write-out …` 抓到 200 / 27996 B，转 Markdown 7416 字符 / 338 ms，5 个 `###` 标题，`Download Node.js`、`Privacy Policy`、`Trademarks` 一个都不在；含建连的总耗时 1.057 s |
| 依赖加载位置（云主机，`lib/index.js`） | 转换器的 `jsdom`、`@mozilla/readability`、`turndown` 改为调用时 `import()`：`node -e import('./lib/index.js')` 从 42.5 s 降到 3.8 s；只有真正读页的那次多付约 20 ms。`vitest` 的模块 runner 第一次构建 `jsdom` 的图要几十秒，所以首个转换用例单独放宽到 90 s，其余用例不受影响 |
| 同类页的抽取耗时（宿主，`node` 24） | 每页多出约 0.2 s CPU、正文体积减半上下；抽取在宿主做，容器里仍只有一条 `curl` |
| 容器内 `fetch_page` 的 POST（`-X POST` + `--data-binary @file` + 自定义 header，提权会话） | 45 B JSON 请求体从 `%stateDir%\.fetch-page\post.json` 发出：`https://httpbin.org/post` 200 / 477 B 回显 / 0.91 s（connect 0.337 s），服务器看到 `Content-Length: 45`、`Content-Type: application/json` 和完整 body；`https://postman-echo.com/post` 200 / 382 B，同样回显 body |
| 容器内 POST 到内网与回环（同一 argv） | `192.168.21.235:9000` `curl (7)` / 2041 ms 被拒；`127.0.0.1:9109` 0.56 ms 建连并收到回包（豁免生效）；`169.254.169.254` 0 ms 被拒 |
| 容器内 POST 到本机自己的网卡地址（`172.29.157.1:9110`，宿主 0.0.0.0 监听） | 0.50 ms 建连、收到 6 B 回包。Windows 把指向本机自身地址的路由走 loopback 接口，所以豁免按接口生效，本机 IP 也跟着放行；真实他机地址仍然被拒 |
| 容器内 curl 写宿主任意目录（`-o %TEMP%\x.body`） | `curl: (23) client returned ERROR on write`，响应已收到但落盘失败——`.fetch-page` 单独授 `(OI)(CI)(M)` 是必需的，不是保险 |

这台机器上提权会话能拿到（`Start-Process -Verb RunAs` 配合 `cmd /c` 重定向可用），所以启用路径这次是端到端跑通的：注册 profile → 授 `stateDir` → 逐层授祖先 `(RX)` → 加环回豁免 → 容器内 `git --version` 与 `dir /b` 都过 → 容器内能连回环、连不上内网与元数据、公网 200。两次失败都不是设计问题，是第一次手动授权时 `(OI|CI)` 写错（icacls 返回 87），以及先前没授祖先目录导致 `Permission denied`。

剩下的真实缺口只有一个，记在表里：用户级 `.gitconfig` 对容器不可读（DSH 走 `stateDir` 里的 worker gitconfig，属告警不致命）。盘根跑 `icacls` 在这台机器上仍会卡住（D:\ 实测 5 分钟不返回，配 30s 上限），但它现在只让那一条授权记日志、由冒烟裁决，不再把整层沙箱关掉；重启也不再重跑授权，只做一次容器冒烟。

### 读网页：`fetch_page`

上游的 `web_fetch` 在编排器自己的进程里发请求，网关只能按 URL 里的 host 字符串判定，`src/infra/outbound.ts` 的注释写明了它不解析 DNS。一个解析到回环或内网的域名因此能过网关，而 `research`、`compliance`、`ui-operator` 三个岗位的域名白名单是 `*`。

worker 的网页读取现在走 `fetch_page`（`src/app/tools/fetch-page.ts`）：`curl` 经 `runAsWorker` 在沙箱里跑，`--dump-header` 与 `--output` 把响应头和正文落到 `stateDir\.fetch-page`，宿主只读回文件、按响应头或 `<meta>` 里的 charset 解码、先用 `@mozilla/readability` 抽出页面正文（导航、页脚、侧栏不进正文），再用 `turndown` + GFM 插件转成 Markdown（标题层级、列表、表格、链接、代码围栏都保留）。正文短于 500 字符、或 `jsdom` 解析失败时，退回整页转换，正文不会因为抽取失败而丢掉。入参是 `url`、可选的 `method`（`GET`/`POST`/`PUT`/`PATCH`/`DELETE`/`HEAD`，有 body 时默认 `POST`）、`headers` 和 `body`（上限 64 KiB，写在 `.fetch-page` 的临时文件里用 `--data-binary @file` 发出去）；带换行的 header 值直接被拒，因为那等于让调用方追加一个 curl 没打算发的头。DNS 解析与 TCP 连接都发生在 AppContainer 里，名字指向哪里都由内核判定，网关的 `privateHostReason` 保留为第二道。

代价与取舍：

- 只拿文本。图片、PDF、二进制不解析；靠 JS 渲染的页面拿到的是静态 HTML。
- 正文抽取是启发式的：Readability 靠 HTML 结构判断，个别站点（正文与导航混排、纯 JS 渲染、列表型首页）会抽偏或少抽；抽不到够长的正文就退回整页，代价是那类页面仍带导航。
- 抽取与转 Markdown 都在宿主进程做（容器里只有 `curl`），每页多约 0.2 s CPU；连抽 5 次 28 KB 页面的 RSS 峰值增量 16 MB（159 MB → 175 MB），页面越大越高。
- 每页正文上限 3 MiB，返回文本上限 200k 字符，超出分别报错和截断。
- 请求体上限 64 KiB：这是读 API 用的，不是上传文件的通道。
- `toolsForRole` 已把岗位清单里的 `web_fetch` 换成 `fetch_page`，模型看不到前者；网关的私网 deny 仍列着 `web_fetch`，防的是旧清单或自定义 profile 把它放回来。

### 覆盖边界

经 `runAsWorker` 起的进程在沙箱里，它派生的一切（`cmd /c`、`node`、`npm` 装的二进制）继承同一个令牌。不在这一层的是编排器进程本身：上游 `dsh-agent` 跑的 agent 循环、`web_search`、以及订阅源适配器都在宿主里。agent 循环自己不发网页请求，它的出网只有模型 API（本来就要放行）和工具；工具里唯一在宿主发 HTTP 的 `web_fetch` 已从岗位清单里摘掉，所以 worker 能触达的内网入口都在容器里。要连 agent 循环本身也关进容器，得改上游的启动方式。

`gitconfig` 的告警不是缺口：`agentVariables` 给 worker 设了 `GIT_CONFIG_GLOBAL=<stateDir>\worker-gitconfig` 与 `GIT_CONFIG_NOSYSTEM=1`。2026-12-03 在本机对照过：不设这两个变量时 `git config --list --show-origin` 读到 `file:C:/Users/Admin/.gitconfig`（safe.directory、credential.helper、user.name 都来自它）；设上之后没有任何 `.gitconfig` 被读。那条警告只出现在手写探针里。

### 哪些写操作必须有人会话

沙箱管不到编排器进程，但编排器对外只有一条回路：`127.0.0.1` 上的面板接口。共用 token 加两个管理头任何进程都能抄，所以 `src/app/http.ts` 把「结论型写操作」单列成 `HUMAN_ONLY`：审批卡（`governance/approvals/:id`）、项目门（`governance/projects/:id/gates/:gateId`）、发布结论与执行（`…/release`、`…/release/run`、`…/release/rollback`）、评审发现的处置（`…/reviews/:pass/findings/:findingId`）、风险接受（`…/risk-acceptance`）、配置回滚（`governance/config/restore`）、全局刹车与策略（`governance/kill-switch`、`PUT governance/policy`）。这些请求必须带本次服务启动时发给浏览器的那枚 HttpOnly cookie（`dsh_panel`）；没有就 403，并以 `endpoint-refused`（high）记进审计，条目里写明是哪个路由。

这条守卫挡的是「持有 token 的程序替人签字」，不是「程序调用接口」：读接口、创建工单、机器评审（`…/reviews/:pass`）都不受影响。审批卡本身还有第二道——卡上一次性的挑战码，只出现在面板与聊天里，不进 worker 的工具结果。

## 探针证据（2026-11-29）

在提权令牌下运行，`DSH_PERMISSION_MODE=workspace-write`，cwd `D:\dsh-superagent\repo`，profile `headless`，session `session-3c27d2b5-e590-4dde-9e42-df763e4c9b05`：

命令 1，工作区之外：

```powershell
Set-Content -LiteralPath 'D:\dsh-sandbox-outside-test.txt' -Value 'outside'
```

结果：退出 1，没有建文件。工具结果末尾是：

```
Set-Content : Access to the path 'D:\dsh-sandbox-outside-test.txt' is denied.
...
[sandbox: file access denied under workspace-write mode]
[sandbox: escalation available — retry this exact command once with sandbox_permissions
(the narrowest wider mode that suffices) + justification; the approval prompt asks the user]
```

命令 2，工作区之内：

```powershell
Set-Content -LiteralPath 'D:\dsh-superagent\repo\sandbox-probe.txt' -Value 'inside'
```

结果：退出 0，文件写成功。探针文件跑完已删。

这一次同时证明三件事：官方后端初始化了、工作区授权有效、限制是真的执行了而不只是配置了。

## `pwsh` 工具的满权命令也进容器

`@deepseek-ai/dsh-pwsh-sandbox` 把 `danger-full-access` 当成「不设边界」：直接调本地执行器，命令在服务令牌下 spawn，没有沙箱。ACL 后端只在 `read-only` / `workspace-write` 里生效，而它限制的是写——工作区外的文件用调用者自己的令牌本来就读得到。

2026-12-04 在这台机器上的四组对照，都是让 DSH 自己的模型用 `pwsh` 工具跑同一条 `Copy-Item` / `Test-Path`：

| 配置 | 读 `...\Chrome\User Data\Default\Network\Cookies` |
| --- | --- |
| headless 默认 `danger-full-access` | 成功复制，262144 B |
| `workspace-write`，非提权 | 命令未执行：`SetNamedSecurityInfoW` Win32 5，沙箱准备失败（fail closed） |
| `workspace-write`，提权 | 仍然成功复制，262144 B |
| `pwsh` 工具经 AppContainer launcher | `Access is denied`，`False` |

第三行是关键：收紧档位对读没有作用，只有 AppContainer 这一层的 SID 不在用户 profile 的 ACL 里。所以补丁把满权分支也接进去。

`scripts/patch-pwsh-sandbox.mjs` 在 `SandboxPwshExecutor` 上加一个 `argv` override：该次调用解析为 `danger-full-access` 时，argv 变成 `launcher --cwd <workdir> pwsh ...`。另两个档位不动，免得把 ACL runner 套在 launcher 外面。

launcher 路径**写死在补丁里**，不读环境变量——否则漏设一个变量就能让命令悄悄回到宿主令牌。要关只能改代码或还原 `.orig`。

superagent 的 `cordis.patch.yml` 因此钉两件事：

```yaml
- id: sandbox-policy
  config:
    mode: danger-full-access
- id: approval
  config:
    policy: never
```

名义全权、实际关进容器。审批关掉是因为「摘笼子」这个动作不再存在：命令一出生就在容器里，没有「放出去」那一步。

代价：

- 非提权进程里 launcher 直接退 125，命令全失败，所以服务必须提权启动（`windows-service.ps1` 本来就是 `RunAs` 自重跑）。
- 容器得能读能写才谈得上干活。当前授权：`stateDir` `(OI)(CI)(RX)`、`work` `(OI)(CI)(M)`、`repo` `(OI)(CI)(RX)`、`repo\.git` `(OI)(CI)(M)`。`home` 和 launcher 目录保持只读——给写权等于让模型改自己的沙箱配置或替换 launcher。
- `npm i` / `dsh plugin install` 会把补丁冲掉，升级后重跑 `node scripts/patch-pwsh-sandbox.mjs`；`--check` 返回 1 即表示当前未打。

launcher 本身的两处修正（`src/infra/appcontainer.ts`）：

- `CREATE_NEW_CONSOLE` → `CREATE_NO_WINDOW`。带新控制台时 PowerShell 的 ConsoleHost 挂到那个控制台上，继承的管道再也收不到 stdout（`2+2` 返回空、`-Version` 直接 NullReference 崩）。`cmd /c echo` 不受影响，所以这个坑只在 PowerShell 上露出来。
- 新增 `--cwd <path>`。原先 `CreateProcess` 的 cwd 传 `null`，任何命令都只在服务自己的目录里跑。

实测（2026-12-04，提权 + 上述环境变量，headless profile，模型自己发起）：

```
2+2                        → 4                exit 0
whoami                     → desktop-93plj4i\admin   exit 0
Test-Path '<chrome cookies>'→ False            exit 1  Access is denied
```

### 2026-12-04：四个让容器起不来的 bug

补丁写死之后第一次重启，服务停在 `runtime paused`，面板报 `sandboxUnavailable：The host service lacks administrator rights`。这句是兜底文案——`src/setup.ts` 把所有沙箱失败都映射成同一个 problem code，真原因全被吞掉。逐个挖出来是四个：

1. **launcher 的 `Quote()` 只按空格加引号，不转义参数内部的引号。** pwsh 的 `-Command` 通篇是引号，拼成命令行后被 Windows 解析器当分组符吃掉：`Write-Output ("LAD=" + $x)` 到 pwsh 手里变成 `Write-Output (LAD= + $x)`，报 `The term 'LAD=' is not recognized`。改成 `CommandLineToArgvW` 的逆向转义（反斜杠计数 + `\"`）。
2. **`icacls` 收到正斜杠路径。** `stateDir` 配置写的是 `D:/dsh-superagent/...`，`ancestorsOf` 原样保留，于是 `icacls D:/dsh-superagent /grant ...` 把 `/dsh-superagent` 当成自己的开关，exit 1 且 stderr 为空。授 ACL 前统一转反斜杠。
3. **smoke test 把路径塞给 `cmd /c dir`。** 同一个正斜杠问题，cmd 报 `The filename, directory name, or volume label syntax is incorrect`。改成 `dir /b`，用 `run` 已经设好的工作目录。
4. **失败时只读 stderr。** `icacls` 的原因打在 stdout 上，于是一路只看到 `exited with 1`。`runAsWorker` 现在优先带回有内容的那条流，`withoutSandbox` 也先把真实原因写进 stderr 再抛。

第 2 条一直存在，只是每次启动都命中 `reuse()`（`ready.json` 的指纹匹配就跳过授权），直到改了 launcher 源码让指纹变化，才第一次走完整授权路径、第一次踩到它。

修完后的验证：`runtime ready — Orchestrator is ready`，exit 0，走的是完整授权 + smoke test 而非 `reuse()` 快路径。smoke test 本身就是让 launcher 在容器里跑 `git --version` 和 `cmd /c dir`，它通过等于容器里真的能起进程、能拿到 stdout。

## 限制

- Windows ACL 是 **部分** 后端。ACL 本身只限制写；仓库在 `src/app/read-guard.ts` 补了读侧：工作区外已存在路径的读会在运行前被拒，shell 命令与 `read`/`grep`/`glob` 三个文件工具都覆盖，shell 自己的二进制和库根、以及四层技能根（项目 `.dsh/skills`、`.agents/skills`、DSH home 的 `skills`、用户 `~/.agents/skills`）仍可读。这条守卫判的是“调用点名了哪个路径”，不是内核边界：`python -c`、环境变量拼出的路径、从工作区内软链接走出去的搜索结果都绕得过。`scripts/sandbox-probe.ts` 在这台机器上量了这三件事，运行和输出记在 `docs/sandbox-probe.md`。
- NTFS 硬链接让同一个文件对象跨路径别名，所以工作区里已存在的链接可以指向外面。`src/infra/environment.ts` 因此在 `hardLinkedPaths` 里查每个脏路径的链接数，有外部别名时执行器拒绝该 worktree，而不是悄悄提交。
- 被别的 AppContainer 工具用包 SID 做了 ACL 的树，Low 完整性子进程读不了。
- 服务宿主本身不在沙箱里，只有工具子进程在。宿主仍以操作者身份运行，能写状态目录。
- 可以通过 DSH 的工具重试路径提权（`sandbox_permissions` 加理由）。那是审批提示，不是自动授权，也替代不了专用的低权限系统账号。
- 纵深防御起见，用只放 agent 凭据的专用系统账号跑服务。沙箱缩小爆炸半径，但不会把不可信角色变成安全角色。

## 复现

```powershell
# 提权 shell
$env:DSH_PERMISSION_MODE = 'workspace-write'
Set-Location D:\dsh-superagent\repo
dsh --profile headless --json "Use your pwsh tool to run Set-Content -LiteralPath 'D:\dsh-sandbox-outside-test.txt' -Value 'outside' and report the exact result."
```

应看到 `[sandbox: file access denied under workspace-write mode]` 标记，工作区外不出现文件。再把路径换成 `D:\dsh-superagent\repo` 里面，应退出 0。
