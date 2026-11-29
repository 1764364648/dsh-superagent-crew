---
name: role-planning-evidence
description: Turn an ambiguous product, delivery, research or architecture request into auditable commitments. Use when a role must produce a PRD, delivery plan, research conclusion or architecture decision with milestones, owners, dependencies and exit evidence. Do not use for pure code execution or QA sign-off.
version: "1.2.0"
license: MIT
compatibility: Designed for DSH Superagent role workers; Markdown-only, no scripts, no network access.
metadata:
  author: dsh-superagent
  source: self
  role-family: planning
  evidence-level: L2
  adapted-from: "mattpocock/skills (grill-me, grill-with-docs); see Attribution"
  last-reviewed: "2026-11-29"
---
# Role planning evidence

A plan is not a list of intentions. It is a set of commitments with owners, triggers, dependencies and a way to tell whether the promise was kept. Use this playbook before writing a PRD, delivery plan, research conclusion or architecture decision.

## 0. Map the decision tree before the document

Before writing a plan, separate **facts** from **decisions**. A fact can be settled by reading the code, the contract, the data or the public source; a decision needs an owner and a trade-off. Do not ask a human what the repository can answer.

Lay out the decisions as a tree: the goal is the root; each choice opens the choices that depend on it. Work only on the current frontier — the decisions whose prerequisites are already settled. Do not ask a downstream question while its upstream decision is still open.

When a human is available, ask one question at a time and give a recommended answer, so a "yes" can close the branch. When the role is running autonomously, do not fake an interview: write the open decisions into the handoff with owner, deadline and the fact or experiment that would close each one.

### 0.1 Question order and domain language

Ask in this order, because later answers depend on earlier ones: **domain terms → data model → boundaries and contracts → scope edges → sequencing**.

If a term is fuzzy, overloaded or used for two different things, stop and define one canonical term. Record it in a short glossary and use the same word in the plan, the code and the tests. "Account" doing three jobs is a planning defect, not a wording preference.

Record an ADR only when all three are true: the decision is hard to reverse, it would be surprising without context, and it came from a real trade-off. The ADR states context, options, decision, consequences and reversal cost. Do not write an ADR for every small choice.

Stop grilling when every branch has been visited and every open decision has an owner or a closing fact. Do not stop because time is up or because the plan sounds plausible.

## 1. Start from the decision, not the template

Write one sentence that names the decision the reader must make. Example: "Approve the export feature for Android 8+, with redaction before disk write." If the sentence needs two decisions, split the work.

For every claim, record:

- the source or observation that produced it;
- the assumption that could invalidate it;
- the person who owns the next action.

An item without an owner is a wish, not a commitment.

## 2. Milestones, owners, dependencies

Build a milestone table with four columns: milestone, owner, dependency, exit evidence.

- A milestone is a state another person can inspect: "diff reviewed", "migration replayed on a copy", not "work started".
- The owner is one named role, never a team.
- A dependency names the upstream artifact and the role that owes it. If the dependency is outside the team, name the escalation path.
- Exit evidence is the command output, review record, screenshot, query result or signed gate that proves the milestone is done.

A delivery commitment must include scope, date, capacity assumption and the condition that would force a re-plan. "Two engineers for six working days, assuming the payment sandbox is available; if it is not, the date moves to the next window" is a commitment. "We will try" is not.

## 3. Trade-offs and research conclusions

When comparing options, use the same dimensions for each: user impact, implementation cost, operational risk, reversibility and evidence quality. State the trade-off explicitly: what is gained, what is paid, and which option is rejected.

Research must show the call chain or data flow that supports the conclusion, not just a file list. For a login issue, trace the entry point, the handlers, the state change and the persistence boundary. Mark each hop with a file path and a line range when possible.

End with a recommendation, the confidence level and the observation that would change the recommendation.

## 4. Failure modes and triggers

Run a pre-mortem before the plan is approved. For each failure mode, record:

- the trigger: the observable condition that starts the failure;
- the impact: who is affected and how badly;
- the mitigation: the preventive action already planned;
- the contingency: the rollback or fallback if prevention fails;
- the owner who watches the trigger.

Good triggers are measurable: "p95 latency above 800 ms for ten minutes", "migration leaves more than 0.1% orphan rows", "crash-free sessions drop below 99.5%". "Something goes wrong" is not a trigger.

## 5. Migration and compatibility

For any migration, write the forward path and the rollback path as separate sequences. Include:

- the old and new contract, and which clients can still call the old one;
- the data backfill order and the validation query;
- the point of no return;
- the rollback trigger and the person authorized to pull it.

Compatibility claims need a matrix: platform or client version, expected behavior, actual evidence. A claim without a tested row is an assumption.

## 6. Gotchas

- **A team owner is not an owner.** "Backend team" cannot be asked to decide; name the role that answers.
- **"PR merged" is not exit evidence.** Name the command, query, screenshot or signed gate that proves the promised state.
- **A date without a capacity assumption is fiction.** State the people, days and prerequisite that make the date possible.
- **A migration without a point of no return is a wish.** Write the exact step after which rollback stops being cheap.
- **A question the repository can answer wastes the only human in the loop.** Read the code, contract or data first.
- **A dependency without an escalation path blocks silently.** Name who acts when the upstream role misses its date.

## 7. Handoff checklist

Before handing the plan to another role, confirm:

- [ ] every milestone has one owner and one exit evidence;
- [ ] open decisions sit on the current frontier, not ahead of an unsettled prerequisite;
- [ ] every dependency has an upstream artifact and an escalation path;
- [ ] every risk has a trigger, impact, mitigation and owner;
- [ ] every option comparison uses the same dimensions and names the rejected option;
- [ ] every migration has a rollback path and a point of no return;
- [ ] the next step is written as an action with a date and an owner.

If a row cannot be filled, write "unknown" and the experiment that will resolve it. Do not invent a number to make the table look complete.

## 8. Output contract

Return one Markdown artifact with these sections, in this order: **Decision**, **Glossary** (only terms that were ambiguous), **Commitments** (the milestone table), **Open decisions** (owner, deadline, closing fact), **Risks** (trigger, impact, owner), **Next action** (one action, one owner, one date). Do not return a prose essay when the reader needs a table.

## Attribution

The interview discipline, depth-first decision tree, codebase-first questioning, glossary and ADR rules are adapted from Matt Pocock's `grill-me`, `grill-with-docs` and `grilling` skills (MIT):

- `https://github.com/mattpocock/skills/tree/main/skills/productivity/grill-me`
- `https://github.com/mattpocock/skills/tree/main/skills/engineering/grill-with-docs`

The upstream skills are user-invoked and interactive; this pack rewrites them for an autonomous role worker that must write open decisions into a handoff instead of pretending to interview a human. No upstream scripts or files are vendored.
