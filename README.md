# DSH Crew · 数字交付班组

**一套有岗位、有派单、有任务图、有门禁、有审计的软件交付运行时。** 需求从 GitHub、本地收件箱或聊天渠道（钉钉、电报、QQ）进来，先判断该不该接，再由项目经理模型按这次交付真正需要的工作点名数字员工，按任务 DAG 执行、评审、QA、验收和发布。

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

要求 Node `^22.19.0 || >=24`、pnpm `11.7.0`，以及提供 `package.json` 中 peer packages 的 DSH host。这些 `@deepseek-ai/*` 与 `@deepseek-ai/cordis` 依赖以 alpha 版本发布在 npm 公共源上（`0.2.1-alpha.2`、`4.0.5-alpha.1` 等），默认 registry 即可解析安装，不需要私有源或额外访问权限；仓库不带 `.npmrc`，lockfile 也不指向任何镜像。

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` 会跑 typecheck、测试和构建。真实的 GitHub 部署步骤较多，让编码 Agent 按 [SETUP.md](SETUP.md) 一次问一个问题、先给计划再安装配置。

真要把面板跑起来：本仓库是挂在 DeepSeek Harness 上的插件 bundle，不是独立应用。先 `npm install -g @deepseek-ai/dsh@0.2.1-rc.3`（npm 公共源上可查、可直接装），再用 `dsh superagent --from-default-profile web` 建 profile、`dsh plugin --profile superagent add "link:$PWD"` 把本 bundle 装进去。五条命令、机器配置与启动/停止见 [docs/006-deployment.md](docs/006-deployment.md#安装)；之后还要操作者自己的 GitHub agent 账号、模型提供商，以及可选聊天渠道凭据。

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

- **统一入口与接单评估**：GitHub Issue / PR / 评论 / 默认分支 CI、本地收件箱，以及钉钉、电报、QQ 三个已接通的长连接渠道（`/orchestrator/api/sources` 里 `state: ready`）；另有上游自带的飞书来源（上游维护，本仓库只沿用、不承接它的支持），插件条目在、默认开，在飞书卡片填 lark-cli 后连接。四条聊天渠道都没填凭据时不连网，卡片停在 `setupPending`。接单仍按来源、权限、风险和项目状态给出接单、停止或忽略，并留决策记录；各渠道的接法见[聊天渠道接入指南](聊天渠道接入指南.md)。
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

- 静态岗位基线：21/21 岗位，平均 100/100，产物在 [docs/role-baseline.md](docs/role-baseline.md) 与 [docs/role-baseline.json](docs/role-baseline.json)。**这个满分要求先有技能目录**：脚本优先读 `$DSH_HOME/skills/<name>/SKILL.md`，读不到再回落到仓库自带的 `skills/<name>/SKILL.md`；21 个岗位共引用 137 个技能，仓库只自带其中 80 个，所以裸 clone 实测平均 61/100（1 个岗位过、20 个掉分）。产物里的 `skillSources` 分别记录 deployment / repository / missing 三个来源的数量，`docs/role-baseline.md` 也会写出这一行。要复现 100/100，先部署好技能目录并设 `DSH_HOME`。
- live 行为基线：21/21 岗位，文本平均 100/100，工具轨迹平均 100/100，84 次调用（63 文本 + 21 轨迹），0 错误；产物在 [docs/role-live-baseline.md](docs/role-live-baseline.md) 与 [docs/role-live-baseline.json](docs/role-live-baseline.json)。
- 本地 `pnpm check`：typecheck、测试、build 三步。测试基线分平台写，因为 `vitest.config.ts` 在 Windows 上整文件排除 4 个 POSIX 专用套件（`tests/service-script.spec.ts`、`tests/deployment.spec.ts`、`tests/environment.spec.ts`、`tests/sources.spec.ts`）：
  - Windows：112 个文件、1538 passed / 11 skipped（共 1549 个用例；跳过的 11 个分布在 3 个文件里，用 `skipIf(win32)` 显式跳过，依赖 POSIX `sh`/`sleep`/`ps`、chmod 或 symlink）。
  - Linux（Debian 12 + Node 22.23 + pnpm 11.7）：116 个文件、1655 passed / 0 skipped。被 Windows 排除的四个套件在这里会真跑——写越界、硬链接别名、shim 拒写这些安全门禁用例只在 Linux 上才被执行，两个平台的数字不能互相替代。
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

- **需求入口散**：Issue、PR、评论、CI、聊天消息和本地文件各在一处。这里统一收成可追踪的触发线程，先登记来源、项目和路由，再决定接不接。
- **团队规模靠拍脑袋**：没有默认团队、没有固定岗位表。项目经理模型先还原交付结果，再按工作量、并行分支、依赖和风险推导人数，并且只从已启用的数字员工里点名。
- **Agent 干到哪没人知道**：每单都有任务 DAG、执行者、前置依赖、流程节点和状态；看板能按进行中、需要操作、已结束筛选，卡点直接定位到具体节点。
- **权限一大就失控**：岗位级路径/命令/域名策略、工具门禁、审批阈值、单工单预算、多模型 fallback 和全局刹车，把“能不能做”与“做完怎么验”分开管。
- **出了问题查不清**：配置变更、派单、审批、工具调用和失败都进链式审计；启动自检、质量证据、21 岗位静态与 live 基线都留有可复核记录。

## 来源与二改边界

- **上游项目**：[Super-agent（SuperAgent，官方仓库 `dsh-superagent-prototype`）](https://github.com/deepseek-ai/dsh-superagent-prototype)，由 DeepSeek Harness 团队开源。DeepSeek Harness 是它运行的宿主框架，不是项目名。
- **本项目**：基于官方 Super-agent 原型二次开发，扩展出 21 个岗位数字员工、项目经理模型点将、任务 DAG、工具门禁、审批与链式审计。仓库名为 `dsh-superagent-crew`；DSH bundle 包名仍为 `dsh-superagent`，已有安装和配置不需要跟着改名。
- **命名方式**：采用“上游名 + 方向后缀”的二改命名，与社区二改的通行做法一致（例如 `dsh-superagent-windows`）；`crew` 取“班组、一队人”之意，对应本项目 21 个岗位各司其职、项目经理点将带队交付的方向。这样既保留上游辨识度，也不使用 Plus、Pro、Official 这类容易被误认为官方版本的词。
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

## 哪一块是我们的，哪一块是上游的

想知道“这功能是谁写的”，不用读提交历史——本仓库的历史被压平过（根提交 `6d06f52` 就是 0.2.0 基线），`git log` 分不出归属。所以按目录对文件名：下面每个数字都是拿上游 `main` 的文件清单逐个比出来的。

| 目录 | 上游有没有 | 本仓库 | 一眼能看出的差别 |
| --- | --- | --- | --- |
| `src/core`（工单、会话、阶段、回复这些领域模型） | 15 个文件 | 15 个原样保留 + 新增 1 个 `session-id.ts` | 领域模型没动过，只补了会话 id 的生成 |
| `src/infra`、`src/executor`（命令、环境、DSH 执行器） | 5 + 2 个文件 | 5 + 2 个原样保留 + 新增 4 个 | 新增 `netproxy.ts`、`change-image.ts`（网络代理与镜像处理），`executor/build.ts`（构建校验）、`executor/verification.ts`（验证口径） |
| `src/sources`（谁把需求送进来） | 16 个文件：GitHub + 飞书 | 保留 + 新增 9 个 | 新增的是电报 `telegram.ts`、钉钉 `dingtalk.ts`、QQ `qq.ts`、企业微信 `wecom.ts`、面板内对话 `chat.ts`、本地收件箱 `local.ts`、审批卡 `approval.ts`、飞书 API 薄封装 `feishu-api.ts`，以及让凭据改了就重连的 `reload.ts` |
| `src/app`（服务端：立项、派单、门禁、审计） | 39 个文件，没有项目/门禁/审计/基线 | 81 个，新增 42 个（上游文件一个没删） | 新增的都在这里：`projects.ts`（立项、DAG、六阶段）、`verification.ts`（门禁判红绿）、`governance.ts`（治理页）、`staffing.ts` + `wakers.ts`（岗位与数字员工）、`role-*.ts` 一组（岗位模型、技能、预算、路由、评测）、`knowledge*.ts` + `memory.ts`（知识库与记忆）、`flow-skills.ts`（流程节点技能）、`evidence.ts` + `command-audit.ts` + `command-guard.ts`（证据与命令审计）、`github-pr.ts` + `external-intake.ts`（PR 与外部需求） |
| `src/client`（面板） | 27 个文件 | 34 个，新增 7 个（6 个组件 + 一套 `console.css`） | 新增 `governance.tsx`（调度台）、`workforce.tsx`（数字员工页）、`board.tsx`、`chat-settings.tsx`、`console-kit.tsx`、`follow.ts`；上游的 `app.tsx`/`source.tsx` 等保留了结构、加了导航与卡片 |
| `src/chat-router` | 上游没有这个目录 | 4 个文件 | 主对话怎么把一句话路由成“立项 / 派单 / 闲聊”，是新增的 |
| 根目录 8 个文件（`admission.ts`、`deployment.ts`、`policy.ts` 等） | 同名存在 | 同名保留、内容改过 | 文件名看不出差别，改了多少只能 diff |

上游原样保留的部分：接单 → 开会话 → 开独立工作区 → 干活 → 回原对话答一句、通常是一个 PR，以及飞书和 GitHub 两个来源的读取实现。飞书的问题归上游，本仓库不改飞书。

**改了什么、为什么改、升级会不会撞车**，看 [DELTA.md](DELTA.md)——那份清单是本仓库相对上游的唯一权威差量，按“改上游文件 / 纯新增 / 应用壳 / 测试与文档”四层列，逐处写“上游行为 → 我们的改动 → 为什么”。

想自己核对到行，先建一次基线和 remote（标签只在本机生效，不随仓库分发，因为上游提交不在我们的历史里）：

```powershell
git remote add upstream https://github.com/deepseek-ai/dsh-superagent-prototype.git
git fetch upstream main
git tag -a upstream-base 8c32a9d -m "上游 main 基线"
```

之后随时：

```powershell
git diff upstream-base..HEAD --stat -- src              # 改了多少
git diff upstream-base..HEAD -- src/app/sessions.ts      # 某个文件改了哪些行
```

## 把仓库连上 GitHub

这一步是上游原本就有的机制，我们只把字段说明和验证顺序写清楚。整条链路是：一个**只登录了 agent 账号**的 `gh` 包装脚本 → 面板来源卡填「CLI」和「仓库」→ agent 用它读通知、推分支、开 PR。下面是最短路径；逐条命令、面板字段截图、以及每句报错原话对应怎么修，见[使用文档第 1.1 节](docs/USAGE.md)。

**1. 建一个 agent 用的 GitHub 账号，给它目标仓库的写权限。** 不要用 GitHub App，也不要用你自己的常用账号：程序读的是这个账号的通知，你在 GitHub 上的一切通知都会流进它的收件箱。权限是**按仓库**授的：在仓库 Settings → Collaborators 里把它加成 Write，再用它接受邀请——邀请没接受，克隆一律 404。网页和命令行两条路、邀请的接受方式、`permissions.push` 的校验、以及只给 Read 为什么不够，见[006 部署](docs/006-deployment.md#agent-的-github-账号)。

**2. 让那个账号登录一次 `gh`，并确认能读出身份。**

```powershell
# 如果这台机器只跑 agent，直接用 agent 账号登录即可
gh auth login              # 浏览器登录 agent 账号
gh api user --jq .login    # 打印 agent 账号名——面板保存时跑的是同一条（不加 --jq，直接解析 JSON）
```

- **Windows**：面板里填 `gh.exe` 的绝对路径（如 `C:\Program Files\GitHub CLI\gh.exe`）。这个字段按你写的内容原样找文件、不展开 `PATHEXT`，所以只写 `gh` 会报「找不到智能体的 GitHub CLI」；写 `.cmd` / `.ps1` 包装脚本能过路径检查，但起进程不经过 shell，翻开下一条就报「读不到它的账号」。
- **Linux / macOS**：可以用上游那个包装脚本，把凭据锁在单独目录里，再把它的绝对路径填进面板：

  ```sh
  mkdir -p ~/.local/bin
  printf '#!/bin/sh\nGH_CONFIG_DIR="$HOME/.config/gh-agent" exec gh "$@"\n' > ~/.local/bin/gh-agent
  chmod +x ~/.local/bin/gh-agent
  ~/.local/bin/gh-agent auth login
  ~/.local/bin/gh-agent api user --jq .login
  ```

- **想在同一台机器上把凭据彻底隔开**：给 agent 建一个独立的系统账号，用那个账号登录 `gh`、也在那个账号下跑服务（上游就是这么建议的）。

**3. 在面板里填两处字段。** 打开「来源」页的 GitHub 卡片（「设置 → 来源」里是同一组字段）：

- **智能体的 GitHub CLI**：填上一步那个可执行文件的绝对路径。保存时会用它跑 `gh api user` 确认身份，填了仓库就再确认“这个账号能不能推送到仓库”，检查不过会直接报错，不会假装成功。
- **默认仓库（可选）**：`owner/name`。留空就绑定整个账号——账号下任意仓库发给它的通知都收，适合“什么仓库的活都接”；填了就是默认仓库，没点名仓库的工单落到这里。

这两个字段属于部署级。保存时真的跑两条命令验身份和推送权限，首次通过后服务自己重启一次来解析账号（保存条写「已保存，dsh-superagent 正在重启」），你不用去终端敲命令，等卡片状态变成 `ready` 就好；这时如果有进行中的派工，界面会先提示有几单会中断重开。

**4. 验证它真的通了。** 在目标仓库开一个 Issue 并 @ 这个 agent 账号（或直接打开卡片的「接收仓库里的新 Issue」开关，让不带 @ 的新 Issue 也进来）。一个轮询周期内（默认 60 秒，卡片上可调）「来源」页的“最近收到”会刷新，「触发」页的“24小时内有新触发”里出现这条线程。没反应就照[使用文档 1.1 的报错对照表](docs/USAGE.md)逐句对原话。

**5. 想让它能改代码，得让新工单的目录里真的有仓库。** 有本机仓库就走「设置 → 执行 → 独立工作区 + 仓库路径」，每个工单自动 `git worktree add` 到 `dsh/<工单名>` 分支；没有本机仓库就用「准备命令」在父目录跑一次 `git clone --depth 1 <url> "$DSH_SUPERAGENT_DIR"`（Windows 需要 PATH 里有 `sh`）。留空就是空目录，agent 只能在空目录里从零写；只读通知、只回评论时不用管。完整说明和变量表见[使用文档 1.1](docs/USAGE.md)。

> 权限越小越好：agent 账号只给需要的仓库，`gh auth login` 选最小 scope（`repo` 足够，不要 `admin`）。凭据留在 `gh` 自己的配置目录里，不要写进仓库、也不要写进 profile 配置——面板里只存那个可执行文件的路径。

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
