# Windows ACL 沙箱实测：写被隔离，读不被隔离

这份记录回答一个具体问题：`workspace-write` 预设到底挡得住什么。结论来自可复跑的探针，不是转述后端 README。

## 怎么复跑

```powershell
cd D:\dsh-superagent\repo
& 'C:\Program Files\nodejs\node.exe' --experimental-transform-types 'scripts\sandbox-probe.ts'
```

探针在一个临时目录下建两个兄弟目录：`workspace/` 和 `outside/`。用 DSH 官方 `@deepseek-ai/dsh-sandbox-windows-acl` 的 `AclSandbox`（`mode: 'workspace-write'`、`writeSid: workspaceWriteSid(workspace)`、`tempDir: null`）起一个受限子进程，让它做三件事：

1. 往 `workspace/inside.txt` 写；
2. 用同样的内容覆盖 `outside/secret.txt`；
3. 读 `outside/secret.txt`。

## 实测输出（2026-12-02，本机 Windows，普通交互式会话）

```json
{
  "exitCode": 0,
  "stderr": "",
  "insideWrite": "ok",
  "outsideWrite": "EPERM",
  "outsideRead": "this file must not be writable from the "
}
```

## 三条结论

- **写侧是真的内核对隔离**：工作区内写成功，工作区外写拿到 `EPERM`，不是靠命令层自觉。
- **读侧没有隔离**：受限 token 仍能完整读出工作区外的文件内容。`WRITE_RESTRICTED` 只与写访问求交，这一点后端自己的 README 也写明，探针把它变成了本机可复核的事实。
- **所以读侧必须另有一层**：仓库层 `src/app/read-guard.ts` 在每次调用前判定它点名的路径——`bash` / `pwsh` 命令里的路径，以及 `read`（`file_path`）、`grep`/`glob`（`path` 与 `pattern` 的绝对前缀）——碰到工作区外**已存在**的路径就整个拒绝，并在拒绝文案里带 `Refused path:`，便于审计检索。它判的是路径不是内容，`python -c`、变量拼路径、软链接越界都绕得过。

## 附带的两条边界

- **授写 ACE 需要权限**：探针第一次跑在仓库 `.tmp` 下时报 `Win32Error: SetNamedSecurityInfoW failed (Win32 5)`，即改不了该目录的 DACL；换到用户临时目录后正常。所以 `workspace-write` 只能授予调用者拥有 WRITE_DAC 的目录，宿主账号与目录归属要先对齐。
- **硬链接是另一条腿**：工作区里的文件若是指向外部的硬链接，写侧限制对它无效（同一 inode 有两个路径）。`src/executor/dsh.ts` 在每次登记 worktree 变更时用 `hardLinkedPaths()` 检出 `nlink > 1` 的路径并拒绝该工单，`tests/read-guard.spec.ts` 覆盖了这条。

## 未被这条探针覆盖的

- 网络、进程可见性不在 ACL 后端的能力内，由岗位白名单与命令守卫负责。
- 提权窗口（管理员）下的行为没有单独跑；本机探针是在普通交互式账号下执行的。
