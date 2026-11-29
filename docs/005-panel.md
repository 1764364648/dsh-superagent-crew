# 005 Panel

Open **Superagent** in the DeepSeek Harness Web sidebar to supervise the agent. The panel prioritizes work that needs a person, then system health and history. This document builds on [000 Philosophy](000-philosophy.md) through [004 Prompts](004-prompts.md).

## Three questions

Opening the panel answers three questions, in this order:

1. Does anything need me now?
2. Is the system healthy and doing the right things?
3. What is the history of one piece of work, from Trigger through Eval to Ticket?

## Tabs

The tabs follow the workflow: **Overview**, **Source**, **Trigger**, **Eval**, **Execution**, and **Settings**. Until repository and account setup succeeds, Overview shows what is missing and links to the relevant setting.

| Tab | Shows |
| --- | --- |
| Overview | Tickets needing action, system problems, activity counts for the last 24 hours, and Executor load. Each block links to its detailed page |
| Source | Source state, setup problems and non-zero counts. Filtered Triggers and dropped messages cover the same 24-hour window as Overview |
| Trigger | Threads filtered by Subscribed, Evaluating, New Triggers in 24 h, or All Threads. Each Thread shows its Triggers newest first, Decisions and Subscriptions |
| Eval | Decisions with their reason and matched rules |
| Execution | Executor state, Pause processing, and Tickets filtered by Open, Pending, Working, Waiting for a Trigger or Ended. Ticket details show actions, authorization, waiting Inputs, Subscriptions and Assignments |
| Settings | Sources, Eval, Execution, Prompts and Deployment. Each group includes its save history |

### Software-company projects

The governance page opens in a first-run layout: the requirement box comes first, with optional project name and repository beside it and one primary **立项并编制** action. An omitted repository falls back to the configured `execution.repository`, and the saved project keeps that path for later PR/merge checks. All policy controls live in a collapsed **高级设置（可选）** section that reports either `当前全部使用推荐默认` or `已自定义 N 项`; GitHub Issue / Jira / Linear intake and multi-repository setup sit in a second collapsed section. The line next to the primary action states that creating only plans the project, that high-risk work adds a security role and security gate, and that release needs one named signer; those consequences stay visible and cannot be disabled from the advanced section. The project manager picks the roles needed for this requirement rather than presenting a fixed company: the roster covers 21 seats synthesized from Qoder Experts, Tencent CodeBuddy Agent Teams, ByteDance TRAE SOLO, GitHub Copilot subagents and Devin/Cognition bots (product manager, delivery manager, researcher, tech lead, database, UX, frontend, backend, mobile, data analyst, performance, compliance/privacy, security, implementer, debugger, reviewer, QA, UI operator, DevOps, documentation and release). The project type sets the core delivery seats; frontend, backend, mobile, data, performance, documentation and compliance are added only when the requirement names that kind of work, and every added seat receives a real DAG task rather than a courtesy title. Only the roles this project needs are instantiated, a role is reused when an employee already matches it, and there is no pre-seeded default team. A collapsed **指定上场专家（可选）** section lists enabled employees; checking one pins it to the seat it fits best, so the PM only fills the remaining seats. The same section can create a new employee with a name and role, then selects it for this project immediately. The project detail is read-only for staffing and marks pinned seats with **你指定**. Creating a project does not start it: a **项目经理已编好队，尚未开工** card at the top of the detail shows the role, task and gate counts and starts work through the existing start action. If neither the project nor the execution settings name a repository, the card explains that work cannot start yet instead of offering a dead-end start button. At panel widths under 760px, the project list becomes a horizontal strip and the detail takes the full width, so titles, blockers and KPI cards stay readable instead of being squeezed into two columns.

The governance page also carries project mode. Create a project from a requirement, a GitHub Issue URL, or a normalized Jira/Linear payload, choose its type, risk class, repository, parallel limit and release approver count, then optionally pin specific employees or add one inline; everything else is staffed by the project manager. The page shows the DAG with ready, active, blocked and done items, a per-project cost and duration line, and an event timeline. The ticket flow strip labels each stage with the process skill that governs the whole flow — `flow-intake` at intake, `flow-staffing` at dispatch, `flow-execute` at work, `flow-review` at review, `flow-quality` at quality and `flow-closeout` at done — and each ticket header also shows the node and skill resolved for that ticket from its own project work item, so a reviewer ticket doing implementation work shows `work · flow-execute`, not its seat's default. Release stays a named human signature over a real release command, not a skill.

Multi-repository work is expressed as a program: each line names one repository and its own requirement. A sequential program starts the next repository only after the previous project completed and released; a parallel program starts every repository together. Each repository keeps its own DAG, PR, checks and release gate rather than sharing one branch.

Each gate needs a named verdict. A free-text note is optional when approving and required when rejecting; the test, review and check evidence stays linked to the gate. High-risk non-security work automatically staffs a dedicated security role and adds an independent security gate before implementation; the same rule applies to every high-risk type, not only projects classified as `security`. A high-risk release uses one named human approver; the model cannot sign, and the gate stays awaiting review until that person records a verdict. One reasoned risk acceptance can also be recorded as an audit note, but it never replaces the signature. Every release waits for green PR checks and a recorded release run. The page runs lint/test/SAST/mutation commands into QA evidence (SAST commands receive `DSH_SAST_BASELINE`), runs the configured release commands and monitor, and records a rollback with its reason. The project form also enables strong verification: `auto`, `single-model` or `multi-model`, blind review passes, a minimum number of distinct reviewer models, a 400-line whole-packet diff cap (200 per chunk), an 80% mutation floor, six context files / 48,000 characters, 250,000 tokens and 30 minutes per pass, typed check kinds and an optional reasoned risk acceptance. The detail page shows the policy and effective mode, team model fingerprints with whether each was explicitly configured or inherited, family/variant metadata, packet size, checks, review findings and per-gate blockers. It warns when the reviewer shares a family with the implementer (same-family size variants are weak independence) and when a two-pass high-risk project keeps `minReviewerModels` at 1; both are advisories, not silent policy changes. Review metrics show pass failures, blocking/unique/resolved findings, ignored and low-confidence counts, reviewer tokens/minutes, over-budget and unverified-budget passes, distinct reviewer models, same-family vs cross-family passes, disagreement and rescue rates; these are descriptive only and never satisfy a gate. `auto` becomes multi-model only when the reviewer role has an explicit second model; it never promotes an inherited Pro default by itself, and a project reviewer ticket will not use the global fallback model. The project form sets repository-context caps, team rules, known non-issues (path glob plus optional issue text and reason), a confidence floor and per-pass token/time ceilings for new projects; the detail page can apply changed context caps, rules, known non-issues and cost ceilings to an existing project without losing its recorded reviews. The detail page shows context files in the pending packet, ignored/low-confidence counts, tokens/minutes, findings with **已修复 / 接受为非问题 / 重新打开** triage buttons, and an explicit **发到 PR** action when a pull request is attached. Triage and PR posting are human actions, never automatic. The evidence model is documented separately for developers. If automatic push or PR creation fails, the project shows the integration error and offers **Retry integration**; a linked Issue offers **Re-check Issue** and shows a requirement-drift warning when its title or body changed. After a host restart, ended tickets are settled and items whose ticket disappeared are blocked rather than left occupying a parallel slot. A blocked item can be reopened, and cancelling a project stops its in-flight tickets.

### Reading individual records

A dropped message links to its Ticket, or to its Thread when it has no Ticket. The Source page explains whether its conversation disappeared or the Source stopped listening to it.

A human follow-up still owned by an Executor is marked **Delivered to Ticket**, without an Eval. The Thread also shows hand-back reasons and context-only Subscriptions. **Evaluate again** can send that follow-up to Eval, or retry a Trigger with no effective judgement: one filtered by its Source, an unavailable Eval, or a delivered message with neither a non-stop Decision nor an Executor acknowledgement.

Ticket details show the originating Trigger, Decision and reason, scope and Policy version. Assignments and secondary details are folded below the immediate actions. **Retry** is available for failed Input delivery or a Ticket waiting for a person after a blocked or failed Report. Ended Tickets show outcomes such as **Pull request merged** or **Stopped by a person**.

## Settings groups

- **Sources:** one card per Source with its switch, fields and verified account facts. GitHub also offers receive-all switches for new Issues, pull requests, comments and default-branch CI. Polling and read limits are under Advanced.
- **Eval:** the Policy version and rules, followed by **On each Source** and the Eval settings. Each Source tab contains its allowed list, membership sync, admission table and bot list. Sync runs at startup and on **Sync now**. The admission table distinguishes receiving scope, sender membership and whether the message addresses the agent. Eval settings select the accept mode, timeout and assessment model.
- **Execution:** worker model, concurrency, directory root, prepare command and blocked commands. Clicking an available variable inserts it into the prepare command.
- **Prompts:** **Edit** changes team sections, built-in parts and skills. **Full prompt** shows the assembled text and compares it with saved text or defaults. **History** lists versions. Edited built-in parts are marked changed and can be reset; templates list their required placeholders.

  An upgrade that changes an overridden default marks it **Default updated** (默认内容已更新). The panel compares the old and new defaults above the team's text. If the old default was not recorded, it compares the team's text with the new default instead. Choose **Keep my text** or **Use the new default**. Overrides for removed parts are listed below the tab bar and dropped on the next save.
- **Deployment:** startup problems with **Check again**, the state directory and machine limits. Saved limits apply without restart. The DeepSeek Harness Plugin Manager exposes the same page.

## Search

The header search finds Triggers by text, id, Feishu message id or a stored link, such as a GitHub comment URL. A Feishu link missing from the original message becomes searchable only after the host reads it during the current process lifetime.

Search also finds Threads by references such as `#12` or a GitHub URL, and Tickets by title or a matching Thread.

## Principles

1. **Focus on what matters.** Every element answers one of the three questions, or it is removed. A number appears only when it changes what the supervisor does.
2. **Precise definitions.** Categories have checkable definitions, are mutually exclusive and cover every case, as the Ticket stages do. A label says whom a row waits for and what it needs, not an internal status code.
3. **One place per concept.** Source state belongs in Source; Threads and Triggers in Trigger; Decisions in Eval; Tickets in Execution. Settings are grouped by the concept they configure. Overview summarizes these pages and links to them instead of becoming another detailed view.
4. **Domain structure.** The panel uses the domain terms. Internal identifiers appear only in folded details, and names replace identifiers where they can be resolved.
5. **Honest state.** A count equals the length of the list it links to, and no state contradicts another fact.
6. **Quiet by default.** Healthy states take no extra space. Problems must be actionable; a one-off network error is not enough. Rows needing a person offer their action directly. Keep page explanations to one sentence and put further detail in the (?) tooltip. Destructive actions require confirmation.
7. **Consistent controls.** Use DeepSeek Harness design tokens and control behavior. The same information should look the same throughout the panel. Each settings block has one save bar, visible only while changes exist, a save runs or a save fails.
