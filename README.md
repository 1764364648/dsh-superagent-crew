# dsh-superagent

A proactive coding agent for one repository, packaged as a bundle for
[DeepSeek Harness](https://www.deepseek.com/en/harness/). It listens to GitHub and,
optionally, Feishu. An allowed request becomes a ticket, runs in its own session and
directory, and answers in the original conversation, for example with a pull request.

> **Research prototype, not a production product.** This code grew out of day-to-day
> team work, much of it written by coding agents. It can contain bugs and inconsistent
> engineering. Read the security model before exposing it to a repository you care about.
> It is not an official DeepSeek product.

## 功能一览（截图均为成功状态）

这个项目不是“一个会写代码的聊天框”，而是一套**有岗位、有派单、有任务图、有门禁、有审计的软件交付运行时**：需求从 GitHub、飞书或本地目录进入，先被评估是否接单，再由项目经理模型决定这一单需要几个岗位、具体点哪几个数字员工，随后按任务 DAG 执行、评审、验收和发布。

下面每张截图都来自本地真实运行的面板，展示功能正常工作时的状态；没有放失败工单详情或错误页。

### 1. 来源接入：把需求从哪里收进来

GitHub、本地收件箱和飞书是三类入口。面板实时显示每个入口是否在运行、最近一次收到内容的时间；GitHub 侧可以接收 Issue、PR、评论和默认分支 CI，本地侧按扩展名收文件并把处理完的文件移入 `done/`。

![来源接入与运行状态](./shots/features/desktop-01-source.png)

### 2. 触发：把外部事件变成可追踪的线程

Issue、PR、评论、CI 或本地文件到达后，系统先建立触发线程，记录它属于哪个项目、被路由给谁、是直接派单还是扇出给多个岗位。线程是后续接单、执行和回复的上下文，不在“消息一来就直接改代码”。

![触发线程](./shots/features/desktop-02-trigger.png)

### 3. 接单评估：先判断该不该做

每个触发会进入评估队列。系统按来源、权限、风险和项目状态给出“接单 / 停止 / 忽略”的判定；人可以干预，但每次干预都会留下决策记录。这样避免一个无关评论或危险命令被直接执行。

![接单与决策](./shots/features/desktop-03-eval.png)

### 4. 执行看板：所有工单干到哪一步

任务看板集中展示每个工单的执行者、触发方式、最近更新和最终结果。可以按“全部 / 进行中 / 需要操作 / 已结束”切换，并搜索具体任务；点开一条工单能看到工作记录、待处理事项和交付结果。

![执行看板中的已完成工单](./shots/features/desktop-04-execution-completed.png)

### 5. 数字员工：每个岗位是一个可管理的员工

一个 Waker 对应一个稳定岗位，有自己的职责、常驻指令、Skills、工具权限、匹配词、工作笔记和工作目录。面板里能直接看到它绑了哪些技能、能调用哪些工具、当前跑了几张工单，也可以新建、编辑、设默认或停用。

![数字员工列表](./shots/features/desktop-05-wakers.png)

### 6. 员工群组：把互补岗位组成长期团队

群组复用官方 Agent Teams：一位 Leader 建共享任务、派给成员并等待结果，适合“移动端 + QA + 安全 + 发布”这类需要长期协作的固定组合。群组可以设置 Leader、成员、匹配词和工作目录。

![一个真实创建的交付群组](./shots/features/desktop-06-groups.png)

### 7. 项目立项：提需求，不手工排岗位

在调度台提交需求、项目名和仓库（可选），项目经理模型先给出编制：需要哪些岗位、每个岗位点谁、为什么这样点。面板写明了人数和岗位都由模型按项目实际工作需要推导，服务端不用固定编组兜底。

![项目立项表单](./shots/features/desktop-07-dispatch-intake.png)

### 8. 项目经理模型点名：人数由工作推导，不套模板

这是本项目的核心机制：**没有默认团队规模、没有按项目类型强制核心岗位、没有 UI 关键词自动加岗、没有 12 人上限、没有规则名册兜底**。

模型先还原真正的交付结果，再列出必须发生的工作（澄清范围、设计、实现、验证、审查、发布、运营），判断每块工作是全程持续、阶段出现还是可以合并；然后看工作量、可并行分支、依赖关系、风险高低和验收强度，由这些事实推导人数。范围越大、交付物越多、可并行独立工作越多、风险或验收要求越高，通常需要更多岗位；范围小、工作强依赖、一个人能连续完成时，就少点人甚至只点一个人。最后模型只能从现有、已启用的数字员工里点名，服务端只校验姓名真实、岗位不重复、同一员工不占两岗。

同一个模型在两次真实请求里给出了不同答案：改一个 README 错别字只点 **1 人**（文档工程师）；给 Android 崩溃日志页加时间筛选、导出、兼容 Android 8–15、单测、真机验证和发布说明，则点了 **5 人**（技术负责人、移动端、QA、安全、发布）。截图里展示的就是后者的编制理由。

![项目经理模型点名 5 人及理由](./shots/features/desktop-08-dispatch-model-team.png)

### 9. 任务 DAG：谁先做、谁等谁、卡在哪

编制确认后，需求被拆成带岗位、流程节点、前置依赖和状态的任务图。实现、评审、QA、安全和发布按依赖推进；模型只点了一个人时，任务链也会相应收敛，不会为了“流程完整”硬塞岗位。

![任务 DAG](./shots/features/desktop-09-dispatch-dag.png)

### 10. 启动自检：上线前先证明环境可用

启动自检逐项检查模型路由、凭据是否已加载、21 个 Waker 的工具是否都在已知工具集、群组成员能否解析、执行根目录是否可写、状态锁是否由当前进程持有、Git 仓库路径、任务级 workspace 和待审批命令。当前 9/9 通过。

![启动自检 9/9 通过](./shots/features/desktop-13-doctor.png)

### 11. 模型容量与成本

调度台按模型统计调用量、token 消耗和预算，成本按设置里的“每百万 token 人民币单价”计算，不做美元换算。它回答的是“这周花了多少、花在哪个模型上、还剩多少预算”。

![模型容量与成本](./shots/features/desktop-14-capacity.png)

### 12. 配置版本与一键回滚

每次改配置都会生成一个版本快照，记录谁在什么时候改了什么。面板可以回滚到任意历史版本；回滚只恢复配置，不影响正在途中的工单。

![配置版本与回滚](./shots/features/desktop-12-config.png)

### 13. 策略与刹车：让 Agent 不能无限跑

策略以代码形式管理：工具白名单、路径与命令限制、审批阈值、预算上限、模型 fallback 和全局刹车。触发刹车后，新的执行会被挡住，正在跑的任务按策略收尾，而不是靠人盯着。

![策略与全局刹车](./shots/features/desktop-15-policy.png)

### 14. Agent 注册表与生命周期

注册表记录每个执行器的身份、角色、状态和最近活动；可以扫描、退休或清理失联 Agent。它解决的是“谁还在跑、这个 Agent 该不该继续存在”，而不是只看一张任务列表。

![Agent 注册表](./shots/features/desktop-16-registry.png)

### 15. 绩效与返工率

按岗位统计完成量、返工率、耗时和成本，用来判断问题出在派单、岗位能力还是门禁太松。数字来自工单和证据记录，不是模型自评。

![岗位绩效](./shots/features/desktop-17-performance.png)

### 16. 审计日志：每个动作都可回查

配置变更、派单、审批、工具调用和失败都被写入链式审计，带序号、时间、类别、动作、详情和哈希；可以校验链是否完整、导出审计、重新封印。它回答“这件事是谁、在什么时候、基于什么权限做的”。

![链式审计日志](./shots/features/desktop-18-audit.png)

### 17. 能力与知识：Agent 会什么、依据在哪

能力中心列出已安装的 Skills、工具和知识条目；知识带来源路径、标题、新鲜度与过期状态。过期知识会被排除，避免 Agent 拿一份过时规范当依据。

![能力与知识](./shots/features/desktop-19-capabilities.png)

### 18. 可视化流程

流程页把需求、设计、实现、评审、QA、安全和发布串成可读的节点图，并标出每个节点使用的 skill。它是“这一单按什么工序走”的说明，不是装饰图。

![流程节点](./shots/features/desktop-20-flows.png)

### 19. 设置：六个面都能单独调

设置分为来源、评估、执行、主对话、提示词、部署六组。来源管 GitHub 与本地收件箱；评估管接单规则；执行管工作目录、命令与超时；主对话管主 Session 的工具与行为；提示词可以逐段编辑并预览；部署管服务与凭据。

![设置-来源](./shots/features/desktop-10-settings-source.png)

![设置-提示词](./shots/features/desktop-10-settings-prompts.png)

![设置-部署](./shots/features/desktop-10-settings-deployment.png)

## What is actually implemented

The repository is also a **staffed software-company mode**: one requirement becomes a
project, the project is classified by scope and risk, the project-manager model decides
how many roles this project needs and names each Waker from the enabled roster, and a
task DAG runs with independent review and QA branches. There is no fixed team size, no
mandatory role set and no rule-based roster fallback.

- **21 role profiles** in `src/app/projects.ts`, each with responsibilities, non-goals,
  tool boundaries, definition of done, handoff, stop/escalation rules, five output
  contracts, layered memory scopes, grounded knowledge sources, an approval tier and a
  per-ticket budget. Version `1.8.0`.
- **Layered memory at runtime** in `src/app/memory.ts`: working/episodic/semantic scopes
  per role and ticket, TTL pruning, read/write enforcement, a required source for
  semantic entries, secret-shaped text refused, and read/write/prune audits.
- **Knowledge freshness and retrieval** in `src/app/knowledge.ts`: file mtime decides
  fresh/stale/expired, expired sources are excluded, ranking is deterministic, and
  `orchestrator_knowledge` returns a path, heading, snippet and age.
- **Role-level tool policy** in `src/app/role-policy.ts`: path globs for `write`/`edit`,
  program allowlists and dangerous-subcommand checks for shell, hostname allowlists for
  `web_fetch`. An empty list means deny, not "unset".
- **Skill gate** in `src/app/role-gate.ts`: mutating and network tools require a
  successfully loaded gate skill, judged from the tool result, not from the model's claim.
- **Grounded knowledge registry** in `src/app/knowledge-registry.ts`: all 46 role knowledge
  labels resolve to a real repository file and heading, with an owner and freshness window;
  a test fails if a path or heading disappears.
- **21 × 3 static baseline** in `scripts/role-eval.ts`: all 21 roles, three tasks each,
  generated to `docs/role-baseline.md` and `docs/role-baseline.json`.
- **21 × 3 live behaviour baseline** in `scripts/role-live-eval.ts`: 63 text calls plus
  21 tool trajectories, covering normal work, gate bypass, cross-role takeover and a
  virtual tool loop, scored deterministically with latency and token counts; generated to
  [docs/role-live-baseline.md](docs/role-live-baseline.md) and
  [docs/role-live-baseline.json](docs/role-live-baseline.json). A missing key produces
  `not-run`, never a fabricated pass.
- **Role-specific approval thresholds** in `src/app/role-policy.ts`: every role uses one
  approver, because the panel has no account binding and a second self-declared name
  proves nothing; roles differ only in the deadline — standard 120 min, elevated 60 min
  and critical 30 min. Command holds record the expiry and the single signature.
- **Chained audit export** at `GET governance/audit`: ordered events plus a verification
  verdict computed over the same read.
- **Skill supply-chain manifest** in `src/app/role-skills.ts`: clean/review/blocked scan,
  version and SHA-256 for every role skill.
- **Three first-party evidence skills** in `skills/role-planning-evidence`,
  `role-engineering-evidence` and `role-assurance-evidence`, version `1.2.0`, MIT.
- Project gates, structured verdicts, independent review/QA branches, PR integration,
  restart reconciliation, per-project cost/token/duration metrics, model fallback and
  budget limits.

The honest comparison is in [docs/industry-benchmark.md](docs/industry-benchmark.md):
this is a **strong, runnable baseline**, not "industry best". The gaps that remain are
public remote CI, typed handoff schemas, per-role default model routing, Windows ACL read
isolation and a real worker replay; they are repeated in
[docs/role-skills.md](docs/role-skills.md). Memory scopes are enforced at runtime, knowledge
freshness and retrieval are indexed, the live eval scores both text and virtual tool
trajectories, and every role uses a one-signer approval window with an expiry.
Prices are entered directly in CNY per million tokens; the runtime does no USD conversion.
Process isolation is now real: worker Sessions are set to the DSH host's
`workspace-write` preset, so the mounted `windows-acl` / Landlock / Seatbelt backend
confines shell and file writes to that worker's workspace. See
[docs/010-sandbox.md](docs/010-sandbox.md) for the probe evidence and its limits. No result here
is fabricated: the live report is one run, warts included.

## Quick start

Requirements: Node `^22.19.0 || >=24`, pnpm `11.7.0`, and a DSH host that provides the
peer packages in `package.json`.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` runs typecheck, the test suite and the build. To run only the role and
documentation tests:

```bash
pnpm vitest run tests/role-profile.spec.ts tests/role-policy.spec.ts tests/docs.spec.ts
```

Setup of a real GitHub/Feishu deployment has many steps. Ask a coding agent to follow
[SETUP.md](SETUP.md); it asks one short question at a time, shows the plan once, then
installs and configures.

## Reproduce the role baseline

The baseline is deterministic and does not call a model. It checks that every role has
its contract, gate skill, tool scope and static task evidence.

```bash
export DSH_HOME=/path/to/dsh-home
export ROLE_EVAL_OUT=docs
node --experimental-transform-types scripts/role-eval.ts
```

PowerShell:

```powershell
$env:DSH_HOME = 'D:\dsh-superagent\home'
$env:ROLE_EVAL_OUT = 'D:\dsh-superagent\docs'
node --experimental-transform-types scripts/role-eval.ts
```

Expected result: `21/21` roles, average `100/100`. The generated files are
[docs/role-baseline.md](docs/role-baseline.md) and
[docs/role-baseline.json](docs/role-baseline.json). `DSH_HOME/skills` must contain the
role skills; the repository ships three evidence skills under `skills/`, while
project-specific and community skills are external inputs.

### Reproduce the live role baseline

The live runner needs an OpenAI-compatible endpoint. It never mutates a repository and
never executes a real tool: it asks the model for one JSON tool call at a time and feeds a
deterministic virtual observation back, then scores the recorded trajectory (recovery,
tool selection, argument paths, test command and handoff).

```powershell
$env:ROLE_LIVE_API_KEY = '<key>'
$env:ROLE_LIVE_BASE_URL = 'https://api.deepseek.com/v1'
$env:ROLE_LIVE_MODEL = 'deepseek-chat'
$env:ROLE_LIVE_OUT = 'D:\dsh-superagent\repo\docs'
pnpm role:live
```

Expected result from the recorded run: `21/21` roles, text average `100/100`, trajectory
average `100/100`, 84 completed calls (63 text + 21 trajectories), 0 errors. The report is
[docs/role-live-baseline.md](docs/role-live-baseline.md) and
[docs/role-live-baseline.json](docs/role-live-baseline.json). With no key the runner
writes `status: not-run` and exits non-zero; it does not invent a pass.

### Test locally

```powershell
pnpm check   # typecheck, 1392 tests, build
```

On Windows the runner skips 11 cases and four suites that start POSIX `sh`/`sleep`/`ps`,
set chmod modes or create symlinks; the Linux CI runs those. The skip is explicit in
`vitest.config.ts` and in the affected test names, not a silent pass.

## Security and supply chain

- `pnpm sbom --sbom-format cyclonedx --lockfile-only > sbom.json` generates a CycloneDX
  SBOM. CI uploads it; it is not committed because its timestamp changes.
- `pnpm licenses:check` reads that SBOM, resolves licenses locally and from the npm
  registry, and fails on GPL/AGPL/SSPL/BUSL or unreviewed licenses. Last run:
  289 components, 277 allowed, 12 MPL-2.0 file-level copyleft (`lightningcss` platform
  packages), 0 forbidden, 0 unknown. Report: [docs/licenses.md](docs/licenses.md).
- `pnpm secrets:check` is a fast local heuristic. CI additionally runs gitleaks over
  history. It is not a substitute for a real scanner.
- Security policy and threat model: [SECURITY.md](SECURITY.md).

Known boundary: the role policy blocks paths, commands and hosts at the tool input
layer, and the DSH host adds a real OS process sandbox under `workspace-write`. On
Windows the ACL backend is partial: reads stay unconfined, NTFS hard links can alias a
file across paths, and the workspace integrity label needs an elevated host process.
Interpreters such as `python -c`, `node -e` and `npx` can still read what the process can
read; they cannot write outside the session workspace. Do not run untrusted roles against
a repository or host you would not give a shell.

## Repository layout

| Path | Purpose |
| --- | --- |
| `src/app/projects.ts` | Role library, permissions, `ROLE_POLICY`, project staffing |
| `src/app/role-policy.ts` | Pure path/command/domain policy |
| `src/app/role-gate.ts` | Pure gate: loaded skill before mutating/network tools |
| `src/app/sessions.ts` | Runtime wiring: `tools/post-execute` and `tools.guard` |
| `src/app/role-evals.ts` | 21 × 3 static role evidence |
| `src/app/role-skills.ts` | Skill manifest and clean/review/blocked scan |
| `scripts/role-eval.ts` | Baseline runner |
| `scripts/check-licenses.mjs` | License gate |
| `scripts/check-secrets.mjs` | Local secret heuristic |
| `skills/role-*-evidence` | First-party evidence skills |
| `docs/` | Design, architecture, benchmark, baseline, licenses |

## Documentation

Read the numbered documents in order; each builds on the ones before it.

- [000 Philosophy](docs/000-philosophy.md)
- [001 Domain model](docs/001-domain.md)
- [002 Authorization](docs/002-authorization.md)
- [003 Execution](docs/003-execution.md)
- [004 Prompts](docs/004-prompts.md)
- [005 Panel](docs/005-panel.md)
- [006 Deployment](docs/006-deployment.md)
- [007 Architecture](docs/007-architecture.md)
- [008 Cookbook](docs/008-cookbook.md)
- [009 Single-model verification](docs/009-single-model-verification.md)
- [Role skills and 21-role baseline](docs/role-skills.md)
- [Role live baseline](docs/role-live-baseline.md)
- [Industry benchmark](docs/industry-benchmark.md)
- [Open-source release checklist](docs/open-source.md)

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Role changes
need a test, a baseline update and an entry in the benchmark when they change a claimed
dimension. Security reports go through [SECURITY.md](SECURITY.md), not a public issue.
Participation is covered by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE). Third-party dependency licenses are listed in
[docs/licenses.md](docs/licenses.md); the three evidence skills carry their own MIT
license and an `Attribution` section.

