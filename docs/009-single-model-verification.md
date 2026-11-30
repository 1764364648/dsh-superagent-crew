# 009 Verification and model independence

This document describes the project-mode verification that runs when the same model writes the code, and the optional mode where a genuinely different configured model reviews it. It does not treat two roles, two accounts or two chat sessions as independent evidence by themselves.

## Why the model cannot be the judge

The same weights on the same evidence share the same blind spots. Asking one session to "check again" mostly increases confidence, not information. Multi-agent debate between copies of one model tends to converge through agreement rather than through independent evidence, and can consume several times the tokens while producing a worse answer than isolated self-review. N-version programming with one model also produces highly correlated failures, so majority voting is weaker than it looks.

What does help is separating the *producer* from the *artifact*:

- **Cross-context review**: a fresh session that sees only the final artifact becomes a better critic than the session that produced it.
- **External selection**: generate candidates, then let tests or execution select, instead of letting the model vote.
- **Deterministic oracles**: typecheck, build, tests, SAST, secret scan, dependency audit, mutation, property and differential checks answer questions whose correct result is known outside the model.
- **Small review packets**: review quality collapses on large diffs, so a bounded diff is a requirement, not a convenience.

The implementation therefore keeps the model as a *finding producer* and moves the pass/fail decision to tool output plus a human signature.

## What the policy enforces

Every new project gets `verification.policy`:

| Field | Meaning |
| --- | --- |
| `enforced` | New panel and external projects set this; direct `planProject` calls default to false so old tests and legacy projects keep their previous gates |
| `mode` | `auto` (default), `single-model` or `multi-model`. `auto` becomes multi-model only when the reviewer role was **explicitly** staffed with a second model; an inherited global default is not enough |
| `minReviewerModels` | When multi-model is effective, the number of distinct reviewer models required; default 1 |
| `blindReview` | Reviewer tickets receive a packet instead of upstream worktrees, integration history or the implementer's report |
| `reviewPasses` | `2` for high risk and security; `1` otherwise. The two passes use different checklists and never debate each other |
| `maxDiffLines` | Default 200. A larger diff is split into chunks; a single chunk beyond this size is marked incomplete and blocks the gate |
| `maxReviewDiffLines` | Default 400. Hard ceiling on the whole packet diff; anything beyond it is truncated and marked incomplete, which blocks the gate instead of pretending the full change was reviewed |
| `required` | Deterministic evidence kinds the gate expects. The base list includes typecheck, build, unit, SAST, secret and dependency; medium risk adds integration, high risk adds mutation |
| `mutationThreshold` | Default 80%. A mutation score below it blocks release even when tests are green |
| `requireHumanSignoff` | The model never approves a gate; a named person records the verdict, while the test/review evidence stays linked and a free-text note is optional on approval, required on rejection |
| `allowRiskAcceptance` | A high-risk release may record one reasoned risk acceptance alongside its single named signer; the acceptance is an audit note, not a second signature |
| `maxContextFiles` | Read-only repository files included with the diff; default 6, `0` keeps the packet diff-only |
| `maxContextChars` | Hard character ceiling for the context portion; default 48000 |
| `rules` | Team rules appended to the packet, optionally scoped by a path glob |
| `knownNonIssues` | Accepted non-issues, matched by path glob and optional issue text (`src/generated/** | 自动生成 | 生成代码`). Matching findings stay visible but never block; a path-only rule still silences the whole path |
| `sastBaseline` | Default `.dsh/sast-baseline.json`. Every SAST command receives it as `DSH_SAST_BASELINE` so the tool can report only new findings |
| `confidenceThreshold` | Findings below this model-reported confidence are marked ignored; `0` disables the filter |
| `maxReviewTokens` | Per-pass token ceiling; default 250000. Missing usage blocks the gate because the budget cannot be checked |
| `maxReviewMinutes` | Per-pass wall-clock ceiling; default 30 minutes. Missing duration blocks the gate |

The check kinds are `typecheck`, `build`, `unit`, `integration`, `sast`, `secret`, `dependency`, `mutation`, `property`, `differential`, `fuzz` and `formal`. A command line may declare its kind (`mutation: npx stryker run`); otherwise the runtime classifies it from the command text. The policy never installs a mutation runner or a formal verifier by itself: the project supplies the command that actually exists in its language and toolchain.

## Single-model and multi-model

The policy has two independence levels:

- **`single-model`**: the reviewer is the same model, but runs in a fresh session with only the packet. This is the fallback when only one model is configured. The gate relies on deterministic evidence and a person, not on the model's self-assessment.
- **`multi-model`**: the reviewer must run on a different model from the author, and the reviewer role must carry an **explicit** model assignment. The runtime records a model fingerprint (`provider`, `model`, optional `reasoningEffort`, `family`, `variant`) on every staffed member and every review pass. The code-review and release gates block when a required pass has no fingerprint, uses the author's model, the reviewer model was merely inherited from the global default, or the number of distinct reviewer models is below `minReviewerModels`.
- **`auto`**: multi-model is enforced only when the reviewer role was explicitly staffed with a second model. If the reviewer only inherits the global executor default, the project stays single-model; a default Pro model cannot enter the multi-model path by itself.

The `Pro` / `Flash` choice is not hard-coded anywhere. The reviewer runs exactly the model the user assigned to that digital employee. If the primary reviewer model is unavailable, a project reviewer ticket does **not** use the global fallback model: the ticket fails and the gate stays blocked. Falling back to Pro would turn a cross-model review back into a same-model review while the record still claimed otherwise.

Model independence is established from the staffing, not from a self-declared label in the review JSON. Each digital employee can already carry its own model override. The project records both the model and whether it was explicit or inherited; only an explicit reviewer model counts toward `auto`. A human-only manual review has no model fingerprint and therefore cannot satisfy a multi-model gate.

The blind packet does not name the author or the author's model. The reviewer is told only that the ticket should run on a different model; the runtime records the actual fingerprint and blocks an author-identical pass. Asking the reviewer to self-declare "I am independent" would add a claim without adding evidence, so the prompt deliberately leaves that to the gate.

Two fingerprints being different does not automatically make them independent. The key is still `provider/model`, so `Pro` and `Flash` from the same vendor count as two models, but they share a vendor and much of their training and tuning. Each model may also carry optional `family` (training lineage, e.g. `deepseek`) and `variant` (size label, e.g. `flash` or `pro`). The panel compares family when present, falls back to provider when absent, and shows an advisory when the reviewer and implementer share a family. It does not block `Pro` + `Flash`, because that is still the second model the user explicitly configured, but it does not call it strong independence either.

`minReviewerModels` defaults to 1 so a project with one explicit second model can use the mode. On a high-risk project with `reviewPasses: 2`, that means both checklists may be run by the same reviewer model. The two passes are still separate tickets, separate sessions and separate checklists, but they are **checklist independence, not model independence**. The panel advises setting `minReviewerModels: 2` for high risk when a second reviewer model is available; it never raises the requirement by itself. With one model, `single-model` remains valid: fresh session, packet only, deterministic evidence and a human signature.

## Review metrics

When a pass is recorded, the project recomputes descriptive metrics: completed/failed passes, blocking findings, unique blocking findings, resolved blocking findings, distinct reviewer models, same-family vs cross-family passes, ignored findings, low-confidence findings, reviewer tokens, reviewer minutes, passes over a configured budget, passes whose budget cannot be verified, `disagreementRate` and `rescueRate`.

`disagreementRate` is `1 - Jaccard` of the two passes' blocking findings (`file:line:issue`); it is `null` until both passes exist or when neither pass found a blocking issue. `rescueRate` is resolved unique blocking findings divided by unique blocking findings; it is `null` when there were no blocking findings. These are **observation proxies**, not gate inputs and not proof that a defect would have shipped. They answer "are the reviewers finding different things and are those findings later confirmed", not "is the code correct".

A different model is not a correctness proof. It reduces correlated blind spots; it does not replace tests, mutation, acceptance review or the human signature.

## Repository context, rules and false-positive control

A diff-only reviewer misses the caller, shared type or contract that the changed hunk breaks. Before the packet is built, `src/app/review-context.ts` collects a bounded read-only context set in priority order: changed files, direct relative imports of changed files, then files whose text mentions a changed file name. It never reads git history, commit messages, the implementer's report or unrelated repository content. Component, dependency, build, vendor, lock and binary paths are skipped; one file is capped at 700 lines / 40000 characters and the whole set is capped by `maxContextFiles` and `maxContextChars`. A path that escapes the worktree is refused. The reviewer is told that missing context must produce `coverage: partial`, not a guess.

`rules` lets the team add its own review rules, optionally scoped with a glob (`src/auth/** | 鉴权失败必须返回 403`). Only rules matching at least one changed file enter the packet, and each finding can name the rule it violated. `knownNonIssues` is a separate list matched by path glob and optional issue text (`src/generated/**` silences that path; `src/generated/** | 自动生成 | 生成代码` only silences findings whose issue contains that text): a matching finding remains in the audit trail but is marked `ignored` and excluded from gate blockers. `confidenceThreshold` does the same for findings whose model-reported confidence is below the floor. Missing confidence is not treated as low confidence, because absence of a score is not evidence of a false positive.

Findings are de-duplicated within a pass by `file:line:issue`; the strongest severity and highest confidence survive. A human can triage one finding as **resolved**, **ignored** (accepted non-issue) or **open** again. Triage changes only the review record and the blocker calculation; it never edits code and never hides the finding. Known non-issues and low-confidence filters do not remove findings from the record either. Editing a project's policy re-applies the known-non-issue and confidence rules to recorded findings, but a finding a person already triaged keeps that human decision instead of being silently overridden.

The PR export is explicit, never automatic. `POST governance/projects/:id/pull-request/review-comments` posts one summary comment plus best-effort inline comments for open `critical`/`major` findings that have a line number. GitHub rejects a line outside the diff; that failure is collected in `errors` and the summary still posts. The summary lists blocking findings, accepted non-issues, the reviewer model and the coverage status, and states that it is AI evidence, not a gate approval.

## Cost and time

`maxReviewTokens` and `maxReviewMinutes` are per-pass ceilings, defaulting to 250000 tokens and 30 minutes. When either is configured, a pass with no recorded usage or duration **blocks** the gate, because the budget cannot be verified; a pass over the ceiling also blocks. `0` disables each ceiling explicitly. This is deliberately a gate input rather than a dashboard warning: an unmeasured review cannot claim to have met a cost constraint. The panel shows tokens, minutes and the number of over-budget passes.

## How a review runs

1. The implementer ticket ends and its worktree contains the change.
2. Before the reviewer ticket is dispatched, the runtime builds a packet from `git diff` (committed, working and staged changes), the acceptance criteria, the recorded tool checks, and a bounded read-only context set (changed files, direct relative imports, mentioners) plus the applicable team rules and known non-issues. Untracked text files are added as new-file hunks (binary files are skipped), so a new-file change is reviewable rather than invisible.
3. The reviewer gets the packet and one absolute result path outside the worktree. It is told not to read git history, the implementer's report, upstream worktrees or the first review's conclusion.
4. The reviewer submits the result through `orchestrator_review_submit` with `checklist`, `verdict`, `coverage`, `summary` and `findings` (`severity`, `file`, `line`, `issue`, `evidence`). The reviewer has `write=false`, so the host validates the payload and writes the pass result to the review file itself; the tool is registered only on a code-review ticket. The runtime stamps the reviewer's actual staffing model onto the recorded pass.
5. The runtime reads that file when the ticket ends. A missing or malformed file is recorded as a **failed** pass, not as an approval. A checklist mismatch is also a failed pass.
6. A second pass, when required, uses the `spec` checklist: acceptance coverage, boundaries, compatibility and regressions. It is a new ticket and a new session; it does not see pass one's result.

Only after every required pass, and only when each has `coverage: complete`, no unresolved `critical`/`major` findings, and the deterministic checks meet the policy does the code-review gate become passable.

## What blocks a gate

| Gate | Blocking evidence |
| --- | --- |
| Security | A high-risk project's `security-review` task is not done, or the independent security gate has no named evidence. It runs before implementation and is owned by the security role |
| Code review | Missing pass, failed verdict, partial coverage, unresolved non-ignored major/critical finding, two passes with the same checklist, a configured but unrecorded token/time budget or an over-budget pass, a packet diff beyond the whole-packet cap, and in multi-model mode a missing/author-identical reviewer model or too few distinct reviewer models. Known non-issues and findings below the confidence floor are excluded |
| QA | Missing, failed or below-threshold deterministic check (mutation excluded until release) |
| Release | All code-review and QA blockers, mutation below threshold, and a high-risk release with no named human signer |

The blockers are attached to each gate as `gate.blockers`, so the panel can show what is missing before a person tries to approve. The approve endpoint recomputes them and refuses with the same list.

## What this does not prove

In single-model mode the reviewer is still the same model. A passing review means "this model, with a bounded packet and no production history, did not find a blocking defect", not "the code is correct". In multi-model mode the probability of a shared blind spot is lower, but a passing review still means "these two models did not find a blocking defect"; it is not proof of correctness. The deterministic layer carries the claims whose answer is known; the human carries the release decision. Formal verification is supported as an optional check kind, but a verifier accepting a specification does not prove the specification matches the requirement, so it does not replace acceptance review.

For the same reason, this feature does not add a second account or a second role as a substitute for independence. Risk acceptance is explicit, recorded with an actor, a reason and a scope, and never relaxes deterministic evidence.

## Deliberately not automatic

Some research-backed techniques are not enabled by default because they either multiply cost or require a tool the target project does not have:

- **Candidate generation and execution selection** (CodeT-style): the project DAG still uses one implementer worktree per item. Generating several candidates and selecting by test execution would multiply tokens and branch management; the current model already gets external selection from the deterministic checks on the single candidate.
- **Auto-installing mutation or formal tools**: the policy names the command kind and the floor, but the project supplies the command that exists in its language. A universal mutation runner would silently produce a misleading score.
- **Generated property/metamorphic suites as trusted evidence**: the check kinds accept them, but they must run as commands and pass; a model-written test that never fails on a mutant does not satisfy mutation.
- **Buying or routing a second model automatically**: multi-model mode is opt-in and uses models the operator has already configured on digital employees. It never purchases a provider or silently sends a review to a model the operator did not enable.

These are outer-loop improvements. They do not replace the gate that this document describes, and none of them makes a same-model review independent by itself.

## Surface

- `POST governance/projects/:id/reviews/:pass` records a manual review result when a reviewer cannot write the file; an optional `model` fingerprint is accepted but the staffing model wins when both exist. It also accepts `tokens`, `durationMs` and per-finding `confidence` / `rule`.
- `POST governance/projects/:id/reviews/:pass/findings/:findingId` triages one finding as `open`, `resolved` or `ignored` with an optional note.
- `POST governance/projects/:id/pull-request/review-comments` posts the recorded pass to the attached PR: one summary plus best-effort inline comments, with non-fatal inline errors.
- `PUT governance/projects/:id/verification` updates an existing project's policy in place, preserving recorded checks and reviews.
- `POST governance/projects/:id/risk-acceptance` records a high-risk single-model or one-signer acceptance with a reason of at least 10 characters.
- `POST governance/projects/:id/quality/run` accepts `commands` or typed `checks` and records each kind, output and mutation score.
- The panel shows the policy and effective mode, team model fingerprints, context/rules/known-non-issue counts, pending packet size including context files, checks, review passes and their models, token/minute budgets, findings with triage buttons and per-gate blockers; the project form and the detail page can set `auto`, `single-model` or `multi-model`, the minimum distinct reviewer models, pass count, diff cap, context caps, team rules, known non-issues, confidence floor, token/time ceilings and mutation floor.

## Tests

`tests/project-verification.spec.ts` covers policy defaults, explicit-zero normalization, command classification, mutation parsing, diff chunking, packet contents with rules/context/known non-issues, the two-checklist requirement, failed/partial reviews, deterministic evidence, risk acceptance, the `auto` mode transition, same-model/author-identical rejection, the minimum distinct reviewer-model floor, glob matching, de-duplication, confidence and known-non-issue filtering, human triage, token/time budget blockers and the PR comment body/export. `tests/review-context.spec.ts` covers context priority, caps, skipped paths and refusal to read outside the worktree. `tests/projects.spec.ts` keeps the legacy `enforced: false` path and the one-signer release behavior. `tests/docs.spec.ts` checks that this module and test are listed in [007 Architecture](007-architecture.md).
