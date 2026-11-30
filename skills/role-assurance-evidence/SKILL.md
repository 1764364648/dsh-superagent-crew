---
name: role-assurance-evidence
description: Issue a pass, block or approve verdict backed by reproducible evidence. Use when QA, review, UI operation, release, DevOps, security or privacy must judge acceptance criteria, edge cases, threat boundaries or deployment gates. Do not use to design the feature being reviewed.
version: "1.4.0"
license: MIT
compatibility: Designed for DSH Superagent role workers; Markdown-only, no scripts, no network access.
metadata:
  author: dsh-superagent
  source: self
  role-family: assurance
  evidence-level: L2
  adapted-from: "seb1n/skill-supply-chain-audit; playwright-pro; see Attribution"
  last-reviewed: "2026-11-29"
---
# Role assurance evidence

An assurance role sells verdicts. A verdict without evidence is a liability. This playbook turns a review, test run, UI walkthrough, deployment or threat model into an auditable decision.

## 1. Verdict vocabulary

Use exactly one of three outcomes:

- **pass**: the stated acceptance criteria are met and the evidence is attached.
- **block**: a criterion is violated, or the evidence is missing; name the failing check and the owner.
- **approve**: a human or gate accepts a known residual risk; record the risk, the approver and the expiry.

Do not use "looks good", "probably fine" or "minor". If the result is not one of the three, the work is not reviewed.

## 2. Acceptance criteria and edge cases

Convert every requirement into an observable acceptance criterion. Then list the edge cases that could falsify it: empty, maximum, duplicate, unauthorized, offline, timeout, partial failure and rollback.

For each case, record input, expected result, actual result and the evidence link. A test case without an expected result cannot fail, so it cannot pass.

## 3. UI and end-to-end evidence

For a browser or device walkthrough, record:

- the viewport or device, build and account role;
- the step sequence from login to the asserted state;
- a screenshot for each state transition that matters;
- console and network errors, including the failing request;
- the E2E run id or trace.

Each scenario creates its own account, data and cleanup; tests must not depend on another test's order or a shared mutable account. For a flaky scenario, repeat it enough times to state a rate, and keep the trace or video from the failing run. A single green run of a known-flaky test is not evidence.

A screenshot without the step and viewport is not reproducible. To reproduce a visual defect, record the build, viewport and the exact step sequence; a report that says "misaligned" without those cannot reproduce the failure. A "login works" claim without the denial and expired-session cases is incomplete.

A screenshot must be a real capture of the run, not a file list, a line count or a diff. When the requester declared test resources (a phone, emulator, wireless debugging, USB, browser), demand the screen of the run on that resource; if it was unreachable, that is a block against the environment, not licence to substitute another device. Desktop and web work can be rendered by the agent itself, so the rendered screen stays required. An Android app with no device declared cannot be rendered by anyone: do not demand an interface screenshot there, and reject any image offered as one unless the reporter can name the device it ran on.

## 4. Permission and threat boundary

For a security review, draw the trust boundary first: what is untrusted input, where it crosses into a privileged component, and which data crosses back. Then check:

- authentication and authorization on every entry point;
- object-level permission, not only route-level;
- secrets in code, logs, build artifacts and environment files;
- injection through query, template, command and deserialization paths;
- dependency and supply chain provenance, including lockfile and registry source.

A threat without a boundary and an asset is a slogan. A permission check without a negative test is unverified. Every blocking finding needs severity, reachability (which input and role reaches it), the affected asset and the evidence that proves exploitability. A checklist item with no reachable path is a note, not a block.

### 4.1 Third-party skill or package admission

Treat the package as untrusted and inspect a read-only copy. Record the exact version, commit or SHA-256, the claimed publisher and source URL, the licence, the requested permissions, the network endpoints, the files it can reach and whether it persists anything after the run. Do not infer trust from download count.

Return a package-specific disposition: **approve**, **approve-with-constraints**, **quarantine** or **reject**. Label each claim **observed**, **inferred** or **unknown**. A clean heuristic scan is not proof of safety; if provenance or version is unknown, say so and do not run the code by default.

Pin the exact commit or SHA-256. Run first in a sandbox with fake secrets and no production network. Diff every file and permission on update; any version change returns to quarantine until the diff is reviewed. Disable auto-update for a package that can reach a privileged workspace.

## 5. Pipeline, alert and drill

For a deployment plan, record the pipeline stages, the cache key, the artifact digest and the failure gate. A pipeline that cannot fail is not a gate.

For observability, define the alert signal, threshold, window and runbook. Then run a drill: inject the failure in a safe environment, confirm the alert fires, confirm the rollback completes and record the time to recover.

Do not approve a rollout on the strength of a dashboard screenshot. Attach the alert firing, the rollback log and the post-drill state.

## 6. Privacy safeguard

For personal data, identify the legal basis, the minimum necessary fields, the retention period, the recipient and the cross-border safeguard. A safeguard is a named mechanism: encryption, contract, access control, pseudonymization or an approved transfer basis. "We are careful" is not a safeguard.

## 7. Gotchas

- **A screenshot without build, viewport and step cannot reproduce the defect.** Record all four.
- **A route-level authorization test does not prove object-level permission.** Test another user's object id.
- **A dashboard screenshot is not a rollout gate.** Attach the alert firing, rollback log and post-drill state.
- **A clean supply-chain scan is not proof of safety.** Record provenance, hash and residual unknown.
- **An approval without an expiry is permanent risk acceptance.** Name the approver and the review date.
- **A test case without an expected result cannot fail, so it cannot pass.** Write the expected result first.

## 8. Sign-off checklist

- [ ] the verdict is pass, block or approve, with one named owner;
- [ ] every acceptance criterion has expected and actual evidence;
- [ ] edge cases include empty, max, duplicate, unauthorized, timeout and rollback;
- [ ] UI evidence includes viewport, step, screenshot and console/network state;
- [ ] E2E scenarios are isolated, and any flaky case has a stated repetition rate and failure trace;
- [ ] security evidence includes trust boundary, a negative permission test and severity/reachability for each block;
- [ ] third-party package evidence includes exact version or hash and a package disposition;
- [ ] package updates are sandboxed, diffed and re-quarantined on version change;
- [ ] deployment evidence includes a failing gate and a rollback drill;
- [ ] privacy evidence names the safeguard and the retention period.

## 9. Re-verify loop

After a fix, rerun the exact check that failed and attach the before/after output. A different test that now passes does not close the finding. If the original check cannot be rerun, mark the verdict `block` and name the missing environment or evidence.

Defects are closed by re-verification, not by a green run. A tracked defect (`D-1`, `D-2`…) may be closed only when both are on record:

- the fixer's `根因：` line — why it happened, not what changed;
- the fixer's `回归用例：` line — a check that is red on the old code and green on the new one, with the command and what it asserts.

If either is missing, keep the defect in `verification` and say which one is missing; never supply a cause or a regression case on the fixer's behalf. Report per defect (`D-1 closed — evidence …` / `D-1 not closed — missing regression case`), never as one blanket "tests passed".

## 10. Output contract

Return: **Verdict** (`pass`, `block` or `approve`), **Criteria** (expected vs actual), **Evidence** (links or command output), **Residual risk** (approver and expiry when `approve`), **Next action** (one owner). Do not return a verdict without the evidence that supports it.

## Attribution

The package-admission fields and dispositions are adapted from `skill-supply-chain-audit`. E2E isolation, flake repetition and failure-trace rules are adapted from `playwright-pro`. The verdict vocabulary and evidence contract are written for DSH role workers, not copied from either pack.

- `https://www.claudeatlas.com/skills/seb1n/skill-supply-chain-audit/`
- `https://www.agensi.io/skills/playwright-pro`

No upstream Python scripts, MCP integrations or paid runner files are vendored; the pack stays Markdown-only.
