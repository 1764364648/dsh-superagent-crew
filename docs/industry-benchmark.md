# 开源前的行业最佳基线：8 维验收尺

这份文档不讨论“我觉得好不好”。它把“行业最佳”拆成 8 个可验收维度，每一项都写明目标、当前状态、缺口和通过证据。开源前按这张表逐项打勾；没有证据的项不算达标。

结论先说：**当前不是行业最佳，是“可上岗、可复现、可公开比较的强基线”。** 八个维度中，岗位级审批阈值、记忆分层运行时强制、知识自动过期/检索、带工具的轨迹评分已经补齐；强项是门禁、权限矩阵、多岗位编排、真实模型文本+轨迹 live 行为评测、审计导出、岗位 token/耗时/人民币预算强制停和已接入的 OS 进程沙箱。仍未闭环的是公开远程 CI 全绿、真实 worker 回放观察、typed handoff、岗位默认模型路由和 Windows ACL 的读隔离。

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
| D1 角色契约 | 身份、范围、反模式、工具规则、完成定义、交接、升级路径都是配置 | `1.5.0` 已覆盖 21 岗位，由岗位契约生成；含五项输出契约、记忆分层、知识源、岗位预算和审批档位 | 交接仍是文本，不是 typed schema | 21 份档案快照 + 契约字段测试 |
| D2 最小权限与沙箱 | 路径、命令前缀、域名、allow/ask/deny 分级，危险动作需审批，OS 进程沙箱 | 五个布尔开关 + 岗位级路径/命令/域名白名单；三档审批阈值（1人120分 / 2人60分 / 2人30分）按岗位与敏感类别生效，并记录 quorum 与截止时间；所有 worker Session 由 DSH 官方 `workspace-write` 预设接管，Windows ACL 下越界写入被拒 | Windows ACL 为 partial：读未隔离、硬链接可绕过、宿主需提权 | 越权用例全部被拒的集成测试 + 审批矩阵测试 + 沙箱探针（外写拒绝/内写成功），见 `docs/010-sandbox.md` |
| D3 门禁与审计 | 未满足前置条件不得执行；所有工具调用可追溯 | 未真实加载门禁技能前拒绝写文件/改文件/执行命令，按工具结果判定；`GET governance/audit` 导出链式事件+完整性判决 | 真实 worker 回放观察仍缺 | 真实 worker 回放的拒绝日志 + 审计导出测试 |
| D4 记忆分层 | working / episodic / semantic 分层，规定读写、过期、脱敏 | `MemoryService` 在运行时按“岗位+工单”隔离；working 24h、episodic 30d、semantic 365d，超 TTL 自动清理；越层读写拒绝、semantic 必须带本岗位知识来源、密钥形态文本拒绝；每层 400 条上限；读写/清理写审计 | 治理页尚无记忆查看/清理面板 | 10 条记忆测试（分层、TTL、来源、密钥、审计） |
| D5 知识接地 | 角色绑定可检索知识源，回答带引用和新鲜度 | `KnowledgeIndex` 按文件 mtime 与 `freshnessDays` 分 fresh/stale/expired；expired 永久排除，stale 返回 warning 并扣分；检索返回 `path#section`、snippet、age；每次检索写审计；`orchestrator_knowledge` 已接入 worker 工具 | 新鲜度以 mtime 判定，没有显式 `lastVerifiedAt`；部分旧文档会显示 stale | 46 个知识标签 + 过期/检索测试 + 真实 live 轨迹中的知识工具 |
| D6 live eval | 真实模型跑代表任务，评轨迹、成本、延迟、安全，回归集进 CI | 21 岗位 × 3 文本任务 + 21 条虚拟工具轨迹：84 次调用、0 错误、21/21 通过、文本 100、轨迹 100；逐轮喂观察结果，评恢复、工具顺序、参数路径、测试命令、交接；记录 token/延迟 | live eval 尚需密钥，未进公开 CI 常规回归；轨迹是虚拟工具，不是真实仓库执行 | `docs/role-live-baseline.md/.json`，schema `dsh.role-live.v2` |
| D7 成本与模型路由 | 按岗位选模型，按任务设 token/时间预算，超预算降级 | 岗位档案有 token/分钟/人民币预算；全局预算/fallback；员工可选模型；`usage` 回调按岗位 token/耗时/人民币强制停 | 人民币成本已按配置单价估算并强制停；无岗位默认模型路由 | 每岗位模型与预算配置 + 超限测试 |
| D8 开源工程化 | README、LICENSE、CONTRIBUTING、SECURITY、CHANGELOG、CI、SBOM、密钥扫描、依赖许可证 | 上述文件已进仓库；本地 license/secret gates 通过，根提交 `6d06f52` | CI 尚未在公开远程跑过；gitleaks 历史扫描未在本地跑；无远程和 release tag | 干净环境一键构建 + CI 全绿 + 发布 SBOM |

## 执行顺序

P0（开源前必须完成）

1. D2 最小权限：路径、命令、域名三张岗位白名单在 `tools.guard` 拦截；进程层使用 DSH 官方 `workspace-write`，Windows ACL 探针证明越界写入被拒；岗位级三档审批、quorum、截止时间和命令 hold 已落地。
2. D4 记忆分层：`MemoryService` 在运行时强制读写层、TTL、semantic 来源与密钥拒绝，并写审计；`orchestrator_memory` 已接入 worker。
3. D5 知识接地：`KnowledgeIndex` 自动过期、排除 expired、给 stale 警告并检索，`orchestrator_knowledge` 已接入 worker；46 个知识标签仍绑定真实文件和标题。
4. D8 开源工程化：README、LICENSE、CONTRIBUTING、CODE_OF_CONDUCT、SECURITY、CHANGELOG、CI、Dependabot、SBOM、许可证和密钥扫描已就位；待公开远程后跑第一轮 CI 和 gitleaks 历史扫描。

P1（开源后第一个版本）

5. D6 live eval：21 岗位 × 3 文本任务 + 21 条工具轨迹已完成，84 次调用、0 错误、21/21 通过；轨迹逐轮执行，不是一次性编造。仍需把 live eval 接入有密钥的夜间 CI。
6. D7 成本与模型路由：岗位 token/分钟/人民币上限已在 `usage` 回调强制停；岗位默认模型和超限降级仍待补。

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

