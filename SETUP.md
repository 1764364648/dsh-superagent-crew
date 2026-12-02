# 安装（SETUP）

给一个陪操作者安装 dsh-superagent 的 agent 用的说明。你是人的话，让你的编码 agent 读这份文件并照着做。

## 怎么执行安装

安装遵循 [docs/000-philosophy.md](docs/000-philosophy.md)：尽量少占用操作者的注意力。

- **问第一个问题之前，** 只读这份文件和 `docs/000-philosophy.md`，并跑一次下面的探测。答案收集齐之前不读别的。
- **一条消息问一个问题，** 只问一件事。等回答再问下一个。探测已经回答的问题就跳过。
- **每条消息 300 字以内，** 除非操作者要求更多。每个问题给一个操作者能用一个词接受的推荐答案，外加一句为什么重要。
- **问的时候不执行。** 收齐所有答案，发一条完整计划的消息，操作者确认后才动手。
- **永远不在聊天里要密钥。** 需要操作者亲手做的步骤（建账号、登录 CLI、填应用 secret）写进一条消息，附上在他自己终端里要跑的确切命令。
- **借问题讲理念，** 一次一句，不要上课。

## 1. 探测

在这个检出里跑一次，结果自己留着：

```sh
node -v; pnpm -v; git --version; tmux -V; python3 --version; gh --version | head -1; dsh --version
gh api user --jq .login
command -v lark-cli
grep -l -E 'id: dsh-superagent\b' "${DSH_HOME:-$HOME/.dsh}"/profiles/*/cordis.patch.yml 2>/dev/null
```

- **前置条件：** Node.js 22.19+ 或 24+、pnpm、git 2.32+、tmux、Python 3.8+、GitHub CLI 2.48+，以及 `package.json` 的 `engines.dsh` 范围内的 DSH。缺的写进计划，不提问。DSH 还需要模型提供商；操作者从没用 DSH 跑过模型的话，配置模型是操作者步骤。
- **操作者登录：** `gh api user` 的结果是操作者自己的 GitHub login，用作第 5 题的推荐值。
- **已有 profile：** 带 `dsh-superagent` 条目的 profile 说明以前装过：问是继续用、保留它的配置，并读 `docs/006-deployment.md` 的升级一节。

## 2. 问题

按这个顺序问，一条消息一个，跟着 [docs/001-domain.md](docs/001-domain.md) 的工作流走：先问触发从哪来，再问谁可以在那里提需求，最后问执行器拿工单做什么。推荐值写在方括号里。

**来源：请求从哪来。**

1. **来源。** agent 只接 GitHub 的请求，还是也接聊天渠道——钉钉、电报、QQ（bundle 注册的三条；飞书、企业微信适配器未注册）？[只用 GitHub，除非团队在聊天里干活。各渠道的凭据和长连接配置见 `聊天渠道接入指南.md`。]
2. **仓库。** agent 在哪个 github.com 仓库干活，写成 `owner/name`？
3. **Agent 账号。** agent 用哪个 GitHub 用户账号行动？[专用账号，绝不用操作者自己的：agent 写的一切都挂在这个名字下。] 账号可能还不存在，创建它是操作者步骤。
4. 接了聊天渠道的话：**哪个群或会话，** 按名字？机器人配好后 agent 自己去查 id。

**策略：谁可以提需求。**

5. **GitHub 上。** 哪些 GitHub 登录名可以向 agent 提需求？[只 `<操作者登录名>`：agent 只为名单上的人行动，短名单能在操作者观察 agent 行为期间降低团队噪音。]
6. 接了聊天渠道的话：**谁可以在那里提问？**[第一个群里的所有人。适配器支持时从平台读成员；其他渠道在策略页保留用户 id 白名单。]

**执行：agent 拿工单做什么。**

7. **检出。** 每张工单从哪个本地克隆检出？[`~/src/<名字>` 下的新克隆。]
8. **提交身份。** agent 的提交用谁当作者？[agent 账号，这样它的工作看得出来是它的。] 换别的身份（比如操作者的）要写进交付要求提示词段。
9. **自动合并。** PR 就绪并通过批准后，agent 要不要自己开自动合并？[不要：先由人合并，直到 agent 的 PR 稳定一段时间。] agent 绝不用 agent 账号开自动合并，所以选“要”就需要另一个能合并的账号的 GitHub CLI：在操作者步骤里让他登录一个，并在交付要求里点名。选“不要”就从交付要求里删掉自动合并那段。

有合理默认值的不要问，写进计划：

- profile `superagent`，DSH Web profile 的副本，和操作者日常用的分开，这样重启它不会关掉操作者的 Session；端口 `3082`；状态目录绝对路径 `<home>/.dsh/state/superagent`；
- 从操作者自己的 profile 建每小时巡检，在 dsh-superagent 没运行时修它；
- 分支前缀 `agent/`；
- 接单模式 `observe`，只记录主动工作不执行，以及默认规则和提示词段；
- 接了聊天渠道时：平台有 @ 规则的，机器人只读 @；私聊打开。

## 3. 计划

发一条 300 字以内的消息：装什么、账号和 CLI、要保存的设置、操作者步骤、默认值。请求一次确认。

## 4. 执行

1. **先做操作者步骤。** 读 `docs/006-deployment.md` 的账号一节，自己写好 CLI 包装，然后发一条消息，只写操作者才能做的事：创建 agent 账号；要自动合并的话，登录一个能开合并的账号的 CLI；以 agent 账号接受仓库邀请；给每个包装跑 `auth login`；飞书则创建并发布机器人应用、跑带 secret 的 `config init`。等操作者说好了，再用 `<包装> api user --jq .login` 逐个检查登录。
2. **安装并启动。** 按 `docs/006-deployment.md` 的安装、机器配置、启动与停止三节做。跳过本仓库的 `git clone`——你就在它的检出里。第 7 题要新克隆的话，克隆第 2 题的仓库。已有 profile 时跳过 `dsh superagent --from-default-profile` 命令（它会替换 profile 并删掉它的 `cordis.patch.yml`），改成编辑那个文件而不是替换。
3. **设置。** 通过 `docs/006-deployment.md` 的管理接口保存，顺序是：`github` 来源；用了聊天渠道就加聊天来源；`policy` 块带白名单（用平台 API 查群 id，适配器需要的就用机器人 CLI）；`executor` 块带第 7 题答案里的准备命令。然后保存提示词，把第 8 题的提交身份和第 9 题的自动合并答案写进交付要求。返回 `restarting: true` 的保存会重启 dsh-superagent：等 `scripts/dsh-superagent status` 不再退出 1 再发下一个请求，并从 `GET settings` 重读修订。
4. **失败。** 被拒的保存会在响应体里点名设置问题。去 `docs/006-deployment.md` 的排错表里找，修好再继续。只为你自己修不了的事找操作者。

## 5. 验证并交付

`scripts/dsh-superagent status` 退出 0，且没有设置问题。如果你跑在操作者自己的 DSH profile 里，用你的调度工具建 `docs/006-deployment.md` 巡检一节的每小时任务；否则把提示词给操作者让他去建。然后发一条 300 字以内的消息：

- 面板 URL，并说明侧边栏的 **Superagent** 入口就是看的地方。
- 怎么试：用白名单上的账号，在仓库某个 issue 下评论 `@<agent login> <request>`。大约一分钟内概览出现工单。
- 给操作者的三条规矩，来自 `docs/000-philosophy.md` 的责任一节：从窄开始、为降噪而调、对它说的话负责。
- 想读更多：`docs/` 里的编号文档，按顺序读。
