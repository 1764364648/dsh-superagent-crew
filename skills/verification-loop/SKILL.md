---
name: verification-loop
description: 声称“完成/修好”之前的验证闭环：构建、类型、测试、差异逐项看，缺陷按编号逐条判关闭或未关闭，目标环境单独报。用于质检复验、返工交付前自证。Adapted from ECC verification-loop for the DSH stack.
license: MIT
version: "1.2.0"
metadata:
  origin: ECC
  adapted-from: affaan-m/everything-claude-code (verification-loop)
  adapted-for: dsh-superagent defect lifecycle
---

# 验证闭环（交付前自证）

## 何时用

- 缺陷修完要交复验之前。
- 质检/复验岗位要出绿证之前。
- 声称“全部通过 / 已经修好”之前。

## 与上游原版的差别

- 上游写死 `npm run test -- --coverage`、把 80% 覆盖率当门槛；本系统不以覆盖率为门禁，**以退出码和缺陷单编号为判据**。
- 上游只给通用报告；本系统必须**按缺陷编号逐条给结论**，且复验只认执行过的命令输出。

## 本仓库的验证命令（照抄，别自造）

```bash
npx tsc --noEmit                                  # 类型
npx vitest run --no-file-parallelism              # 全量测试（并行会崩/flake）
npx vitest run tests/<spec>.spec.ts --no-file-parallelism   # 单跑
npx tsdown --no-dts                               # 构建（完整 build 会 OOM 并清空 lib）
```

Windows 上内存吃紧时，输出重定向到文件再读尾，不要直接刷屏。

其他仓库换成本仓库真实命令；**没有命令的检查不算验证**。

## 六个阶段

1. **构建**：失败就停，先修构建。
2. **类型**：`tsc --noEmit` 必须 exit 0；有错列出来，不许“先合后修”。
3. **测试**：全量跑完给结果行（files / passed / failed / skipped）；跳过项说清为什么跳。
4. **单缺陷复现**：把缺陷单里的失败命令重跑一次，确认旧行为不再出现。
5. **差异审阅**：`git diff --stat` + 逐文件看，确认没有夹带无关改动、没有删测试、没有放宽断言。
6. **目标环境**：需要真环境验收时单独报；本地全绿不等于目标环境通过。

## 输出格式（必须按缺陷编号）

```
验证报告
========
构建：     [PASS/FAIL]
类型：     [PASS/FAIL] (N errors)
测试：     [PASS/FAIL] (X/Y passed, Z skipped)
复现命令： [PASS/FAIL] `<命令>` → exit N
差异：     N files changed（有无夹带改动）

缺陷：
D-1 关闭 / 未关闭（理由 + 证据）· 结论类型 fixed / duplicate / won't-fix / cannot-reproduce / deferred
D-2 关闭 / 未关闭（理由 + 证据）· 结论类型 …
本次变更新增问题： 0（存量问题另记，不作为放行或拒绝理由）
提出人验收： [已确认/未确认/同一岗位兼任]（谁、何时、看到什么）
本次一次通过 N 张 · 复发 M 张 · 防复发规则 K 条

目标环境： [VERIFIED/FAILED/NOT PERFORMED]（环境、版本、证据）
下一步允许的动作： …
```

## 硬规则

- **绿证只关闭“根因 + 回归用例”都齐的缺陷**；缺一就停在验证中，不许替实现者补写。
- 开发说“修好了”不是证据；只有你重跑过的命令输出才是。
- 同一缺陷第二次不通过：写 `reopened`，不要为了好看改成通过。
- 没跑过的检查写 `NOT RUN`，不许写 PASS。

## 行业标准条款（本包必须遵守）

规则来源 `defect-loop-standard`（华为 IPD、Jira resolution、SonarQube、DORA 汇编）：

- **双签（S3）**：复验通过只是第一签。缺陷由别的岗位提出时，必须由提出岗位确认现象消失并留痕（谁、何时、看到什么）；同一人兼任要明写“提出人=复验人”，不许省掉这行。缺第二签 → 停在 `verification`，不许置 `closed`。
- **结论类型（S2）**：每张单必须给 `fixed` / `duplicate` / `won't-fix` / `cannot-reproduce` / `deferred` 之一，只写“关闭”不合格。
- **只对变更收严（S7）**：报告里单列“本次变更新增问题 = 0”。存量问题另记，既不是放行理由，也不是拒绝理由。
- **关单十项**：按 `defect-loop-standard` 第 5 节逐项打勾；缺 1–5 任一项直接打回。
- **度量口径（S10）**：末行“一次通过 / 复发 / 规则”就是 DORA 返工口径的原始计数，必须实数，不许估、不许为好看调整。
