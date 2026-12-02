# DSH Crew · 数字交付班组

**一套有岗位、有派单、有任务图、有门禁、有审计的软件交付运行时。** 需求从 GitHub、本地收件箱或聊天渠道（钉钉、电报、QQ 已接通；飞书、企业微信适配器在仓库里但没有注册进本部署）进来，先判断该不该接，再由项目经理模型按这次交付真正需要的工作点名数字员工，按任务 DAG 执行、评审、QA、验收和发布。

> **非官方二改：** 本项目基于 DeepSeek Harness 团队开源的 Super-agent（SuperAgent，官方仓库 `deepseek-ai/dsh-superagent-prototype`）二次开发，**核心逻辑与架构来自上游 Super-agent，本仓库只做交付班组方向的扩展**。GitHub 仓库名 `dsh-superagent-crew` 沿用上游 `dsh-superagent` 前缀，并用 `crew`（班组）标出“数字交付班组”这个方向，让人一眼看出它和上游的关系。它**不是 DeepSeek 的正式产品**，也不代表官方立场；可能包含 bug 和不一致的工程实现。把它接到你在意的仓库之前，先读 [SECURITY.md](SECURITY.md)。

> 想看完整功能、全部截图和逐项操作步骤：**[点击打开使用文档](docs/USAGE.md)**。

## 使用教程（先读这一节）

最短三步：先接来源，再立项，最后看执行。要逐项操作步骤和全部截图，直接读 **[使用文档（20 节）](docs/USAGE.md)**；从零部署按 [SETUP.md](SETUP.md) 走；聊天渠道见 [接入指南](聊天渠道接入指南.md)。

### 三步跑起来

1. **接入口**：打开顶部“来源”，确认 GitHub、本地收件箱和钉钉、电报、QQ 三个聊天渠道的状态；在“设置 → 来源”配置仓库和收件箱目录，聊天渠道按[接入指南](聊天渠道接入指南.md)填凭据。
2. **立项目**：打开“调度台 → 项目立项”，写清交付结果、范围、验收方式和风险，点“立项并编制”；认可名单后点“确认开工”。也可以直接在 Web 主聊天说“立项：……”，看到名单后回复“开工”。
3. **看执行**：在项目详情看任务 DAG，在执行看板看工单状态；需要补构建、测试或扫描证据时，在“质量/安全工具证据”里运行质量检查。

以上只是最短路径。每个页面的筛选、配置、审批、回滚和排障步骤，全部收在 **[使用文档](docs/USAGE.md)**，按 1–20 节顺序读即可。

### 快速开始

要求 Node `^22.19.0 || >=24`、pnpm `11.7.0`，以及提供 `package.json` 中 peer packages 的 DSH host。

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` 会跑 typecheck、测试和构建。真实的 GitHub / 飞书部署步骤较多，让编码 Agent 按 [SETUP.md](SETUP.md) 一次问一个问题、先给计划再安装配置。

## 四张图看懂核心链路

这四张都来自本地真实运行的面板，不是设计稿。完整 20 项功能截图在[使用文档](docs/USAGE.md)。

<table>
<tr>
<td width="50%">
<strong>1. 项目立项：需求直接变编制</strong><br>
在调度台提交需求、项目名和仓库，项目经理模型先给出“需要哪些岗位、点谁、为什么”。这一步只编制，不派工。<br><br>
<img src="./shots/features/desktop-07-dispatch-intake.png" alt="项目立项表单">
</td>
<td width="50%">
<strong>2. 点将：人数由工作推导</strong><br>
同一个模型，改 README 错别字只点 1 人；加筛选、导出、兼容性、单测、真机验证和发布说明则点 5 人。没有默认人数，也没有规则名册兜底。<br><br>
<img src="./shots/features/desktop-08-dispatch-model-team.png" alt="项目经理模型点名 5 人及理由">
</td>
</tr>
<tr>
<td width="50%">
<strong>3. 任务 DAG：谁先做、谁等谁</strong><br>
编制确认后，需求拆成带岗位、流程节点、前置依赖和状态的任务图。实现、评审、QA、安全和发布按依赖推进，人少时任务链自动收敛。<br><br>
<img src="./shots/features/desktop-09-dispatch-dag.png" alt="任务 DAG">
</td>
<td width="50%">
<strong>4. 执行看板：每张工单干到哪</strong><br>
按全部、进行中、需要操作、已结束切换，搜索具体任务；点开能看到执行者、触发方式、工作记录、待处理事项和交付结果。<br><br>
<img src="./shots/features/desktop-04-execution-completed.png" alt="执行看板中的已完成工单">
</td>
</tr>
</table>

## 核心能力

- **统一入口与接单评估**：GitHub Issue / PR / 评论 / 默认分支 CI、本地收件箱，以及钉钉、电报、QQ 三个已接通的长连接渠道（`/orchestrator/api/sources` 里 `state: ready`）；飞书、企业微信的适配器代码也在仓库里（`src/sources/feishu*.ts`、`wecom.ts`），但 `cordis.patch.yml` 没有插入它们，面板上没有卡片、也没配凭据——这两条属于“代码在、未接入”。接单仍按来源、权限、风险和项目状态给出接单、停止或忽略，并留决策记录；各渠道的接法见[聊天渠道接入指南](聊天渠道接入指南.md)。
- **21 个岗位数字员工**：每个 Waker 有职责、非目标、常驻指令、Skills、工具边界、完成定义、交接和升级规则；可按岗位库补齐席位，也可新建、编辑、设默认或停用。
- **项目立项与模型点将**：项目经理模型先还原交付结果，再列必须发生的工作，按工作量、并行度、依赖、风险和验收强度推导人数；服务端只校验姓名真实、岗位不重复。
- **任务 DAG 与群组协作**：单岗任务收敛成链，多岗任务按依赖并行；群组复用 Agent Teams，适合“移动端 + QA + 安全 + 发布”这类长期组合。
- **治理与证据**：岗位策略、技能门禁、单签审批窗口、预算熔断、模型 fallback、全局刹车、配置版本回滚、链式审计、启动自检、质量/安全证据命令。
- **Windows 桌面应用验收**：`ui-operator`（UI 操作者）挂 `desktop-app-verification` 技能，通过 14 个 UIA 工具在后台读树、填值、触发、断言，不抢前台；Win32、WinForms、WPF、UWP 与 Electron 都在真机程序上验过，自建的两套动物园（WinForms 129 元素 + WPF 181 元素）跑通 52/52 控件矩阵，逐行采样确认前台窗口未变。这一项要宿主侧装 `wincu` MCP 插件并开这 14 个工具（仓库里带的是技能、岗位提示词和工具白名单，插件本体不在本仓库），接线见[006 部署](docs/006-deployment.md#desktop-application-verification-optional)。
- **成本与基线**：按模型统计 token、人民币成本和预算；21 × 3 静态基线 + 21 × 3 live 行为基线，缺 key 时输出 `not-run`，不伪造通过。

## 安全边界

- 岗位策略在工具输入层限制路径、命令和域名；DSH host 在 `workspace-write` 下再加一层 OS 进程沙箱。
- Windows 的 ACL 后端是部分实现：读取仍未完全隔离，NTFS 硬链接可跨路径别名，workspace 完整性标签需要提权 host 进程。
- `python -c`、`node -e`、`npx` 这类解释器仍能读取进程可读的内容，但不能写出会话 workspace。
- 不要把不可信岗位接到你不敢给它 shell 的仓库或主机。完整威胁模型见 [SECURITY.md](SECURITY.md)。

<details>
<summary>验证口径与复现（展开）</summary>

- 静态岗位基线：21/21 岗位，平均 100/100，产物在 [docs/role-baseline.md](docs/role-baseline.md) 与 [docs/role-baseline.json](docs/role-baseline.json)。
- live 行为基线：21/21 岗位，文本平均 100/100，工具轨迹平均 100/100，84 次调用（63 文本 + 21 轨迹），0 错误；产物在 [docs/role-live-baseline.md](docs/role-live-baseline.md) 与 [docs/role-live-baseline.json](docs/role-live-baseline.json)。
- 本地 `pnpm check`：typecheck、1506 passed / 11 skipped（共 1517 个用例；跳过的 11 个都依赖 POSIX `sh`/`sleep`/`ps`、chmod 或 symlink，在 Windows 上显式跳过，Linux CI 会跑）、build。
- 许可证：最近一次 289 个组件，277 allowed，12 个 MPL-2.0 文件级 copyleft，0 forbidden，0 unknown；见 [docs/licenses.md](docs/licenses.md)。

复现命令：

```powershell
$env:DSH_HOME = 'D:\dsh-superagent\home'
$env:ROLE_EVAL_OUT = 'D:\dsh-superagent\repo\docs'
node --experimental-transform-types scripts/role-eval.ts
```

```powershell
$env:ROLE_LIVE_API_KEY = '<key>'
$env:ROLE_LIVE_BASE_URL = 'https://api.deepseek.com/v1'
$env:ROLE_LIVE_MODEL = 'deepseek-chat'
$env:ROLE_LIVE_OUT = 'D:\dsh-superagent\repo\docs'
pnpm role:live
```

</details>

## 它解决什么问题

- **需求入口散**：Issue、PR、评论、CI、飞书消息和本地文件各在一处。这里统一收成可追踪的触发线程，先登记来源、项目和路由，再决定接不接。
- **团队规模靠拍脑袋**：没有默认团队、没有固定岗位表。项目经理模型先还原交付结果，再按工作量、并行分支、依赖和风险推导人数，并且只从已启用的数字员工里点名。
- **Agent 干到哪没人知道**：每单都有任务 DAG、执行者、前置依赖、流程节点和状态；看板能按进行中、需要操作、已结束筛选，卡点直接定位到具体节点。
- **权限一大就失控**：岗位级路径/命令/域名策略、工具门禁、审批阈值、单工单预算、多模型 fallback 和全局刹车，把“能不能做”与“做完怎么验”分开管。
- **出了问题查不清**：配置变更、派单、审批、工具调用和失败都进链式审计；启动自检、质量证据、21 岗位静态与 live 基线都留有可复核记录。

## 来源与二改边界

- **上游项目**：[Super-agent（SuperAgent，官方仓库 `dsh-superagent-prototype`）](https://github.com/deepseek-ai/dsh-superagent-prototype)，由 DeepSeek Harness 团队开源。DeepSeek Harness 是它运行的宿主框架，不是项目名。
- **本项目**：基于官方 Super-agent 原型二次开发，扩展出 21 个岗位数字员工、项目经理模型点将、任务 DAG、工具门禁、审批与链式审计。仓库名为 `dsh-superagent-crew`；DSH bundle 包名仍为 `dsh-superagent`，已有安装和配置不需要跟着改名。
- **命名方式**：采用“上游名 + 方向后缀”的二改命名，与官方仓库的实际 fork `dsh-superagent-gamedev`、`dsh-superagent-Windows`、`dsh-superagent-practice`、`dsh-superagent-further` 一致；`crew` 取“班组、一队人”之意，对应本项目 21 个岗位各司其职、项目经理点将带队交付的方向。这样既保留上游辨识度，也不使用 Plus、Pro、Official 这类容易被误认为官方版本的词。
- **关系声明**：本项目与 DeepSeek 官方无隶属、赞助或背书关系，不是官方发行版。上游项目的商标、版权与许可证归其权利人，使用和再分发时同时遵守上游许可证。

## 与官方原型的区别

官方 [Super-agent](https://github.com/deepseek-ai/dsh-superagent-prototype) 的 README 自述是“面向单个 GitHub 仓库的主动式编码 agent”：被允许的人提出需求后，它开一张工单，在独立会话和目录里干活，最后回到原对话答复，通常是一个 PR；面板只显示需要人处理的事情。仓库共 236 个文件，`prompts/dispatch.md` 负责把候选消息路由成工单，`src/app/role-models.ts` 给不同角色配默认模型；没有 project、DAG、门禁、审计、基线这几类模块。

本仓库保留它的接单、会话、工单和 PR 交付链路，在这条链路上加了“组织”和“治理”两层：

| 维度 | 官方 Super-agent 原型 | 本仓库 dsh-superagent-crew |
| --- | --- | --- |
| 定位 | 单仓库的主动式编码 agent | 多岗位、多任务的软件交付运行时 |
| 人员 | 一个 agent，角色只影响默认模型 | 21 个岗位数字员工，各有职责、非目标、常驻指令、Skills、工具边界、完成定义与升级规则；可新建、设默认、停用 |
| 组织 | 工单由路由直接落到 worker 会话 | 先项目立项，再由项目经理模型按工作量、并行度、依赖、风险推导人数并点名；服务端只校验姓名真实、岗位不重复 |
| 编排 | 一张工单一条会话 | 任务 DAG：前置依赖、流程节点、状态；多岗并行，人少时自动收敛成链 |
| 治理 | 授权（002）与提示词（004）层面的约束 | 岗位级路径/命令/域名策略、技能门禁、审批阈值、单工单预算、模型 fallback、全局刹车、配置版本回滚 |
| 证据 | 工单与会话记录 | 链式审计、启动自检、质量/安全证据命令、21×3 静态基线 + 21×3 live 行为基线、成本看板 |
| 交付 | 研究原型，以代码为主 | 另含 20 节使用文档、项目面板、PR 自动创建与发布执行 |

两边的共同点只有一句：都坚持少占人的注意力，只在被要求或有规则允许时动手。

## 文档

- **[使用文档（完整功能与操作步骤）](docs/USAGE.md)** · **[聊天渠道接入指南](聊天渠道接入指南.md)**
- [部署与配置](SETUP.md)
- [000 设计哲学](docs/000-philosophy.md) · [001 领域模型](docs/001-domain.md) · [002 授权](docs/002-authorization.md) · [003 执行](docs/003-execution.md)
- [004 提示词](docs/004-prompts.md) · [005 面板](docs/005-panel.md) · [006 部署](docs/006-deployment.md) · [007 架构](docs/007-architecture.md) · [008 Cookbook](docs/008-cookbook.md)
- [009 单模型验证](docs/009-single-model-verification.md) · [010 沙箱](docs/010-sandbox.md) · [岗位技能与基线](docs/role-skills.md) · [行业对标](docs/industry-benchmark.md) · [开源发布清单](docs/open-source.md)

## 贡献与许可

开 PR 前先读 [CONTRIBUTING.md](CONTRIBUTING.md)。岗位改动需要测试、基线更新；安全报告走 [SECURITY.md](SECURITY.md)，不要开公开 issue。项目使用 [MIT](LICENSE)，第三方依赖许可见 [docs/licenses.md](docs/licenses.md)。

## 致谢

感谢 DeepSeek Harness 团队把 Super-agent 原型、000–008 编号文档（哲学、领域模型、授权、执行、提示词、面板、部署、架构、Cookbook）和 MIT 许可开放出来。本项目的领域模型、授权边界、执行链路和面板形态都建立在这些工作之上；没有它们，这个“数字交付班组”的方向无从起步。我们的改动只是在这套骨架上补组织与治理，上游的设计功劳归上游团队。上游 README 也写明“Research prototype for reference only, not an official DeepSeek product”，本项目沿用同样的态度：研究代码，不是官方产品。
