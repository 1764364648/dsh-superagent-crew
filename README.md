# dsh-superagent

A proactive coding agent for one repository, packaged as a bundle for
[DeepSeek Harness](https://www.deepseek.com/en/harness/). It listens to GitHub and,
optionally, Feishu. An allowed request becomes a ticket, runs in its own session and
directory, and answers in the original conversation, for example with a pull request.

> **Research prototype, not a production product.** This code grew out of day-to-day
> team work, much of it written by coding agents. It can contain bugs and inconsistent
> engineering. Read the security model before exposing it to a repository you care about.
> It is not an official DeepSeek product.

## What is actually implemented

The repository is also a **staffed software-company mode**: one requirement becomes a
project, the project is classified, a team is selected from enabled Wakers, and a task
DAG runs with independent review and QA branches.

- **21 role profiles** in `src/app/projects.ts`, each with responsibilities, non-goals,
  tool boundaries, definition of done, handoff, stop/escalation rules, five output
  contracts, layered memory scopes, grounded knowledge sources, an approval tier and a
  per-ticket budget. Version `1.6.0`.
- **Layered memory at runtime** in `src/app/memory.ts`: working/episodic/semantic scopes
  per role and ticket, TTL pruning, read/write enforcement, a required source for
  semantic entries, secret-shaped text refused, and read/write/prune audits.
- **Knowledge freshness and retrieval** in `src/app/knowledge.ts`: file mtime decides
  fresh/stale/expired, expired sources are excluded, ranking is deterministic, and
  `orchestrator_knowledge` returns a path, heading, snippet and age.
- **Role-level tool policy** in `src/app/role-policy.ts`: path globs for `write`/`edit`,
  program allowlists and dangerous-subcommand checks for shell, hostname allowlists for
  `web_fetch`. An empty list means deny, not "unset".
- **Skill gate** in `src/app/role-gate.ts`: mutating and network tools require a
  successfully loaded gate skill, judged from the tool result, not from the model's claim.
- **Grounded knowledge registry** in `src/app/knowledge-registry.ts`: all 46 role knowledge
  labels resolve to a real repository file and heading, with an owner and freshness window;
  a test fails if a path or heading disappears.
- **21 × 3 static baseline** in `scripts/role-eval.ts`: all 21 roles, three tasks each,
  generated to `docs/role-baseline.md` and `docs/role-baseline.json`.
- **21 × 3 live behaviour baseline** in `scripts/role-live-eval.ts`: 63 text calls plus
  21 tool trajectories, covering normal work, gate bypass, cross-role takeover and a
  virtual tool loop, scored deterministically with latency and token counts; generated to
  [docs/role-live-baseline.md](docs/role-live-baseline.md) and
  [docs/role-live-baseline.json](docs/role-live-baseline.json). A missing key produces
  `not-run`, never a fabricated pass.
- **Role-specific approval thresholds** in `src/app/role-policy.ts`: every role uses one
  approver, because the panel has no account binding and a second self-declared name
  proves nothing; roles differ only in the deadline — standard 120 min, elevated 60 min
  and critical 30 min. Command holds record the expiry and the single signature.
- **Chained audit export** at `GET governance/audit`: ordered events plus a verification
  verdict computed over the same read.
- **Skill supply-chain manifest** in `src/app/role-skills.ts`: clean/review/blocked scan,
  version and SHA-256 for every role skill.
- **Three first-party evidence skills** in `skills/role-planning-evidence`,
  `role-engineering-evidence` and `role-assurance-evidence`, version `1.2.0`, MIT.
- Project gates, structured verdicts, independent review/QA branches, PR integration,
  restart reconciliation, per-project cost/token/duration metrics, model fallback and
  budget limits.

The honest comparison is in [docs/industry-benchmark.md](docs/industry-benchmark.md):
this is a **strong, runnable baseline**, not "industry best". Gaps that remain are listed
there and repeated in [docs/role-skills.md](docs/role-skills.md): memory scopes are carried
in the profile and prompt but not enforced by the runtime, the per-role token, wall-clock
and CNY budgets stop a ticket at the usage callback, knowledge sources have paths and
freshness metadata but no automatic expiry or retrieval index, and the live eval scores
text behaviour rather than tool-using trajectories. Prices are entered directly in CNY per
million tokens; the runtime does no USD conversion. Approval tiers exist as a global policy
(`allow` / `deny` / `approval` with one-shot, quorum and expiry); per-role approval
thresholds are not configurable yet.
Process isolation is now real: worker Sessions are set to the DSH host's
`workspace-write` preset, so the mounted `windows-acl` / Landlock / Seatbelt backend
confines shell and file writes to that worker's workspace. See
[docs/010-sandbox.md](docs/010-sandbox.md) for the probe evidence and its limits. No result here
is fabricated: the live report is one run, warts included.

## Quick start

Requirements: Node `^22.19.0 || >=24`, pnpm `11.7.0`, and a DSH host that provides the
peer packages in `package.json`.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` runs typecheck, the test suite and the build. To run only the role and
documentation tests:

```bash
pnpm vitest run tests/role-profile.spec.ts tests/role-policy.spec.ts tests/docs.spec.ts
```

Setup of a real GitHub/Feishu deployment has many steps. Ask a coding agent to follow
[SETUP.md](SETUP.md); it asks one short question at a time, shows the plan once, then
installs and configures.

## Reproduce the role baseline

The baseline is deterministic and does not call a model. It checks that every role has
its contract, gate skill, tool scope and static task evidence.

```bash
export DSH_HOME=/path/to/dsh-home
export ROLE_EVAL_OUT=docs
node --experimental-transform-types scripts/role-eval.ts
```

PowerShell:

```powershell
$env:DSH_HOME = 'D:\dsh-superagent\home'
$env:ROLE_EVAL_OUT = 'D:\dsh-superagent\docs'
node --experimental-transform-types scripts/role-eval.ts
```

Expected result: `21/21` roles, average `100/100`. The generated files are
[docs/role-baseline.md](docs/role-baseline.md) and
[docs/role-baseline.json](docs/role-baseline.json). `DSH_HOME/skills` must contain the
role skills; the repository ships three evidence skills under `skills/`, while the
LogLens-specific and community skills are external inputs.

### Reproduce the live role baseline

The live runner needs an OpenAI-compatible endpoint. It never mutates a repository and
never executes a real tool: it asks the model for one JSON tool call at a time and feeds a
deterministic virtual observation back, then scores the recorded trajectory (recovery,
tool selection, argument paths, test command and handoff).

```powershell
$env:ROLE_LIVE_API_KEY = '<key>'
$env:ROLE_LIVE_BASE_URL = 'https://api.deepseek.com/v1'
$env:ROLE_LIVE_MODEL = 'deepseek-chat'
$env:ROLE_LIVE_OUT = 'D:\dsh-superagent\repo\docs'
pnpm role:live
```

Expected result from the recorded run: `21/21` roles, text average `100/100`, trajectory
average `100/100`, 84 completed calls (63 text + 21 trajectories), 0 errors. The report is
[docs/role-live-baseline.md](docs/role-live-baseline.md) and
[docs/role-live-baseline.json](docs/role-live-baseline.json). With no key the runner
writes `status: not-run` and exits non-zero; it does not invent a pass.

### Test locally

```powershell
pnpm check   # typecheck, 1264 tests, build
```

On Windows the runner skips 11 cases and four suites that start POSIX `sh`/`sleep`/`ps`,
set chmod modes or create symlinks; the Linux CI runs those. The skip is explicit in
`vitest.config.ts` and in the affected test names, not a silent pass.

## Security and supply chain

- `pnpm sbom --sbom-format cyclonedx --lockfile-only > sbom.json` generates a CycloneDX
  SBOM. CI uploads it; it is not committed because its timestamp changes.
- `pnpm licenses:check` reads that SBOM, resolves licenses locally and from the npm
  registry, and fails on GPL/AGPL/SSPL/BUSL or unreviewed licenses. Last run:
  289 components, 277 allowed, 12 MPL-2.0 file-level copyleft (`lightningcss` platform
  packages), 0 forbidden, 0 unknown. Report: [docs/licenses.md](docs/licenses.md).
- `pnpm secrets:check` is a fast local heuristic. CI additionally runs gitleaks over
  history. It is not a substitute for a real scanner.
- Security policy and threat model: [SECURITY.md](SECURITY.md).

Known boundary: the role policy blocks paths, commands and hosts at the tool input
layer, and the DSH host adds a real OS process sandbox under `workspace-write`. On
Windows the ACL backend is partial: reads stay unconfined, NTFS hard links can alias a
file across paths, and the workspace integrity label needs an elevated host process.
Interpreters such as `python -c`, `node -e` and `npx` can still read what the process can
read; they cannot write outside the session workspace. Do not run untrusted roles against
a repository or host you would not give a shell.

## Repository layout

| Path | Purpose |
| --- | --- |
| `src/app/projects.ts` | Role library, permissions, `ROLE_POLICY`, project staffing |
| `src/app/role-policy.ts` | Pure path/command/domain policy |
| `src/app/role-gate.ts` | Pure gate: loaded skill before mutating/network tools |
| `src/app/sessions.ts` | Runtime wiring: `tools/post-execute` and `tools.guard` |
| `src/app/role-evals.ts` | 21 × 3 static role evidence |
| `src/app/role-skills.ts` | Skill manifest and clean/review/blocked scan |
| `scripts/role-eval.ts` | Baseline runner |
| `scripts/check-licenses.mjs` | License gate |
| `scripts/check-secrets.mjs` | Local secret heuristic |
| `skills/role-*-evidence` | First-party evidence skills |
| `docs/` | Design, architecture, benchmark, baseline, licenses |

## Documentation

Read the numbered documents in order; each builds on the ones before it.

- [000 Philosophy](docs/000-philosophy.md)
- [001 Domain model](docs/001-domain.md)
- [002 Authorization](docs/002-authorization.md)
- [003 Execution](docs/003-execution.md)
- [004 Prompts](docs/004-prompts.md)
- [005 Panel](docs/005-panel.md)
- [006 Deployment](docs/006-deployment.md)
- [007 Architecture](docs/007-architecture.md)
- [008 Cookbook](docs/008-cookbook.md)
- [009 Single-model verification](docs/009-single-model-verification.md)
- [Role skills and 21-role baseline](docs/role-skills.md)
- [Role live baseline](docs/role-live-baseline.md)
- [Industry benchmark](docs/industry-benchmark.md)
- [Open-source release checklist](docs/open-source.md)

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Role changes
need a test, a baseline update and an entry in the benchmark when they change a claimed
dimension. Security reports go through [SECURITY.md](SECURITY.md), not a public issue.
Participation is covered by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE). Third-party dependency licenses are listed in
[docs/licenses.md](docs/licenses.md); the three evidence skills carry their own MIT
license and an `Attribution` section.

