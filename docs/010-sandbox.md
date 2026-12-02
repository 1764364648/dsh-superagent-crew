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
