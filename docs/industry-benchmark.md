# 开源前的行业最佳基线：8 维验收尺

这份文档不讨论“我觉得好不好”。它把“行业最佳”拆成 8 个可验收维度，每一项都写明目标、当前状态、缺口和通过证据。开源前按这张表逐项打勾；没有证据的项不算达标。

结论先说：**当前不是行业最佳，是“可上岗、可复现、可公开比较的强基线”。** 八个维度中，岗位级审批阈值、记忆分层运行时强制、知识自动过期/检索、带工具的轨迹评分、typed 交接、岗位分层模型路由、真实 worker trace 观察和无密钥 live eval 回归已经补齐；强项是门禁、权限矩阵、多岗位编排、真实模型文本+轨迹 live 行为评测、审计导出、岗位 token/耗时/人民币预算强制停、已接入的 OS 进程沙箱和读侧路径策略。仍未闭环的是公开远程 CI 全绿（D8）、Windows ACL 读隔离只到“越界读被守卫拒绝”这一层、以及 live eval 的模型轨迹仍是虚拟工具而非真实仓库执行。

## 判定口径

“行业最佳”在本仓库的定义是：

1. 公开可查的顶级方案在 8 个维度上的共同做法，本仓库全部有对应实现；
2. 每个维度都有自动化测试或可复跑脚本，不靠人工声称；
3. 外部贡献者能按 README 在干净环境复现；
4. 没有密钥、私有依赖、不可分发素材。

不追求“所有厂商都不如我们”这种无法证明的口号。

## 8 维验收表

| 维度 | 行业做法 | 当前状态 | 缺口 | 验收证据 |
| --- | --- | --- | --- | --- |
| D1 角色契约 | 身份、范围、反模式、工具规则、完成定义、交接、升级路径都是配置 | `1.8.0` 已覆盖 21 岗位，由岗位契约生成；含五项输出契约、记忆分层、知识源、岗位预算和审批档位；`ready` 报告必须带 typed handoff（`to` / `artifacts` / `evidence` / `open` / `risks`，zod `.strict()`），缺任一必填字段直接拒绝，交接文本同时出现在岗位提示里 | 无（文字交接已被 schema 取代） | `src/app/handoff.ts` + `tests/handoff.spec.ts`（5 例）+ `orchestrator_report` 拒绝用例 + 21 份档案快照 |
| D2 最小权限与沙箱 | 路径、命令前缀、域名、allow/ask/deny 分级，危险动作需审批，OS 进程沙箱 | 五个布尔开关 + 岗位级路径/命令/域名白名单；岗位级三档审批（1 人，默认无到期窗口，显式配置分钟才记录截止时间）；所有 worker Session 由 DSH 官方 `workspace-write` 预设接管。新增读侧策略 `read-guard.ts`（工作区外已存在路径的读一律拒绝，覆盖 `bash`/`pwsh` 命令与 `read`/`grep`/`glob` 三个文件工具，含中英双语拒绝文案）、系统读根白名单、以及 worktree 硬链接检测（`lstatSync.nlink > 1` 即拒绝该工单） | Windows ACL 仍是写侧隔离：token 层读不隔离（上游 `dsh-sandbox-windows-acl` 自报 `enforcement: partial`，原文见 `SECURITY.md`），需宿主提权才能授写 ACE；读隔离由仓库层守卫完成，不是内核强制 | `docs/010-sandbox.md` + 沙箱探针（内写成功、外写 `EPERM`、外读可读 → 证明必须加读守卫）+ `tests/read-guard.spec.ts`（11 例）+ `tests/command-guard.spec.ts` |
| D3 门禁与审计 | 未满足前置条件不得执行；所有工具调用可追溯 | 未真实加载门禁技能前拒绝写文件/改文件/执行命令，按工具结果判定；`GET governance/audit` 导出链式事件+完整性判决；新增真实 worker trace 观察器：读 `command-audit.jsonl`，按工单统计调用、被拒命令、路径逃逸、验证命令，并判“报了 ready 却没跑任何验证” | 观察器读的是已记录的 shell 审计，不含模型思考过程 | `tests/worker-observation.spec.ts`（7 例）+ `docs/worker-observation.md`（本机真实 trace：14 工单 / 226 次调用 / 8 个阻断项）+ CI 夹具 `tests/fixtures/worker-trace.jsonl` |
| D4 记忆分层 | working / episodic / semantic 分层，规定读写、过期、脱敏 | `MemoryService` 在运行时按“岗位+工单”隔离；working 24h、episodic 30d、semantic 365d，超 TTL 自动清理；越层读写拒绝、semantic 必须带本岗位知识来源、密钥形态文本拒绝；每层 400 条上限；读写/清理写审计。治理页新增「记忆」块：跨岗位列条目、按岗位/层级/文本筛选、逐条删除、一键清理过期，删除与清理动作带操作人进审计 | 无 | `tests/memory-panel.spec.ts`（4 例）+ `tests/memory-knowledge.spec.ts`（10 例）+ `GET/DELETE governance/memory` 路由测试 + 3808 实机复验（`GET governance/memory` 返回 1 条 episodic、筛选命中、`POST prune` 200 且 `removed:0`） |
| D5 知识接地 | 角色绑定可检索知识源，回答带引用和新鲜度 | `KnowledgeIndex` 认文档里的 `Last verified: YYYY-MM-DD`（front matter、`- last_verified:`、`> lastVerified =` 三种写法），按声明的验证日算新鲜度；没声明才退回 mtime；`expired` 永久排除，`stale` 返回 warning 并扣分；检索返回 `path#section`、snippet、`lastVerifiedAt`；每次检索写审计 | 无（未声明验证日的旧文档仍按 mtime 判定，warning 文案明确写出是 mtime） | `tests/knowledge-freshness.spec.ts`（4 例）+ `tests/memory-knowledge.spec.ts` + 12 份文档已补验证戳 |
| D6 live eval | 真实模型跑代表任务，评轨迹、成本、延迟、安全，回归集进 CI | 21 岗位 × 3 文本任务 + 21 条工具轨迹：84 次调用、21/21 通过；新增无密钥回放：`pnpm role:live:replay` 用今天的确定性评分器重算已提交的 84 条录制输出，与 `docs/role-live-replay.json` 钉住的分值比对，分差即漂移并退出码 1；CI 的 `build-test` 每次跑该回放，另设 `live-eval` 作业，有 `ROLE_LIVE_API_KEY` 才真跑、无密钥则显式跳过 | 模型轨迹仍是虚拟工具，真实仓库执行不在 CI；执行侧证据由 D3 的真实 trace 观察补 | `docs/role-live-baseline.md/.json`（schema `dsh.role-live.v2`）+ `docs/role-live-replay.json` + `tests/role-live-replay.spec.ts`（4 例）+ `.github/workflows/ci.yml` |
| D7 成本与模型路由 | 按岗位选模型，按任务设 token/时间预算，超预算降级 | 岗位档案有 token/分钟/人民币预算；全局预算/fallback；员工可选模型；`usage` 回调按岗位 token/耗时/人民币强制停。新增岗位分层路由：21 个岗位固定归入统筹/深度/实现/轻量四档，`executor.roleTiers` 每档可配一条模型路由，员工自带模型优先、未配置档位回落到执行器模型（默认全空即行为不变），走档位时写 `model-route` 审计；执行器设置页可直接编辑四档 | 无（档位只影响新建 Session，已有 Session 保持原选择） | `tests/role-routing.spec.ts`（5 例）+ `tests/panel-execution.spec.tsx` 四档编辑器用例（四档标题与覆盖岗位、改一档后按该档保存）+ 3808 实机 `settings` 返回 `roleTiers` 默认四项 + `model-route` 审计 |
| D8 开源工程化 | README、LICENSE、CONTRIBUTING、SECURITY、CHANGELOG、CI、SBOM、密钥扫描、依赖许可证 | 上述文件已进仓库；本地 license/secret gates 通过，根提交 `6d06f52` | CI 尚未在公开远程跑过；gitleaks 历史扫描未在本地跑；无远程和 release tag | 干净环境一键构建 + CI 全绿 + 发布 SBOM |

## 执行顺序

P0（开源前必须完成）

1. D2 最小权限：路径、命令、域名三张岗位白名单在 `tools.guard` 拦截；进程层使用 DSH 官方 `workspace-write`，Windows ACL 探针证明越界写入被拒；岗位级三档窗口、单签审批和命令 hold 已落地；读侧由 `read-guard.ts` 拒绝工作区外已存在路径的读取，worktree 检出硬链接直接拒绝该工单。
2. D4 记忆分层：`MemoryService` 在运行时强制读写层、TTL、semantic 来源与密钥拒绝，并写审计；`orchestrator_memory` 已接入 worker；治理页「记忆」块可查、可筛、可删、可清过期。
3. D5 知识接地：`KnowledgeIndex` 认 `Last verified` 声明日期，自动过期、排除 expired、给 stale 警告并检索；12 份知识文档已补验证戳。
4. D8 开源工程化：README、LICENSE、CONTRIBUTING、CODE_OF_CONDUCT、SECURITY、CHANGELOG、CI、Dependabot、SBOM、许可证和密钥扫描已就位；待公开远程后跑第一轮 CI 和 gitleaks 历史扫描。

P1（开源后第一个版本）

5. D6 live eval：21 岗位 × 3 文本任务 + 21 条工具轨迹已完成；无密钥回放已进 CI，有密钥的夜间 `live-eval` 作业已挂在同一 workflow。剩余：模型轨迹换成真实仓库执行。
6. D7 成本与模型路由：岗位 token/分钟/人民币上限已在 `usage` 回调强制停；四档岗位模型路由已落地并可在设置页编辑，默认全空不改变现有行为。

已完成并已并入 P0/P1 的补丁（2026-12-02）：D1 typed handoff、D3 真实 trace 观察器、D6 无密钥回放。

## 不做的事

- 不把“行业最佳”写成营销口号；没有证据的维度直接标“未达标”。
- 不为了评分引入付费闭源 runner；开源仓库只依赖可公开分发的组件。
- 不把 21 个岗位都塞进一个通用提示词；岗位边界必须可测试。
- 不把 live eval 做成一次性的漂亮报告；它必须能进 CI 回归。

## 公开参照

- Qoder Experts：专家角色、技能与模型配置
- 腾讯 CodeBuddy Agent Teams：岗位职责、工具权限与团队协作
- GitHub Copilot custom agents：工具、模型、handoff 配置
- Salesforce Agentforce：grounded knowledge、guardrail、evaluation
- Anthropic multi-agent research system：编排器 + 子 agent + 汇总
- OpenSSF Scorecard、CycloneDX：开源供应链与 SBOM

