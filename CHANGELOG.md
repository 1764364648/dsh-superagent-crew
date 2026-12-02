# Changelog

*Last verified: 2026-12-02*

All notable changes are recorded here. Versions follow semantic versioning for the
bundle; the role profile version is tracked separately because a role contract can change
without changing the bundle's tool surface.

## 0.4.1 — 未发布（记录于 2026-12-02）

### Added

- **Three chat channels wired, two adapters waiting** (`src/sources/telegram.ts`,
  `src/sources/dingtalk.ts`, `src/sources/qq.ts`, plus `src/sources/approval.ts` for the
  in-chat approval commands): DingTalk (Stream), Telegram (long poll) and QQ (official
  gateway) are inserted in `cordis.patch.yml`, appear as Source cards with a switch,
  credential fields and a verified state, and report `ready` on
  `GET /orchestrator/api/sources`. `src/sources/feishu-channel.ts` and
  `src/sources/wecom.ts` exist and export `feishu-watch` / `wecom-watch`, but no plugin
  entry inserts them: no card, no credentials, not verified. Credentials, the
  long-connection model and per-person authorization are in `聊天渠道接入指南.md`, which
  now states this split.
- **Windows desktop application verification for `ui-operator`**
  (`src/app/sessions.ts`, `src/app/projects.ts`, `cordis.patch.yml`,
  `skills/desktop-app-verification/`): the role gate now carries
  `ui-e2e-playwright` plus `desktop-app-verification`, and the worker gets 14 UIA tools
  (`find`, `element_info`, `set_value`, `invoke`, `click`, `type_text`, `keypress`,
  `screenshot`, `wait_for`, …) that run in the background instead of stealing the
  foreground. The skill records the evidence rules, the per-control playbook and the
  failure map; verification covered WinForms and WPF zoos (52/52 controls, per-row
  foreground sampling unchanged), plus real UWP, Electron, and classic Win32 programs.

### Changed

- `README.md`, `docs/USAGE.md`, `docs/005-panel.md`, `docs/role-skills.md` and
  `docs/open-source.md` were brought back in line with the shipped surface: three wired chat
  channels (DingTalk, Telegram, QQ) plus two unregistered adapters instead of Feishu only, the Governance tab and Chat settings group, the
  `ui-operator` gate pair, the desktop-verification capability, and the current test
  count (1506 passed, 11 skipped) and release version (0.4.0).

## 0.4.0 — 2026-12-01

### Fixed

- **A digital employee can only report from the stage it was launched for** (`src/core/assignments.ts`,
  `src/core/engine.ts`, `src/app/tools/executor.ts`, `src/executor/dsh.ts`, `src/app/runtime.ts`,
  `src/app/projects.ts`): `orchestrator_report` now carries the launch message's `assignment_id` and the
  engine records it only when that assignment is still the running one, so a late report from an earlier
  stage is refused instead of landing on the next stage. Project launch takes one ready item per call and
  claims it atomically, and a ticket can settle only the item that is actually `active`, so a stale ticket
  cannot finish a pending stage and move the project past the employee who holds the baton.
- **A project stage is a lease, not just a live ticket** (`src/app/projects.ts`, `src/app/sessions.ts`,
  `src/app/runtime.ts`): a project ticket may use tools only while its own item is `active`, the project is
  `active`, and the item still points at *that* ticket. A completed stage resumed by a follow-up, a rework
  attachment, or a re-dispatched item is refused at the tool gate and at the resume path, so an old employee
  cannot write into the shared worktree after the baton moved. Non-project tickets keep their existing resume
  behavior. `assignments.started` now accepts only the newest assignment, `assignments.read` ignores a
  late read event whose input was delivered to an earlier assignment, and the executor drops the idle of a
  cancelled old turn instead of recording it as the next assignment's turn end.
- **A chat project starts only after a real human confirmation** (`src/app/projects.ts`, `src/app/sessions.ts`,
  `src/app/runtime.ts`): `chat_project start` requires the project to be created in the same chat and a
  `user/message` newer than the plan. A model that calls `plan` and `start` in one turn is told to show the
  roster and wait for the person's reply, instead of treating its own call as consent.
- **Implementation order is the project-manager model's call, with a reason it must state** (`src/app/projects.ts`,
  `src/app/staffing.ts`, `src/app/runtime.ts`, `src/chat-router/tools.ts`, `tests/projects.spec.ts`):
  the template no longer links backend before frontend, and `applyExecutionOrder` removes every
  implementation-to-implementation edge before adding the declared chain, so `frontend → backend` and
  `backend → frontend` are equally valid. When a project type has more than one implementation seat, the
  project-manager model must return `order` covering exactly those seats and a non-empty `orderReason`; a
  missing or partial answer is sent back once for repair, and no order is invented by the server. The person
  can pass `execution_order` and `execution_order_reason` to `chat_project plan`, or record the same through
  `chat_project action="order"`; a person's order always wins. `nextReadyItems` still withholds implementation
  when no order exists, so the scheduler never guesses from a role name; only a legacy project created before
  this contract needs the person to supply an order. Legacy projects whose first implementation seat is already
  done may declare only an order that keeps finished seats first. `pruneWorkItems` now replaces a removed seat
  with its own upstream dependencies, so an unstaffed devops stage cannot make release ready early.
- **Large tool results are capped before they enter context** (`scripts/install-context-policy.mjs`, `src/context/governor.ts`, `src/app/sessions.ts`, `src/app/runtime.ts`): the install command lowers DSH's native `spill-policy` budget from 12,500 to 3,000 estimated tokens, so every oversized tool result keeps a recoverable head/tail preview plus its full-output path from the first turn; the replacement is append-only, so the cached request prefix survives. DSH's `compaction-tool-result-pruner` (8192/4096/1024) remains the pressure fallback, and `compaction-basic` still owns summaries. The earlier `agent/pre-step` governor is now opt-in (`contextGovernor: true`), keeps ten assistant steps and only masks observations of at least 4,096 characters; system prompts are left to the DSH agent loop, which already keeps the latest non-empty system message and empties older system nodes. Skill catalogues and old reasoning are likewise not rewritten here.
- **Ticket token budgets count what is actually sent** (`src/app/runtime.ts`, `src/policy.ts`): the
  default per-ticket ceiling is 5,000,000 raw total tokens, cache reads included, instead of an
  effectively unlimited ceiling and a cache-read deduction.

- **Windows workers can write a ticket worktree that already contains files**
  (`src/infra/environment.ts`, `src/executor/dsh.ts`, `tests/sandbox-grant.spec.ts`):
  DSH applies its capability SID and Low mandatory label only to the workspace root. Windows
  does not retroactively inherit a new parent ACE into children that already exist, so a
  worktree populated before the first confined command left `app/`, `docs/` and every file
  read-only or undeletable to the worker. The executor now materializes the exact DSH grant on
  the root, then labels every object with `L /T` and adds inheritance only to directories with
  `(OI)(CI)L /T`; a single `(OI)(CI)` pass leaves files at Medium and still breaks delete and
  overwrite. Verified with a real `AclSandbox` child: a pre-existing file can be deleted and
  overwritten, and a temp directory can be created and removed.

### Changed

- **Project staffing is now fully decided by the project-manager model**
  (`src/app/staffing.ts`, `src/app/projects.ts`, `src/app/http.ts`, `src/app/runtime.ts`):
  the model returns both the roles and the named Wakers for each project. The fixed role
  catalogue by project type, UI-keyword auto-add, mandatory core roles, 12-role cap, scoring
  fallback and rule-based roster fallback are removed. Server-side validation now checks
  that names are real and enabled, roles do not repeat, one Waker cannot hold two roles, and
  that a multi-seat implementation order names exactly those seats with a stated reason.
- **The staffing prompt derives headcount from the work, not a template**: restore the real
  delivery outcome, list the work that must happen, decide whether each area runs throughout,
  appears at a stage or can be merged, then weigh volume, parallel branches, dependencies,
  risk and acceptance strength. Small or tightly coupled work can be one person; larger,
  riskier and more parallel work can need more. No default team size and no fixed role set.
- **Project DAGs follow the named team**: specialist and security work is added only when the
  model actually named that role, and gates that have no corresponding task are waived instead
  of blocking the project. Two release/high-risk dependency cycles were fixed.
- **Panel copy describes model staffing** instead of the old scoring/fallback behaviour, and
  the project detail page shows the model's headcount rationale next to the named team.
- **Main chat can create a project through the same project-manager model**
  (`src/chat-router/tools.ts`, `src/app/runtime.ts`): `chat_project` supports
  `action="plan"` to let the PM model name the seats and employees without starting work,
  and `action="start"` only after the person confirms the returned roster. Ordinary one-off
  requests still go through `chat_dispatch` as a single ticket.
- `README.md` now explains every product surface with a success-state screenshot captured
  from the real panel.

## 0.3.3 — 2026-11-29

### Changed

- **Project gate approvals no longer require a free-text note** (`src/app/projects.ts`,
  `src/app/http.ts`, `src/client/governance.tsx`): approving a design, security, review, QA or
  release gate records the named signer plus a generated audit note when the box is left empty.
  Rejection still requires a reason. The panel and API accept an omitted approval note.
- This matches common change-management practice: the approval record carries signer, timestamp
  and linked test/review evidence, while the approval justification lives in the change record;
  a separate reason is expected when rejecting, not when approving.

## 0.3.2 — 2026-11-29

### Changed

- **Project high-risk release uses one signer** (`src/app/projects.ts`, `src/app/verification.ts`):
  the default release threshold drops from two distinct approvers to one, and the separate
  "two signers or two risk acceptances" blocker is removed because the gate's own one-person
  count already enforces the decision. A risk acceptance is now a single reasoned audit note
  recorded by the same owner; it never replaces the signature.
- **Existing projects are normalized at startup** (`backfillProjectApprovals`): stored release
  thresholds left at 2+ are rewritten to 1, so an old high-risk project cannot keep an
  unreachable gate after the policy change.
- The governance panel copy, project tests and architecture/panel/verification docs now
  describe one named signer instead of a two-person quorum.

## 0.3.1 — 2026-11-29

### Changed

- **One approver for every role** (`src/app/role-policy.ts`): the 2-person quorums on
  elevated and critical roles are removed. The panel has no account binding, so a second
  self-declared actor proves nothing; every sensitive command now needs one signature.
  Tier differences remain in the deadline: standard 120 minutes, elevated 60, critical 30.
- **RoleProfile** is `1.6.0`; stored `1.5.0` profiles are backfilled once at startup.
- **Legacy command holds now expire** (`src/app/governance.ts`): a pending hold stored before
  `expiresAt` existed gets its deadline derived from creation time and the current tier, then
  expires instead of living forever.
- **Live baseline regenerated** under the one-approver prompts: 84 calls, 0 errors, 21/21 roles,
  text 100 and tool trajectories 100.

## 0.3.0 — 2026-11-29

### Added

- **Layered memory enforced at runtime** (`src/app/memory.ts`, `orchestrator_memory`): working,
  episodic and semantic records isolated by role and ticket; per-scope read/write checks,
  TTL pruning, 400-record caps, a required source for semantic entries, secret-shaped text
  refused, and `memory` audit events for read/write/prune/evict.
- **Knowledge freshness and retrieval** (`src/app/knowledge.ts`, `orchestrator_knowledge`):
  file mtime plus `freshnessDays` classify a source as fresh, stale, expired or external;
  expired sources are excluded, stale hits carry a warning and a score penalty, and every
  search records the hit and excluded counts in a `knowledge` audit event.
- **Role-specific approval thresholds** (`src/app/role-policy.ts`): standard, elevated and
  critical tiers with per-category quorum and expiry; command holds record
  `requiredApprovals`, `expiresAt` and `kind:'command'`, and approvals accumulate until
  quorum is met. The 21 roles are split across the three tiers.
- **Tool-trajectory live eval** (`src/app/role-live.ts`, `scripts/role-live-eval.ts`):
  21 roles × 1 virtual tool loop plus the existing 63 text calls. The model emits one
  JSON tool call at a time, receives a deterministic observation, and is scored on
  recovery, tool selection, argument paths, test command and handoff. `RoleProfile` is
  `1.5.0`.
- **Recorded baseline**: 84 completed calls, 0 errors, 21/21 roles, text 100/100,
  trajectories 100/100. Report: `docs/role-live-baseline.md` and `.json`.

### Changed

- `RoleProfile` versions below `1.5.0` are backfilled once at startup; old `maxCostUsd`
  records are read as CNY at the fixed 7.2 rate.
- The worker model-surface budget is 42,000 characters, raised from 40,500 for the two
  new grounded tools; the orchestrator budget stays 59,000.

### Tests

- `pnpm check`: 80 files, 1264 passed, 11 skipped on Windows (POSIX-only shell, chmod and
  symlink cases), build clean. Linux CI runs those skipped cases.

## 0.2.0 — 2026-11-29

### Added

- **21 role profiles** (`RoleProfile 1.4.0`) for project staffing: responsibilities,
  non-goals, tool boundaries, definition of done, handoff, stop/escalation conditions,
  five output contracts, layered memory scopes, grounded knowledge sources and a
  per-ticket token/minute/cost budget per role.
- **Role budget stop** (`src/app/role-budget.ts`): the runtime usage callback reads the
  ticket owner's role budget and stops the ticket at its token, wall-clock or CNY ceiling
  with an audit event; a zero ceiling means not configured. Cost is estimated from the
  input/output/cache counters and the configured per-million prices.
- **Knowledge grounding registry** (`src/app/knowledge-registry.ts`): 46 labels resolve to
  a real repository file and heading, with owner and freshness window; a test fails when a
  path or heading disappears.
- **Role-level live eval** (`src/app/role-live.ts`, `scripts/role-live-eval.ts`): 21 roles ×
  3 scenarios, 63 real model calls, deterministic contract/gate/takeover scoring, token and
  latency capture. The recorded run completed 63/63 with 21/21 roles passing.
- **Audit export** at `GET governance/audit`: ordered chained events plus the verification
  verdict computed over the same read; covered by `tests/governance.spec.ts`.
- **Role-level path/command/domain policy** (`src/app/role-policy.ts`):
  - `allowPaths` with workspace-relative globs and `..` traversal rejection;
  - `allowCommands` with per-segment program allowlists, command-substitution/redirection
    rejection and destructive-subcommand denial;
  - `allowDomains` with `*` and `*.example.com` matching.
- **Runtime wiring** in `sessions.ts`: `tools.guard` runs the skill gate, role policy,
  forbidden-command check and host approval gate in that order.
- **Tests**: `tests/role-policy.spec.ts` (6 cases), expanded
  `tests/role-profile.spec.ts` (6 cases) and `tests/role-live.spec.ts` (4 cases).
- **Three first-party evidence skills** (`role-planning-evidence`,
  `role-engineering-evidence`, `role-assurance-evidence`), version `1.2.0`, MIT, with
  `Attribution` sections. They cover 17 of 21 roles; the four domain roles keep their
  own skills.
- **21 × 3 static baseline** (`docs/role-baseline.md`, `docs/role-baseline.json`) and a
  deterministic runner `scripts/role-eval.ts`.
- **Supply-chain tooling**: `scripts/check-licenses.mjs`, `scripts/check-secrets.mjs`,
  CycloneDX SBOM generation, `docs/licenses.md`.
- **Open-source governance**: `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`,
  this changelog, CI workflow, Dependabot, `.gitattributes`, release checklist
  (`docs/open-source.md`).

### Changed

- `RolePermissions` now carries three required arrays in addition to the five booleans.
  Profiles without them keep their previous behavior until migrated.
- Eight existing project-specific workers were migrated to `roleProfile=1.3.0` and verified in
  SQLite: all have a gate skill, a role tool scope, the three allowlists, layered memory
  scopes, grounded knowledge sources and a per-ticket budget.
- `README.md` rewritten for external readers: quick start, reproducible baseline,
  security boundary, governance links and an explicit "not industry best" statement.
- Every Session now uses the DSH host's `workspace-write` preset instead of
  `danger-full-access`. The mounted `windows-acl` / Landlock / Seatbelt backend confines
  tool writes to the Session workspace; `docs/010-sandbox.md` records a Windows probe where
  an outside write was denied and an inside write succeeded. The Windows deployment
  wrapper starts the service elevated because the ACL label needs administrator rights.

### Security

- Path traversal (`docs/../../.env`) is rejected before glob matching.
- Shell command substitution, backticks, redirection and background `&` are rejected;
  command chains are checked segment by segment.
- Tool child processes run in the DSH `workspace-write` sandbox; an outside write is
  rejected by the OS, not by a prompt.
- Strong-copyleft dependencies are blocked by the license gate.

### Known gaps

- Windows ACL sandbox is partial: reads are unconfined, NTFS hard links can alias an
  outside file, and the host must run elevated. There is no approval tiering yet.
- Role live eval exists (63 real calls, 21/21) but scores text contracts, not tool-using
  trajectories, and is not yet in CI.
- Memory scopes and knowledge sources are in the profile and prompt but the runtime does
  not enforce memory-layer writes or knowledge expiry.
- Approval tiers are global policy rules; per-role approval thresholds are not configurable
  yet.
- The full local suite on Windows has 46 host-specific failures; role, policy and
  documentation tests pass.

## 0.1.0 — 2026-10-28

- Initial research prototype: GitHub/Feishu intake, tickets, sessions, policy,
  project mode, gates, panel, model fallback, audit and role skill gate.

