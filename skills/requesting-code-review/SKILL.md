---
name: requesting-code-review
description: Use when completing tasks, implementing major features, or before merging to verify work meets requirements
license: MIT
version: "1.2.0"
metadata:
  origin: obra/superpowers
  adapted-from: obra/superpowers (requesting-code-review)
  adapted-for: dsh-superagent defect lifecycle
---

# Requesting Code Review

Dispatch a code reviewer subagent to catch issues before they cascade. The reviewer gets precisely crafted context for evaluation — never your session's history.

**Core principle:** Review early, review often.

## When to Request Review

**Mandatory:**
- After each task in subagent-driven development
- After completing major feature
- Before merge to main

**Optional but valuable:**
- When stuck (fresh perspective)
- Before refactoring (baseline check)
- After fixing complex bug

## How to Request

**1. Get git SHAs:**
```bash
BASE_SHA=$(git rev-parse HEAD~1)  # or: git merge-base origin/main HEAD
HEAD_SHA=$(git rev-parse HEAD)
```

**2. Dispatch code reviewer subagent:**

Dispatch a `general-purpose` subagent, filling the template at [code-reviewer.md](code-reviewer.md)

**Placeholders:**
- `{DESCRIPTION}` - Brief summary of what you built
- `{PLAN_OR_REQUIREMENTS}` - What it should do
- `{BASE_SHA}` - Starting commit
- `{HEAD_SHA}` - Ending commit

**3. Act on feedback:**
- Fix Critical issues immediately
- Fix Important issues before proceeding
- Note Minor issues for later
- Push back if reviewer is wrong (with reasoning)

## Example

```
[Just completed Task 2: Add verification function]

You: Let me request code review before proceeding.

BASE_SHA=$(git log --oneline | grep "Task 1" | head -1 | cut -d' ' -f1)
HEAD_SHA=$(git rev-parse HEAD)

[Dispatch code reviewer subagent]
  DESCRIPTION: Added verifyIndex() and repairIndex() with 4 issue types
  PLAN_OR_REQUIREMENTS: Task 2 from docs/superpowers/plans/deployment-plan.md
  BASE_SHA: a7981ec
  HEAD_SHA: 3df7661

[Subagent returns]:
  Strengths: Clean architecture, real tests
  Issues:
    Important: Missing progress indicators
    Minor: Magic number (100) for reporting interval
  Assessment: Ready to proceed

You: [Fix progress indicators]
[Continue to Task 3]
```

## Common Rationalizations

| Excuse | Reality |
|--------|---------|
| "I'll just review the diff myself instead of dispatching a reviewer" | You're the coordinator — reviewing the diff inline burns the context window you need to keep driving the work. Dispatch a reviewer subagent: the diff and the evaluation live in its context, and only the findings come back to you. |
| "The reviewer needs my whole session history to understand the change" | Hand it precisely crafted context, never your session's history. That keeps the reviewer on the work product, not your thought process. |

## Red Flags

**Never:**
- Skip review because "it's simple"
- Ignore Critical issues
- Proceed with unfixed Important issues
- Argue with valid technical feedback

**If reviewer wrong:**
- Push back with technical reasoning
- Show code/tests that prove it works
- Request clarification

See template at: [code-reviewer.md](code-reviewer.md)

## DSH 返工评审的硬要求（本系统）

原版只管“派个评审看 diff”。本系统里评审是缺陷闭环的一环，缺下面任何一项都会被门禁退回：

- **必须按缺陷编号送审**：写清 `D-1`、`D-2`…，不是“这次改得挺多，帮我看看”。
- **每个缺陷附两行**：`根因：…` 和 `回归用例：<命令> 断言 <预期>（旧代码红、新代码绿）`；没有就说明还在 `in-progress`，不该送审。
- **附失败与通过证据**：旧代码红的输出片段 + 修复后同一命令的退出码。
- **附差异范围**：`git diff --stat`，并说明哪些文件属于本次缺陷、哪些是相邻重构（相邻重构要单独走流程）。
- **评审只给结论，不代改**：评审输出按 `D-n 关闭 / 未关闭` 或 `需返工（理由）`；评审人不得替实现者补根因或回归用例。
- **不许口头结案**：“已修好”“看起来没问题”不是评审结论；结论必须挂证据。
- 评审通过也不等于关单——关单仍要 QA 复验，且根因与回归用例齐全。

### 送审的行业标准（`defect-loop-standard` 第 8 节）

- **意见分级（Google）**：每条评审意见标 `blocking`（正确性/安全/破坏契约/难回滚）或 `nit`（其余）。没标注就等于让作者猜，返工必然来回。
- **体量（Google）**：一次约 100 行为宜；超过 400 行评审漏检率明显上升，先拆再送。
- **时效**：一个工作日内给首轮意见，别让返工卡在等人。
- **只评不改（Google）**：评审给定位与结论，实现由作者自己改；评审顺手改代码 = 越权，且证据链会断。
- **复发要新提交（GitLab）**：重开的缺陷必须由新改动承载，不接受“上次那个提交已经修了”。
