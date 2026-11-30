---
name: role-engineering-evidence
description: Prove a code change under retries, permissions, offline states, slow queries, mobile lifecycle, performance load or data reconciliation. Use when an engineering role must produce reproducible failure and pass evidence instead of only describing the change. Do not use for product trade-offs or release sign-off.
version: "1.3.0"
license: MIT
compatibility: Designed for DSH Superagent role workers; Markdown-only, no scripts, no network access.
metadata:
  author: dsh-superagent
  source: self
  role-family: engineering
  evidence-level: L2
  adapted-from: "mattpocock/skills (diagnosing-bugs); CARL-Bouvet/agent-skills (backend-data-robustness); offline-sync; idempotency"
  last-reviewed: "2026-11-29"
---
# Role engineering evidence

A code change is not evidence. Evidence is the smallest reproducible observation that distinguishes the fixed behavior from the broken behavior. This playbook covers the failure modes that general coding skills usually leave implicit.

## 0. Build the failing loop before the fix

Do not start from a hypothesis. Start from one command that drives the real code path and asserts the user's exact symptom. The loop is ready only when it is **red-capable** (it fails on this bug, not merely runs without erroring), **repeatable** (same verdict across runs, or a pinned high reproduction rate for a flaky bug), and **narrow** (the smallest input, caller set and configuration that still fails).

Before the first run, record the state the loop depends on: repository root, branch or commit, build, dataset, device or runner, and environment variables. If one is unavailable, report the gap instead of running against a different state.

Once the loop is red, generate three to five falsifiable hypotheses before testing any of them. Change one variable at a time; each probe must map to a prediction, not to "log everything". Prefer a debugger or query plan over a wall of logs.

If a failing test is not reachable yet, build the loop in this order: failing test at the real seam → curl/HTTP script against a dev server → CLI fixture with a known-good output diff → headless browser asserting DOM, console and network → replay of a captured payload or trace → throwaway harness around the bug path → fuzz or property loop for "sometimes wrong" → `git bisect run` for a regression between two known states → differential run of old vs new. Tighten it until it is fast, deterministic and runnable unattended; a 30-second flaky loop is barely better than none. If no loop can be built, stop and ask for environment access, a captured artifact or temporary instrumentation instead of guessing. Redact secrets from every command, output and artifact you paste.

The regression test belongs at the seam where the real bug pattern occurs. If the only available seam is shallower than the production call chain, a passing test there is false confidence: record the missing seam as a finding. Remove every temporary probe before declaring done, and state the confirmed cause in the commit or handoff.

## 1. Idempotency and retries

For any write endpoint, answer four questions:

1. What is the idempotency key and who generates it?
2. What happens on a duplicate request after the first write committed?
3. What happens when the client retries after a timeout but the server committed?
4. How does an operator reconcile a stuck request?

Test at least three cases: same key twice, same key with different payload, and retry after a simulated timeout. The evidence is the response, the row count and the audit record, not the handler code.

Define the key's scope (per user, per order, per job), the payload fingerprint and the retention window. Same key with a different fingerprint must return a conflict, not silently overwrite. The key must live longer than the longest retry window, or a late retry will create a second write.

A retry without a bound is a loop. Record the maximum attempts, backoff, jitter and the terminal state. Retries must not duplicate side effects; if they can, the operation is not idempotent yet. Define the scope of the retry — one request, one job or the whole batch — because a retry that replays the batch can duplicate rows outside the caller's intent.

## 2. Permission denial and mobile lifecycle

For Android or iOS permissions, test the full state machine:

- first request, allow;
- first request, deny;
- deny twice, then "don't ask again" or permanent denial;
- permission revoked while the app is in the background;
- process death and restore.

The evidence is the state transition, the UI shown and the fallback action. "Added permission check" is not evidence.

For an ANR, capture the trace and the main-thread blocking stack. Record what the user did, how long the main thread was blocked, and which lifecycle callback was active. The fix must be verified on a cold start, a warm start and a low-memory run.

## 3. Offline, retry and sync

An offline feature is a consistency protocol, not a boolean. Define:

- which writes are queued locally;
- the order of replay and the sync cursor;
- the conflict rule when the server changed meanwhile, and who wins;
- tombstones for local deletes, so a replay does not resurrect them;
- queue compaction and duplicate suppression;
- the retry budget and the terminal "needs user action" state;
- the visible state while pending, failed or conflicted;
- how the user forces a sync or discards a local change.

Test airplane mode during a write, a server 5xx, a conflict, a delete followed by reconnect, and a successful reconnect. Evidence includes the local queue, the server record and the UI state after sync.

## 4. Query plans and data reconciliation

For a slow query, run the query plan and record the scan type, rows examined, join order and the actual latency. An index recommendation without a before/after plan is a guess.

For reconciliation, define the key, the expected cardinality and the tolerance. Run the check as a query that returns only mismatches; zero rows is the pass condition. Record the window, the segment and the variance, so a later reader can reproduce the number.

When joining tables, state the grain before the join. Deduplicate explicitly and show the row count before and after. A metric without a definition, window and segment is not a metric.

## 5. Performance experiments

A performance claim needs a baseline, a change, and a re-measure under the same conditions. Record:

- device or runner, build, dataset and cache state;
- the metric and its unit;
- the baseline value and the frame or request distribution, not only the average;
- the variance or confidence interval;
- the regression threshold that would reject the change.

For rendering, report frame time and the slowest frames, not only frames per second. For startup, report cold and warm starts separately. An experiment that cannot be repeated is an anecdote.

## 6. Batch and long-running jobs

- **Test at target scale, not toy scale.** Run a sample at the real order of magnitude; throughput at N=1 does not extrapolate past saturation.
- **Canary one unit.** Before the full batch, run one unit with a stated time budget and abort criterion; do not chain the rest until it passes.
- **Make the wrapper restart-safe.** Use a non-blocking lock, a persistent append-only `DONE/FAILED <unit>` checkpoint, a per-command timeout, bounded retries and a heartbeat. Clean up on exit.
- **Partial failure is not success.** Emit a machine-readable `FAILED` line and a non-zero exit; define the abort threshold before the run.
- **Validate the output, not just the absence of an exception.** Check count, size and schema; a well-formed but empty or truncated run still fails.
- **Probes and breakers.** Liveness means "the process is alive", not "every dependency is up"; report dependency state from cache, use a circuit breaker per target, and apply backpressure instead of silently dropping work.

## 7. Contract and regression evidence

For an API change, write the contract: request, response, error codes, idempotency and compatibility. Add a contract test that fails when either side changes shape.

Every fix needs a regression test that failed before and passes after. Keep the failing output as evidence. If the test cannot fail, it does not protect the behavior.

## 8. Gotchas

- **A test that passes before the fix is not a regression test.** Keep the red output from the pre-fix run.
- **A retry without a terminal state is an infinite loop.** Bound attempts, backoff and the final failure state.
- **An index recommendation without a before/after plan is a guess.** Record scan type, rows examined and latency.
- **A green offline sync without a conflict case is only the happy path.** Test server-changed, local-changed and both-changed.
- **An average latency without p95 or p99 hides the tail.** Report the distribution and the slowest requests.
- **A mock that replaces the failure path proves nothing about production.** Exercise the real seam or say it was not exercised.

## 9. Delivery checklist

- [ ] one red-capable loop reproduces the exact symptom before the fix;
- [ ] duplicate request tested with the same and a different payload;
- [ ] permission denial and permanent denial tested;
- [ ] ANR trace captured and the blocking stack identified;
- [ ] offline queue, conflict and reconnect tested;
- [ ] query plan recorded before and after the index change;
- [ ] reconciliation query returns zero mismatches;
- [ ] the state (repo root, branch or commit, build, dataset, runner) is recorded;
- [ ] baseline, change and re-measure use the same conditions;
- [ ] the original failing loop is re-run after the fix and now passes;
- [ ] a batch or long job is tested at target scale with a canary and an abort threshold;
- [ ] the long job has a lock, checkpoint, timeout, heartbeat and explicit failure signal;
- [ ] contract test and regression test both fail before the fix;
- [ ] the hand-in carries a `根因：` line and a `回归用例：` line, or states which one is missing and why.

## 10. Output contract

Return: **Loop** (one command and its red output), **Hypotheses** (ranked, falsifiable), **Probes** (one variable each), **Fix**, **Regression evidence** (seam, failing output, passing output), **Before/after** (same conditions), **Residual risk**. Attach exact commands and outputs; do not replace them with a narrative.

Two lines are machine-read and must appear verbatim, each on its own line, when the ticket is a rework:

```
根因：<the confirmed cause, one sentence>
回归用例：<the command that now fails on the old code and passes on the new one, plus what it asserts>
```

A defect cannot be closed without both lines. A green QA run alone does not close it: the orchestrator keeps the
defect in `verification` and the QA/release gate keeps refusing until the cause and the regression case are on
record. If the fixer cannot state a cause, name what is blocking and what evidence is missing, and leave the defect owed;
never write `未确认`/`无`/`TODO` to get past the check.

## Attribution

The diagnosis loop is adapted from Matt Pocock's `diagnosing-bugs` skill (MIT): red-capable feedback loop, repro/minimise, ranked falsifiable hypotheses, correct seam, regression test, cleanup. Batch and long-running-job rules are adapted from `backend-data-robustness` (MIT). Offline and idempotency fields were cross-checked against `offline-sync` and `idempotency`.

- `https://github.com/mattpocock/skills/tree/main/skills/engineering/diagnosing-bugs`
- `https://github.com/CARL-Bouvet/agent-skills/tree/main/backend-data-robustness`
- `https://www.claudeatlas.com/skills/makifbaysal/offline-sync/`
- `https://clawhub-skills.com/skills/idempotency`

No upstream scripts, harnesses or runner files are vendored; the pack stays Markdown-only.
