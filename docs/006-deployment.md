# 006 部署

*最后核对：2026-12-02*

这份指南讲怎么安装、配置和运维 dsh-superagent，覆盖账号、启动检查、升级和排错，建立在 [001 领域模型](001-domain.md) 到 [005 面板](005-panel.md) 之上。文中引号里的报错原文保持英文，因为日志、接口和面板实际返回的就是那串文本，照抄才好搜。

## 运行着什么

- **一个专用的 DeepSeek Harness profile**，本文叫 `superagent`。用 Web profile 模板创建。它加载 bundle，并在 `127.0.0.1` 上提供面板。和你日常用的 profile 分开：插件会改进程级 `PATH` 和 git 设置，而且它需要独立重启和升级。
- **一个 agent 用的 GitHub 账号。** agent 用这个账号评论、推分支、开 PR，通过一个只登录了该账号的 GitHub CLI。
- **可选：** 一个接需求的聊天渠道。bundle 注册了钉钉、电报、QQ（`cordis.patch.yml` 每个渠道插一个 `*-watch` 插件，默认禁用）；飞书、企业微信适配器存在，但没有插件条目，需要部署自己加上。

插件配置只存状态目录和机器上限。其他都在面板里：来源配仓库和账号，策略配白名单，执行配 worker 目录和命令。

### 权限与隔离

bundle 为执行器定义 `dsh-superagent-worker`，为主 Session 定义 `dsh-superagent-router`。它们出现在 DeepSeek Harness 预设列表里，但只供 dsh-superagent 使用。不要给个人 Session 选它们，也不要停用它们的配置行；应用要靠它们创建和恢复 Session。

在 Web UI 里打开空白托管 Session 可能选中 profile 的默认预设。dsh-superagent 会在第一回合前恢复自己的角色预设。

两个预设都以操作者的系统用户、`workspace-write` 运行，并读取订阅线程的消息。账号包装默认选 agent 的凭据，但不隔离进程。DSH 宿主的沙箱后端把写入限制在每个 Session 的工作区：Windows 用 `windows-acl`，Linux 用 Landlock 或 bwrap，macOS 用 Seatbelt。因为 Windows ACL 后端不限制读，worker 能读操作者的主目录，但写不进去。Windows 后端必须在提权的宿主进程里跑，因为降低工作区完整性标签需要管理员权限；部署包装脚本会用提权方式重跑 `start/stop/restart`。纵深防御起见，仍应使用只放 agent 凭据的独立系统账号。探针证据和完整限制清单见 `docs/010-sandbox.md`。

### Windows 服务控制

Windows 没有 tmux 和 POSIX 信号，Python 启动器管不了宿主。`scripts/windows-service.ps1` 是替代方案：启动分离的 node 宿主，等 `runtime=ready`（不是只等端口），停止时杀进程树，并清理退出宿主留下的 `state/superagent.lock`。

```powershell
$env:DSH_SUPERAGENT_ROOT = 'D:\dsh-superagent'
powershell -ExecutionPolicy Bypass -File .\repo\scripts\windows-service.ps1 start
powershell -ExecutionPolicy Bypass -File .\repo\scripts\windows-service.ps1 status
powershell -ExecutionPolicy Bypass -File .\repo\scripts\windows-service.ps1 restart
```

`-Root`（或 `DSH_SUPERAGENT_ROOT`）指向包含 `home/`、`logs/`、`npm-global/` 和 `repo/` 的目录。因为 Windows ACL 后端必须降工作区完整性标签，中等完整性令牌建不出沙箱；脚本通过 `Start-Process -Verb RunAs` 重跑 `start/stop/restart`，管理员 UAC 自动提权时是静默的。`restart` 先停，等旧 node 和锁消失，再启动新宿主。

## 前置条件
- Node.js 22.19+ 或 24+、pnpm、git 2.32+、Python 3.8+ 和 tmux
- GitHub CLI（`gh`）2.48 或更高。来源的 CLI 字段必须指向 `gh` 或 `lark-cli` 包装；宿主依赖它们的子命令和输出格式。
- github.com 上的一个仓库；不支持 GitHub Enterprise Server。要为每张工单建检出，就保留一个本地克隆，让准备命令能从它加 worktree。仓库用了 Git LFS 就装 `git-lfs`。
- DeepSeek Harness 配好模型提供商。除非评估或执行设置指定别的，dsh-superagent 用 profile 的默认模型。
- 聊天渠道：平台上有一个应用或机器人——钉钉 Stream 模式的企业内部应用、@BotFather 建的 Telegram 机器人，或开放平台的 QQ 机器人。飞书需要带机器人的飞书/Lark 应用，App ID 和 App Secret 就够（`lark-cli`，实测 1.0.90，是可选替代）

## 账号

### Agent 的 GitHub 账号

1. 给 agent 建一个 GitHub 用户账号，授予仓库写权限。GitHub App 不能当 agent，因为 dsh-superagent 读的是账号通知。
2. 给它一个只用自己凭据的 GitHub CLI：

   ```sh
   mkdir -p ~/.local/bin
   cat > ~/.local/bin/gh-agent <<'EOF'
   #!/bin/sh
   GH_CONFIG_DIR="$HOME/.config/gh-agent" exec gh "$@"
   EOF
   chmod +x ~/.local/bin/gh-agent
   gh-agent auth login
   gh-agent api user --jq .login
   ```

   用 agent 账号登录；最后一条命令打印它的 login，dsh-superagent 也这么读。

### 飞书机器人（适配器在，未注册）

飞书适配器在 `src/sources/feishu*.ts`，有 `feishu-watch` 导出，但 `cordis.patch.yml` 没插它的插件。所以本部署没有飞书卡片，也没有飞书凭据字段。先加插件条目，再按下面步骤做；加之前面板根本显示不出飞书。

1. 建一个带机器人能力的自建应用。授予接收消息事件、读写群消息、读群成员的权限，然后发布版本。
2. 事件订阅设为 **长连接**（应用自己开的 WebSocket；不要公网回调地址、域名或内网穿透），订阅 `im.message.receive_v1` 和 `card.action.trigger`。把自己的账号加进应用的可用范围。
3. 插件条目加好后，打开飞书卡片，把 **App ID**、**App Secret** 填进前两个字段并保存：来源通过开放平台 REST API 读机器人、群和历史，通过长连接收事件。保存不重启即生效，机器上不用装别的东西。

lark-cli 仍是已经装了它的部署的替代方案（`cli`，高级）：只给机器人身份的配置，加一个包装。

```sh
LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent" lark-cli config init --app-id <cli_…> --app-secret-stdin
LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent" lark-cli config strict-mode bot --global
cat > ~/.local/bin/lark-bot <<'EOF'
#!/bin/sh
export LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent"
exec lark-cli "$@"
EOF
chmod +x ~/.local/bin/lark-bot
```

第一条命令从标准输入读 app secret。用单独的配置目录：`lark-cli` 每个 app id 只允许一个 profile，你的个人配置里可能已经有该应用的用户登录。

宿主拒绝能以用户身份行动的 CLI。它从机器人配置里读 app id、飞书/Lark 品牌和机器人 `open_id`。

两种配置共用钥匙串里的 app secret。只删机器人配置就删它的目录；不要跑 `lark-cli config remove`，那会动到共享的 secret。

### 聊天渠道：钉钉、电报、QQ

这三条是 bundle 真正注册的聊天渠道：`cordis.patch.yml` 里各有插件条目（默认禁用，部署时打开），来源页有卡片，带开关、凭据字段和点名缺什么的自检。钉钉用 Stream 模式，电报以机器人身份长轮询，QQ 连官方网关（机器人未审核时走沙箱）。凭据、各平台后台路径和验证步骤在 `聊天渠道接入指南.md`；保存卡片后重启一次服务，读卡片状态（`ready` 或缺哪个字段）。健康部署的 `/orchestrator/api/sources` 里这三条都是 `state: ready`。

企业微信是同一形态的适配器（`src/sources/wecom.ts`，`wecom-watch` 导出），但和飞书一样没有插件条目：代码在，未注册。

### 桌面应用验收（可选）

Windows 桌面验收不来自本仓库里的模块：它跑在宿主侧的 MCP 服务（`wincu`，`dsh-computer-use-win` 的 vendored 静态副本）上，本仓库提供技能、岗位提示词和工具白名单。把它接进 profile 的 `cordis.patch.yml`，工具列表保持该岗位允许的 14 个名字：

```yaml
- insert:
    - id: mcp-wincu
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: wincu
        transport: stdio
        command: '<node.exe>'
        args: ['<vendor>/wincu/mcp/server.mjs']
        cwd: '<vendor>/wincu'
        toolCallTimeoutMs: 120000
        env:
          WCU_COMPUTER_USE_ENABLED: '1'
          WCU_ENABLED_TOOLS: '["health","list_windows","find","element_info","click","type_text","keypress","screenshot","wait","wait_for","activate_window","tools","set_value","invoke"]'
          WCU_BROWSER_ENABLED: '0'
          WCU_DISABLE_PRECOMPILED: '1'
```

`WCU_BROWSER_ENABLED: '0'` 关掉插件的浏览器泳道；网页验收仍走 Playwright 和 CDP。技能放进 `<DSH_HOME>/skills/desktop-app-verification/`，`ui-operator` 把它列进门禁技能，worker 不加载就跑不了桌面工单。服务的第一次工具调用会编译它的 UI Automation 辅助程序，冷启动宿主上第一次 `find` 要几秒。

## 安装

在一台还没有 `superagent` profile 的机器上跑一次：

```sh
npm install -g @deepseek-ai/dsh@0.2.1-rc.3
git clone <this repository> dsh-superagent && cd dsh-superagent
pnpm install && pnpm build
dsh superagent --from-default-profile web --dump-config > /dev/null
dsh plugin --profile superagent add "link:$PWD"
```

上面的版本是公开的；其他版本要满足 `package.json` 的 `engines.dsh`。

第四条命令从 DeepSeek Harness Web 模板创建 `~/.dsh/profiles/superagent`。第五条安装本 bundle。设 `DSH_HOME` 可以把默认的 `~/.dsh` 目录挪走。

profile 创建命令只用于全新安装。profile 已存在时，它会替换并删掉其中的 `cordis.patch.yml`，包括机器配置。升级不要用它。

## 机器配置

把 [examples/profile.cordis.patch.yml](../examples/profile.cordis.patch.yml) 复制成 `~/.dsh/profiles/superagent/cordis.patch.yml`（覆盖原文件），替换所有 `<placeholder>`。用飞书的话，在那里也启用 `dsh-superagent-feishu` 条目。`webserver` 条目设面板端口。

| 键 | 必填 | 含义 |
| --- | --- | --- |
| `stateDir` | 是 | 绝对路径：数据库、锁、`worker-bin` 里的命令 shim、agent 的 git 配置，默认还有 `work` 下的工单目录。升级前备份 |
| `promptMaxChars`、`admissionContextMaxPages`、`admissionContextTimeoutMs` | 否 | 保存的提示词配置上限，以及一次研判在多少时间内读多少页线程 |

首次启动后，在 **设置 → 部署** 或 DeepSeek Harness 插件管理器里改机器上限，改动不重启即生效。`stateDir` 不能在那里改。无效值或未知配置键会阻止启动，日志会点名是哪个键。

## 启动与停止

```sh
scripts/dsh-superagent start
scripts/dsh-superagent status
```

`start` 在 tmux 会话 `dsh-superagent`（其他 profile 是 `dsh-<profile>`）里跑 `dsh --profile superagent`，最多等一分钟直到 runtime 就绪或报出设置要求。首次运行会打印缺的设置信息。它拒绝重复实例，包括在脚本之外启动的。

`stop` 和 `restart` 请求优雅关闭，最多等执行器五分钟；绝不强杀进程，也不碰其他 tmux 会话。

`status` 打印进程 id、健康和设置问题。换 profile 或端口用 `--profile`、`--url`，或设 `DSH_SUPERAGENT_PROFILE`、`DSH_SUPERAGENT_URL`。

`status`、`start`、`restart` 用四种退出码：

| 码 | 含义 |
| --- | --- |
| 0 | 服务正常运行 |
| 1 | 没运行、运行了两份、不应答，或 runtime 报错；重启可能修好 |
| 2 | 在运行，但 runtime 之外的部分（比如来源或策略同步 `sync:<source id>`）报错；重启修不好 |
| 3 | 在运行，但等设置；重启修不好 |

仍在启动的来源算正常。设置没能检查的飞书机器人也算正常。

`status` 在 `errors` 下列失败部分及详情，在 `setup` 下列设置要求。`start` 和 `restart` 把这些按行打印；服务起不来就退出 1。只有主动 `stop` 才会暂停自动恢复。

每个 profile 在 `.artifacts/` 下存日志和控制文件：

- 启动日志：`dsh-superagent-<profile>-<date>-<time>-<pid>.log`，pid 属于脚本；保留最新 20 份。
- 控制文件：`control/profiles/<profile>/`，含停止标记、锁和进程 id。

打开日志里打印的 URL，侧边栏选 **Superagent**。

### 每小时巡检

在你日常用的 DeepSeek Harness profile 里建巡检，不要建在 `superagent` 里——agent 服务挂了它还得继续跑。在该 profile 里让 agent 用下面这段提示词建每小时任务，把检出路径填进去：

```text
Check dsh-superagent: run `scripts/dsh-superagent --profile superagent status` in <checkout>. Exit 0: do nothing and say nothing. Exit 2: do not restart; tell me each part under `errors` with its detail, unless you already told me about the same ones. Exit 3: do not restart; tell me what `setup` says setup needs, unless you already told me. If it reports manually_stopped: true, leave it stopped. Otherwise (exit 1) run `scripts/dsh-superagent --profile superagent --respect-stop restart`, which exits the same way: 0 means it recovered, so say nothing; 2 and 3 are reported as above; if it exits 1 or fails otherwise, read the newest .artifacts/dsh-superagent-superagent-*.log and the Troubleshooting section of docs/006-deployment.md, fix what you can, and tell me what was wrong and what you did.
```

`--respect-stop` 保留主动停止。只有 `stop` 写标记，`start` 清标记；`restart` 不写标记，所以巡检能救回“关闭超时”的重启。

## 设置

轮询或开工之前，设置必须成功。概览列出缺的要求并链到对应设置。设置一改就重跑 setup；在应用之外修的东西（比如 CLI 登录），点 **重新检查**。

1. **来源。** 设 GitHub 仓库（`owner/name`）和 agent CLI，例如 `/home/me/.local/bin/gh-agent`。请求通常经 agent 账号的通知到达：提到该账号的新 Issue 或评论下次轮询就到；靠编辑已有 Issue 正文加 @ 不会触发，要发新评论。已注册的聊天卡片（钉钉、电报或 QQ）填该平台凭据并自报状态；飞书加插件前没有卡片。
2. **策略。** 两条示例规则可以改或删。在 **各来源** 下加可以发起工作的 GitHub 账号和聊天用户；名单里没人之前，任何请求都成不了工单。飞书可以选一个群来同步名单（启动时和点 **立即同步** 时）；其他渠道保持你填的用户 id。
3. **执行。** 目录根和准备命令。要让每张工单拿到仓库检出：

   ```sh
   git -C /home/me/src/widgets fetch --no-tags "https://github.com/$DSH_SUPERAGENT_GITHUB_REPOSITORY.git" "${DSH_SUPERAGENT_GITHUB_PR_HEAD:-HEAD}:refs/dsh-superagent/$DSH_SUPERAGENT_TICKET" &&
   git -C /home/me/src/widgets worktree add -b "agent/$DSH_SUPERAGENT_NAME" "$DSH_SUPERAGENT_DIR" "refs/dsh-superagent/$DSH_SUPERAGENT_TICKET"
   ```

   把个人 CLI（比如登录你自己账号的那个）列进禁用命令。
4. **主对话。** 主聊天路由：Web 客户端里的普通对话是否把工作派给班组、可用哪档工具、是否强制走派单、结果怎么回投、worker 并行上限。它不配置聊天渠道——那些在各自的来源卡片上。
5. **提示词。** 设团队段：GitHub 披露句、评审机器人、提交作者和自动合并条件。

### 管理接口

面板用一个本地 HTTP 接口，agent 也能调。`SETUP.md` 用它保存设置，服务脚本读 `GET state`。

请求发到 `http://127.0.0.1:<port>/orchestrator/api/`，带 `x-orchestrator-request: 1`。Host 必须是 `127.0.0.1:<port>` 或 `localhost:<port>`；缺头或来自别的站点的 `Origin` 会收到 403。

接口保存拥有面板权限，能改执行环境和账号设置字段，这跟主 Session 工具发起的保存不同。

agent 可以依赖这些路由和字段；`src/app/api.ts` 里的其他路由服务面板，会随面板变。

| 请求 | 返回 |
| --- | --- |
| `GET state` | 各页面都读的东西：`setup`，含 `problem` 和 `feishuProblem`（各为 `null` 或带 `place`、`code`、`values`、`detail` 的设置问题），设置解析完后还有 `accounts`；`health`，每个部分一条（见下表），带 `state`（`starting`、`ready`、`paused`、`error`）、`detail` 和 `at`；`load`，执行器 `running`、工单 `queued` 和 `maxWorkers`；`paused`；`masterId` |
| `GET settings` | `blocks`：`policy`、`eval`、`executor`，各带 `value` 和 `revision`；`sources`：来源实例，各带 `id`、`kind`、`installed`、块的 `value`（`{"enabled": …, "config": {…}}`）、`revision`、种类的表单，以及有时的设置 `problem`；`policyVersion`；`environment`，执行环境的 `root` 和 `variables` |
| `GET sources` | 每个来源的状态：`state`（`missing`、`off`、`error`、`setup`、`starting`、`paused`、`ready`）、各部分 `health`、设置 `problem`、昨日 `stats`、当天 `filtered` 的触发、当天 `dropped` 的消息（最新在前，各带 `channel`、`preview`、所属 `ticket`（`id` 和 `title`）、存储有的话 `thread`，以及 `dropped.at`、`dropped.reason`、`channelGone` 或 `channelIgnored`） |
| `PUT settings/<block>`，体 `{"value": …, "revision": n}` | 保存一个块：`saved`、新 `revision`、`policy_changed`、`restarting`。`value` 是整块，格式同 `GET settings`；缺的键取默认 |
| `POST executor/pause`，体 `{"paused": true}` 或 `false` | 暂停或恢复处理：返回 `paused` |
| `POST setup/check` | 通过重启 dsh-superagent 重跑 setup：`restarting: true`。没有可修的东西时拒绝 |
| `POST policy-sync/<source id>` | 立刻同步该来源白名单：`policy`，即保存下来的来源部分 |
| `GET prompts`、`PUT prompts`（体 `{"config", "baseRevision"}`） | 读提示词配置：`current`（带 `revision`、`config`）、`defaults`、`sections`（按 Session 读取顺序的团队段）、`skillName`（团队技能名模式）、`builtin`（团队技能不能用的名字）、`skillPrefix`（Session 加载技能名前缀）；或保存并返回新 `revision` |
| `POST tickets/<id>/retry`、`POST tickets/<id>/stop` | 重试或停止工单，和面板一样 |

健康条目按职责分组：

| 条目 | 报告 |
| --- | --- |
| `runtime` | 应用本身 |
| `models` | 等模型预算重试的 Session |
| `evals` | 最近一小时没有后续判断或忽略的不可用评估 |
| `assessment`、`launch`、`delivery`、`relay`、`notice`、`reply` | [003 执行](003-execution.md) 里的存储工作；delivery 计等待中的工作，reply 覆盖渠道消息 |
| `worker` | 执行器 Session 事件处理；首次失败后才出现 |
| `github`、`feishu`、`history` | 来源轮询、事件和历史恢复 |
| `sync:<source id>` | 白名单同步 |

拒绝会带状态码和 `error`（英文原文）：

- 400：值无效（`issues`，各带 `path`）、账号检查失败（`setup`）、固定拒绝（`code` 和 `values`），或体不是 JSON、太大。
- 404：东西不存在。
- 409：修订过期。
- 500：其他。

各块：

- `source:github`、`source:feishu`（飞书仅限注册了插件的部署）：`{"enabled": true, "config": {…}}`。GitHub 的 config 有 `repository`、`cli`，以及默认关闭的 `observeIssues`、`observePulls`、`observeComments`、`observeCi`——打开后接收仓库内每个新 Issue、新 PR、评论和默认分支 CI；飞书的 config 有 `cli`、`chats`（`[{"chatId": "oc_…", "name": "…", "listen": "mentions"}]` 或 `"all"`）、`directMessages`、`otherChats`（`"none"` 或 `"mentions"`）。
- `policy`：`{"rules": […], "sources": {"github": {"allowed": [{"id": "<login>"}], "bots": [{"id": "dependabot[bot]"}]}, "feishu": {"allowed": [{"id": "ou_…", "name": "…"}], "syncChat": "oc_…", "admission": {"oc_…": {"unlistedAddressed": "explicit"}}}}}`。`bots` 列出消息可成推断候选的机器人。`admission` 行按群 id、飞书的 `other` / `direct`、GitHub 的 `issues` / `pulls` / `comments` / `ci` 作键；没设的格取默认（见 [002 授权](002-authorization.md)）。
- `eval`：`mode`、`timeoutSeconds`、`model`。
- `executor`：`model`、`maxWorkers`、`directory`、`prepare`、`blockedCommands`。处理暂停是单独的设置 `paused`，由 `POST executor/pause` 设置。

改仓库或 CLI 会先跑对应设置检查；失败返回 400，细节在 `setup`。账号改动成功、或设置待办期间的任何保存，都返回 `restarting: true`；应用重启期间接口暂不可用。

```sh
api=http://127.0.0.1:3808/orchestrator/api
rev=$(curl -s -H 'x-orchestrator-request: 1' $api/settings | jq '.sources[] | select(.id == "github") | .revision')
curl -s -X PUT -H 'x-orchestrator-request: 1' -H 'content-type: application/json' $api/settings/source:github \
  -d "{\"value\": {\"enabled\": true, \"config\": {\"repository\": \"acme/widgets\", \"cli\": \"$HOME/.local/bin/gh-agent\"}}, \"revision\": $rev}"
```

## 设置检查

设置走 DeepSeek Harness 的子进程服务，和 worker 的 shell 一样；它会去掉名字里含 KEY、PASSWORD、SECRET、TOKEN 的环境变量。

设置会验证 GitHub 仓库和 agent 的推权限，写 worker 环境，并检查 git 只用 agent 凭据访问 github.com。飞书设置失败只禁用飞书来源。

设置写出的进程环境：

- **命令 shim** 在 `<stateDir>/worker-bin`，放在 `PATH` 最前：`gh` 跑 agent 的 CLI，`lark-cli` 跑机器人的 CLI，被禁命令直接失败。shim 运行目标前会把自己的目录从 `PATH` 移除。
- **git 配置** 在 `<stateDir>/worker-gitconfig`：替换操作者的全局和系统 git 配置，选 agent CLI 作 github.com 凭据助手，把 GitHub SSH 地址改写成 HTTPS，定义 Git LFS 过滤器。个人 git 设置（如 HTTP 代理）不生效。这里不设提交身份，git 永不提示凭据，`GH_TOKEN` 和 `GITHUB_TOKEN` 被移除。

`worker-bin` 或 `worker-gitconfig` 里不是 dsh-superagent 写的文件会让 setup 停下。工单目录所在 git 仓库若自己的配置加了凭据，该工单失败。

## 试一下

用一个在白名单的 GitHub 账号，开 Issue 或发一条含 `@<agent login> <request>` 的评论。一个轮询周期内（默认一分钟），概览应出现工单。agent 确认请求，在自己的 Session 和目录里干活，并在原会话交付。飞书就在已配置的群里 @ 机器人。

## 升级

1. 等没有执行器处于回合中。
2. 备份 `<stateDir>/orchestrator.sqlite`。
3. 跑 `git pull && pnpm install && pnpm build`。
4. 跑 `scripts/dsh-superagent restart` 并看状态。

重启会让运行中的派工原地恢复并附恢复说明。团队文本和被覆盖的提示词部件保留；没有覆盖的跟随新默认。升级后检查标 **默认内容已更新** 的部件。

被新版本迁移过的数据库，旧版本打不开，所以回滚必须用升级前备份。升级 DeepSeek Harness 本身之后，重启运行中的实例，让面板加载匹配的产物。

### Agent 预设

worker 和 router 预设 5 秒后把 shell 命令转后台。Session 缺预设加载不了。Session 在用期间，`cordis.patch.yml` 里保留 `dsh-superagent-worker` 和 `dsh-superagent-router` 两行；否则恢复时报 `agent-preset/not-found`。

## 排错

设置问题以面板语言显示在概览上并链到修复处；日志和接口给的是下面这些英文原文。

| 现象 | 原因与处理 |
| --- | --- |
| `The agent GitHub CLI is not set.` | 在 GitHub 卡片上设 agent 的 CLI |
| `The agent GitHub CLI was not found.` | 填包装的绝对路径，或 `PATH` 上的命令名 |
| `The agent GitHub CLI cannot read its account` | 用 `auth login` 登录包装 |
| `@… cannot read …` 或 `@… cannot push to …` | 给 agent 账号仓库写权限 |
| `The GitHub Source names no repository.` | 在 GitHub 卡片上设 `owner/name` |
| 工单报 `The prepare command failed: …` | 输出点名原因（比如克隆路径不对）；改好命令再重试工单 |
| `git does not read the github.com credential configuration dsh-superagent writes` | 装 git 2.32 或更高 |
| 工单报 `The git configuration of the repository in … sets …` | 从克隆的 `.git/config` 里去掉点名的凭据或 `http.*.extraheader` |
| `… was not written by dsh-superagent` | 把点名的文件移出 `<stateDir>/worker-bin` 或 `<stateDir>/worker-gitconfig`，或换 `stateDir` |
| `The bot lark-cli allows user identities` | 把飞书来源指向仅机器人配置，见上面的飞书机器人 |
| `The bot lark-cli does not work.` 或 `The bot identity of app … is …` | 检查配置的 app id 和 secret |
| `The Feishu bot is not a member of the chat.` | 在群设置里把机器人拉进群；下次尝试会成功 |
| `status` 退出 2 | 某部分报错、重启修不好：`errors` 按管理接口那节列出各部分及详情；恢复后各自清掉自己的条目 |
| `status` 退出 3 | 设置待办：`setup` 说明缺什么，概览链到对应设置 |
| `status` 退出 1 | 没运行、跑了两份、不应答，或 runtime 报错；输出和最新日志会说明是哪种 |
| `… timed out after 90 s`、`… was stopped by …`、`… exited with code …` 或 `… could not run: …` | CLI 失败但没打印原因；以操作者用户手动跑那个程序看它自己的报错 |
| 面板说 dsh-superagent 不应答 | 它在重启，或因配置没起来；DeepSeek Harness 日志会点名原因 |
| 日志 `dsh-superagent configuration has keys it does not use` | 删掉点名的键；消息会说每个值现在在哪 |
| 日志说插件与运行中的 dsh 不兼容 | 装 `engines.dsh` 范围内的 DeepSeek Harness 版本 |
| DeepSeek Harness 升级后面板显示 "Failed to load plugins" | 重启运行中的实例 |
| @ 了没反应 | 检查作者在来源白名单、来源开着、处理没暂停。GitHub 上靠编辑 Issue 正文加的 @ 收不到；要在评论里 @ agent |
