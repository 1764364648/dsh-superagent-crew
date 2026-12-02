# 开源发布检查清单

这份文件记录实际做完的事，不是计划。勾上的项在仓库里有产物；没勾的没有。

## 仓库就绪情况

| 项目 | 状态 | 证据 |
| --- | --- | --- |
| 公开 README，含范围、快速开始和限制 | 完成 | `README.md` |
| 许可证 | 完成 | `LICENSE`（MIT，2026） |
| 贡献指南 | 完成 | `CONTRIBUTING.md` |
| 行为准则 | 完成 | `CODE_OF_CONDUCT.md` |
| 安全策略与威胁模型 | 完成 | `SECURITY.md` |
| 变更日志 | 完成 | `CHANGELOG.md`（0.4.0） |
| CI 工作流 | 已添加，**未在公开远端跑过** | `.github/workflows/ci.yml` |
| 依赖更新机器人 | 已添加，未启用 | `.github/dependabot.yml` |
| SBOM | 本地生成；CI 会上传 | `sbom.json`（未提交） |
| 许可证门禁 | 通过 | `docs/licenses.md`；289 个组件，277 允许，12 个 MPL-2.0，0 禁止，0 未知 |
| 密钥启发式扫描 | 通过 | `node scripts/check-secrets.mjs`，322 个文件 |
| 岗位 live eval | 对真实模型端点通过 | `docs/role-live-baseline.md`；84 次调用（63 文本 + 21 工具轨迹），21/21 岗位，平均 100 |
| gitleaks 历史扫描 | **未跑** | 只在 CI 里 |
| Git 仓库已初始化 | 完成 | `main`，根提交 `6d06f52` |
| 已配远端（先私有） | 完成 | `origin` `github.com/1764364648/dsh-superagent-crew`，私有 |
| Tag / GitHub release | 本地打了 `v0.4.0`；未发 GitHub release | `git tag --list` |
| npm 发布 | **刻意关闭** | `"private": true`；这是 DSH bundle，不是库 |

## 第一次公开推送之前

1. 完成：初始化 `main` 并建根提交 `6d06f52`；工作树现在跟踪 388 个文件。
2. 确认 `LICENSE` 里的权利人字符串。目前写的是 “DeepSeek Harness Team”；权利人不同再改。
3. 加公开远端，先推一个**私有**仓库。
4. 在那个远端跑 CI。本地 typecheck 绿不等于 CI 绿。
5. 生成 SBOM 并附到首个 release：

   ```bash
   pnpm sbom --sbom-format cyclonedx --lockfile-only > sbom.json
   pnpm licenses:check
   pnpm secrets:check
   ```

6. 对整个历史跑 gitleaks，不只看工作树：

   ```bash
   gitleaks detect --source . --redact
   ```

7. 复核 `docs/licenses.md`；12 个 MPL-2.0 的 `lightningcss` 平台包只在构建期用，但必须继续披露。
8. 决定三个证据技能是单独成技能包发布，还是只随本仓库发。它们是 MIT 且自研，两种都合规。

## 发布产物

- 版本：`0.4.0`。
- 产物：tag 的源码压缩包，加 `sbom.json`。
- 校验和：发布压缩包和 SBOM 的 SHA-256。
- 在维护者决定前不发 npm 包；`private` 标记防止误发。

## 来源说明

- 岗位证据技能是一方自研、MIT，并带 `Attribution` 段写明合并了哪些公开方法。没有 vendor 任何上游脚本、MCP 服务或付费 runner。
- 岗位引用的社区技能是外部输入；来源和许可证状态记录在 `src/app/role-skills.ts`，标为 `clean`、`review` 或 `blocked`。
- 许可证报告由 lockfile 生成，不靠记忆。每次改依赖后重跑。