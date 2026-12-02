# 参与贡献（CONTRIBUTING）

*最后核对：2026-12-02*

谢谢你改进 dsh-superagent。这个仓库是研究原型，讲究证据：改动不是“能编译就算完成”，而是它的说法能被复现。

## 动手之前

- 改动涉及工具、权限、提示词、岗位档案、技能或执行，先读 [SECURITY.md](SECURITY.md)。
- 要在文档里说某项能力是“业界最好”，先读 [docs/industry-benchmark.md](docs/industry-benchmark.md)。没有证据支撑的维度继续标成缺口。
- 改动会改变岗位契约、门禁、权限默认值或公开说法的，先开 issue。错别字之类可以直接提 PR。

## 开发环境

要求：Node `^22.19.0 || >=24`，pnpm `11.7.0`。

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm typecheck
pnpm vitest run
pnpm build
```

Windows 上全量测试有已知的宿主相关失败（缺 `sleep`、文件权限位断言）。说明哪些用例失败、为什么，不要静默跳过。

## PR 必须包含什么

1. **行为改动要有测试。** 新的岗位策略、门禁、提示词字段或技能契约，需要一条“不改就失败、改了才通过”的用例。
2. **21 岗位静态证据变了，更新基线：**

   ```bash
   DSH_HOME=/path/to/dsh-home ROLE_EVAL_OUT=docs node --experimental-transform-types scripts/role-eval.ts
   ```

3. **改动碰到 `docs/industry-benchmark.md` 里的维度，同步更新基准**，状态列和证据列一起改。
4. **用户可见的行为变化，写进 [CHANGELOG.md](CHANGELOG.md)。**
5. **不许带密钥、凭据、客户数据或私有仓库 URL。** 推送前跑 `pnpm secrets:check`。
6. **新依赖必须先过许可证检查：**

   ```bash
   pnpm sbom --sbom-format cyclonedx --lockfile-only > sbom.json
   pnpm licenses:check
   ```

   GPL/AGPL/SSPL/BUSL 依赖一律拦截。MPL/LGPL/EPL 要在 PR 里写明评审结论。

## 岗位与技能改动

- 岗位是有版本的契约，不是一段提示词。改了职责、非目标、工具边界、完成定义、交接、停止条件或输出契约，就要升 `RoleProfile.version` 并更新测试预期。
- 门禁技能必须能在干净的 `DSH_HOME` 里加载。带脚本的在 manifest 里声明；`scan=review` 不是默许通过。
- 不要在岗位证据技能里加 `allowed-tools`。工具权限属于 `src/app/projects.ts` 的岗位矩阵，不属于技能 frontmatter。
- 新的第三方技能要写：来源 URL、许可证、SHA-256、版本，以及 `Attribution` 段。不要 vendor 付费 runner 或你无权再分发的脚本。

## 提交与评审

- 一个提交一个逻辑改动。已经推送的提交，优先新开提交而不是 amend。
- 不要跳过钩子（`--no-verify`）或签名，除非维护者要求。
- 评审看的是说法对不对，不是 diff 大小：跑那条命令、读生成的产物、把 PR 里的数字和文件里的数字对一遍。
- 提交 PR 即表示你同意按仓库的 [MIT 许可证](LICENSE) 授权你的贡献。

## 报告安全问题

不要开公开 issue，按 [SECURITY.md](SECURITY.md) 走。