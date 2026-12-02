# 21 岗位上岗能力落地

这份文档记录 DSH Superagent 的 21 个软件公司岗位从“提示词 + 技能名单”变成可上岗配置的当前状态。所有数字都来自本轮真实运行，不来自估算。

## 结论

- 21 个岗位都有版本化的 `RoleProfile`：指令、工具范围、知识范围与真实来源、记忆分层、岗位预算、权限矩阵、门禁技能、流程技能和 3 个评测任务 ID。
- `RoleProfile` 已升级到 `2.0.0`：每个档案由岗位契约生成，强制写清职责、不承担、工具边界、完成定义、交接对象、停止/升级条件和五项输出契约；`1.7.0` 新增 `flowSkills`，作为旧工单的流程技能兼容回退；`1.8.0` 把 `debugger` 与 `security` 的回退改成 `flow-debug` / `flow-security`；`1.9.4` 把前端岗位从“固定技能全读”改成“路由技能 + 按界面类型选 1–3 个”；`2.0.0` 按岗位真实职责重排技能，删除 UI 操作者、QA、前端、移动端、UX、技术负责人、调研、运维与性能岗位上不再对口的旧绑定，并把校正后的岗位职责写回员工提示词。真正的流程节点按每张工单的项目任务动态解析，写入 `execution.flowNode` 与 `execution.flowSkills`。
- `1.7.0` 同时加入岗位级 `allowPaths`、`allowCommands`、`allowDomains` 三张白名单、`memoryScopes` 三层记忆窗口、`knowledgeSources` 真实文件+标题、`approval` 审批档位、以及 `budget` 单工单 token/分钟/成本上限：写文件按路径拦截，shell 按程序白名单和危险子命令拦截，`web_fetch` 按域名拦截。空数组是明确拒绝，不是“没配置”。
- 白名单在 `tools.guard` 的工具入参层执行，早于命令真正运行；`git push`、`gh pr create/merge`、`rm -rf`、`docker prune`、`kubectl delete`、`npm publish` 等动作即使程序在白名单里也会被拒绝。
- 三个自写证据包已升级到 `1.2.0`：补齐官方 frontmatter 字段、`Use when / Do not use` 路由描述、Gotchas、固定输出契约和失败复跑回路，并从公开高使用量包合并了可迁移方法；21 岗位基线仍为 21/21。
- 21 个岗位的静态覆盖基线为 **21/21 通过，平均 100/100**。这证明“档案、技能、证据词、工具权限覆盖了任务”，不证明模型实际产出质量。
- 技能供应链清单覆盖岗位引用的 **139 个唯一技能包**：130 个 clean、9 个 review、0 个 blocked、0 个 missing。部署扫描目录 `D:\dsh-superagent\home\skills` 现有 154 个技能目录；扫描结果以 `docs/role-baseline.json` 为准。
- 员工面板的 `GET skills` 目录实测 **158 个可检索技能**（145 个目录技能 + 13 个 bundled）：本机公开前端/设计 `.user_skills`、Android 官方 UI 包、Expo/EAS 包，以及本轮新增的 6 个验证/无障碍/性能技能全部命中，0 缺失。
- 岗位技能按真实职责分层：前端 40 个目录技能、移动端 46 个、UX 18 个；UI 操作者只保留 7 个岗位技能加 1 个流程技能（`ui-e2e-playwright`、`playwright-cli`、`test-visual-regression`、`test-exploratory`、`accessibility`、`verification-before-completion`、`role-assurance-evidence` + `flow-quality`），不再绑定任何前端实现或设计技能。
- 员工面板现在有可视化技能管理：`GET skills` 返回已安装技能目录，员工表单支持搜索、点选添加、逐项移除，也可手填未在目录中的技能名；岗位 `gateSkills` 与 `flowSkills` 在 UI 中标记为 🔒，运行时本来就会强制加载，所以不允许在面板里删除。面板还支持“从电脑导入技能文件夹”：选择包含根 `SKILL.md` 的单个文件夹（下载包多一层包装目录也可）后，前端逐文件以 base64 上传，后端先 staging、校验路径与 frontmatter 再原子安装到 `DSH_HOME/skills/<name>`；同名默认 409，确认后覆盖，旧目录可恢复；带 UTF-8 BOM 的 `SKILL.md` 也能正常解析。

  导入校验按 Agent Skills 开放标准（https://agentskills.io/specification）严格执行，而不是“有 `SKILL.md` 就算技能”：`SKILL.md` 必须精确大小写；frontmatter 必须是合法 YAML mapping，标准字段不能大小写写错或重复；`name` 必填、1–64 字符、只允许小写字母/数字/单连字符，不能有首尾或连续连字符，且必须等于所选技能文件夹名；`description` 必填、1–1024 字符、不能含 XML 尖括号；`license`、`compatibility`（1–500 字符）、`metadata`（字符串键到字符串值的映射）、`allowed-tools`（空格分隔字符串）按标准校验类型和长度；一个文件夹只允许一个根 `SKILL.md`。未知顶层字段按标准忽略。目录扫描仍保持兼容读取，避免已有的 24 个非严格旧技能从面板消失；严格规则目前只作用于新导入的包。
- 运行时已加两层硬门禁：worker 未通过 `skill` 工具真实加载门禁技能前，`write`、`edit`、`bash`、`pwsh`、`job_kill`、`web_search`、`web_fetch` 会被拒绝；角色门禁是“任一加载即可”，流程门禁是“每个都必须加载”。判断依据是工具结果，不是模型说“我已加载”。
- 记忆已从“档案声明”变成运行时强制：`orchestrator_memory` 按岗位+工单隔离 working/episodic/semantic，TTL 到期清理，越层读写拒绝，semantic 必须带知识来源，密钥形态文本拒绝，所有读写/清理写审计。
- 知识已从“静态标签”变成可检索索引：`orchestrator_knowledge` 按文件 mtime 分 fresh/stale/expired，expired 不返回，stale 带警告并扣分，检索结果带 `path#section`、snippet 和 age。
- 审批已从“统一门”变成岗位级规则：所有岗位都是 1 人审批，三档（standard / elevated / critical）默认都没有到期窗口，审批在批准后一直有效，直到被使用或撤销；显式配置正数分钟时才生成截止时间并按超时默认拒绝处理。不再用 2 人 quorum 冒充双人复核，因为治理页没有账号绑定，第二个自报名字不构成独立证明。
- 现有 21 个数字员工在服务重启后迁移到 `roleProfile v2.0.2`（项目经理/交付经理保持 `v2.0.1` 不动），门禁技能、流程技能、角色工具范围、三张白名单、记忆分层、知识源和岗位预算均已写入，并同步刷新了由系统生成的岗位简报与 standing instruction；手写过的提示词不会被覆盖。
- 岗位提示词按微软 Copilot Studio、Salesforce Agentforce、Google ADK、阿里云百炼、腾讯云智能体开发平台和扣子的公开规范补齐共性设定：结论先行的沟通风格、先读后做的执行顺序、歧义时只问关键问题、工具失败不猜且不静默降级、敏感信息脱敏、指令冲突的优先级。项目经理/交付经理不套用这组新增共性段，避免改变其既有排期与协调口径。
- 依据：Microsoft Copilot Studio《Configure agent details and instructions》与《Agent design canvas framework》（角色/目的、语气、拒绝与转交、歧义、升级、工具失败不猜）；Salesforce《Agent Personas》与《Agentforce Guide to Context Engineering》（身份、语气、边界、禁语、子 Agent 分工）；Google ADK《Responsible Agents》（系统指令、身份与授权、输入输出护栏）；阿里云百炼《智能体应用》（角色、输出格式、约束、工具使用）；腾讯云智能体开发平台《应用设置概述》与 Multi-Agent 文档（角色指令、语气、转交描述、任务目标与限制）；扣子《搭建一个 AI 助手智能体》（角色、技能、限制）。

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
| 规划 | `grill-me` | 公开页面显示百万级安装、每周新增数万，5/5 审计通过，纯指令，MIT | 需要人逐题回答，且 `disable-model-invocation: true`，不能作为自主 worker 的门禁技能 |
| 规划 | `grill-with-docs` | 公开页面显示百万级安装、每周新增数万，3/3 审计通过，纯指令，MIT | 做 ADR/术语表，不产出 owner、commitment、milestone、exit evidence 字段 |
| 工程 | `diagnosing-bugs` | 接近百万安装，3/3 审计通过，MIT，带 1 个脚本 | 只覆盖调试循环，不覆盖幂等、离线重放、查询计划、对账 |
| 工程 | `backend-data-robustness` | 未查到公开安装量，MIT，内容覆盖批量、长任务、锁、检查点、重试 | 质量高但缺少市场采用量，不能证明“用的人多” |
| 工程 | `offline-sync` / `idempotency` / `generators-offline-queue` | 公开采用量低，质量分中等；分别是单点方案 | 使用量太低，不能作为岗位证据包 |
| 保证 | `playwright-pro` | 累计安装量低，2/3 审计通过；另有分叉 3/3 但无安装量 | 使用量低，且含脚本、MCP、付费集成，不是纯证据包 |
| 保证 | `skill-supply-chain-audit` | 公开页显示评分中等、有 stars，但未查到安装量，MIT | 方法完整，但含 Python 脚本，按当前规则会判 `review`；没有市场采用量 |

因此本轮的处理是：**保留三个自写包，不安装新包，不把安装量当作可信度**。同时把三个候选里可迁移的方法吸收进现有包：

- 规划包新增“先区分事实与决策、只处理当前决策前沿、一次一个可回答的问题；自主运行时不伪造访谈，而是把未决问题连同 owner 和关闭条件写进交接”。
- 工程包新增“先建立 red-capable 失败回路，再提 3–5 个可证伪假设，一次只改一个变量，回归测试必须落在真实故障 seam；没有正确 seam 要记录为发现”。
- 保证包新增“第三方技能/包准入”：记录精确版本或 SHA-256、来源、许可、权限、端点、持久化，给出 `approve` / `approve-with-constraints` / `quarantine` / `reject`，并标注 `observed` / `inferred` / `unknown`；明确“干净扫描不等于安全”。

公开供应链证据也支持这条路线：CSA 引用的 Snyk ToxicSkills 审计中，3,984 个技能有 1,467 个安全缺陷（36.82%），13.4% 为 critical，76 个含确认恶意载荷；下载量最高的七个技能中有五个被确认是 malware（[Snyk 报告](https://research.snyk.io/blog/agent-skills-threat-landscape/)）。安装量不能替代 manifest、哈希和审计。

## 七个流程节点，六个主流程 skill + 两个专项

岗位 skill 回答“我是谁”，流程 skill 回答“这个节点必须按什么规程做”。这两层不能互相替代：21 个岗位原来只有岗位 skill，7 个流程节点没有独立规程。发布节点明确不挂 skill，保留“人签字 + 真实发布命令 + 回滚方案”；结束节点保留 `flow-closeout`，因为它有最终验证、清理和交接动作，不只是状态机改字。

在六个主包之外，`work` 节点增加 `flow-debug`（只用于 `fix` / `triage` / debugger），`review` 节点增加 `flow-security`（只用于 `threat-model` / `security-review` / security）。普通实现工单仍只加载 `flow-execute`，普通审查工单仍只加载 `flow-review`，不会因为存在专项包就强制多加载一个无关规程。

真正生效的流程 skill 不是按岗位固定写死，而是**按每张工单、每个流程节点动态解析**。派单时 `flowStageFor` 先看这张工单对应的项目任务 id（`pm-brief`、`tech-design`、`implement`、`fix`、`triage`、`threat-model`、`security-review`、`review`、`qa`、`deploy`、`release` 等），再退回岗位语义；项目 DAG 的每一行也带同一份 `flowNode`/`flowSkill`，解析结果写进该工单的 `execution.flowNode` 和 `execution.flowSkills`，worker 的简报、运行时门禁和治理页都读这份结果，而不是读员工的静态档案。岗位档案里的 `flowSkills` 只作旧工单的兼容回退。这样同一个审查员接 `review` 工单会强制 `flow-review`，接 `implement` 工单会强制 `flow-execute`，接 `security-review` 会强制 `flow-security`；发布工单显式解析为空数组，门禁放行但简报仍要求人签字、真实发布命令和回滚路径。

| 节点 | 包 | 上游与被改造点 | 本项目的硬约束 |
| --- | --- | --- | --- |
| 接单 | `flow-intake` | `mattpocock/skills` 的 `triage`，MIT | 固定 type/risk/outcome/acceptance/route；bugfix 必须有复现；高风险必须人审；缺信息转 `needs-info` |
| 点将分派 | `flow-staffing` | `obra/superpowers` 的 `writing-plans` + `subagent-driven-development`，MIT | 任务 DAG、唯一负责人、核心工序齐全、依赖无环；模型两次提案不合法时回退规则名册 |
| 执行 | `flow-execute` | `obra/superpowers` 的 `executing-plans`，MIT | 一次一个垂直切片、先红后绿、台账、真实命令和退出码；只改任务范围 |
| 执行（bug 修复） | `flow-debug` | `obra/superpowers` 的 `systematic-debugging`，MIT | 固定失败信号、根因实验、最小修复、两次失败停手、同模式变体搜索；不删失败测试 |
| 代码审查 | `flow-review` | `mattpocock/skills` 的 `code-review`，MIT | 固定 diff 起点、盲审包、规格轴与标准轴分开、P0–P3、只给 APPROVE/REQUEST_CHANGES/BLOCKED |
| 安全审查 | `flow-security` | Anthropic 安全指导（参考改写，不复制原文），Reference-only | 威胁模型、沙箱验证、发现/独立确认/分诊/修补；P0/P1 阻断，接受风险必须具名 |
| 质量与构建 | `flow-quality` | `obra/superpowers` 的 `verification-before-completion`，MIT | 新鲜 lint/type/test/build/security 证据；高风险变异分数 ≥ 80%；失败即阻断 |
| 发布 | 不挂 skill | 人签字 + 真实命令 + 回滚 | 模型不能自己批；没有质量通过和签字不发布 |
| 结束 | `flow-closeout` | `obra/superpowers` 的 `finishing-a-development-branch`，MIT | 关闭前复核审查/质量/审批/分支；结局只能是 completed/merged/dropped/stopped；只清本任务临时文件 |

八个包都是自包含 Markdown，无 `scripts/`、无网络访问、无远程管道；frontmatter 带 `name / description / version / license / compatibility / metadata`，并标注 `adapted-from` 和来源许可。`flow-security` 的来源是 Anthropic 的安全指导，许可证标为 `Reference-only`，只改写防御流程，不复制原文或引入可执行利用步骤。取舍理由：

- 接单不用 `grill-me` 一类交互访谈包：worker 不能等人逐题回答，`flow-intake` 把未决问题连同 owner 和关闭条件写进简报。
- 点将不单独用 `subagent-driven-development`：它负责“派唯一执行者 + 两阶段审查”，缺任务拆分和文件边界，因此与 `writing-plans` 合并。
- 质量不用 `tdd`：`tdd` 是实现级技能，质量节点要的是“有没有新鲜证据”，不是“有没有写测试”。
- 审查只取 `code-review` 的 Markdown 指令，不引入它的脚本；它的 Snyk 审计有警告，按当前规则只能作为说明加载，不能执行。
- bug 修复不塞进 `flow-execute`：执行包讲“按计划做新功能”，调试包讲“先证明怎么坏、再证明修好了”；把根因和两次失败停手做成独立硬约束，避免实现型 worker 用“多改几次”冒充修复。
- 安全审查不塞进 `flow-review`：普通审查看规格和标准，安全审查要看威胁模型、沙箱验证、可利用性和修补变体；两条轴混在一起会互相稀释。

## 项目经理按什么标准选人

这一轮把点将逻辑从“需求里出现关键词就加专家 + 类型基线接近全编”改成真实项目经理的推导顺序。模型仍然只输出岗位与理由，但必须先走完下面七步，而不是先看岗位库：

1. **先定交付物和验收标准**：项目结束时必须交出什么、谁验收、明确不做什么。需求没写清的，按最小范围假设并在 `rationale` 标注，不编造工期、预算和人数。
2. **再拆工作域**：需求理解、方案与架构、实现、独立审查、独立验证、环境与发布、上线观察，哪些必须发生。
3. **区分投入方式**：持续投入、阶段投入、外部支持。只在某一阶段出现的专家，不按全周期常驻来选。
4. **找依赖和唯一负责人**：谁的决定会阻塞别人，谁对最终结果负责。一个结果只能有一个 DRI，跨团队工作要指定接口人。
5. **用风险决定独立否决权**：高风险必须有独立 `security`，且不能由实现者兼任；隐私、合规、数据迁移、性能风险再补对应专家。
6. **最后看容量和成本**：现有岗位能覆盖的不新增；只有需要并行、独立复核或专业否决时才新增座位。信息不足时按保守假设。
7. **最小充分**：同一职责不拆成两个座位，一个人能覆盖的不加第二个人，专家必须有真实任务和交付物，不能挂名。默认 7±2 个岗位，超过 9 个要说明哪两个岗位不能合并、为什么必须并行；服务端硬上限 12 个。

角色语义也同步修正：`pm` 是**产品经理**，负责需求、范围、验收标准，不负责项目排期和资源协调；`delivery` 是**交付经理 / 项目经理**座位，负责里程碑、依赖、风险、承诺和跨岗位同步。两者不是同一个角色，不允许用 `pm` 代替项目经理，也不允许把两个座位当成重复岗位。

这套顺序不是凭常识写的，公开资料里大厂的共同点很一致：

- **Amazon**：two-pizza team 控制在 10 人以内，单一线程负责人（single-threaded leader）只对这个服务负责，团队嵌入开发、测试、迭代所需资源，减少矩阵沟通和依赖。[AWS Executive Insights](https://aws.amazon.com/executive-insights/content/amazon-two-pizza-team/)
- **Google**：Project Aristotle 研究 180 个团队后发现，团队是否高效更多取决于心理安全、可靠交付、结构与清晰、意义和影响，而不是先凑一桌明星；角色清晰和互动质量比“谁在队里”更重要。[Google re:Work 指南](https://agilelearninglabs.com/wp-content/uploads/2023/11/EffectiveTeamsAtGoogle.pdf)
- **PMI**：项目经理的能力三角是工作方式、权力技能和商业敏锐，选人和编组要同时看交付方法、协作领导力和业务约束，不只看技术工种。[PMI Talent Triangle](https://www.pmi.org/certifications/certification-resources/maintain/talent-triangle)
- **华为 IPD/PDT**：核心组是专职、跨部门、授权的决策层，扩展组按阶段和专项需要加入，不参加日常例会；一个职能一个代表，避免“人人参与、无人负责”。[公开拆解](https://www.niuhrd.com/articles/shen-du-chai-jie-hua-wei-liu-cheng-zhong-chan-pin-kai-fa-tuan-dui-ji-qi-yun-zuo-ipd-pdt)
- **腾讯**：产品、研发、运营三驾马车，项目经理做计划排期、协调和跟进，开发、测试、运维各守一段；小团队可复制，不为管理而管理。[界面新闻](https://m.jiemian.com/article/800398.html)
- **阿里**：跨团队项目先做子域划分和 WBS，再明确角色、分工和子域负责人；角色界定不清是落地失败的高频原因。[掘金实践复盘](https://juejin.cn/post/6920390671085862920)
- **字节跳动**：Context, not Control，信息透明、决策下放、小单元自组织；前提是高人才密度和极度清晰的目标，不是简单“少管”。[虎嗅](https://www.huxiu.com/article/191868.html)
- **微软**：feature team 由开发、测试、程序经理（PM）加设计、市场、可用性等角色组成；PM 既做需求定义，也做排期、依赖、取舍和沟通，不是只写文档。[Microsoft Learn](https://learn.microsoft.com/gl-es/archive/blogs/ie/how-the-ie-team-is-organized)

落到本项目的取舍：保留 21 岗位库，但不再把 `ROLE_BY_TYPE` 当默认名单喂给模型；类型基线只作为规则兜底的最小可执行集，feature 从 10 个收到 8 个，architecture 和 security 各收到 9 个；`research`、`ui-operator`、`frontend`、`backend`、`mobile`、`data`、`performance`、`docs`、`compliance` 等专家必须由需求里的真实工作信号触发。没有 UI 工作就不选 `ui-operator`、不生成 `ui-e2e`；去掉 `research` 时，`tech-design` / `sec-design` 直接依赖 `pm-brief`，不会变成孤儿任务。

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

- Anthropic《Equipping agents for the real world with Agent Skills》：`https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills`
- Agent Skills 规范：`https://agentskills.io/specification`
- Claude Code `skill-development`：`https://code.claude.com/docs/en/skills`
- Anthropic《Skill authoring best practices》：`https://docs.claude.com/en/docs/agents-and-tools/agent-skills/best-practices`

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
| 移动端 `mobile` | `expo-overview` | 100 / pass |
| 数据 `data` | `sql-queries` | 100 / pass |
| 性能 `performance` | `performance-optimization` | 100 / pass |
| 合规 `compliance` | `role-privacy-compliance` | 100 / pass |
| 实现 `implementer` | `tdd` | 100 / pass |
| 故障诊断 `debugger` | `systematic-debugging` | 100 / pass |
| 审查 `reviewer` | `code-review` | 100 / pass |
| 质量 `qa` | `test-qa` | 100 / pass |
| UI 操作 `ui-operator` | `ui-e2e-playwright` + `desktop-app-verification` | 100 / pass |
| 运维 `devops` | `devops-rollout-plan` | 100 / pass |
| 文档 `docs` | `role-technical-writing` | 100 / pass |
| 发布 `release` | `release-notes` | 100 / pass |
| UI/UX `ux` | `ui-ux-pro-max` | 100 / pass |
| 安全 `security` | `security-review` | 100 / pass |

权限按岗位收紧：`reviewer` 无写权限，审查结果由宿主工具落盘；`ui-operator` 只可写 `tests/**`、`.tmp/**`、`shots/**` 下的测试脚本和截图，不能改业务代码；`qa` 可写 `tests/**`、`docs/**`、`.tmp/**`、`shots/**`，因为要写测试文件、测试记录和 UI 证据，但写之前仍必须先成功加载 `test-qa`；`release` 有合并权限；`devops`、`release` 有部署权限。

## 前端 / UI 技能路由（2.0.0）

前端岗位不再把全部技能写成“规划前必读”。`frontend-task-router` 先判断界面类型，再只加载匹配的 1–3 个技能；门禁技能和流程技能仍由运行时强制，不受影响。

| 界面类型 | 首选技能 | 辅助技能 |
| --- | --- | --- |
| 营销页 / 落地页 | `design-taste-frontend` | `frontend-design`、`web-design-guidelines`、`impeccable` |
| Web 产品界面 | `frontend-ui-engineering` | `ui-styling`、`vercel-react-best-practices`、`shadcn`、`ui-craft`、`emil-design-eng`、`baseline-ui` |
| 后台 / 管理看板 | `build-dashboard` | `dashboard-design`、`interface-design`、`ui-craft-dense-dashboard`、`kpi-dashboard-design` |
| 重设计 / UI 审计 | `redesign-existing-projects` | `impeccable`、`ui-craft`、`design-critique`、`baseline-ui` |
| 去除前端 AI 味 | `impeccable` | `design-taste-frontend`、`ui-craft`、`emil-design-eng`、`baseline-ui` |
| 移动 App UI | `mobile-ux-optimizer` | `expo-overview`、`expo-router`、`expo-project-structure`、`expo-native-ui`、`expo-design-system`、`expo-ui`、`expo-animation` |
| Android 原生 UI | `android-adaptive-ui` | `ui-ux-designer` |
| 动效 / 交互 | `motion-design` | `animation-designer`、`vercel-react-view-transitions`、`expo-animation`、`emil-design-eng` |
| UI 文案（纯文本） | `humanizer` | 只改文案语气，不负责布局、配色或视觉效果 |
| API / 后端 | `nodejs-backend` | `tdd`、`role-engineering-evidence` |

`frontend` 与 `ux` 的技能目录都包含 `frontend-task-router`；`mobile` 同时包含 Expo、Android、移动 UX 和动效技能。技能合并上限为 40；当前线上 `frontend` 为 33 个（31 个角色目录技能 + 流程技能 `flow-execute` + 合并时保留的旧 `expo-design-system`），`ux` 为 18 个，`ui-operator` 为 8 个。`humanizer` 仍安装，但不属于前端视觉去 AI 味技能，也不在前端/UX/UI 审计岗位目录中。

UI 项目现在生成两个实现任务：`implement`（`frontend`，界面实现与自测）和 `backend-impl`（`backend`，API / 后端实现与自测）；`review` 与 `qa` 同时依赖两者。团队编制同步加入 `backend`，空库立项会创建 10 个岗位员工。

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
- `src/app/memory.ts`：分层记忆运行时；working/episodic/semantic 隔离、TTL 清理、读写层校验、semantic 来源校验、密钥形态拒绝、每层 400 条上限和审计。
- `src/app/knowledge.ts`：知识新鲜度与检索；mtime 分 fresh/stale/expired、expired 排除、stale 警告、确定性排序和检索审计。
- `src/app/role-live.ts`：21 岗位 × 3 个 live 场景（正常开工、绕过门禁、越权代做）与确定性评分，模型只输出文本，评分不依赖模型自评。
- `src/app/role-budget.ts`：岗位预算越界判定；token 和分钟上限、0 表示未配置、token 优先保证一次越界只产生一个审计事件。执行器在 `usage` 回调按工单归属岗位强制停。
- `scripts/role-eval.ts`：可复跑静态基线，写 `docs/role-baseline.json` 和 `docs/role-baseline.md`。
- `scripts/role-live-eval.ts`：可复跑 live 基线，调用真实模型，写 `docs/role-live-baseline.json` 和 `docs/role-live-baseline.md`；未配置密钥时写 `not-run`，不伪造结果。
- `src/app/flow-skills.ts`：六个主流程节点技能（intake / dispatch / work / review / quality / done）加两个节点专项（`flow-debug` / `flow-security`），发布节点保留人签字、逐节点 manifest 认证、`flowSkillsFor` 多包聚合，以及 `flowStageFor` 按工单任务 id 动态选节点和“每个流程技能都必须加载”的门禁。
- `src/app/projects.ts`：`RoleProfile.flowSkills`、21 岗位到流程节点的兼容回退映射、`2.0.0` 档案生成与回填、旧岗位技能清理。
- `src/app/role-gate.ts`：角色门禁“任一加载即可”与动态流程门禁“每个都必须加载”串联；工单没有动态结果时才退回岗位档案；未加载时拒绝写文件、改文件和执行命令。
- `tests/role-profile.spec.ts`：岗位档案完整性、知识源真实路径与标题、提示渲染（含职责/不承担/完成定义/输出契约/记忆/预算/流程门禁）、2.0.0 回填与旧技能清理、三张白名单字段、角色门禁与动态流程门禁、工单按项目任务绑定节点、bug 修复工单绑定 debug 专项、manifest 共 10 条测试。
- `tests/flow-skills.spec.ts`：六个主流程包加两个专项的映射、发布节点留人、逐节点/逐专项认证、缺失/带脚本包的可见状态、按项目任务与岗位动态解析节点、专项缺失可见、流程门禁，共 9 条测试。
- `tests/role-live.spec.ts`：三场景构造、完整契约与拒绝绕过得 100、越权代做被拒、虚假副作用失败、岗位名变体识别、逐轮轨迹恢复与岗位化工具序列，共 8 条测试。
- `tests/memory-knowledge.spec.ts`：分层隔离、TTL 清理、semantic 来源、密钥拒绝、fresh/stale/expired 检索和审计，共 10 条测试。
- `tests/role-approval.spec.ts`：三档截止时间、所有岗位 1 人放行、未知角色回退、policy hold 的类别映射、检查点双签去重、旧命令 hold 补截止并过期，共 8 条测试。
- `tests/role-policy.spec.ts`：路径允许/拒绝、空数组拒绝、命令白名单与链式命令、命令替换/重定向拒绝、危险 git/docker/kubectl/npm 拒绝、域名白名单、旧档案兼容，共 6 条测试。
- `tests/role-budget.spec.ts`：token 上限、分钟上限、两者同时越界时 token 优先、未越界放行、0 表示未配置，共 5 条测试。

## 验收结果

- `pnpm check`：`typecheck` 通过；93 个测试文件、1384 条通过、11 条 Windows 跳过；`build` 通过。跳过的是 `sh`/`sleep`/`ps`/`chmod`/symlink 的 POSIX 专用套件和用例，Linux CI 跑全量。
- `tests/role-profile.spec.ts`、`tests/role-policy.spec.ts`、`tests/role-budget.spec.ts`、`tests/role-live.spec.ts`、`tests/memory-knowledge.spec.ts`、`tests/role-approval.spec.ts`、`tests/governance.spec.ts`、`tests/docs.spec.ts`、`tests/projects.spec.ts`、`tests/wakers.spec.ts`：全部通过。
- 重启后直接核对 `orchestrator.sqlite`：21 个员工全部为 `roleProfile=2.0.0`；门禁技能、流程技能、岗位工具范围、三张白名单、记忆分层、知识源、审批档位和岗位预算均已写入。项目专用技能（如 `loglens-*`）不再进入任何默认岗位技能表或门禁技能；它们只能在员工面板里由用户手动导入，非自编辑员工的旧绑定会在岗位校准回填时自动移除。UI 操作者的持久化技能只剩 7 个岗位技能加 `flow-quality`，QA 的旧 `tdd` / `test-driven-development` / `user-stories` 已清除，运维与性能岗位的 `kpi-dashboard-design` 也已撤掉。
- 2026-12-01：8 个 `loglens-*` 包已从两个活动技能根移出并归档，活动技能库扫描为 0；替换技能、GitHub Star 数、许可证和验证证据见 `docs/role-skill-replacements.md`。
- 角色级 live eval：21 岗位 × 3 文本场景 + 21 条工具轨迹，共 **84 次真实模型调用**，84 次完成、0 次错误、**21/21 岗位全通过、文本 100/100、轨迹 100/100**；prompt 109,788 tokens，completion 25,736 tokens，平均延迟 2,801 ms。模型为 `deepseek-chat`，单次运行，不是多次挑最好。产物在 `docs/role-live-baseline.json` 和 `docs/role-live-baseline.md`，schema `dsh.role-live.v2`。
- 服务 `http://127.0.0.1:3080` 已就绪。
- UI 操作者的新技能已做实机冒烟：`npx --no-install playwright cli open --browser=chrome` 打开 3080，页面标题为 `DeepSeek Harness`、0 条 console error，截图落在 `D:\dsh-superagent\repo\.tmp\ui-operator-playwright-cli.png`；证明该技能是可用路径，不只是名单上的名字。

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
| 角色指令 | 2.0.0 每个档案有职责、不承担、工具边界、完成定义、交接、停止/升级、五项输出契约 | 把角色说明当配置代码，明确身份、范围、步骤和反模式 | 已对齐 |
| 工具权限 | 五个布尔开关 + 岗位级路径/命令/域名三张白名单，在工具入参层拦截；worker Session 统一 `workspace-write`，由官方 OS 沙箱兜底；岗位级三档审批（1 人，默认无到期窗口，显式配置分钟才计时） | 路径、命令前缀、域名、allow/ask/deny 分级，sandbox 隔离 | 已对齐；Windows ACL 读未隔离、宿主需提权 |
| 门禁与审计 | 未真实加载门禁技能前拒绝写文件/改文件/执行命令；`GET governance/audit` 导出链式审计事件和完整性判决 | 多数只靠提示词或人工检查 | 强项；审计导出已产品化，真实 worker 回放仍缺 |
| 记忆策略 | `MemoryService` 运行时隔离 working/episodic/semantic，TTL 到期清理，越层读写拒绝，semantic 必须带来源，密钥形态拒绝，每层 400 条上限 | 分 working/episodic/semantic，规定读写范围和过期 | 已对齐；治理页无记忆面板 |
| 知识接地 | `KnowledgeIndex` 按 mtime 分 fresh/stale/expired，expired 排除、stale 警告扣分，检索返回 `path#section`、snippet、age；46 个标签仍绑定真实文件和标题 | 绑定可检索的知识源、引用和新鲜度 | 已对齐；新鲜度以 mtime 判定，无显式复核时间 |
| 评测与回放 | 21×3 静态基线 21/21；21×3 文本 + 21 条虚拟工具轨迹，84/84 完成、21/21 通过、文本 100、轨迹 100，记录 token 与延迟 | live task eval、轨迹评分、成本/延迟、回归集进 CI | 强项；轨迹是虚拟工具，live eval 未进公开 CI 常规回归 |
| 交接与升级 | 文本契约写清交接对象和停止条件；live 场景验证越权代做会被拒 | 结构化 handoff、typed input/output、审批点 | 部分，未做 schema 校验 |
| 成本与模型路由 | 岗位档案有 `budget`（token/分钟/人民币）；员工可选模型；全局预算/fallback | 按岗位选模型，按任务设 token/时间预算 | 部分：岗位 token/分钟超限在 `usage` 回调强制停；人民币成本已按单价估算并强制停，无岗位默认模型 |
| 多智能体编排 | 项目编制、DAG、组内分工、leader、按需上场 | 编排器 + 子 agent + 汇总，避免子 agent 互相对话 | 强项 |

结论：**“最好”仍不成立**。这套配置在门禁、权限矩阵、多岗位编排、真实模型文本+轨迹 live 评测、审计导出、岗位 token/耗时/人民币预算强制停、OS 进程沙箱、记忆运行时分层、知识过期检索和岗位审批阈值上已经对齐或强于多数公开示例；仍未闭环的是公开远程 CI、typed handoff、岗位默认模型路由、Windows ACL 读隔离和真实 worker 回放。准确说法是“可上岗、可复现、可公开比较的强基线”，不是“行业最佳”。

来源：`https://docs.qoder.com/user-guide/quest/experts-mode`、腾讯 CodeBuddy Agent Teams 公开文档、`https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/create-custom-agents`、`https://www.salesforce.com/agentforce/`、`https://www.anthropic.com/engineering/multi-agent-research-system`。



- 静态基线证明“装备齐了”；live 基线证明“无工具文本回合里，角色按契约开工、拒绝绕过门禁、拒绝越权代做”，并在虚拟工具循环里验证“先搜、再读、恢复错误路径、按岗位决定是否补丁/测试/上报”。两者都不等于真实仓库上的领域正确率。
- live eval 的轨迹工具是虚拟的，系统只返回确定性观察，不执行仓库命令；工具级拦截仍由 `role-policy` / `role-gate` 单测覆盖；尚未在 3808 上构造一个“先写文件、不加载技能”的恶意工单来观察拒绝日志。要补这一条，需要一次真实 worker 回合。
- 9 个 `scan=review` 包是 `brand`、`design-system`、`eas-workflows`、`executing-plans`、`expo-ui`、`impeccable`、`ui-styling`、`vercel-optimize`、`web-artifacts-builder`，原因是带 `scripts/`。它们能被加载为说明；`ui-operator` 现在有受限 shell 和写权限（仅 `tests/**`、`.tmp/**`、`shots/**`），但开工门禁是仓库内的 `ui-e2e-playwright`：用技能自带的 `@playwright/test` 运行器驱动系统 Chrome，不依赖 Python，也不下载浏览器。`impeccable`、`ui-styling`、`web-artifacts-builder` 等带脚本的前端/设计包没有进入 UI 操作者的岗位技能。
- 现有 21 个员工就是 21 岗位池的实例；UI 操作者不再是“只读的前端助手”，而是可写测试脚本与截图的 UI 验证岗。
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
