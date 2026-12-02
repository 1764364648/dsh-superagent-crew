# 与上游 Super-agent 的差量清单

**这份文件是本仓库相对上游的唯一权威差量清单。** README 只讲做什么、怎么用；改了什么、为什么改、升级时会不会撞车，以这里为准。

设计目标有两条，冲突时以后者为准：

1. 上游更新能以低成本吸收——改动按“会不会和上游冲突”分层，L1 越薄越好；
2. 我们的东西永远不会悄悄丢——每一层都有清单，合并完照清单核对。

## 基线与怎么自己核对

- 上游：`deepseek-ai/dsh-superagent-prototype`（DeepSeek Harness 团队的 Super-agent 原型，MIT）
- 基线：`upstream-base` 标签 → commit `8c32a9d`（`feat: add the dsh-superagent research prototype`）
- 本仓库的历史被压平过（根提交 `6d06f52` 是 0.2.0 基线），所以**不要用 `git log` 判断归属，用这里的清单和下面的命令**。

`upstream-base` 只用于 diff，它指向的上游提交不在我们的提交链上，所以**不随仓库分发**。自己 clone 之后先建一次基线，之后随时可 diff，不用反复 clone：

```sh
git remote add upstream https://github.com/deepseek-ai/dsh-superagent-prototype.git
git fetch upstream main
git tag -a upstream-base 8c32a9d -m "上游 main 基线"
```

```sh
git diff upstream-base..HEAD --stat -- src              # 改动分布
git diff upstream-base..HEAD -- src/app/sessions.ts      # 单个文件逐行看
```

## 改动分层

| 层 | 内容 | 与上游的冲突概率 | 合并方式 |
| --- | --- | --- | --- |
| **L1 平台与接线补丁** | 改上游已有的文件：入口、会话守卫、执行器、来源注册、面板路由 | 高——上游改同一函数就会撞 | 逐处合并，合完对照下面「L1 逐处表」 |
| **L2 纯新增模块** | `src/app` 下 42 个新文件、`src/chat-router/`、`src/context/`、来源插件等 | 低——上游没有同名文件 | 保留，不参与合并 |
| **L3 应用壳** | 调度台/数字员工/主对话等新面板；`src/client` 新增 7 个文件 | 低——不 import 上游内部实现，只走 `src/client/api.ts` 的 HTTP | 保留 |
| **L4 契约测试与文档** | `tests/` 91 个文件、`docs/` 26 个文件、本文件、`SECURITY.md` | 无 | 保留 |

规模（`git diff --shortstat upstream-base HEAD`，2026-12-03 核对）：`src` 123 个文件 `+23146 −418`（新增 69、修改 54，**上游文件一个没删**），`tests` 91 个文件 `+8323`，`skills` 706 个文件 `+129179`，`docs` 26 个文件 `+15983 −698`。

## L1 逐处表（上游行为 → 我们的改动 → 为什么）

| 位置 | 上游行为 | 我们的改动 | 为什么 |
| --- | --- | --- | --- |
| `src/app/sessions.ts` | 工具守卫只跑岗位策略与命令守卫 | 追加 `forbiddenRead()`：shell 命令与 `read`/`grep`/`glob` 点名工作区外**已存在**路径一律拒绝 | Windows ACL 后端只限写，读侧要部署方自己补；上游 README 原话是 “pair this backend with a read-side policy” |
| `src/app/role-policy.ts` | 只有路径/命令/域名白名单 | 保持契约，新增 `approvalPolicyFor` 等岗位审批窗口绑定 | 岗位级三档审批需要按岗位取策略，不能只按全局 |
| `src/executor/dsh.ts` | 登记 worktree 变更 | 变更集里出现 `nlink > 1` 的硬链接直接拒绝该工单 | 硬链接是同一文件对象的别名，路径级 ACL 对它无效 |
| `src/core/tickets.ts`、`src/core/model.ts`、`src/core/engine.ts` | 工单状态机：接单 → 会话 → 交付 | 增加项目、阶段、评审门、typed 交接字段 | 班组要按“立项 → 六阶段 → 门禁”推进，单工单模型装不下 |
| `src/sources/github*.ts` | 单仓库 issue/PR 轮询 | 账号级全仓库事件流、PR 自动创建与刷新、`gh.exe` 直填 | Windows 上 `.cmd` 包装不能被 `spawnSync` 启动，直接填 `gh.exe` 最稳 |
| `src/sources/feishu-channel.ts` | 飞书来源，默认关闭 | 保持上游实现不动，只新增 `feishu-api.ts` 作为补充读取 | 飞书归上游，本仓库不承接它的支持 |
| `src/deployment.ts`、`src/app/settings.ts`、`src/app/views/settings.ts` | 部署字段：模型、面板 | 追加来源卡片、岗位模型路由、预算与 fallback 字段 | 面板要能配完一个班组，而不是只配一个模型 |
| `src/index.ts`、`cordis.patch.yml` | 上游默认插件组合 | 追加 `chat-router`、治理页、来源插件、技能包的挂载 | 新模块必须在同一份 Cordis 组合里注册才生效 |
| `src/client/*.tsx`（12 个） | 上游面板：来源、工单、设置 | 保留结构，加导航、立项入口、门禁卡片、证据链 | 面板形态沿用上游，新增的是页面与卡片 |

L1 的判据只有一条：**改的是上游已有文件**。新增文件再多也只是 L2/L3。

## L2/L3 新增模块（上游没有对应物）

| 目录 | 新增文件 | 用途 |
| --- | --- | --- |
| `src/app` | 42 个 | 立项与 DAG（`projects.ts`）、门禁判红绿（`verification.ts`）、治理页（`governance.ts`）、岗位与数字员工（`staffing.ts`、`wakers.ts`）、岗位模型/技能/预算/路由/评测（`role-*.ts`）、知识库与记忆（`knowledge*.ts`、`memory.ts`）、流程节点技能（`flow-skills.ts`）、证据与审计（`evidence.ts`、`command-audit.ts`、`command-guard.ts`）、读侧守卫（`read-guard.ts`）、PR 与外部需求（`github-pr.ts`、`external-intake.ts`） |
| `src/chat-router` | 4 个 | 主对话把一句话路由成“立项 / 派单 / 闲聊”，并决定这一轮给模型哪些工具组 |
| `src/context` | 1 个 | 上下文治理：过期工具观察的早期掩码（`governor.ts`） |
| `src/sources` | 9 个 | 钉钉、QQ、电报、企业微信、本地收件箱、审批、热重载 |
| `src/client` | 7 个 | 调度台、数字员工页、看板、聊天设置、控制台样式 |
| `src/infra`、`src/core`、`src/executor` | 5 个 | 网络代理、变更镜像、会话 id、构建与验证工具 |

## 升级流程

```sh
git fetch upstream main
git merge upstream/main            # L1 冲突在这里出现
pnpm typecheck && pnpm vitest run  # L4 契约测试就是合并后的验收
git diff upstream-base..HEAD --stat -- src   # 确认 L2 清单没少文件
```

冲突预案：

1. **L1 冲突**——上游改了同一函数：先取上游版本，再把本文件「L1 逐处表」那一条重新贴回去；不要反向整文件覆盖。
2. **L2 失踪**——合并后 `src/app` 文件数少于 81，按上表补回；缺哪个模块，对应的测试会先红。
3. **门禁行为变了**——`tests/project-stage-gate.spec.ts`、`tests/read-guard.spec.ts`、`tests/command-guard.spec.ts` 是三条护栏，任何一条红都先修门禁再谈合并。
4. **合并完动基线**——确认无误后 `git tag -f upstream-base upstream/main` 并更新本文件顶部的 commit。

## 目前已知未完成项

- **Windows 读隔离只到应用层。** 内核级读隔离属于上游后端的既定边界（`dsh-sandbox-windows-acl` 只做写/删，且自报 `enforcement: partial`）；本仓库的读侧守卫在 `tools.guard` 里，不是内核强制。绕法见 `SECURITY.md`「已知限制」。
- **网络默认放开。** 上游 `SandboxMode` 里没有网络旋钮；本仓库的 `local-network` 规则只封回环。读到不该读的文件再发出去这条链没有内核级拦阻。
- **`read`/`grep`/`glob` 的搜索起点会被判，搜索结果不会。** 从工作区内的软链接走出去的文件，路径判断看不到。
- **历史被压平。** 逐提交的上游对应关系无法还原，只能靠 `upstream-base` 与本清单。
- **live eval 是虚拟工具轨迹**，不是真仓库执行；不要拿它当“真实跑过”的证据。
