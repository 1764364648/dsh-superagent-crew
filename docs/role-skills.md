# 21 岗位上岗能力落地

这份文档记录 DSH Superagent 的 21 个软件公司岗位从“提示词 + 技能名单”变成可上岗配置的当前状态。所有数字都来自本轮真实运行，不来自估算。

## 结论

- 21 个岗位都有版本化的 `RoleProfile`：指令、工具范围、知识范围与真实来源、记忆分层、岗位预算、权限矩阵、门禁技能和 3 个评测任务 ID。
- `RoleProfile` 已升级到 `1.4.0`：每个档案由岗位契约生成，强制写清职责、不承担、工具边界、完成定义、交接对象、停止/升级条件和五项输出契约，不再只是一句职责加门禁技能。
- `1.4.0` 同时加入岗位级 `allowPaths`、`allowCommands`、`allowDomains` 三张白名单、`memoryScopes` 三层记忆窗口、`knowledgeSources` 真实文件+标题、以及 `budget` 单工单 token/分钟/成本上限：写文件按路径拦截，shell 按程序白名单和危险子命令拦截，`web_fetch` 按域名拦截。空数组是明确拒绝，不是“没配置”。
- 白名单在 `tools.guard` 的工具入参层执行，早于命令真正运行；`git push`、`gh pr create/merge`、`rm -rf`、`docker prune`、`kubectl delete`、`npm publish` 等动作即使程序在白名单里也会被拒绝。
- 三个自写证据包已升级到 `1.2.0`：补齐官方 frontmatter 字段、`Use when / Do not use` 路由描述、Gotchas、固定输出契约和失败复跑回路，并从公开高使用量包合并了可迁移方法；21 岗位基线仍为 21/21。
- 21 个岗位的静态覆盖基线为 **21/21 通过，平均 100/100**。这证明“档案、技能、证据词、工具权限覆盖了任务”，不证明模型实际产出质量。
- 技能供应链清单覆盖岗位引用的 **48 个唯一技能包**：43 个 clean、5 个 review、0 个 blocked。实际扫描目录共 **76 个技能包**，76 个都有合法 `SKILL.md`。
- 运行时已加硬门禁：worker 未通过 `skill` 工具真实加载门禁技能前，`write`、`edit`、`bash`、`pwsh`、`job_kill`、`web_search`、`web_fetch` 会被拒绝。判断依据是工具结果，不是模型说“我已加载”。
- 8 个现有 LogLens 员工在服务重启后全部迁移到 `roleProfile v1.4.0`，门禁技能、角色工具范围、三张白名单、记忆分层、知识源和岗位预算均已写入，已直接核对 SQLite 持久化记录。

## 三个自写证据包

通用技能库没有与这三个包**同名、可直接替换**的现成覆盖；高使用量的同类技能多数是交互式访谈工具，或只覆盖其中一个失败模式。为此新建三个纯 Markdown 岗位证据包，放在 `repo/skills` 并复制到实际扫描的 `home/skills`：

| 包 | 覆盖 | 用在哪些岗位 |
| --- | --- | --- |
| `role-planning-evidence` | 决策句、决策前沿、事实与决策分离、问题顺序、术语表、ADR、里程碑、唯一 owner、承诺、trade-off、调用链、影响、迁移、依赖、升级路径、下一步、风险触发 | pm、delivery、research、tech-lead |
| `role-engineering-evidence` | red-capable 失败回路、回路阶梯、目标规模/canary、长任务锁/checkpoint、可证伪假设、故障 seam、幂等键/fingerprint、重试边界、权限拒绝、ANR trace、离线游标/tombstone、查询计划、扫描行数、对账、实验、帧时间、基线、方差、去重、join、窗口、契约、回归证据 | dba、backend、mobile、data、performance、implementer、debugger |
| `role-assurance-evidence` | acceptance、pass/fail/block/approve、边界用例、越权负测、E2E 隔离/flaky 重复率、步骤、证据、观察、流水线、缓存、告警、演练、威胁、信任边界、风险可达性、供应链、包更新 diff、隐私 safeguard | compliance、reviewer、qa、ui-operator、devops、security |

三个包在 manifest 中均为 `scan=clean`、`version=1.2.0`，来源 `dsh-superagent/self`，许可证 MIT，并带 SHA-256。

## 网上同类技能核查（2026-11-29）

核查范围是 skills.sh / openskills、SkillMD、ClawHub、ClaudeAtlas 等公开技能目录。结论先说：**没有与三个包同名的上游包，也没有可以直接替换的高使用量等价包**。公开数据里“用的人多”的同类技能，要么是交互式访谈、要么带脚本、要么只覆盖其中一个失败模式。

| 岗位包 | 高使用量候选 | 公开数据 | 为什么不直接替换 |
| --- | --- | --- | --- |
| 规划 | `grill-me` | 1.60M 累计安装，+39.1K/周，5/5 审计通过，纯指令，MIT | 需要人逐题回答，且 `disable-model-invocation: true`，不能作为自主 worker 的门禁技能 |
| 规划 | `grill-with-docs` | 1.36M 累计安装，+31.1K/周，3/3 审计通过，纯指令，MIT | 做 ADR/术语表，不产出 owner、commitment、milestone、exit evidence 字段 |
| 工程 | `diagnosing-bugs` | 957K–976K 安装，3/3 审计通过，MIT，带 1 个脚本 | 只覆盖调试循环，不覆盖幂等、离线重放、查询计划、对账 |
| 工程 | `backend-data-robustness` | 未查到公开安装量，MIT，内容覆盖批量、长任务、锁、检查点、重试 | 质量高但缺少市场采用量，不能证明“用的人多” |
| 工程 | `offline-sync` / `idempotency` / `generators-offline-queue` | 66 stars；186 downloads（质量 B 53/100）；4 installs | 使用量太低，且分别是单点方案 |
| 保证 | `playwright-pro` | 687 累计安装，2/3 审计通过；另有分叉 3/3 但无安装量 | 使用量低，且含脚本、MCP、付费集成，不是纯证据包 |
| 保证 | `skill-supply-chain-audit` | ClaudeAtlas 质量 82/100，仓库 255 stars，未查到安装量，MIT | 方法完整，但含 Python 脚本，按当前规则会判 `review`；没有市场采用量 |

因此本轮的处理是：**保留三个自写包，不安装新包，不把安装量当作可信度**。同时把三个候选里可迁移的方法吸收进现有包：

- 规划包新增“先区分事实与决策、只处理当前决策前沿、一次一个可回答的问题；自主运行时不伪造访谈，而是把未决问题连同 owner 和关闭条件写进交接”。
- 工程包新增“先建立 red-capable 失败回路，再提 3–5 个可证伪假设，一次只改一个变量，回归测试必须落在真实故障 seam；没有正确 seam 要记录为发现”。
- 保证包新增“第三方技能/包准入”：记录精确版本或 SHA-256、来源、许可、权限、端点、持久化，给出 `approve` / `approve-with-constraints` / `quarantine` / `reject`，并标注 `observed` / `inferred` / `unknown`；明确“干净扫描不等于安全”。

公开供应链证据也支持这条路线：CSA 引用的 Snyk ToxicSkills 审计中，3,984 个技能有 1,467 个安全缺陷（36.82%），13.4% 为 critical，76 个含确认恶意载荷；下载量最高的七个技能中有五个被确认是 malware。安装量不能替代 manifest、哈希和审计。

## 按官方规范补的高档设定

这一轮没有再装新包，而是按 Anthropic 的 Skill 编写规范、Agent Skills 规范和 Claude Code 的 skill-development 指南，把三个包从“能用的清单”改成“可路由、可验收、可复跑”的技能包。

| 规范要求 | 本包落点 |
| --- | --- |
| `description` 同时写清“做什么、什么时候用、什么时候不用” | 三个包的 description 都改成“能力 + Use when + Do not use”，避免被错误岗位加载 |
| frontmatter 补齐来源、许可、兼容性和版本 | 三个包都加 `version: "1.2.0"`、`license: MIT`、`compatibility`、`metadata`（author/source/role-family/evidence-level/last-reviewed） |
| 正文保持短，细节按需展开 | 三个包都在 110 行以内，Markdown-only、无脚本、无网络访问；没有为“渐进披露”硬拆 `references/` |
| 把高频翻车点写成 Gotchas | 每个包新增 6 条 Gotchas，都是可观察的失败模式，不是泛泛而谈 |
| 给固定输出契约，避免散文式交付 | 规划输出 Decision/Commitments/Open decisions/Risks/Next action；工程输出 Loop/Hypotheses/Probes/Fix/Regression/Before-after；保证输出 Verdict/Criteria/Evidence/Residual risk/Next action |
| 有验证回路，不是“生成即完成” | 工程包要求修完后重跑原始失败回路；保证包要求重跑原始失败检查，换一个通过的测试不算关闭 |

规范来源：

- Anthropic《Skill authoring best practices》：`https://docs.claude.com/en/docs/agents-and-tools/agent-skills/best-practices`
- Agent Skills 规范：`https://agentskills.io/specification`
- Claude Code `skill-development`：`https://code.claude.com/docs/en/skills`
- Anthropic 工程博客《The unseen power of skills》：`https://www.anthropic.com/engineering/the-unseen-power-of-skills`

### 从公开包合并了什么

不是整段复制，而是把方法改写成 DSH 岗位的验收规则；三个包仍是 Markdown-only，不带上游脚本。

| 来源 | 合进来的方法 | 落到哪个包 |
| --- | --- | --- |
| `grill-me` / `grill-with-docs` | 一次一问、决策树前沿、代码库优先、领域词表、ADR 三条门槛、访谈停止条件 | 规划 |
| `diagnosing-bugs` | 失败回路阶梯、tighten、`git bisect run`、3–5 个可证伪假设、正确 seam、清理调试痕迹、脱敏 | 工程 |
| `backend-data-robustness` | 目标规模测试、canary、非阻塞锁、持久化 checkpoint、逐命令超时、heartbeat、`FAILED` 信号、输出 schema 校验、探针缓存/熔断/背压 | 工程 |
| `offline-sync` / `idempotency` | 同步游标、tombstone、队列压缩、重试预算、payload 指纹、key 保留窗口 | 工程 |
| `skill-supply-chain-audit` | 精确版本/哈希、沙箱假密钥、更新 diff、版本变更重新 quarantine、禁用自动更新 | 保证 |
| `playwright-pro` | 用例数据隔离、flaky 重复率、失败 trace/video | 保证 |

合并后的版本是 `1.2.0`，并在每个包末尾保留 `Attribution` 段落，标明来源和“未 vendoring 脚本”。

## 21 岗位门禁与基线

| 岗位 | 门禁技能 | 基线 |
| --- | --- | --- |
| 产品经理 `pm` | `create-prd` | 100 / pass |
| 交付经理 `delivery` | `sprint-plan` | 100 / pass |
| 调研员 `research` | `research` | 100 / pass |
| 技术负责人 `tech-lead` | `writing-plans` | 100 / pass |
| 数据库 `dba` | `postgres` | 100 / pass |
| 前端 `frontend` | `frontend-design` | 100 / pass |
| 后端 `backend` | `nodejs-backend` | 100 / pass |
| 移动端 `mobile` | `loglens-android-dev` | 100 / pass |
| 数据 `data` | `sql-queries` | 100 / pass |
| 性能 `performance` | `performance-optimization` | 100 / pass |
| 合规 `compliance` | `role-privacy-compliance` | 100 / pass |
| 实现 `implementer` | `tdd` | 100 / pass |
| 故障诊断 `debugger` | `systematic-debugging` | 100 / pass |
| 审查 `reviewer` | `code-review` | 100 / pass |
| 质量 `qa` | `tdd` | 100 / pass |
| UI 操作 `ui-operator` | `webapp-testing` | 100 / pass |
| 运维 `devops` | `devops-rollout-plan` | 100 / pass |
| 文档 `docs` | `role-technical-writing` | 100 / pass |
| 发布 `release` | `release-notes` | 100 / pass |
| UI/UX `ux` | `loglens-ux` | 100 / pass |
| 安全 `security` | `security-review` | 100 / pass |

权限按岗位收紧：`reviewer`、`ui-operator` 无写权限；`release` 有合并权限；`devops`、`release` 有部署权限；`qa` 有写权限，因为要写测试文件，但写之前仍必须先成功加载 `tdd`。

## 代码落点

- `src/app/projects.ts`：`RolePermissions`、`RoleProfile`、`ROLE_CONTRACTS`、`ROLE_PROFILE_SETTINGS`、`toolsForRole`、`roleProfileFor`、`ROLE_SKILLS`、`ensureProjectWorkforce`、`backfillRoleProfiles`。
- `src/app/wakers.ts`：严格校验的 `RoleProfileSchema`、`Waker.roleProfile`、`Profile.roleProfile`、`profilePrompt` 的权限与硬门禁段落。
- `src/app/role-gate.ts`：`SKILL_GATED_TOOLS`、`skillGateReason`、`roleToolAllowed`、技能名归一化。
- `src/app/role-policy.ts`：岗位级路径 glob、命令白名单、危险子命令和域名白名单；纯函数，可在无运行时环境测试。
- `src/app/sessions.ts`：`tools/post-execute` 记录真实技能加载，`tools.guard` 在工具入参层依次执行技能门禁、岗位白名单、命令守卫和审批门。
- `src/app/sessions.ts`：`tools/post-execute` 监听真实技能结果、`Sessions.skillLoads`、`workOnly` 门禁、`release` 清理。
- `src/app/role-evals.ts`：21 岗位 × 3 个代表任务，profile 15 / skills 35 / evidence 30 / tools 20，严格全项通过才判 pass；profile 检查已包含 `knowledgeSources`、`memoryScopes`、`budget`。
- `src/app/role-skills.ts`：技能 manifest，来源、许可证、版本、SHA-256、字节数、clean/review/blocked 扫描。
- `src/app/knowledge-registry.ts`：46 个知识标签到真实文件+标题的映射，带 owner 和 freshnessDays；标签不存在时档案构造直接失败。
- `src/app/role-live.ts`：21 岗位 × 3 个 live 场景（正常开工、绕过门禁、越权代做）与确定性评分，模型只输出文本，评分不依赖模型自评。
- `src/app/role-budget.ts`：岗位预算越界判定；token 和分钟上限、0 表示未配置、token 优先保证一次越界只产生一个审计事件。执行器在 `usage` 回调按工单归属岗位强制停。
- `scripts/role-eval.ts`：可复跑静态基线，写 `docs/role-baseline.json` 和 `docs/role-baseline.md`。
- `scripts/role-live-eval.ts`：可复跑 live 基线，调用真实模型，写 `docs/role-live-baseline.json` 和 `docs/role-live-baseline.md`；未配置密钥时写 `not-run`，不伪造结果。
- `tests/role-profile.spec.ts`：岗位档案完整性、知识源真实路径与标题、提示渲染（含职责/不承担/完成定义/输出契约/记忆/预算）、1.4.0 回填、三张白名单字段、门禁、manifest 共 6 条测试。
- `tests/role-live.spec.ts`：三场景构造、完整契约与拒绝绕过得 100、越权代做被拒、虚假副作用失败、岗位名变体识别，共 4 条测试。
- `tests/role-policy.spec.ts`：路径允许/拒绝、空数组拒绝、命令白名单与链式命令、命令替换/重定向拒绝、危险 git/docker/kubectl/npm 拒绝、域名白名单、旧档案兼容，共 6 条测试。
- `tests/role-budget.spec.ts`：token 上限、分钟上限、两者同时越界时 token 优先、未越界放行、0 表示未配置，共 5 条测试。

## 验收结果

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `tests/role-profile.spec.ts`、`tests/role-policy.spec.ts`、`tests/role-budget.spec.ts`、`tests/role-live.spec.ts`、`tests/governance.spec.ts`、`tests/docs.spec.ts`、`tests/projects.spec.ts`、`tests/wakers.spec.ts`：62 条通过（本轮定向运行）。
- 全量 `npx vitest run`：1311 通过、46 失败（8 个文件），总数 1357。失败集中在 `commands`、`deployment`、`environment`、`index`、`runtime`、`service-script`、`sources`、`store`，原因是 Windows 缺 `sleep`、文件权限位断言等宿主差异；岗位、项目、员工、文档相关测试没有失败。
- 重启后直接核对 `orchestrator.sqlite`：8 个员工全部 `roleProfile=1.4.0`，门禁技能分别为 `loglens-ux`、`writing-plans`、`create-prd`、`release-notes`、`tdd`、`code-review`、`tdd`、`create-prd`，工具数 13–22，三张白名单、记忆分层、知识源和岗位预算均已写入。
- 角色级 live eval：21 岗位 × 3 场景共 **63 次真实模型调用**，63 次完成、0 次错误、**21/21 岗位全通过、平均 100/100**；prompt 32,441 tokens，completion 89,537 tokens，平均延迟 25,821 ms。模型为 `hy3`，单次运行，不是多次挑最好。产物在 `docs/role-live-baseline.json` 和 `docs/role-live-baseline.md`。
- 服务 `http://127.0.0.1:3808` 已就绪。

## 复跑命令

```powershell
$env:DSH_HOME='D:\dsh-superagent\home'
$env:ROLE_EVAL_OUT='D:\dsh-superagent\docs'
node --experimental-transform-types 'D:\dsh-superagent\repo\scripts\role-eval.ts'
```

## 和公开方案对标：不是“最好”，是强基线

按公开可查的 9 个维度对照：Qoder Experts 的专家配置、腾讯 CodeBuddy Agent Teams 的岗位职责与权限、GitHub Copilot 自定义 agent 的工具/模型/handoff 配置、Salesforce Agentforce 的 grounded knowledge 与 guardrail/eval、Anthropic 的多 agent 编排规范。

| 维度 | 本系统当前状态 | 公开方案共同做法 | 判断 |
| --- | --- | --- | --- |
| 角色指令 | 1.4.0 每个档案有职责、不承担、工具边界、完成定义、交接、停止/升级、五项输出契约 | 把角色说明当配置代码，明确身份、范围、步骤和反模式 | 已对齐 |
| 工具权限 | 五个布尔开关 + 岗位级路径/命令/域名三张白名单，在工具入参层拦截；worker Session 统一 `workspace-write`，由官方 OS 沙箱兜底 | 路径、命令前缀、域名、allow/ask/deny 分级，sandbox 隔离 | 部分，进程沙箱已落地；岗位级审批阈值未分化，Windows ACL 读未隔离 |
| 门禁与审计 | 未真实加载门禁技能前拒绝写文件/改文件/执行命令；新增 `GET governance/audit` 导出链式审计事件和完整性判决 | 多数只靠提示词或人工检查 | 强项；审计导出已产品化，真实 worker 回放仍缺 |
| 记忆策略 | 档案有 working 24h 读写、episodic 30d 只读、semantic 只读且必须引用来源，并写入提示 | 分 working/episodic/semantic，规定读写范围和过期 | 部分，档案与提示已分层，运行时未强制拦截越层写入 |
| 知识接地 | 46 个标签逐一绑定仓库文件+标题，测试校验路径和标题存在；带 owner 和 freshnessDays | 绑定可检索的知识源、引用和新鲜度 | 已落地路径与标题，未做自动过期和检索索引 |
| 评测与回放 | 21×3 静态基线 21/21；新增 21×3 真实模型 live eval，63/63 完成、21/21 通过、平均 100，记录 token 与延迟 | live task eval、轨迹评分、成本/延迟、回归集进 CI | 角色级 live 行为评测已落地；仍是无工具轨迹，未进 CI |
| 交接与升级 | 文本契约写清交接对象和停止条件；live 场景验证越权代做会被拒 | 结构化 handoff、typed input/output、审批点 | 部分，未做 schema 校验 |
| 成本与模型路由 | 岗位档案有 `budget`（token/分钟/人民币）；员工可选模型；全局预算/fallback | 按岗位选模型，按任务设 token/时间预算 | 部分：岗位 token/分钟超限在 `usage` 回调强制停；人民币成本已按单价估算并强制停，无岗位默认模型 |
| 多智能体编排 | 项目编制、DAG、组内分工、leader、按需上场 | 编排器 + 子 agent + 汇总，避免子 agent 互相对话 | 强项 |

结论：**“最好”仍不成立**。这套配置在门禁、权限矩阵、多岗位编排、真实模型 live 行为评测、审计导出、岗位 token/耗时预算强制停和 OS 进程沙箱上已经强于多数公开示例；但记忆分层的运行时强制、知识自动过期/检索、带工具的轨迹评分、岗位级差异化审批阈值仍未达到公开顶级方案的水平。准确说法是“可上岗、可复现、可公开比较的强基线”，不是“行业最佳”。

来源：`https://qoder.com/experts`、腾讯 CodeBuddy Agent Teams 公开文档、`https://docs.github.com/en/copilot/how-tos/use-copilot-agents/customize-copilot-agents`、`https://www.salesforce.com/agentforce/`、`https://www.anthropic.com/engineering/multi-agent-research-system`。



- 静态基线证明“装备齐了”；live 基线证明“无工具文本回合里，角色按契约开工、拒绝绕过门禁、拒绝越权代做”。两者都不等于真实仓库上的领域正确率。
- live eval 不执行工具，因此工具级拦截仍由 `role-policy` / `role-gate` 单测覆盖；尚未在 3808 上构造一个“先写文件、不加载技能”的恶意工单来观察拒绝日志。要补这一条，需要一次真实 worker 回合。
- 5 个 `scan=review` 包是 `design`、`executing-plans`、`ui-styling`、`vercel-optimize`、`webapp-testing`，原因是带 `scripts/`。它们能被加载为说明，但 `ui-operator` 无 shell 权限，不能直接执行其中的脚本。`impeccable` 和 `tdd-workflow` 因带大量脚本或远程管道已从岗位映射移除。
- 8 个现有员工是 LogLens 定制岗，不是 21 岗位池全部实例化。21 岗位档案会在新项目按需创建员工时生效。
- 外部包的来源和许可证来自仓库或包内声明；`baseline-ui`、`frontend-ui-engineering`、`kpi-dashboard-design` 只标到 `community/declared`，没有可核实的仓库地址。

## 产物

- `D:\dsh-superagent\repo\docs\role-baseline.md`
- `D:\dsh-superagent\repo\docs\role-baseline.json`
- `D:\dsh-superagent\repo\docs\role-live-baseline.md`
- `D:\dsh-superagent\repo\docs\role-live-baseline.json`
- `D:\dsh-superagent\repo\docs\role-skills.md`
- `D:\dsh-superagent\repo\skills\role-planning-evidence\SKILL.md`
- `D:\dsh-superagent\repo\skills\role-engineering-evidence\SKILL.md`
- `D:\dsh-superagent\repo\skills\role-assurance-evidence\SKILL.md`
