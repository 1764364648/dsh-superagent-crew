# 缺陷闭环端到端实测报告

- 执行时间：2026-11-30
- 仓库：`D:\dsh-superagent\repo`
- 脚本：`.tmp\defect-e2e\e2e.ts`（可复跑，见文末）
- 结果：**29 项检查全部通过**，其中两次红色、两次绿色来自真实 `vitest` 运行
- 被测项目：`proj-a8c31e1f`（6 个工单 / 6 个岗位 / 强验证开启）

## 一、场景

真实缺陷：发票税额函数把边界写成 `amount > 100`，应为 `>= 100`。恰好 100 元时走进免税分支，税额返回 0、含税总额返回 100。

修复：只改一个符号，`>` → `>=`。这保证了「旧码红、新码绿」是真的代码差异，不是伪造的断言。

## 二、全链路与真实结果

| # | 检查 | 结果 | 真实证据 |
|---|---|---|---|
| 1 | 立项（生产 `planProject`） | PASS | `proj-a8c31e1f` · 6 个工单 · 6 个岗位 · 强验证=true |
| 2 | 有实现/排障工单 | PASS | `triage/debugger` |
| 3 | 旧代码真红 | PASS | `exit=1`；`Tests 2 failed \| 1 passed (3)`；`AssertionError: expected +0 to be 6`、`expected 100 to be 106` |
| 4 | 质检不合格 → 建缺陷单 | PASS | `D-1` / `open` / `major` |
| 5 | QA 门禁被缺陷挡住 | PASS | 门禁原文：`…缺少依赖漏洞审计证据 ｜ 缺陷 D-1（major·待修复）未关闭：发票税额：恰好 100 元时漏计税` |
| 6 | 修代码 → 真绿 | PASS | `exit=0`；`Tests 3 passed (3)` |
| 7 | 只写“已修好”就交复验 | PASS（被拒） | `refused=D-1 缺根因分析、回归用例`，`closed=无` |
| 8 | 绿证后状态停在 `verification` | PASS | `status=verification`，未产生 `closed` |
| 9 | 记录 `defect-close-refused` 事件 | PASS | 事件存在 |
| 10 | 门禁仍被挡（写清缺什么） | PASS | 阻断文案含 `D-1` 与“根因” |
| 11 | 补根因 + 回归用例（生产接口 `recordDefectPrevention`） | PASS | 根因 1 条、回归用例 1 条落库 |
| 12 | 再次复验 → 关单 | PASS | `closed=D-1`，`verifiedBy=qa-01` |
| 13 | 沉淀防复发规则 | PASS | `P-1` → `npx vitest run --config .tmp\defect-e2e\vitest.config.ts …` |
| 14 | 同题复发（代码重新变红） | PASS | `exit=1`；`Tests 2 failed \| 1 passed (3)` |
| 15 | 复发不新开单，重开原单 | PASS | `id=D-1`，项目内缺陷总数仍为 1 |
| 16 | `recurring+1` 且严重度升级 | PASS | `recurring=1`，`major → critical` |
| 17 | 旧根因与旧回归用例作废 | PASS | `rootCause=空`、`regressionCase=空` |
| 18 | `P-1` 复发计数同步 | PASS | `recurred=1` |
| 19 | 复发后门禁再次被挡 | PASS | 阻断文案含 `D-1` 与“复发” |
| 20 | 二次修复 → 真绿 | PASS | `exit=0`；`Tests 3 passed (3)` |
| 21 | 复发单二次关闭 | PASS | `closed=D-1` |
| 22 | 第二张缺陷（无根因）被拒 | PASS | `D-2 缺根因分析、回归用例` |
| 23 | D-2 让 QA 门禁继续不可签 | PASS | 阻断文案含 `D-2` |
| 24 | 派单正文点名未关闭缺陷 | PASS | 实现类工单简报含 `D-2` |
| 25 | 派单正文要求根因/回归用例 | PASS | 含“根因”“回归用例”字段要求 |
| 26 | debugger 派单载荷含规范包 | PASS | 含 `defect-loop-standard` |
| 27 | 未加载规范包 → 门禁点名阻止 | PASS | `Flow gate: load defect-loop-standard with the skill tool before continuing…` |
| 28 | 加载后门禁放行 | PASS | 返回 `undefined`（无阻断） |
| 29 | 统计口径可复算 | PASS | `total=2 open=1 closed=1 recurring=1 rules=1` |

最终态：`D-1 closed`（复发过 1 次）、`D-2 verification`（缺根因，门禁不放行）。

## 三、这次实测证明了什么

1. **绿证不等于关单**：测试全绿、缺根因或回归用例时，缺陷停在 `verification`，并留下 `defect-close-refused` 事件。
2. **开发不能自己关单**：`markDefectsFixed` 只能把缺陷置 `fixed`；关闭只发生在复验结算里。
3. **复发是重开原单，不是新开**：`recurring+1`、严重度升一级、旧根因与旧回归用例清空、`P-n` 计数同步。
4. **门禁真读缺陷**：缺陷未关闭时 QA 门禁的阻断文案点名 `D-1`/`D-2`，并说清缺什么。
5. **关单即沉淀规则**：`P-1` 携带根因与可执行回归用例，后续复发会被计数。
6. **规范包进了员工载荷**：debugger 派单文本包含 `defect-loop-standard`；没加载该包时流程门禁直接拦截。

## 四、边界（没做的部分，别当成做了）

- 本次**没有启动真实大模型员工执行工单**。链路是用生产函数驱动的：项目、缺陷、门禁、复验、规则全部走 `src/app/projects.ts`、`verification.ts`、`flow-skills.ts` 的真实代码与真实 SQLite；红/绿证据来自真实 `vitest` 进程退出码。
- 员工层证据是**载荷与门禁**（第 24–28 项），不是一次真人式派单完成。要证“员工按规范写了根因”，还得起一个真实 worker 跑一轮。
- 未做面板截图：实测库是临时 SQLite，不在 3808 服务的数据目录，治理页看不到这个项目。
- `resolution`（结论类型）、P0–P3 优先级、提出人验收留痕仍是技能层要求，缺陷模型无对应字段，代码不拦。

## 五、复跑方式

```powershell
cd D:\dsh-superagent\repo
& "C:\Users\Admin\AppData\Local\Doubao\User Data\sandbox_runtime\bases\fa694f517e5995233c80a9a8db5212c2\node\node.exe" `
  --experimental-sqlite --experimental-transform-types .tmp\defect-e2e\e2e.ts
```

预期：`RESULT PASS (29 checks, 0 failed)`。脚本每次自建临时库与临时项目，跑完不落服务库；探针用例在 `.tmp` 下，不并入主测试集（主集仍 `1298 passed / 11 skipped`）。
