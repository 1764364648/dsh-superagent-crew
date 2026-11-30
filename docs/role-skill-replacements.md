# 数字员工岗位技能替换记录

日期：2026-12-01

8 个 `loglens-*` 项目专用技能包已从两个活动技能根目录移出，归档保留，不参与技能扫描、岗位默认绑定或门禁。空出的岗位由下列公开技能覆盖；来源、Star 数和许可证均于 2026-12-01 从 GitHub API 核对。

| 原项目专用包 | 替换技能 | 来源仓库 | GitHub Stars | 许可证 |
| --- | --- | --- | ---: | --- |
| `loglens-product` | `create-prd`、`user-stories`、`pre-mortem` | `phuryn/pm-skills` | 28,413 | MIT |
| `loglens-delivery-lead` | `sprint-plan` | `phuryn/pm-skills` | 28,413 | MIT |
| `loglens-tech-lead` | `writing-plans`、`executing-plans` | `obra/superpowers` | 330,578 | MIT |
| `loglens-code-review` | `code-review`；`security-review`；`ecc-security-review` | `mattpocock/skills`；`github/awesome-copilot`；`affaan-m/ECC` | 336,265；41,694；313,497 | MIT |
| `loglens-build-verify` | `verification-before-completion`；`systematic-debugging`；`diagnosing-bugs` | `obra/superpowers`；`mattpocock/skills` | 330,578；336,265 | MIT |
| `loglens-android-dev` | `android-adaptive-ui`；`expo-overview`、`expo-ui` | `android/skills`；`expo/skills` | 10,811；4,262 | Apache-2.0；MIT |
| `loglens-ux` | `ui-ux-pro-max` | `nextlevelbuilder/ui-ux-pro-max-skill` | 156,295 | MIT |
| `loglens-release` | `release-notes`；`devops-rollout-plan` | `phuryn/pm-skills`；`github/awesome-copilot` | 28,413；41,694 | MIT |

## 人气复核

2026-12-01 用 GitHub API 按 Star 排序复核直接对应技能，结论如下。Star 是公开人气代理，不等于真实安装量；只有存在同名或同职责技能时才改绑。

| 岗位槽位 | 复核结论 | 处理 |
| --- | --- | --- |
| 产品 / 交付 | `phuryn/pm-skills` 28,413，高于 `deanpeters/Product-Manager-Skills` 8,201；更高星仓库没有 PRD / sprint 同名技能 | 不改 |
| 技术负责人 | `obra/superpowers` 330,578；`mattpocock/skills` 336,265 更高，但没有 `writing-plans` / `executing-plans` 同名技能 | 不改 |
| 代码审查 | 本地 `code-review` 的 SKILL.md 与 `mattpocock/skills` 逐字节一致（SHA256 相同），已是最高的 336,265 | 只修正来源标注 |
| 安全审查 | 原 `security-review` 来自 41,694 星的 awesome-copilot；`affaan-m/ECC` 313,497 星有同名技能 | 新增 `ecc-security-review`，安全岗门禁改用它，原扫描器保留 |
| 调试 | `systematic-debugging` 来自 330,578 星的 superpowers；`mattpocock/skills` 336,265 星有同名 `diagnosing-bugs` | 新增 `diagnosing-bugs`，故障诊断岗门禁改用它，原中文方法论保留 |
| 移动端 | Android 官方 10,811、Expo 官方 4,262；更高星仓库是同名生态或自动化工具，没有等价技能 | 不改 |
| UI/UX | `ui-ux-pro-max` 156,295 是本类最高 | 不改 |
| 发布 | `phuryn/pm-skills` 28,413 提供 release-notes；没有更高星的同名专用包 | 不改 |



- 本机运行根：`C:\Users\Admin\.dsh\skills-archive\loglens-20261201`
- 部署技能根：`D:\dsh-superagent\home\skills-archive\loglens-20261201`

两个活动技能根下 `loglens-*` 目录数量均为 0。

## 验证

- `GET /orchestrator/api/skills`：153 个技能，`loglens-*` 为 0；`diagnosing-bugs`、`ecc-security-review` 各 1 个。
- 技能库界面搜索 `loglens`：`Showing 0 of 153`。
- `pnpm check` 通过：93 个测试文件，1384 passed、11 skipped；构建通过。
- 岗位基线 21/21 通过，平均 100 分。
- 现有 21 个 Waker 的 `skills` 与 `roleProfile.gateSkills` 均无 `loglens-*`；故障诊断、代码审查、安全岗位已切到新门禁。

## 保留边界

归档包仍可由用户在员工面板手动导入，但不会进入任何岗位默认技能表、门禁技能或评测 seed。手改过技能列表的员工保留自己的选择；非手改员工的旧项目专用绑定会在岗位回填时自动移除。
