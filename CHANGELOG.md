# Changelog

All notable changes are recorded here. Versions follow semantic versioning for the
bundle; the role profile version is tracked separately because a role contract can change
without changing the bundle's tool surface.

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
- Eight existing LogLens workers were migrated to `roleProfile=1.3.0` and verified in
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

