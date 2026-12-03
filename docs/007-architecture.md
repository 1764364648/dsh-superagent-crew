# 007 Architecture

*本篇按本仓库实际实现核对；与上游官方文档的差异见文末「本仓库的实现差异」。*

*Last verified: 2026-12-02*

This is the developer guide to the implementation. It maps the concepts in [001 Domain model](001-domain.md) through [006 Deployment](006-deployment.md), plus project verification and optional model independence, to classes, interfaces and files. Start with the runtime and Engine, then use the module and test tables as a code index.

## Core classes and glue

Core classes own domain concepts and external boundaries behind small interfaces. Glue translates tool arguments, HTTP requests, Source payloads and DeepSeek Harness events into calls to those classes, then turns results into cards, views and messages.

```mermaid
flowchart TB
  plugins[Source plugins] -->|SourceContext| engine
  tools[Session tools] --> engine
  http[Management routes] --> engine
  engine[Engine] -->|Repositories| store[Store]
  engine -->|Policy| policy[Policy]
  engine -->|SourceScope| registry[SourceRegistry]
  engine -->|Assessor| assessor[MasterAssessor]
  engine -->|Executor| executor[DshExecutor]
  assessor -->|decide| engine
  engine -->|Outbox| outbox[Outbox]
  executor -->|assignmentStarted, inputsDelivered, report| engine
  settings[Settings] -->|policyChanged| engine
  assessor & executor & sessions[Sessions] & outbox -->|enqueue| effects[Effects]
  effects --> store
```

`Runtime` (`src/app/runtime.ts`) constructs the application, supplies dependencies, and owns startup and shutdown. `Engine` constructs its own internal parts. The Executor and Assessor call back into the Engine, so Runtime gives them getters rather than requiring construction in a circular order.

### Runtime

`Runtime` is the composition root; it contains no domain rules. Its constructor locks the state directory, opens the Store and builds each component. If construction fails, it closes the Store and releases the lock.

Startup registers management routes and runs Setup. After setup resolves, it installs Session and Executor hooks, ensures the main Session exists, starts Policy syncs, resumes interrupted Assignments, and starts passes and effects. `ready` marks completion of startup.

Once Setup resolves, Runtime also adds the `chat` sender row to Policy when an older settings file lacks it, so a chat chief of staff is admitted without a person editing Policy first.

### Chat chief of staff

With `chatRouter.enabled` on, Sessions turns each newly created ordinary main chat into a chief of staff (`bindChat` in `src/app/sessions.ts`): it registers `chat_dispatch`, `chat_project`, `chat_status`, `chat_answer` and `chat_followup`, appends `CHAT_ROUTER_PROMPT`, and restricts the chat to the tools `allowedChatTools` keeps, with a per-call guard over the same list. Existing chats are untouched. `chat_dispatch` writes one Trigger per task on the `chat:<session>` Thread with the virtual `chat` sender, and Runtime accepts it at once (`explicitRouted`) rather than assessing it. `chat_project` is the only chat path into project creation: `action="plan"` asks the project-manager model for the seats and employees through `proposeStaffing`, then saves the project without starting it; `action="order"` records the person's explicit implementation sequence before any implementation stage starts; `action="start"` starts only the ready item after the person confirms the roster, and refuses a multi-implementation project whose order is still undeclared. The Ticket's id is remembered for the chat, and when it ends Runtime sends one `briefOf(...)` message back; the full report stays in the worker Session. The mapping lives in memory, so a Ticket that ends after a restart sends no brief.

Named team roles (`chatRouter.team.roles`, at most 8) let a dispatch name a role by id. The role id travels on the Trigger's meta, never on the Ticket; an unknown id fails the tool call instead of falling back to a default worker. The worker Session reads the role from its Trigger: its instruction is appended to the system prompt and its model replaces `executor.model`. An empty roster keeps dispatch exactly as it was.

`chatRouter.worker` controls the workers a chat dispatches. `preset` (`dsh-superagent-worker` or `standard`) travels on the Trigger's meta and is the agent preset its new Session is created with; unknown values fall back to the bundle's executor preset, and a preset selected by hand in DSH is put back. `maxParallel` (1–8, default 3) is enforced before a Trigger is created: the dispatch fails and names the open tickets once the chat has that many, while the global `executor.maxWorkers` slots still apply on top. `chatRouter.reply.onProgress` makes `ChatProgress` (`src/app/chat-progress.ts`) relay each worker report to the chat as one line of at most 200 characters: the first report it sees and each later change of state or timestamp. It reads the setting on every five-second tick and keeps no durable state, so a restart has nothing to replay.

The panel offers the `custom` preset as tool groups (`read`, `command`, `write`, `web`, `delegation`, `misc`); the saved value is still the flat `tools.allow` list, so a group is a shorthand for its names, and names outside any group stay editable by hand.

Every dispatch also writes a durable `chat-link:` record before a worker runs. On start, `restoreChatLinks` reloads them, rebuilds one from a chat Trigger's `chatTicket`/`session` meta if a crash landed between ticket creation and the write, and retries an ended ticket's brief that was never marked sent. A follow-up (`chat_followup`, or the ticket page's box) attaches a human Trigger to the same ticket instead of dispatching a duplicate; an ended ticket resumes under its original Mandate, so the worker keeps its Session, worktree and branch. When a chat ticket ends, `captureChatReview` runs `git diff` against the worktree's merge-base (commits plus uncommitted edits), stores the review under `chat-review:`, and the ticket page shows the stat and loads the patch on demand; its follow-up box sends comments back to that same worker. The verify command stays a per-deployment choice: `Verification` is real whenever `executor.verify` is non-empty, and empty simply means the gate is off rather than a missing feature.

Verification runs in the worker's shell (`verifyShell`): `orchestrator_verify` records a receipt keyed by the Ticket, and `orchestrator_report(ready)` refuses without one that still matches the Assignment, the request set and the repository state.

Shutdown cancels turns, waits for passes, effects and agents, restores the process environment, closes the Store and releases the lock. Source plugins inject Runtime as the `orchestrator` service through the narrow `SourceHost` interface.

| Part | Module | Does |
| --- | --- | --- |
| Setup | `src/app/setup.ts` | Resolves the repository and the accounts by probing their CLIs the way worker shells run them, writes and applies the workers' environment and command shims, and keeps the setup problems; Settings checks a changed account through it, and restarts through it, which runs setup again |
| Passes | `src/app/passes.ts` | One pass at a time, every two seconds and whenever a command asks: the due effects, then `Engine.evaluateDue`; a Source's Trigger reaches the Engine through it |
| Outbox | `src/app/outbox.ts` | The Engine's `Outbox` port, and the only writer of the receipts: `send` keeps a message's receipt and queues its `reply` effect in one transaction, and the effect's handler sends it through `SourceRegistry.send`; a message waits while its Source is off, and is dropped when the conversation is gone or not listened to |
| Notices | `src/app/notices.ts` | Converts domain events and worker activity into main-Session messages. `eventNotice` handles domain notices; `reportRelay` forwards questions immediately, keeps ordinary progress on its Ticket, and relays other reports; `followupRelay` names the Tickets that own a human follow-up. Relays arriving during a turn are delivered together at its next step through the DeepSeek Harness inbox |

### Engine

`Engine` (`src/core/engine.ts`) is the only writer of Triggers, Threads, Decisions, Tickets and Assignments. It receives these ports from `src/core/ports.ts`: `Repositories`, a current-Policy getter, `SourceScope`, `Assessor`, `Executor` and `Outbox`. Optional dependencies are `prepareTicket`, `now` and `emit`.

All Engine methods are synchronous. Each command changes its aggregates in one transaction. `evaluateDue` uses a separate transaction for each Eval or Ticket it changes. Ports enqueue external work inside the transaction; adapters perform it after commit. Invalid requests throw `UserError`.

The Engine exposes one entry point and delegates to five internal parts. It owns each command's transaction. Commands spanning parts, such as `attach`, `evaluateDue` and `policyChanged`, call the parts in sequence.

Each part extends `EnginePart` (`src/core/part.ts`), which provides options and shared reads. Dependencies between the parts flow in one direction:

| Part | Responsibility | Depends on |
| --- | --- | --- |
| `Intake` | A Source's Trigger: stored once with its disposition, recorded on its Threads and their correlations, fanned out to the subscribed Tickets and, unless it is a person's message that reached one, queued for Eval on its primary Thread | Tickets |
| `Evals` | The Evals of Threads: batching, the gate's strength, actor and basis with the Trigger that gave them (`primary`), the deadline from the candidate's delivery and its shift by a pause, the requeue of an expired Eval, candidates, replays and hand-backs, the requeue on a Policy change, and the Decision each ends with: accept, stop, ignore or unavailable | Tickets |
| `Tickets` | The Ticket lifecycle: creation from an accept with its Mandate, Subscriptions and first Assignment, the Threads it follows and their closes (`followsDone`), attached Threads and Threads followed for context, Inputs and notes, resume and the messages a resume refuses, retry, restart, stop and end, the Subscriptions it drops, and the notice of a Policy change to the Tickets it bears on | Replies |
| `Assignments` | What the Executor and its workers report: an Assignment started, Inputs reached it or failed to, a restart interrupted it, and a worker's Report with its question for a person | Tickets, Replies |
| `Replies` | Channel writes through the `Outbox`: the acknowledgement, the answer, the result and the attention message, each by the rule that allows it | Nothing |

Commands use imperative names such as `stopTicket`; facts reported by adapters use past-tense names such as `assignmentStarted`. The query `candidate` uses a noun.

Callers receive only their role's `Pick` of the Engine: `EngineForSources`, `EngineForMainSession`, `EngineForPeople`, `EngineForSettings` or `EngineForExecutor`.

| Role | Method | Effect |
| --- | --- | --- |
| Sources | `receive(trigger)` | Stores a Trigger once and answers `stored`, `duplicate`, or `filtered` when no Source receives it; fans it out to the Tickets subscribed to its Threads, where a person's message resumes an ended Ticket at once unless processing is paused, and queues it for Eval on its primary Thread, unless it is a person's message that reached a Ticket, which stays that Ticket's |
| Sources | `bindThread(ticketId, thread, own)` | Makes an open Ticket follow one of the Source's Threads, such as a pull request's, `own` when the Ticket opened it; a closed Thread bound again is open again. The Threads' closes, not a `ready` Report, end the Ticket |
| Sources | `threadClosed(thread, outcome, at)` | A Thread closed: each open Ticket that follows it records the close, and ends once it is done with the Threads it follows (`followsDone`): no Thread it opened is open, or, when it opened none, every Thread it follows closed. It ends `merged` or `closed` as the latest of those closes did, unless work resumed after the close has not reported `ready`, or its Executor took up, by acknowledging or answering it, a person's follow-up it decides after its latest Report other than `progress`, or the end of its last turn; a `dropped` Report then ends it as the close did |
| Main Session | `candidate(triggerId)` | The Eval that holds a Trigger, as its assessor sees it |
| Main Session | `candidateDelivered(evalId)` | The Eval's candidate reached the main Session: its deadline counts from now |
| Main Session | `decide(triggerId, outcome)` | Records an Eval Decision, or a direct Decision for an explicit request. Accept creates the Ticket, Mandate, Assignment, Subscriptions and acknowledgement atomically. An inferred candidate ignored from its card records `ignoredFromCard` before the supplied reason. While `followupOwners` still owns a human follow-up, only stop is allowed |
| Main Session | `attach(ticketId, triggerId, note?)` | Routes a Trigger to a Ticket it points at, whose Executor then decides it as a follow-up, and ends the Eval that holds it, whose other Triggers wait for a fresh Eval; an ended Ticket resumes under its Mandate at once unless processing is paused. A follow-up an Executor still decides is refused, as is one routed back to the Ticket that handed it back |
| Main Session | `requestStatus(ticketId)` | Asks a waiting Executor Session for its status, and answers whether it asked |
| Main Session | `note(ticketId, text)` | Gives a Ticket's Executor a fact from other work as a text Input, which grants nothing |
| Main Session, Executor | `reply(request)` | Queues a message for the Channel its purpose names: `acknowledgement`, `answer`, `result` or `attention` |
| People | `stopTicket(ticketId, reason?)` | A person's stop, which withdraws the Mandate |
| People | `retryTicket(ticketId)` | Ends the stalled Assignment of a Ticket that waits for a person after a `failed` or `blocked` Report, or whose Input delivery failed (`canRetry`), and starts a new one |
| People | `reevaluate(triggerId)` | Queues a stored Trigger for a fresh Eval |
| People | `unsubscribe(thread)` | Drops every Subscription on a Thread, and the Tickets that followed it follow it no more; each keeps deciding the follow-ups it received there |
| People | `dismiss(decisionId)` | Dismisses the problem an `unavailable` Decision shows, which the Decision records |
| Executor | `assignmentStarted(ticketId, assignmentId)` | An Assignment runs; its waiting Inputs go out |
| Executor | `inputsDelivered(ticketId, assignmentId, inputIds)` | Inputs reached the Assignment's Executor Session, where each waits for a step to take it |
| Executor | `inputsRead(ticketId, inputIds)` | The Executor Session took the messages that carry these Inputs into its history (a `user/message` Session event), from which its model has them; a step that claimed them and was cancelled or failed before does not count. Each counts as read once a Report or the end of a turn follows, also after a restart, and its Ticket's end does not let go of it; an Input delivered before reads were recorded counts as read once a Report or the end of a turn followed its delivery |
| Executor | `turnEnded(ticketId, assignmentId)` | A turn of the Executor Session ended, also after a Report, once nothing runs for it in the background or as it hands off to a person. What a step took before, it read (`inputsRead`) |
| Executor | `deliveryFailed(ticketId, assignmentId, error)` | Delivering Inputs failed; the Ticket shows it until a delivery succeeds, a new Assignment starts or the Ticket ends |
| Executor | `report(ticketId, report)` | Records a Report and its question for a person; `dropped` ends the Ticket, and `ready` completes one that follows no Thread, and ends one done with the Threads it follows as they ended |
| Executor | `markUnrelated(ticketId, thread, reason)` | Drops only that Ticket's Subscription to an attached Thread it found unrelated, and hands back, with the reason, the follow-ups there that the Ticket decides |
| Executor | `followForContext(ticketId, thread)` | Subscribes an open Ticket to a related Thread for context: its messages reach the Ticket but lend it no follow-up strength and do not resume it |
| Executor | `handback(ticketId, triggerId, reason)` | Records that the Ticket hands back a Trigger that reached it, with the reason its candidate carries, and queues it for a fresh Eval once no other Ticket decides it, if this Ticket did; it answers whether it queued it. A Ticket hands back each Trigger once and keeps its Subscription |
| Executor | `assignmentInterrupted(ticketId, assignmentId)` | An Assignment was running when the host stopped: one interrupted mid-work, or one that received an Input after its latest Report, resumes in place under the same Assignment and worker Session with a recovery note and the Inputs delivered to it that its Executor Session did not take; one that had reported since keeps its Session. The DshExecutor reports each at start (`resume`), oldest Ticket first, and queues again a launch that waits |
| Passes | `evaluateDue()` | Unless processing is paused: starts the Evals of the Threads whose queued Triggers wait, one per Thread with the Triggers queued meanwhile as one batch; queues the Triggers of an Eval past its deadline again, twice in a row, and records it `unavailable` the third time; and resumes the ended Tickets a person's message reached during a pause, if their Mandates still hold. An Eval whose candidate has not reached the main Session does not expire. While processing is paused, no Eval expires, and once it resumes each deadline moves later by the pause's length |
| Settings | `policyChanged(from, to, effects)` | Tells each live Ticket the change bears on how (`policyEffects` in `src/policy.ts`: a rule it was accepted under changed or no longer applies, its requester may no longer start work, or proactive work is no longer accepted), and restarts the Evals in progress under the new version |

The Engine keeps batching, authorization, fan-out, resume and attention lifecycle rules private. Several shared predicates make these rules consistent:

- `waitsForPerson` (`src/core/model.ts`): the latest Assignment reported `blocked` or `failed`, and no human message has arrived since. Automatic Inputs and failed launches remain held while this is true.
- `followupOwners`: the Tickets still responsible for a human follow-up received on their own Threads. A Ticket can be live or ended without a human stop and waiting to resume. Handing back the message ends that ownership.
- `settled`: a Decision resolved the request; stop, unavailable, routed and refused-stop Decisions do not count.
- `ticketStage` (`src/core/stage.ts`): implements the stage table in [003 Execution](003-execution.md).

When a Ticket ends, unread follow-ups return to Eval unless another Ticket still owns them or another disposition settled them. Acknowledged, answered and handed-back messages are excluded. For older records without acknowledgement dispositions, the outbox receipt supplies that fact. A final Report also covers messages waiting when the Assignment began, including the message that resumed it. The message that stopped a Ticket is not automatically re-evaluated.

After a change, the Engine emits an event from `DomainEvents` in `src/core/ports.ts`:

`trigger.received`, `eval.started`, `decision.recorded`, `ticket.created`, `ticket.resumed`, `ticket.ended`, `assignment.started`, `assignment.ended`, `thread.subscribed`, `thread.unsubscribed`, `trigger.requeued`, or `policy.changed`.

Runtime turns `ticket.ended`, `trigger.requeued` and `thread.unsubscribed` into notices. A human `trigger.received` delivered to Tickets becomes a follow-up relay. `pullEndNotices` sends one chat notice, using a stable id, when a Ticket ends merged or closed. Other events currently have no consumer.

### Model

`src/core/model.ts` holds the domain types, and `src/core/stage.ts` the Ticket stages. A Decision records why as `reason`, a list of `Reason`s (`src/core/reasons.ts`): each a `code` with its `values` and, for one Trigger of a batch, its `triggerId`.

The core's codes, such as `timeout`, `policyChanged`, `routed` and `startedTicket`, are `REASONS`, with the English that agents read through `reasonText`; a gate or a Source scope gives its own, such as `not_a_member`; and `said` carries words an assessor or a person wrote. The panel words each code by `reason.<code>`, and a Trigger a Source filtered records the Source's code the same way.

A Ticket keeps each fact once. It is open while it has no `ended`, which records when, by whom, why and with what outcome it ended; what it last said is its latest Assignment Report (`latestReport`); and its Executor Session is named after it (`workerSessionId` in `src/executor/dsh.ts`).

Its fields are typed: `origin`, the admissible Trigger that gave its Eval's batch its strength and the batch itself (`triggerId`, `triggerIds`); `execution`, what the Executor chose (`name`, `directory` and `assignment`); `delivery`, the last failed Input delivery (`error`, `at`), until a delivery succeeds, a new Assignment starts or the Ticket ends; and `follows`, the Threads a Source made it follow, each `{thread, own, closed?}`: `own` when the Ticket opened it, and `closed` with `at` and `outcome` once it closed. Tickets alone writes `follows`; the GitHub Source reads its pull requests with `pullsOf`, `pullRefsOf` and `pullOf` (`src/sources/github-pull.ts`). GitHub Threads are repository-scoped on an account-wide binding: the default repository keeps `github:<number>`, any other repository is `github:<owner/name>#<number>`, and default-branch CI is `github:ci:<branch>` or `github:ci:<owner/name>#<branch>`. A legacy `github:<number>` Thread with no repository in its meta recovers the repository from its stored `url`, so an account-only binding can still poll it. The matching KV cursor, stream, CI and retry keys carry the repository, so the same number in two repositories never overwrites the other.

An Input that carries a Trigger records whether a person wrote it, which `waitsForPerson` reads. A Thread also lists in `context` the subscribed Tickets that follow it only for context, and counts in `expired` the Evals of its queued Triggers that expired in a row; an Evaluation records its `primary` Trigger and when its candidate was `delivered`.

A Trigger's disposition records the Tickets it reached, by fan-out or attachment, a person's requeue, each Ticket that handed it back, with the reason, and each Ticket whose Executor acknowledged or answered it.

A Mandate's `basis` (`MandateBasis`) records how the gate admitted its Trigger. Revalidation reads the receiving `source`, `scope` and `row`, the listed `sender`, matched `rules`, and `via`:

| `via` | Admission basis |
| --- | --- |
| `addressed` | An allowed sender addressed the agent |
| `followup` | A message arrived on a Thread with Tickets |
| `admission` | An admission-table cell; `observation` marks an inferred candidate |
| `bot` | A listed bot produced an inferred candidate |

Trigger and Thread `meta` belong to the Source. The core does not interpret them.

### Policy

`src/policy.ts` defines settings schemas, authorization and assessment rules. `settingsPolicy(settings, scope)` returns a fresh, stateless `Policy` on each use:

- `version`, `paused` and `evalTimeoutMs` describe its current state.
- `gate(trigger, thread, tickets)` returns admission strength and basis.
- `revalidate(mandate)` checks whether an existing Mandate still holds.
- `admitsInferred(rules)` permits proactive acceptance only in auto mode with enabled matching rules.

`assessmentOutcome(assessment, settings, strength)` converts the model's assessment to an Engine outcome. It requires a judgement for every enabled rule, settled direction, a matching rule and evidence of intent. Outside auto mode, an inferred accept becomes a “would accept” record.

`policyEffects(tickets, old, now, scope)` identifies which open Tickets a change affects and how. `Engine.policyChanged` notifies only those Tickets. `policyVersion` hashes rules, accept mode and the Sources' Policy parts, including bot lists.

### Store

`Store` (`src/app/store.ts`) owns one SQLite database. Runtime acquires the directory lock before opening it, preventing a second process from migrating or writing the same state.

Its interfaces are grouped by purpose:

- **Domain repositories:** `atomic`, plus `triggers`, `threads`, `tickets` and `decisions`, each with `get`, `save` and list queries. Indexed working sets are `threads.active()`, `tickets.open()`, `tickets.active()` and `read.subscribedThreads`.
- **Read queries:** `read` serves views, tools and Source polls through methods such as `threadTriggers`, `triggerStats`, `search` and `droppedReplies`. These methods never write.
- **Source metadata:** `threads.describe` and `threads.patchMeta` update Source-owned Thread metadata.
- **Settings:** `settings`, `saveSettings`, `blockRevision` and `settingsHistory`. Settings and prompts use numbered `Versions` (`src/app/versions.ts`).
- **Outbox receipts:** `replyStatus` and `receipts`, written only by Outbox. Receipt operations are `get`, `waiting`, `behind`, `add`, `settle` and `withdraw`. `behind` checks whether an earlier message for the same Ticket and conversation is waiting with fewer than three failures. A withdrawn message settles with `channelGone` or `channelIgnored`. Read queries expose failed and dropped replies through `failingReplies`, `droppedReplies` and `droppedSince`.
- **Typed key-value records:** `get`, `set`, `delete` and `keys`, using entries from `KV`.

`afterCommit` runs an action only after the transaction commits, never after rollback. Runtime reads records in their stored shape; the schema 11 migration converts older supported records at startup.

### Effects

`Effects` (`src/app/effects.ts`) is the durable side-effect queue. A command calls `enqueue(kind, key, payload)` inside its transaction; execution begins only after commit.

Each kind/key pair has one row. Enqueuing the same waiting key replaces its payload and makes it due immediately without changing queue order. `handle(kind, run, options)` registers one handler per kind. It processes due rows oldest first, up to the concurrency limit.

Failures retry with exponential backoff. Throwing `Later` defers work without counting a failure, for example when no worker slot is available. `start` begins processing after setup, `drain` stops it during shutdown while preserving pending rows, and `pending`/`idle` expose queue state.

| Kind | Handler | Does | At once | Retry |
| --- | --- | --- | --- | --- |
| `assessment` | MasterAssessor | Steers an Eval's candidate card into the main Session's turn, then tells the Engine it was delivered, which starts the Eval's deadline | 4, none while paused | 2 s doubling to 60 s |
| `launch` | DshExecutor | Launches a pending Assignment: prepare command, Executor Session, assignment message | The free worker slots, none while paused | A passing failure of the model provider or the network runs again after 5 s doubling to 300 s, three times; any other failure, and a failed prepare command, fails its Ticket. One held by a pause or by full worker slots tries again after 5 s |
| `delivery` | DshExecutor | Hands a Ticket's waiting Inputs to its running Assignment, in order | 4, none while paused | 2 s doubling to 60 s; one that waits for a worker slot tries again after 2 s |
| `relay` | Sessions | Steers a worker's report or question, or a person's follow-up, into the main Session's turn | 1, in queue order | 2 s doubling to 60 s |
| `notice` | Sessions | Injects a notice into the main Session without waking it | 1, in queue order | 2 s doubling to 60 s |
| `reply` | Outbox | Sends a message for a Channel through its Source, after the earlier messages of its Ticket to its conversation that have not failed three times; withdrawing the message cancels it | 1, none while paused | 5 s doubling to 300 s; one whose Source is off, or behind an earlier message, tries again after 5 s |

Each kind has a health entry under its name. It reports an error once one of its effects failed three times in a row, except `delivery`, whose failures show on their Ticket instead. Relays keep their order, and so do notices; a failed one holds back the later ones of its kind.

### Sources

Sources extend the host through `SourceKind`, defined in `src/sources/kind.ts`. A kind declares its identity, title, description, configuration `schema` and `fields`, derived `facts`, and `health` entries. Optional behavior includes `scope`, a `channel` (`allowed`, `send`, `link`), `threadContext`, `find`, `policy`, `environment` and `refreshLabels`.

`SourceRegistry` (`registry.ts`) owns registered kinds and stored instances, and implements the Engine's `SourceScope`. Registration claims health entries on `HealthBoard`; duplicate claims and reserved `sync:` names are refused. A SourceContext writes only through its registration's claimed entries, so reports after unregistration do nothing.

Registry configuration methods include `kind`, `instances`, `instance`, `validate`, `validatePolicy`, `policyPart`, `channelAllowed`, `declarations`, `environments`, `find` and `scope`. `find` asks each kind that supports search.

Generic code accesses Source behavior through the registry. `send(message, commands)` calls the kind's Channel and returns `sent`, `gone` or `waiting` if the kind is not installed. `link` resolves its Channel link. `threadContext` pairs a kind's reader with its configuration, or returns nothing when the kind has no reader. Invalid stored configuration disables the instance.

Plugins receive `SourceHost`: the registry and `context(kind)`. The kind itself uses a narrower `SourceContext`, built by `sourceContextOf` in `src/app/source-context.ts`.

That context supplies deployment and commands, setup readiness (`ready`, `configured`, `problem`), configuration, `receive`, `atomic`, and typed `state`. It also exposes Thread reads and metadata writes, Ticket reads and binding/closure commands, Trigger reads, `notify` through Outbox, and `report` for declared health entries.

### DshExecutor

`DshExecutor` (`src/executor/dsh.ts`) provides one Session and directory per Ticket. `start` and `deliver` enqueue `launch` and `delivery` effects. `stop` cancels the turn through `Store.afterCommit`, so a rolled-back end does not stop the worker.

`prepare(ticket, outcome)` supplies the Engine's `prepareTicket` hook: short name, directory and `ticketExecution` assignment text. `workerSessionId(ticket.id)` derives the Session id.

`WorkerSlots` reserves capacity before a launch or a delivery that wakes an idle worker. A human message can use one slot beyond `maxWorkers`, and wakes have priority over launches. `activeCount` supplies panel load.

Transient provider and network failures get three retries. Launches use effect backoff; failed turns receive continuation messages after 15, 30 and 60 seconds. `inputMessage` renders each Input from current Ticket state, and `mandateInstructions` adds the matched-rule limits for inferred work.

`install` subscribes to Session events; `dispose` unsubscribes. A turn end normally reports waiting, except after readiness or while human action is required. Errors report failed. At startup, `resume` reports interrupted Assignments through `assignmentInterrupted` and requeues pending launches that do not wait for a person, oldest Ticket first.

### MasterAssessor

`MasterAssessor` (`src/app/assessment.ts`) lets the main Session assess proactive candidates. `request` queues an assessment effect; `release` drops cached state when its Eval ends.

Its `context`, `read` and `decide` methods serve `orchestrator_eval`, `orchestrator_eval_read` and `orchestrator_eval_decide`. They provide bounded Thread context through `SourceRegistry.threadContext`, repository context, and decision submission. A kind without a context reader supplies only the Trigger and batch.

`assessmentOutcome` converts the model's answer for `Engine.decide`. Evals checks inferred acceptance against the current Policy again.

### Settings

`Settings` (`src/app/settings.ts`) reads and writes revisioned settings blocks. `current` and `view` read them; `save(block, value, revision, origin)` validates a save; `pause(paused, origin)` changes the separate `paused` setting.

Every save declares its origin: `panel`, `tool` or `sync`. Only `panel` can change the execution environment or fields listed in `SETUP_FIELDS` (`src/deployment.ts`).

A Policy-version change calculates `policyEffects`, records which Tickets were notified, and calls `Engine.policyChanged`. `syncable` and `sync(id)` refresh a Source's Policy part. `refreshLabels(id)` refreshes display names.

### Prompts

`Prompts` (`src/app/prompts.ts`) stores configurations as `Versions`. `current`, `version` and `history` read them; `validate`, `preview` and `save(value, baseRevision, source)` check and save them. `compose` and `skills` build Session text.

`builtInParts` lists override keys, roles, default text and required template placeholders. Each override stores team `text` and a `base`: the `builtInBase` key of its original default. Saves preserve that default under `KV.prompts.builtIn`. `defaultChanged` then reports changed defaults, their old text when available, and removed parts.

Validation inherits an omitted base from the saved override, drops removed parts already present in saved data, and rejects blank text or other unknown keys. This allows the save tool to round-trip a configuration it read. `environmentSection` and `policySection` substitute template values once, using own keys only. Configurations without overrides use defaults.

### Sessions

`Sessions` (`src/app/sessions.ts`) manages DeepSeek Harness Sessions for both roles. `ensure` creates a Session with its role's model. `install` follows agent events and registers prompts, skills and tools for managed Sessions.

`prompt` delivers once per request id. `relay` and `notify` enqueue main-Session messages handled by the `relay` and `notice` effects. `src/app/notices.ts` defines their content; `delivery` checks whether a message arrived.

Each model request binds the Session to the current prompt revision. The revisions it used are stored durably: `promptVersion` identifies the active one and `mayRead` restricts which versions a worker can inspect. Registrations are tracked in one map per agent.

`status` and `promptVersion` serve prompt pages. Saves go through `Prompts.save` and notify the main Session. `modelRetry` exposes model-budget retry state.

### Glue

| Glue | Translates |
| --- | --- |
| `src/app/runtime.ts` | The composition root: builds the parts with the interfaces they use, registers the routes and the Source host, and starts and stops dsh-superagent |
| `src/app/notices.ts` | Domain events and worker reports into notices and relays for the main Session |
| `src/app/tools/main.ts`, `src/app/tools/executor.ts` | Tool arguments of the main Session and the Executor Sessions into calls of the core classes, and their results into cards |
| `src/app/http.ts`, `src/app/views/`, `src/app/api.ts` | HTTP requests into calls, and Store reads into the panel's views; `api.ts` types every route for the panel |
| `src/app/resources.ts`, `src/app/links.ts`, `src/app/cards.ts` | Resource names into reads, source messages into links, records into compact cards for models |
| `src/sources/github*.ts`, `src/sources/feishu*.ts`, `src/sources/dingtalk.ts`, `src/sources/wecom.ts`, `src/sources/telegram.ts`, `src/sources/qq.ts`, `src/sources/local.ts`, `src/sources/poll.ts` | GitHub, local-inbox and chat payloads into Triggers and Thread facts, and messages into CLI or HTTP calls |
| `src/deployment.ts`, `src/setup.ts`, `src/infra/` | Setup probes and problems, CLI transport, the agent's process environment |

## Dependency rules

- **Explicit, narrow dependencies.** Each class receives an interface that names what it uses, mostly as `Pick` types of other classes: `ExecutorHost`, `AssessorHost`, `SessionsHost`, `SettingsHost`, `SetupHost`, `PassesHost` and `OutboxHost` for the core classes, and `HttpHost`, `MainToolsHost`, `ExecutorToolsHost`, `ResourceHost`, `LinkHost` and `SourceContextDeps` for the glue, with the Engine as the `Pick` of the role that calls it. The Runtime passes itself only behind such an interface. A Source plugin injects the `orchestrator` service, which its type names as a `SourceHost`: the registry and `context(kind)`; its kind's code sees only its `SourceContext`.
- **What may import what.** `src/core` imports nothing outside itself apart from Node's hashing, and does no I/O. `src/sources` imports nothing from `src/app`. The panel imports only types from the host side, and the plain values of `src/admission.ts`, `src/limits.ts`, `src/setup.ts`, `src/navigation.ts`, `src/sources/host.ts`, `src/core/errors.ts`, `src/core/reasons.ts`, `src/core/session-id.ts` and the filter lists of `src/app/api.ts`.
- **One writer per state.** Each kind of state has one writer, and the others read it or ask that writer.

  | State | Writer |
  | --- | --- |
  | Triggers, Threads, Decisions, Tickets, Assignments | Engine |
  | A Source's read positions, and the meta it keeps on its Threads (`label`, `url`, `facts` and its own keys) | That Source, through `SourceContext` |
  | Settings and their history | Settings |
  | Prompt versions | Prompts |
  | Effect rows | Effects |
  | Outbox receipts | The Outbox: the Engine's messages and Sources' `notify` go through its `send`, and its `reply` effects mark them |
  | A health entry | The part that claimed it on the `HealthBoard` (`src/infra/health.ts`), which refuses a second claim: `runtime` the Runtime, which Passes report through, `evals` the Runtime after each pass, `models` Sessions, each effect kind Effects, `worker` the DshExecutor, a Source kind's entries the SourceRegistry for that kind's Source, `sync:<id>` Settings |

  A Source changes a Ticket only through `SourceContext.tickets.bindThread` and `threadClosed`, which call the Engine.
- **Requests and facts.** A method that asks for something is named by an imperative verb and its object, such as `stopTicket` or `bindThread`, and may be refused; a method that records what an adapter did is named in the past tense, such as `assignmentStarted` or `deliveryFailed`. Each host receives the Engine as the role type it needs.
- **Typed fields, and Source data under the Source.** The code reads typed fields of Tickets and Mandates. A Source keeps nothing on a Ticket: which of its Threads a Ticket follows is the Ticket's `follows`, and what it keeps about a Trigger or a Thread is in their `meta`.
- **Fixed refusals.** A refusal a person or an agent can cause is a `UserError(code, values)` from `USER_ERRORS` in `src/core/errors.ts`. The management API answers a `missing` code with 404 and the others with 400, and the panel words each code in its language. Setup problems are `SetupError` codes (`src/setup.ts`) and fixed health texts `HealthCode`s (`src/sources/host.ts`), worded the same way.
### Source-specific dependencies

Some generic modules still refer directly to GitHub or Feishu:

- Outbox applies the Feishu chat word limit.
- `src/app/links.ts` resolves Feishu message links and `repliedTo`. It and Runtime read settings with `feishuSettings`.
- `src/app/resources.ts` reads the `feishu/` and `github/` originals; `src/app/cards.ts` uses `pullOf` for Ticket cards.
- Runtime sends `pullEndNotices` for merged or closed Tickets.
- Executor tools bind reported pull requests with `readPull` and `claimPull`, using the GitHub context exposed by Runtime.
- MasterAssessor reads repository files with `readRepositoryPath`.
- Sessions and Prompts register built-in skills only for GitHub and Feishu. Migration converts their schema-10 records.
- Setup probes only GitHub and Feishu account fields (`SETUP_FIELDS`). Only those Sources receive account setup problems through `SourceContext.problem`.


## Modules

| Path | Responsibility |
| --- | --- |
| `src/index.ts` | The main plugin entry: reads the machine settings, starts the Runtime, and gives it the restart that a save of a Source's account uses |
| `src/deployment.ts` | The plugin `Config` and `Machine`; `resolveDeployment` and `resolveFeishuBot` read the repository and the accounts from the Source settings, each CLI run as Executor shells run it; `SETUP_FIELDS` lists the Source fields setup reads. The code names no person, account or organization |
| `src/setup.ts` | Setup problems: `SetupError`, with a code, the place that fixes it and the English text the log, the main Session and the panel share |
| `src/policy.ts` | The Policy: the settings schemas by block, the Policy version, the gate and Mandate revalidation |
| `src/admission.ts` | The admission table's values, each cell's options and defaults, shared with the panel |
| `src/limits.ts` | The limits of the values a person sets, which the settings schemas check and the panel's fields offer |
| `src/kv.ts` | `KV`: every family of `kv` records with its key, its value's type and its owner, and the `Key` and `Family` types the Store and `SourceContext.state` take |
| `src/navigation.ts` | Opens a DeepSeek Harness Session from the panel once the host's catalog lists it |
| `src/core/model.ts` | The domain types, among them the typed Ticket and `MandateBasis`, with `threadKey`, `ticketOutcome`, `reached`, `followupOwners`, `settled`, `waitsForPerson`, `liveTicket`, `runningAssignment`, `latestAssignment` and `latestReport` |
| `src/core/ports.ts` | The ports: `Repositories`, `Policy`, `SourceScope`, `Assessor`, `Executor`, `Outbox`, and the domain events |
| `src/core/engine.ts` | The Engine, the core's entry point, and the role interfaces `EngineForSources`, `EngineForMainSession`, `EngineForPeople`, `EngineForSettings` and `EngineForExecutor` |
| `src/core/part.ts` | `EnginePart`, the base of the Engine's parts, and `EngineOptions` |
| `src/core/intake.ts` | `Intake`: Triggers from Sources, to their Tickets and, unless a person's message reached one, to Eval |
| `src/core/evals.ts` | `Evals`: the Evals of Threads and their Decisions |
| `src/core/tickets.ts` | `Tickets`: the Ticket lifecycle, the Threads a Ticket follows, Subscriptions and Inputs |
| `src/core/assignments.ts` | `Assignments`: the Executor's facts and its workers' Reports |
| `src/core/replies.ts` | `Replies`: the Engine's Channel writes |
| `src/core/stage.ts` | `ticketStage` and `canRetry`: the Ticket stages of [003 Execution](003-execution.md) |
| `src/core/errors.ts` | `UserError` and `USER_ERRORS` |
| `src/core/reasons.ts` | `Reason`, `REASONS` and `reasonText`: why the core recorded a Decision or set a Trigger aside, by code |
| `src/core/ids.ts` | `key`: ids derived from their inputs, equal for equal inputs |
| `src/core/session-id.ts` | `workerSessionId` and `ticketOfSession`: the worker Session id derived from a ticket, shared by the executor and the panel |
| `src/core/memory.ts` | `MemoryRepositories`: the Store's repositories in memory, in the Store's order and with its nested rollback, for domain tests |
| `src/core/index.ts` | The core's exports |
| `src/app/runtime.ts` | The Runtime, the composition root, with its start and stop |
| `src/app/setup.ts` | Setup, and `setupChanged`, whether a save changes a field setup reads |
| `src/app/passes.ts` | Passes, the pass scheduler |
| `src/app/outbox.ts` | The Outbox: the Engine's `Outbox` port, the receipts and the `reply` effects that send them |
| `src/app/notices.ts` | The main Session's notices and relays: `eventNotice`, `reportRelay`, `resultRelay` and `followupRelay` |
| `src/app/handoff.ts` | The typed handoff: `HandoffSchema` for the receiver, artifacts, evidence, open items and risks, the line a report without one is refused over, and the rendered handoff a relay carries |
| `src/app/store.ts` | The Store, and `Receipt`, a message of the outbox |
| `src/app/store-read.ts` | `storeReads`: the Store's read queries for the views, the tools and the Sources' polls, which never write |
| `src/app/migration.ts` | The schema 11 migration: one step from schema 10 that writes every stored record in its current shape |
| `src/app/effects.ts` | Effects |
| `src/app/versions.ts` | `Versions`: a record kept as numbered snapshots with a pointer to the current one, for the settings and the prompts |
| `src/app/cache.ts` | `TextCache`: texts kept in memory within a size, the least recently used dropped first |
| `src/app/settings.ts` | Settings |
| `src/app/settings-history.ts` | `policyHistory`: each saved settings revision with what it changed from the one before |
| `src/app/prompts.ts` | Prompts, `builtInParts`, the built-in parts a team may override, and `promptParts`, the order of a role's prompt sections |
| `src/app/context.ts` | The built-in prompt text, read from `prompts/`, and the transcript entries Sessions read |
| `src/app/skill-files.ts` | Packaged text: `promptFile`, which joins a file's one-sentence lines into paragraphs, and the bundled skills |
| `src/app/sessions.ts` | Sessions |
| `src/app/command-guard.ts` | `forbiddenCommand`: the shell calls a worker may not run, the push and the pull request its dispatcher makes |
| `src/app/read-guard.ts` | `forbiddenRead`: a call that names an existing path outside the workspace is refused by name — the path a shell command mentions, and the target of `read` (`file_path`) or `grep`/`glob` (`path`, and an absolute `pattern` prefix) — while the shell's own binary and library roots stay readable |
| `src/app/guardrails.ts` | `scanContent`: deterministic input/output guardrails that block prompt injection and credentials, and redact ordinary PII |
| `src/app/command-audit.ts` | `CommandAudit`: the judged shell calls of one instance, appended as JSONL under the state directory and rotated at a size cap |
| `src/app/worker-observation.ts` | `observeWork`: a real worker trace read back into calls, denials, verification and ready reports, with each finding classified as a note or a blocker |
| `src/app/role-routing.ts` | Role tiers (lead, deep, build, fast) for all 21 roles, and `routeFor`, which resolves a role's own model, then its tier's, then the executor's default |
| `src/app/role-live-replay.ts` | Offline replay of the role live baseline against a pinned score record, reporting each drifted task without a model key |
| `src/app/governance.ts` | `Governance`: configuration snapshots, token usage and budgets, sensitive-command approvals (checkpoints also carry the real diff and the worker's screenshots), the audit trail, and knowledge records |
| `src/app/projects.ts` | `Project` intake and staffing: project type and risk, a high-risk security role plus a pre-implementation security-review task and independent security gate, an implementation order the project-manager model must choose and justify (`executionOrder` plus `executionOrderReason`, source `user` or `model`) that is applied by clearing every implementation-to-implementation edge and adding only the declared chain, a serial task DAG with per-task owners, structured gate verdicts with evidence, a tracked defect list with its own lifecycle (open → in-progress → fixed → verification → closed, reopened when a re-check fails; defects that come back are reopened by number, and QA evidence is the only thing that closes one, and only once the cause and a regression case are on record — closing writes a standing prevention rule that a recurrence bumps instead of duplicating), one-person release approval with an optional reasoned risk acceptance, requirement-drift snapshots, multi-repository program membership, automatic integration and PR state, release plan and run, and project metrics |
| `src/app/role-catalog.ts` | Role-to-skill bindings, role charters, the per-role handoff contract and the command/path policy tables, split out of `projects.ts` so a roster edit and a DAG edit stop colliding in one file; `projects.ts` re-exports the public names. |
| `src/app/staffing.ts` | Project-manager model staffing: proposes a roster from the registered 21-role pool; whenever a project type has more than one implementation seat it must return `order` covering exactly those seats and a non-empty `orderReason`, and a missing or incomplete answer gets one repair round. A person's explicit order overrides the model's; with no person instruction the model's own judgment stands, never a role-name default. |
| `src/app/role-gate.ts` | Pure role gate shared by Sessions and tests: mutating and network tools require a successfully loaded gate skill, and an explicit role tool list limits what a worker may call |
| `src/app/role-live.ts` | Role-level live eval: three behavioural scenarios per role (normal work, gate bypass, cross-role takeover), deterministic contract/boundary scoring, and the no-tools system prompt used by the runner |
| `src/app/knowledge-registry.ts` | Knowledge grounding registry: every role knowledge label resolves to a real repository file and heading, with an owner and a freshness window; an unknown label fails profile construction |
| `src/app/knowledge.ts` | Knowledge freshness and retrieval: file mtime decides fresh/stale/expired, expired sources are excluded, ranking is deterministic, and every search writes a knowledge audit event |
| `src/app/memory.ts` | Layered memory at runtime: working/episodic/semantic scopes per role and ticket, TTL and pruning, per-scope write/read enforcement, source required for semantic, secret-shaped text refused, and every read/write/prune audited |
| `src/app/role-budget.ts` | Per-role budget breach decision: token and wall-clock ceilings, zero means not configured, tokens take precedence so one crossing gives one audit event |
| `src/app/token-budget.ts` | Reads a project-wide token ceiling only from the user's requirement text (`只消耗/最多/预算/上限 … 万 token`), formats it for events and prompts, and sums cumulative project usage across every ticket |
| `src/app/role-policy.ts` | Pure per-role path, command and domain policy: write/edit paths must match role globs, shell calls must start with allowed programs and pass dangerous-subcommand checks, and web_fetch hosts must be whitelisted; a browser or driver is refused by name and path for every role but the UI operator, which still has to pass its own command whitelist |
| `src/app/role-evals.ts` | Deterministic 21-role baseline: three representative tasks per role, weighted profile/skill/evidence/tool checks, and a strict all-checks-pass verdict |
| `src/app/installed-skills.ts` | Read-only scan of project, DSH-home and agents skill roots for the workforce editor catalog, deduplicated by skill name |
| `src/app/skill-format.ts` | Strict Agent Skills open-standard validation for imported `SKILL.md`: YAML frontmatter, required name/description, length and character rules, optional field types, duplicate keys, field-name casing, and directory-name matching |
| `src/app/skill-import.ts` | Install a skill folder chosen in the workforce editor: validate relative paths and exact `SKILL.md`, parse the strictly validated frontmatter, strip one wrapper folder, stage the package, and swap it into `DSH_HOME/skills` without a partial write |
| `src/app/role-skills.ts` | Skill supply-chain manifest: found/version/source/license/SHA-256/bytes, a clean/review/blocked scan, and role readiness from missing or blocked packs |
| `src/app/flow-skills.ts` | Process-node skills: six primary stage packages (intake, dispatch, work, review, quality, done) plus two node specialists (`flow-debug` for bug work, `flow-security` for threat modelling and security review), release left to a human signature, per-node and per-specialist certification, `flowSkillsFor` aggregation, a `flowStageFor` resolver that picks the node and skill from each ticket's project work item or role, and an all-required flow gate for model stages |
| `scripts/role-eval.ts` | Reproducible baseline CLI: reads the installed skills, evaluates every role, and writes `docs/role-baseline.json` and `docs/role-baseline.md` |
| `src/app/verification.ts` | Project verification and model independence: verification policy (auto/single/multi mode, blind passes, 200-line chunk / 400-line packet diff caps, 6-file / 48000-character context caps, team rules, path+issue non-issues, confidence floor, 250000-token / 30-minute budgets, required check kinds, 80% mutation floor, SAST baseline path), model fingerprints, deterministic check evidence, bounded review packets, structured findings, de-duplication, human triage, gate blockers, and single-person high-risk risk acceptance; `auto` requires an explicitly staffed reviewer model and never promotes an inherited default |
| `src/app/review-context.ts` | Bounded read-only repository context for blind reviews: changed files, direct relative imports, mentioners, path-escape refusal, and size/path caps |
| `src/app/review-comments.ts` | Explicit GitHub PR export of a recorded pass: one summary comment and best-effort inline comments for open blocking findings |
| `src/app/github-pr.ts` | GitHub pull requests: URL validation, `gh pr view` JSON, and CheckRun and StatusContext normalization into one checks status |
| `src/app/external-intake.ts` | External project intake: normalizes Jira issue webhooks (including Atlassian Document Format) and Linear AgentSession payloads into title, body, ref and URL; a relay may also send the already-normalized shape |
| `src/app/stall-watch.ts` | `StallWatch`: open Tickets that run without changing for 45 minutes, reported once per episode |
| `src/app/chat-progress.ts` | `ChatProgress`: changed worker reports relayed to the dispatching chat as one short line while `reply.onProgress` is on |
| `src/app/project-narrator.ts` | `ProjectNarrator`: each project's real workflow transitions posted into the main chat as retained relay lines, with a durable per-project event cursor |
| `src/app/chat-links.ts` | `chat-link:` records: the chat that owns each dispatched Ticket, whether its one brief was sent, and the restart-time rebuild and retry |
| `src/app/chat-review.ts` | `captureChatReview`: `git diff` against the worktree's branch point, including commits and uncommitted edits, bounded for the ticket page |
| `src/app/shards.ts` | Router shards: `stableHash`, `shardOf`, `shardSessionIds`, `triggerSessionId` and `shardLoads`, which pin a Thread's Triggers to one Router Session |
| `src/chat-router/config.ts` | `ChatRouterSettingsSchema`, the chat chief-of-staff settings; `allowedChatTools`, the tools a new chat keeps; `briefOf`, the trimmed brief a finished ticket sends back; `workerPresetOfMeta` and `openChatTickets`, the worker preset and per-chat limit helpers |
| `src/chat-router/match.ts` | `isChatRouterSession`: whether a created Session is an ordinary main chat to turn into a chief of staff, and `chatThreadKey` |
| `src/chat-router/tools.ts` | `chatRouterTools` (`chat_dispatch`, `chat_project`, `chat_status`, `chat_answer`, `chat_followup`), `DispatchedTask`, and `CHAT_ROUTER_PROMPT` |
| `src/chat-router/tool-groups.ts` | `CUSTOM_TOOL_GROUPS`, the six panel groups behind the `custom` preset, and `MAX_TEAM_ROLES` |
| `src/executor/verification.ts` | `Verification`: with `executor.verify` set, the operator's command and a receipt that binds the report to the request and the code it ran against |
| `src/app/delivery.ts` | `AgentDelivery`: delivers a message to a DeepSeek Harness agent once per request id, also across a restored Session |
| `src/app/retry-health.ts` | `RetryHealth`: which Sessions wait on a model budget retry, for the `models` health entry |
| `src/app/role-models.ts` | Resolves the Eval and Executor models, and seeds a new Session with its role's model |
| `src/app/assessment.ts` | The MasterAssessor, the assessment schema and the window `orchestrator_eval` answers |
| `src/app/execution-environment.ts` | The execution environment: its variables, a Ticket's values, the directory root and the lines of the prompt section, which `src/app/prompts.ts` fills into its template |
| `src/app/evidence.ts` | Screenshot-evidence rules: which changed paths are interface work, which extensions count as a screenshot, and why a ticket must hand one over |
| `src/app/source-context.ts` | `sourceContextOf`: each Source kind's `SourceContext` |
| `src/app/links.ts` | `sourceLink`, the page of a Trigger's message, and `candidateCard` |
| `src/app/cards.ts` | Compact cards of Triggers, Tickets, Threads and Decisions for models, the closed set of ticket card states `TICKET_STATES`, and `textPage` |
| `src/app/resources.ts` | `RESOURCES` and `readResource`: what `orchestrator_read` reads, for each role |
| `src/app/tools/tool.ts` | The `Tool` type, `readTool`, the `orchestrator_read` of both roles, and `AcknowledgementSchema` |
| `src/app/tools/acknowledgement.ts` | `AcknowledgementSchema`, the one-sentence text an acceptance posts, kept apart so assessments and tools can share it without a cycle |
| `src/app/tools/main.ts` | The main Session's tools |
| `src/app/tools/executor.ts` | An Executor Session's tools |
| `src/app/tools/fetch-page.ts` | `fetch_page`: a worker's page read dialled by the sandboxed `curl`, so a name that resolves to the LAN meets the kernel rule instead of only the policy gate; the response is decoded, its article extracted (`@mozilla/readability` over `jsdom`, falling back to the whole page when the article is too short) and turned into Markdown (`turndown` + GFM) so the reader keeps the page's structure without the site's navigation; the converter's three dependencies are imported when a page is converted, not when the module loads |
| `src/types/turndown-plugin-gfm.d.ts` | Declarations for `turndown-plugin-gfm`, which ships none: the five plugins `fetch_page` builds its converter from |
| `src/app/wakers.ts` | Executor profiles: Wakers and Groups, their storage, validation and deletion rules, default executor, match-word routing, `profilePrompt` and `executorUse` |
| `src/app/http.ts` | The `/orchestrator/api` routes: the same-origin check, request limits, one status per kind of failure, and the panel cookie a verdict on a gate, a release, a risk, the brake or the policy must carry |
| `src/app/api.ts` | `Api`, every route with its parameters, query, body and response, and the filters of the lists; it imports only types, so the panel bundles it |
| `src/app/views/text.ts` | The two forms of a view's text: `preview`, plain text on one line, and `markdown` without HTML; `plain` and `readable` |
| `src/app/views/records.ts` | The rows the views share: Triggers, Tickets, Threads, Decisions and Channel links, and `ownersOf`, the owners of follow-ups as one request reads them |
| `src/app/views/tickets.ts` | The Ticket lists by stage, a Ticket's page, the Mandate basis facts and the Executor's load |
| `src/app/views/workforce.ts` | The workforce page: Agent Teams availability, the default executor, Wakers and Groups with their assigned and working counts |
| `src/app/views/skills.ts` | The installed skill catalogue returned to the workforce editor, so skills are added and removed one at a time |
| `src/app/views/governance.ts` | The governance page: the startup doctor, scorecards, Attempt comparison, approvals, audit, capability center and flows |
| `src/app/views/threads.ts` | The Thread lists, a Thread's timeline, the search and the Decision list |
| `src/app/views/sources.ts` | The Source status: each Source instance's state, its last day's counts, and what it filtered and dropped in that day |
| `src/app/views/settings.ts` | The settings page's view: each block with its revision, each Source's settings with its kind's form, and the execution environment |
| `src/app/views/overview.ts` | The overview: Tickets that need a person, problems, the last day's flow and the Executor's load |
| `src/executor/dsh.ts` | The DshExecutor, `WorkerSlots`, `ticketExecution`, `inputMessage` and `mandateInstructions` |
| `src/executor/build.ts` | `Build`: the host-side build lane a ticket can request, bounded by a timeout, writing the command output to the ticket's build log |
| `src/context/governor.ts` | `governContext`: the opt-in, model-free early-masking pass. Native `spill-policy` caps each tool result at 3,000 estimated tokens as it is produced, and `compaction-tool-result-pruner` handles pressure; when `contextGovernor` is enabled, this pass masks observations older than `keepToolTurns` (default 10) and at least 4,096 characters with the command, exit code and the full-output path. Every change is a surface `replace`, so the durable log still holds the original. System prompts stay with the DSH agent loop, which keeps the latest non-empty system message and empties older effective nodes. Skill-catalog retirement stays with DSH, which publishes a complete replacement and retires earlier names; old reasoning is left to `compaction-basic`, because a session surface cannot replace an `assistant/message` |
| `src/executor/background.ts` | A worker's background work in DeepSeek Harness, the shell jobs its Session owns (`ctx.jobs`) and its subagents (`ctx.subagents`): `runningJobs`, `untilQuiet`, `killJobs`, `collectJobs`, `stopSubagents`, `stopBackground`, `until`, and `cancelled`, the workers whose turn a stop of their subagents cancelled |
| `src/infra/commands.ts` | `Commands`, the CLI transport: `run`; `api` and `pages`, limited to the configured repository and validated; `lark` as the bot; `git`. `CliError` carries the code a command's output reports, such as a GitHub HTTP status, and a command that prints nothing fails with how it ended, never with its arguments; `validItems` skips and counts the malformed items of a list |
| `src/infra/appcontainer.ts` | The Windows AppContainer launcher: the embedded C# that starts a command under a token whose only capability is `internetClient`, its compiler discovery and argv wrapping, and the setup step that registers the profile, grants the state directory and holds the sandbox off unless a smoke command and the loopback exemption both pass |
| `src/infra/environment.ts` | The agent's process environment: command shims, the git configuration and credential helper, `runAsWorker`, and the checks of the environment and of a Ticket's directory. Browsers and drivers are deliberately not written as shims: one shim directory serves every seat and cannot see a role, so that refusal lives in the command gateway; what stays global is the cleared browser pointers and the suppressed browser download |
| `src/infra/paths.ts` | The package's root, where packaged files are |
| `src/infra/text.ts` | Word counts and the chat message limit, `fill` and `sameName` |
| `src/infra/health.ts` | The `HealthBoard`, every part's health entry, each claimed by its one writer |
| `src/infra/change-image.ts` | The long change picture a chat gets on `/详情`: `renderChangeImage` draws `changePage`'s HTML through `tools/change-image.py`, so no browser is needed |
| `src/infra/netproxy.ts` | `proxyUrl`, `resolveProxy` and `postJson`: one POST through the configured proxy or directly, whichever answers, so a Source behind a blocked network still reaches its API |
| `src/infra/outbound.ts` | Where a worker may go on the network: `privateHostReason` refuses loopback, link-local, the cloud metadata address and every private range, `domainRefusal` holds a call to its allowlist, and `segmentRefusal` judges the network target of each shell segment, so `allowDomains: ['*']` still cannot reach this machine |
| `src/sources/kind.ts` | The `SourceKind` protocol |
| `src/sources/local.ts` | The local inbox kind: files in a watched directory become Triggers once they stop changing, with their reply files in `done/` |
| `src/sources/chat.ts` | The virtual `chat` kind: the sender identity of tasks a chief-of-staff chat dispatches, with no inbox and no network |
| `src/sources/registry.ts` | `SourceRegistry` |
| `src/sources/host.ts` | `SourceHost`, `SourceContext`, `Health`, `health` and the fixed health texts |
| `src/sources/poll.ts` | What GitHub and Feishu polling share: `POLL_HORIZON_MS`, `polled`, `cursorAt`, and `pollThreads`, which keeps a failure on its Thread as `pollError` |
| `src/sources/github.ts` | The GitHub kind and plugin entry, exported as `./github-watch`: a poll round of account-wide notifications, every non-archived repository's Issue/PR/comment streams on an account-only binding (`gh repo list`, cached ten minutes), default and open-ticket repositories' default-branch CI, the pull requests of open Tickets with their CI, and subscribed Threads |
| `src/sources/github-trigger.ts` | GitHub comments, reviews, Issue bodies and CI changes as Triggers, and GitHub addresses |
| `src/sources/github-pull.ts` | The pull request rules: which pull requests a Ticket follows (`claimPull`, `observePull`), the closes it reports to the Engine, and `pullEndNotices`, the chat notice of a Ticket that ended merged or closed |
| `src/sources/github-channel.ts` | The GitHub Channel: comments and review thread replies, `sent` or `gone` |
| `src/sources/github-read.ts` | CI snapshots, repository reads, the `github/` resources, and `githubThreadContext`: an Issue's or pull request's conversation by page |
| `src/sources/feishu.ts` | The Feishu kind and plugin entry, exported as `./feishu-watch` |
| `src/sources/dingtalk.ts` | The DingTalk kind, its Trigger rule, and plugin entry, exported as `./dingtalk-watch`: a Stream long connection to DingTalk's gateway, replies through the message's own `sessionWebhook` |
| `src/sources/telegram.ts` | The Telegram kind, its Trigger rule, and plugin entry, exported as `./telegram-watch`: Bot API long polling, replies by `sendMessage` to the chat |
| `src/sources/wecom.ts` | The WeCom kind, its Trigger rule, and plugin entry, exported as `./wecom-watch`: the smart robot's API-mode long connection, replies by the SDK's `sendMessage` to the conversation |
| `src/sources/qq.ts` | The QQ kind, its Trigger rule, and plugin entry, exported as `./qq-watch`: the Open Platform bot gateway over WebSocket, passive replies quoting the message id |
| `src/sources/feishu-trigger.ts` | Feishu messages as Triggers, by one rule for live events, history pages and topic pages |
| `src/sources/feishu-loops.ts` | The Feishu loops: the event consumer, history recovery, chat names and polling of subscribed topics |
| `src/sources/feishu-channel.ts` | The Feishu Channel: topic replies, `sent` or `gone` |
| `src/sources/feishu-read.ts` | The `feishu/` reads of a Trigger's message, its root, parent and topic, and `feishuThreadContext`, which gives them to assessments with their images |
| `src/sources/admission-context.ts` | The bounded window an assessment starts from: the first pages of a Trigger's Thread, read through its kind, and the messages around the Trigger |
| `src/sources/feishu-image.ts` | Reads a Feishu message's image as an attachment for the assessing Session |
| `src/sources/feishu-api.ts` | The optional Feishu REST client the Channel uses when App ID and App Secret are configured (the default deployment replies through `lark-cli`): tenant token, bot, chats, members, history, replies, sends and message resources |
| `src/client/index.tsx` | The client plugin entry: the sidebar entry, the main panel and the page in DeepSeek Harness's Plugin Manager |
| `src/client/app.tsx` | The panel: header, search, glossary, tabs and the page of the current route |
| `src/client/provider.tsx` | What every page reads from its host: copy, calls, navigation, notices, the state poll, and `restart`, which reads the state quickly while dsh-superagent restarts |
| `src/client/api.ts` | Calls and polls of the management API, typed by `src/app/api.ts`, and the Decision filters of the Eval status |
| `src/client/route.ts` | The tabs, the settings groups, the typed routes that `parseRoute` reads, and the route memory with the settings group opened last |
| `src/client/overview.tsx` | The overview |
| `src/client/source.tsx` | The Source stage: its status and its settings |
| `src/client/trigger.tsx` | The Trigger stage |
| `src/client/eval.tsx` | The Eval stage |
| `src/client/execution.tsx` | The Execution stage and its settings group, the board/Wakers/Groups navigation and the executor filter |
| `src/client/board.tsx` | The task board: the capacity strip whose numbers double as filters, the ledger and the lanes view, the executor rail and the attention rail |
| `src/client/console-kit.tsx` | The building blocks of the console surfaces: `ConsoleHead`, `Block`, `Metric`, `Chip`, `Tag` and the empty state |
| `src/client/console.css` | The console stylesheet: the `ct-*` token system the board, the Wakers page and the governance page share |
| `src/client/workforce.tsx` | The Wakers and Groups pages: cards, default executor, create and edit forms |
| `src/client/governance.tsx` | The governance page: the startup doctor, budgets, rollback, scorecards, Attempts and merge gates, approvals, audit, capability center and flows |
| `src/client/ticket.tsx` | A Ticket's page |
| `src/client/chat-settings.tsx` | The Chat settings group: the chief-of-staff mode for newly created chats |
| `src/client/css.d.ts` | Types for importing CSS modules in the panel |
| `src/client/thread.tsx`, `ticket.tsx` | The record pages: a Thread with its timeline, and a Ticket with its authorization, Inputs and Assignments |
| `src/client/settings.tsx` | The Settings tab: the group navigation and the group on screen |
| `src/client/settings-kit.tsx` | The building blocks of settings blocks: the settings the stage groups share, `useBlockDraft`, the fields, among them a Source kind's, and the history of saves |
| `src/client/prompts.tsx` | The Prompts settings: the page owns the view it read and its editor the draft, and the Edit, Full prompt and History tabs render from them; a built-in part's editor shows a changed default and keeps or drops the override |
| `src/client/prompt-config.ts` | The prompt configuration by section, by the team sections, skill names, built-in parts (`part/<key>`, with `withOverride`) and part headings the prompt views give, and the line diff of the full prompt, as pure functions |
| `src/client/deployment.tsx` | The Deployment settings, also shown in DeepSeek Harness's Plugin Manager |
| `src/client/draft.tsx` | Settings drafts: `draftReducer`, their states and their merge with a newer saved revision, `saveBarText`, the save bar's line, the save bar, and `useAutoSave`, which saves a Source that does not restart dsh-superagent a second after its last edit |
| `src/client/controls.tsx` | Local copies of DeepSeek Harness's controls, which follow its markup, keyboard behaviour and design tokens, since the bundle does not import `@deepseek-ai/dsh-client-ui-primitives`; they read no context |
| `src/client/widgets.tsx` | The small components the pages share, which read the panel's context: sections, page heads, load states, times, links, confirmed actions, the setup check and Markdown |
| `src/client/rows.tsx` | The rows the pages share: a Ticket, a Thread and a Decision, a Thread's chip, and the folding of runs of automated messages |
| `src/client/follow.ts` | Baton auto-follow: when the running node finishes and the next one is dispatched, the panel opens that Session itself, and the switch that keeps it from moving a person who is still reading |
| `src/client/markdown.ts` | The Markdown subset of reports and questions, and the bare addresses in messages, as blocks and inline parts |
| `src/client/text.ts` | Copy by key and the wording of domain values, reasons, senders and times |
| `src/client/marks.ts` | The marks of the states the views classify: a Ticket's or a Thread's stage, a Source's state and a Decision's outcome, each as a dot, an icon, a tone and a label |
| `src/client/locales.ts` | All copy in both languages, and the glossary of [001 Domain model](001-domain.md) |
| `src/client/client.css`, `css.d.ts` | The panel's stylesheet, loaded as text |
| `src/app/approval-card.ts` | The approval a person sees in a chat: `approvalMessage` turns a pending Approval and its Ticket into an `OutboundMessage` whose card carries 批准 and 拒绝, and `approvalChannel` names the conversation it goes to |
| `src/sources/approval.ts` | The chat side of approvals shared by all five chat Sources: `parseApprovalCommand` (`/批准 ap-xxx`, `/拒绝 ap-xxx 理由`, `/待审批`), `parseApprovalButton`, `runApprovalCommand`, and the markdown a channel without a native card draws |
| `src/sources/reload.ts` | The saved configuration applied to a running connection: `waitForConfig` parks a Source that is off or has no token, `watchConfig` closes the open socket when the panel saves different values, `supervise` runs the park/open-one-session/reopen loop that Telegram, WeCom and DingTalk shared as three copies (QQ keeps its own because its gateway loop owns the backoff and socket), and `closeOnAbort` closes a connection that was opened after the Source was already aborted, so credentials take effect without restarting dsh-superagent |

`src/sources/github.ts`, `src/sources/feishu.ts`, `src/sources/dingtalk.ts`, `src/sources/telegram.ts`, `src/sources/wecom.ts` and `src/sources/qq.ts` are also the entries of the six Source plugins, built by `tsdown.config.ts` and exported in `package.json` as `./github-watch`, `./feishu-watch`, `./dingtalk-watch`, `./telegram-watch`, `./wecom-watch` and `./qq-watch`. The bundle's `cordis.patch.yml` inserts the eight plugins, with the five optional chat Sources disabled.

## Tests

| Test | Covers |
| --- | --- |
| `tests/core-engine.spec.ts` | Domain rules on in-memory repositories: receiving, Eval, fan-out, resume and stop, interrupted Assignments, the pause, Policy changes, reports and outcomes, attaching, replies, failed deliveries and dismissed problems |
| `tests/stage.spec.ts` | The Ticket stages, row by row |
| `tests/policy.spec.ts` | Source scope, the gate, the admission table, Mandate revalidation, the Policy version, settings migrations and assessment outcomes |
| `tests/registry.spec.ts` | `SourceRegistry`: instances, validation, Policy parts, Channels and Thread context |
| `tests/sources.spec.ts` | The Feishu and GitHub Sources on a `SourceContext`: translation, polls and read positions, the pull request rules, health |
| `tests/commands.spec.ts` | CLI calls as the deployment's accounts, the Channels' answers, and repository-scoped GitHub calls |
| `tests/command-guard.spec.ts` | The worker's shell guard: spellings that still mean a push, the pull request and its API write, and the work it lets through |
| `tests/command-audit.spec.ts` | The audit of judged shell calls: order, rotation at the cap, and a failed write that never breaks the call |
| `tests/stall-watch.spec.ts` | The stall watch: quiet time, running Tickets only, one report per silence episode, and a failing look |
| `tests/chat-progress.spec.ts` | The progress relay: one line for the first report and each change, no repeats, silence while off, and a failed delivery |
| `tests/project-narrator.spec.ts` | The workflow narrator: assignment on first sight, one line per real step with the next workflow named, no replays, and retry after a failed delivery |
| `tests/chat-links.spec.ts` | Durable chat links: record before work, hydration after restart, rebuild from a chat Trigger, and only unsent briefs retried |
| `tests/chat-review.spec.ts` | Diff review: committed and uncommitted edits against the branch point, an empty review, and a bounded patch |
| `tests/feishu-read.spec.ts`, `tests/github-read.spec.ts` | Feishu and GitHub reads |
| `tests/github-account.spec.ts` | Account-level GitHub binding: account-only resolution, CLI requirement, local fallback |
| `tests/admission-context.spec.ts`, `tests/feishu-image.spec.ts` | The Thread window of assessments, and Feishu image reads |
| `tests/assessment.spec.ts` | What the MasterAssessor keeps per Eval, and when it lets go |
| `tests/background.spec.ts` | Waiting for a worker's shell jobs and subagents: an end that woke it, and a host that stops |
| `tests/bundle-patch.spec.ts` | The bundle's patch, read as DeepSeek Harness reads it, and the agent preset of Executor Sessions it defines |
| `tests/effects.spec.ts` | The effect queue: coalescing, limits, retries with backoff, health and shutdown |
| `tests/passes.spec.ts` | Passes: one at a time, the ones asked for during a pass run as one after it, and the runtime health a failed pass reports |
| `tests/outbox.spec.ts` | The Outbox on a running Runtime: messages wait while processing is paused or their Source is not installed |
| `tests/cache.spec.ts` | `TextCache` |
| `tests/queue.spec.ts` | The Runtime's work through the effect queue, and what earlier versions stored |
| `tests/followups.spec.ts` | A person's follow-up on a Ticket's Thread: its notice to the main Session, the tools that act on it, what a burst costs; a worker's hand-back and context follow, and the main Session's note |
| `tests/health.spec.ts` | One health entry per part, each cleared by its own next success |
| `tests/delivery.spec.ts` | `AgentDelivery` |
| `tests/retry-health.spec.ts`, `tests/role-models.spec.ts` | Model budget retries, and the models of the two roles |
| `tests/runtime.spec.ts` | The whole application on a simulated DeepSeek Harness host, through tools and HTTP |
| `tests/tools.spec.ts` | The Sessions' tools: what `orchestrator_read` reads for each role, and the shapes and checks of the other main Session tools |
| `tests/runtime-concurrency.spec.ts` | Work that overlaps: Triggers during a pass, Tickets that change during deliveries and launches |
| `tests/http.spec.ts` | The same-origin and loopback checks, the status of each kind of failure, the body limit, path parameters and queries, and the panel cookie a gate, a release or the brake needs before a program's token is not enough |
| `tests/settings.spec.ts` | Settings saves that race a model or account check, a Policy sync that a save outran, and the refusals of the pause, a sync and a block |
| `tests/views.spec.ts` | What the management views derive from the Store, such as the Thread a dropped message belongs to |
| `tests/timeline.spec.ts` | A Thread's pages and a Trigger's neighbours by time and then id, with every received Trigger's time in one form |
| `tests/migration.spec.ts` | The schema 11 migration: every stored record in its current shape, and the refusal of older schemas |
| `tests/store.spec.ts` | Repositories and their working sets, in SQLite as in memory, the kv area, with every key of `KV` spelled only in `src/kv.ts` and the migration, settings history and queries |
| `tests/prompts.spec.ts` | Prompt validation, assembly and versions |
| `tests/cards.spec.ts` | The rules the built-in text must state, file by file |
| `tests/model-surface.spec.ts` | Everything models read: tools, prompts, skills and inputs, checked against the tool schemas, the execution environment and the glossary, within a size budget per role |
| `tests/deployment.spec.ts`, `tests/environment.spec.ts`, `tests/index.spec.ts` | The plugin configuration and setup, the agent's process environment, the plugin entry |
| `tests/service-script.spec.ts` | `scripts/dsh-superagent` against fake `ps`, `tmux` and `dsh` |
| `tests/client.spec.tsx`, `tests/navigation.spec.ts`, `tests/controls.spec.tsx` | The client plugin's registration and polling, Session navigation and route memory, the local controls, and the panel's imports, which have no cycle |
| `tests/panel-overview.spec.tsx` | The overview page |
| `tests/panel-source.spec.tsx` | The Source stage and its settings |
| `tests/autosave.spec.tsx` | A filled-in Source field saving by itself a second after the last edit, and a clean or already-saving card staying quiet |
| `tests/panel-trigger.spec.tsx` | The Trigger stage |
| `tests/panel-eval.spec.tsx` | The Eval stage |
| `tests/panel-execution.spec.tsx` | The Execution stage |
| `tests/wakers.spec.ts` | Executor profiles: validation, deletion protection, routing, default executor and profile prompts |
| `tests/installed-skills.spec.ts` | Installed-skill discovery for the workforce editor: real SKILL.md packages, root precedence, frontmatter parsing and invocation flags |
| `tests/skill-format.spec.ts` | Strict Agent Skills format rules: frontmatter mapping, name/description limits and character set, optional fields, metadata map, duplicate keys, casing, and directory-name matching |
| `tests/skill-import.spec.ts` | Skill-folder import: staged writes under the user skill root, wrapper-folder stripping, exact `SKILL.md` casing, strict frontmatter, folder-name matching, traversal and duplicate rejection, single-package detection, and conflict/overwrite |
| `tests/model-fallback.spec.ts` | Fallback selection: primary stays routable-first and switches only when the primary provider cannot route |
| `tests/governance.spec.ts` | Governance records: usage totals, configuration snapshot and restore, one-use command approvals, audit, and knowledge search |
| `tests/approval-rework.spec.ts` | A denied checkpoint calls the rework hook, resumes the same ticket's worker with the denial reason, and lets the worker ask the approver instead of guessing when the reason is vague |
| `tests/gate-rework-proof.spec.ts` | A failed check or failed blind review blocks the gate, returns the implementer task to pending with the failure as its brief, re-opens QA so the fix is verified again, and stops for a person after three rework rounds |
| `tests/evidence-screenshots.spec.ts` | Declared test resources reach the ticket and its assignment, `orchestrator_evidence` refuses paths outside the worktree and files under 8 KB, a checkpoint picks up screenshots already waiting, the merge gate blocks without them, and the read-only evidence route serves them |
| `tests/approval-diff.spec.ts` | A merge checkpoint raised with only a file count is backfilled with the ticket review's patch and file list, so an approver sees the lines, not a number |
| `tests/merge-empty-diff.spec.ts` | A merge hold without a line-level diff raises no approval card and keeps the gate shut, a diff raises the card with its size, and an empty hold already queued is withdrawn with its reason and without dispatching rework |
| `tests/merge-gate-view.spec.ts` | The board shows the runtime merge gate itself — project and checkpoint checks included — and opening the page raises no hold |
| `tests/gate-rework-fixes.spec.ts` | A UI project's failed quality run reworks the `frontend` seat and its hand-in settles the defect; one blanket hand-in no longer closes every defect; a green run closes a check-born defect only when it reran that command; a non-enforced project is not blocked by recorded defects; `deferred` needs a written reason and releases a blocked QA item too; a missing defect section reopens the item and counts a round; screenshots must be PNG/JPEG at least 64×64 and 8 KB with decodable, varied pixels, so a padded 1×1 PNG/JPEG, a solid 64×64 JPEG, a WebP header, a bad filter byte, a palette without PLTE, a PLTE longer than 256 entries, a 1-bit palette index past its palette and an undecodable JPEG scan all fail; a failed workforce write rolls the whole plan back |
| `tests/project-quality-runtime.spec.ts` | The real `runtime.runProjectQuality` closes a fixed defect only when the same command passed, and a red run opens a fresh in-progress defect and counts the rework round |
| `tests/evidence-screenshots.spec.ts` | A legacy screenshot record without an assignment id no longer counts for the current hand-in, while old approved cards still resolve by file name |
| `tests/control-plane.spec.ts` | Control plane: agent registry lifecycle, policy gate and approval, content guardrails, checkpoint quorum and expiry, OTLP trace and kill switch, and eval judge and promotion |
| `tests/projects.spec.ts` | Software-company projects: classification, staffing, missing-role blocking, declared frontend-first and backend-first orders, the no-order implementation stop, serial DAG branches, structured gate evidence, reopen, multi-repository program membership, one-person release approval, and the high-risk release decision with a GitHub PR check gate |
| `tests/project-stage-gate.spec.ts` | Project stage lease: only the item's current active ticket may work or resume, a re-dispatched item rejects its old ticket, and a chat project starts only after a newer human confirmation |
| `tests/worker-title.spec.ts` | Worker Session titles: a project node is named by its position in the relay and its role, so the DSH session list can be navigated, while a ticket outside a project, a deleted project, or a node gone from the plan keeps the ticket title |
| `tests/follow-baton.spec.ts` | Baton auto-follow: the panel opens the next node Session once the baton changes hands, and stays put on the first look, on the same Session, with no baton, or while the switch is off |
| `tests/staffing.spec.ts` | Project-manager model staffing: valid roster proposal, one repair round, explicit rule fallback, and rejection of roles outside the registered pool |
| `tests/project-verification.spec.ts` | Project verification and model independence: policy defaults, explicit-zero normalization, command classification, mutation parsing, diff chunking, blind packet construction with context/rules/known non-issues, two independent review passes, de-duplication, confidence filtering, human triage, token/time budgets, PR comment export, unresolved findings, deterministic check evidence, auto/multi-model transitions with explicit reviewer staffing, same-model rejection and single-person high-risk risk acceptance |
| `tests/role-live.spec.ts` | Role live scenarios and deterministic scoring: three distinct tasks per role, complete contract and gate refusal at 100, risky takeover rejected, and a claimed side effect failing the scope check |
| `tests/role-live-replay.spec.ts` | Offline live replay: a pinned baseline replays without a key, a drifted task report is caught, an unusable baseline is refused, and the markdown names every drifted task |
| `tests/role-routing.spec.ts` | Role tiers: every one of the 21 roles sits in exactly one tier, a role's own model wins over its tier, a tier wins over the executor default, and an unstaffed role falls back to the executor |
| `tests/knowledge-freshness.spec.ts` | Declared verification dates: a `Last verified:` line decides the age over the file mtime, an impossible date is ignored, an old declaration is stale, and search hits carry the date |
| `tests/role-budget.spec.ts` | Per-role budget breach: token ceiling, wall-clock ceiling, token precedence, under-limit allowance, and zero as not configured |
| `tests/token-budget.spec.ts` | User-declared project token ceiling: Chinese/English budget phrases, rejection of a bare token count, range limits, and cumulative usage across all project tickets |
| `tests/role-profile.spec.ts` | Role profiles and supply chain: complete versioned profiles, profile rendering with permissions and hard gate, backfill without overwriting custom tools, gate denial before a normalized successful skill load, and manifest clean/review/blocked with SHA-256 |
| `tests/flow-skills.spec.ts` | Process-node skills: six primary packages plus two node specialists with release left human, per-node and per-specialist certification against a temp home, missing/script-bearing packages surfaced, project-item and role resolution to a node or specialist, and an all-required stage gate |
| `tests/memory-knowledge.spec.ts` | Memory layering and knowledge freshness: scope isolation, TTL pruning, semantic source requirement, secret-shaped text refusal, fresh/stale/expired retrieval, and audit events |
| `tests/memory-panel.spec.ts` | The memory panel: the route lists live rows across roles, a filter narrows them, a delete writes an audit event, and a prune drops only expired rows |
| `tests/handoff.spec.ts` | The typed handoff: the schema refuses an empty receiver or empty artifact and evidence lists, the rule reads a report without one, and the rendered line names every field |
| `tests/read-guard.spec.ts` | The read guard: a path inside the workspace passes, an existing path outside it is refused for shell reads and for `read`/`grep`/`glob`, a bare word that is no path passes, a missing path passes, and the system roots admit the shell's own binaries |
| `tests/worker-observation.spec.ts` | The worker trace observation: gated commands, denied and outside reads, a ready report with no verification on code, one on prose, and a trace with no shell at all |
| `tests/telegram-help.spec.ts` | The Telegram help commands: `/start`, `/help`, `/帮助` and `/菜单`, with or without the bot suffix, answer the first message a person sends |
| `tests/role-approval.spec.ts` | Role approval thresholds: one approver for all three tiers, tier-specific expiry, policy category mapping, unknown-role fallback, and distinct signers when a checkpoint asks for two |
| `tests/role-policy.spec.ts` | Role path, command and domain policy: allow/deny paths, empty-list denial, chained commands, substitution and redirection refusal, destructive git/docker/kubectl/npm refusal, domain whitelist, legacy compatibility, and a browser start refused for every seat but the UI operator (the operator's own whitelist still applies) |
| `tests/outbound.spec.ts` | Outbound 收口: loopback/private/link-local/metadata literals, a wildcard whitelist that still cannot reach the machine, shell target extraction, a browser start refused at the tool gate with a high-severity alert, and a private fetch refused at the policy gate |
| `tests/review-context.spec.ts` | Review context collector: changed-file/import/mentioner priority, size and file caps, skipped dependency/generated/lock paths, and path-escape refusal |
| `tests/github-pr.spec.ts` | GitHub pull requests: URL parsing, `gh pr view` JSON, and CheckRun and StatusContext rollup normalization |
| `tests/external-intake.spec.ts` | Jira webhook and ADF normalization, Linear AgentSession normalization, and rejection of an empty provider payload |
| `tests/panel-settings.spec.tsx` | The settings groups, drafts and history |
| `tests/panel-prompts.spec.tsx` | The Prompts page |
| `tests/panel-deployment.spec.tsx` | The Deployment page |
| `tests/panel-panel.spec.tsx` | The panel's search, glossary and route memory |
| `tests/verification.spec.ts` | Operator verification: the worker shell, the receipt a ready report needs, a moved HEAD, a forbidden command and the snapshot cap |
| `tests/shards.spec.ts` | Router shards: Thread affinity, stable ids and the spread of a sample |
| `tests/chat-router.spec.ts` | The chat chief-of-staff: settings presets, brief trimming, session matching and the dispatch tools |
| `tests/context-governor.spec.ts` | The opt-in deterministic early-masking pass: ten-turn tool masking with the command, exit code, character count and full-output path, short-output head/tail non-duplication, idempotence when the same step runs twice, the default-off policy, and the same replacements against a real Session surface |
| `tests/sandbox-grant.spec.ts` | The Windows workspace grant: deterministic capability SID, DSH's exact access mask, and the separate file/directory Low-label passes |
| `tests/appcontainer.spec.ts` | The AppContainer launcher: argv wrapping, csc discovery order, the embedded source's profile, capability and `--sid` markers, and the worktree grant's profile ACE |
| `tests/draft.spec.ts`, `tests/prompt-config.spec.ts`, `tests/markdown.spec.ts`, `tests/marks.spec.ts` | Draft states, merges and the save bar's line; the prompt configuration by section and the line diff; the Markdown subset and its links; the mark of every state the views classify |
| `tests/locales.spec.ts`, `tests/styles.spec.ts` | The copy in both languages, the stylesheet |
| `tests/class-docs.spec.ts` | Every class in `src` has a JSDoc block before it |
| `tests/appcontainer-setup.spec.ts` | `prepareAppContainer` driven end to end against a recording `run`: the launcher and `sid.txt` written together, the page scratch directory opened for Modify, every ancestor traversed, the loopback exemption added, and both files removed when a step fails |
| `tests/fetch-page.spec.ts` | `fetch_page`'s `curl` argv, the status marker it reads back, the private and non-http addresses refused before the sandbox starts, charset decoding, the Markdown structure it keeps (headings, lists, tables, fences, links), article extraction against a page with navigation and the whole-page fallback when the article is too short, the plain-text fallback, and a stub worker delivering a response file |
| `tests/docs.spec.ts` | Numbered documents link only to earlier ones, every local link resolves, no document has merge conflict markers, and this document's tables list every module and every test |
| `tests/approval-card.spec.ts` | An approval queued into the ticket's chat as a card, the card JSON each channel sends (QQ keyboard, Telegram inline keyboard, Feishu interactive card, DingTalk and WeCom markdown), the commands and button payloads, and a decision taken from the chat, refused without a reason, or refused for someone the Source has not admitted |
| `tests/reload.spec.ts` | A Source waiting for credentials the panel has not saved yet, and the connection closing once the saved values change or the Source is switched off |
| `tests/source-probe.spec.ts` | The card's connection test: QQ asking its token endpoint for the saved AppID and Secret, Telegram naming the bot it authenticated as, DingTalk taking an app token, a refusal reported in the platform's words, and a credential not filled in yet being reported without a call |

`tests/fixtures/` holds what several tests share: `host.ts`, a simulated DeepSeek Harness host; `panel-server.ts` and `panel.tsx`, the fake management API and the panel around a page; `deployment.ts`, a resolved deployment; `git.ts`, the environment of every git the tests start, which names no repository; and `async.ts`.

Buildability is judged at HEAD, the release artifact. The owner chose not to rewrite history, so the intermediate commit `e8e6af7` is kept as-is even though its tree does not build alone; `0479fa3` and later run `tsc --noEmit`, the test suite and the bundled build. Screenshots are PNG or JPEG only; WebP is not an accepted evidence format.

A merge checkpoint is bound to one `attempt|tree|patch` hash and one attempt id: a changed attempt or patch withdraws the pending card (or denies an approved one) before a new card is raised, and a newer screenshot is not attached to an older attempt's card. Project planning creates its seats and project inside one transaction, so a write failure leaves neither a half-built team nor a project record.

## Persistence

One SQLite file, `<stateDir>/orchestrator.sqlite`, which only the Store opens.

| Table | Holds | Written by |
| --- | --- | --- |
| `trigger` | Each Trigger, its time `at` in the one form `Date#toISOString` gives, set when the Engine receives it, so times compare as text | Engine |
| `disposition` | Where each Trigger went: `filtered` with the Source's reason code, its Eval and Decision, the Tickets it reached, by fan-out or attachment, whether it was requeued, the Tickets that handed it back with their reasons, and those whose Executor acknowledged or answered it | Engine |
| `trigger_thread` | Which Threads each Trigger is on, with its time and whether a person wrote it, so a Thread's Triggers are read without scanning every Trigger, in order of time and then id: a page of a Thread's timeline continues from a `<at>|<id>` cursor, and Triggers that share a time are not skipped | Store, with each Trigger |
| `thread` | Threads: Subscriptions, the Tickets that follow it for context, queued Triggers, the Eval in progress, the count of its expiries and `meta`; the generated columns `active`, set while Triggers are queued or an Eval runs, and `subscribed`, its Source while a Ticket subscribes to it | Engine; Sources write `meta` |
| `ticket` | Tickets with their Mandate, origin, execution, Assignments, Channels, Inputs and the Threads they follow; the generated columns `open`, set while it has not ended, and `active`, set while Inputs are undelivered or the latest Assignment is pending or running | Engine |
| `decision` | Decisions, by Thread | Engine |
| `effect` | The effect queue: per kind and key, the payload, its order, failed attempts with the last error, and when it is due | Effects; the schema 11 migration queues what earlier versions kept for the main Session |
| `outbox` | The receipt of each message for a Channel, by id, with the Ticket it is for and its `status`, `pending`, `sent` or `dropped`, kept so an id is never queued twice; for a dropped message, when and why, as the generated column `dropped`, its time, and a reason code. A message that waits has a `reply` effect, which holds its attempts | The Outbox |
| `kv` | Every other record, by key | The part that names it |

A generated column is computed from its row's JSON and is empty outside its set, and each has an index over its set, so a pass reads only active work. A database that predates a column gets it when the Store opens it.

`KV` (`src/kv.ts`) defines each key-value record's owner, key and type. All readers and writers use these entries; only migration code names older keys.

| Records | Keys or contents |
| --- | --- |
| Schema | Current schema version |
| Settings versions | `settings-revision`, `settings-version:<n>`, `settings-block-revision:<block>`; snapshots include origin, Policy version and affected Tickets |
| Prompt versions | `prompt-revision`, `prompt-version:<n>` |
| Main Session | `master-id` |
| Session prompt history | `session-prompts:<session id>` |
| Source state | Read positions such as `github-cursor:<number>`, PR CI fingerprints and seen Feishu-topic messages; keys begin with the kind or `thread-` plus a Thread key |
| Display names | `source-labels:<source id>` |

Dismissal is stored on its Decision. Input text is rendered from the Ticket when read, so neither needs a separate key-value record.

Read caches use bounded in-memory `TextCache` instances and are lost on restart. A Session paging through an original Source record or prompt preview must reread offset 0 after a restart. Feishu links resolved after intake are cached the same way; link-based search finds them only after that link has been read during the current process lifetime.

Nothing deletes old records yet, so these grow without bound: the `trigger`, `disposition` and `decision` rows; ended Tickets and their Threads; the outbox's receipts; and in `kv`, every saved settings revision and prompt version, the prompt revisions each Session worked under, and the Sources' records per Thread and per Issue or pull request.

`SCHEMA_VERSION` only increases. A database of a newer version refuses to start; `src/app/migration.ts` upgrades a database of the pre-release schema 10 once, at start, and refuses an older one.

## Model-facing interfaces

### Main Session tools

The main Session has 14 application tools:

| Purpose | Tools |
| --- | --- |
| Read and route | `orchestrator_read`, `orchestrator_route` |
| Manage Tickets | `orchestrator_ticket_retry`, `orchestrator_ticket_request_status`, `orchestrator_ticket_note` |
| Re-evaluate | `orchestrator_trigger_requeue` |
| Assess proactive work | `orchestrator_eval`, `orchestrator_eval_read`, `orchestrator_eval_decide` |
| Communicate and unsubscribe | `orchestrator_reply`, `orchestrator_thread_unsubscribe` |
| Configure | `orchestrator_settings_save`, `orchestrator_policy_sync`, `orchestrator_prompts_save` |

`orchestrator_route` accepts 1–20 decisions in order. Each accept, attach, stop or ignore runs as a separate Engine command. It also permits ignoring an inferred candidate directly from its card. `orchestrator_ticket_note` sends a fact as context, not authority.

Settings saves select `policy`, `eval`, `executor`, `pause`, or `source`; the last also names its Source id. A prompt save with `preview: true` composes text without saving.

The main Session also has DeepSeek Harness's `skill`, `bash`, `read`, `read_image`, `job_output`, `job_list` and `job_kill`. Avoiding code reads is a prompt rule, not a tool restriction.

### Presets and wait limits

New main Sessions use `dsh-superagent-router` (`ROUTER_PRESET`). Shell commands and job waits return after 5 seconds. If the Web UI selects another preset before the first turn, `Sessions` restores this preset, or the preset the Ticket's Trigger names for a worker.

The `noWait` guard in `src/app/sessions.ts` refuses main-Session shell commands that invoke `sleep` at a command position, shell `timeoutMs` above 30 seconds, and `job_output` waits above 5 seconds. Reports and job results arrive automatically, so waiting only delays incoming candidates.

A worker created with `standard` instead of `dsh-superagent-worker` keeps DSH's standard preset behavior (its shell commands wait up to 60 seconds) while `WORK_TOOLS` still trims its tools to the work set.

Existing main Sessions on `standard` also need explicit timeouts for foreground commands and job waits; otherwise that preset's defaults hold the step for 60 and 30 seconds respectively. The host determines the current preset through `presetForSession`, falls back to the Session projection or header, and assumes `standard` if it cannot read the value.

### Executor tools

Each Executor has six application tools:

| Tool | Purpose |
| --- | --- |
| `orchestrator_read` | Read resources available to its own Ticket |
| `orchestrator_ack` | Acknowledge a request |
| `orchestrator_report` | Report progress or an outcome, binding a pull request under the pull-request rules |
| `orchestrator_thread_unrelated` | Drop an unrelated attached Thread, hand back its owned follow-ups and tell the main Session why |
| `orchestrator_thread_follow` | Subscribe to a related Thread for context and tell the main Session |
| `orchestrator_trigger_handback` | Hand back a message once, with a reason carried by its candidate |

A hand-back returns `queued: false` if another Ticket still owns the message, or this Ticket never owned it. For example, a bot message went to Eval independently.

The worker preset is defined in `cordis.patch.yml`; each worker Session is created with the preset named on its Trigger's meta (`workerPresetOf`), which defaults to `dsh-superagent-worker`. `WORK_TOOLS` in `src/app/sessions.ts` retains available file, search, shell, job, web, skill, todo and subagent tools. Workers do not receive tools for asking or presenting to a person, changing the profile, scheduling work outside worker slots, starting or messaging other Sessions, or editing external documents. Tool calls are refused after the Ticket ends.

`workOnly` also installs `forbiddenCommand` (`src/app/command-guard.ts`), which refuses `git push` and `gh pr create`, `merge`, `close` or `reopen`, including `gh api` writes to the pull-request endpoints, on the worker's shell and its subagents' shells. Pushing and the pull request belong to whoever dispatched the ticket, and the refusal is a hard one because a prompt instruction was not enough: a review ticket pushed and opened its pull request while its prompt said not to. Commits, fetches, rebases and read-only `gh` calls stay allowed. Each judged shell call is appended to `stateDir/command-audit.jsonl` (`src/app/command-audit.ts`) with its decision, so what a worker tried is readable after the fact.

A worker with a `roleProfile` also gets a real skill gate (`src/app/role-gate.ts`). `workOnly` listens to the agent's `tools/post-execute` event and records a `skill` call only when the call succeeded and the result was not an error; the recorded name is normalized and kept per worker. Before `write`, `edit`, `bash`, `pwsh`, `job_kill`, `web_search` or `web_fetch`, the guard checks that set against the profile's `gateSkills` and refuses the call with a "load ... before using ..." message when none loaded. This reads the tool result, not the model's claim. `release` clears the set, and the tool allowlist is additionally narrowed to `profile.tools` when that list is non-empty, so a reviewer or UI operator cannot write even after loading its gate skill.

`StallWatch` (`src/app/stall-watch.ts`) is the deterministic half of the official Watchdog loop: every 15 minutes it looks at the running Tickets, and a Ticket that has not changed for 45 minutes is reported once to the main Session as a `stall:<ticketId>` notice, with retry or stop left to a person. It never stops a Ticket and never spends a model call. A repeated look at the same quiet Ticket says nothing; a Ticket that moved and went quiet again is a new episode.

`executor.lengthContinuations` (default 1, 0 to 2) bounds how many turns a worker continues after DSH closed one at its output-token ceiling (`turn/end` with reason `max-tokens`). The continuation runs in the same worker Session, Assignment and workspace, so saved work stays in place, and its prompt asks the worker to read what it already produced and finish the rest instead of repeating finished steps. A normal end, a block, an error or an abort never continues; a Ticket whose Assignment ended, or that no longer accepts work, is left alone.

### Result shapes and assessment context

Routing results use `{decision?, reason, ticket?}`. `orchestrator_route` returns `{results}`, preserving item order and adding each item's `trigger_id` and `kind`. Invalid or refused items return `refused` and a reason without stopping the batch.

Settings and prompt saves return the saved configuration. Policy sync returns the Source, allowed-list size, and `added` and `removed` names.

`orchestrator_eval` returns context rather than instructions. Assessment instructions live in `runtime/admission` (`prompts/admission.md`), and rules in `runtime/policy`. Its context includes:

- The Trigger text, up to 4,000 characters, with image ids and other Triggers in the batch.
- Up to eight `related_tickets`, open ones first, and `tickets_total`.
- The Eval's `policy_version`.
- A Thread window: the first five messages and five on either side of the Trigger. Messages use `{id, from, at, text}`, normally limited to 400 characters, or 1,200 for the two on either side. Truncated messages include `chars`; image references use `images`.
- Other loaded messages as `{id, from, preview}` stubs of 50 characters. `orchestrator_eval_read` expands them by id.

Ticket cards use the closed `TICKET_STATES` set from `src/app/cards.ts`: an open stage such as `person/review` or `working/queued`, or an ended outcome. Acknowledgements are limited to 100 words whether submitted through accept, assessment or `orchestrator_ack`.

### Read resources

`RESOURCES` in `src/app/resources.ts` defines the resources and generates the tool's `resource` description.

| Resources | Content |
| --- | --- |
| `tickets`, `triggers`, `threads`, `decisions` | Paged lists as `{items, next_offset}`; activity lists put newest first |
| `decision/<id>` | One Decision |
| `thread/<key>` | Label, Tickets, recent Decisions and a page of Triggers |
| `trigger/<id>` | Message text, replied-to Trigger and neighboring messages, excluding CI runs |
| `ticket/<id>` | Related ids, source-batch Triggers, Threads, and first pages of Assignments and Inputs |
| Ticket subresources | `/assignments`, `/inputs`, `/assignment`, `/result`, `/report/<assignment id>`, `/transcript`, `/message/<n>`, `/input/<id>` |
| `settings`, `settings/<block>` | Revisions and summaries, or a complete block ready to save |
| `prompts`, `prompts/<revision>`, `prompts/current`, `prompts/defaults`, `prompt-preview/<id>` | Prompt configurations and composed text |
| `models`, `models/<provider>` | Available models |
| `feishu/<trigger id>/…`, `github/…` | Original Source records, described in the Source skills |

Ticket Threads are marked `context` for context-only follows and `bound` for Source bindings. Assignment pages are newest first and include report previews. Continue lists with `next_offset`. `/input/<id>` accepts an Input's name or id. `settings` includes small blocks in full and summarizes Policy and Source blocks.

Source resources include message neighborhoods, `github/pulls/<n>/thread/<comment id>` and `github/commits/<sha>/checks`.

An original's messages read in one compact shape, `{id, from, at, text, reply_to?, path?, line?, url?}`, not as GitHub or Feishu records them.

An Executor Session reads only its own Ticket, its Threads, the Triggers that reached it or that its request held, the prompt versions it worked under and the originals, and its pages leave out the ids of what it cannot read, Decisions and other Tickets.

Every id a page shows reads through one of these, so a Session walks from one object to the next; hashes nothing reads by, such as an Eval's id or a Policy version, stay off the pages.

A text page has 4,000 UTF-16 code units by default and 8,000 at most, a list 20 items by default and 50 at most.

The names `event/`, `task/` and `observation/` of earlier versions still resolve.

### Messages delivered to Sessions

These messages are steered into the main Session's turn:

| Message | Content |
| --- | --- |
| Candidate | Batch Trigger cards, Thread, `related_tickets`, `tickets_total`, `delivered_to`, referenced Tickets from Issue/PR links, `handed_back` reasons and the next action |
| `follow_up` | One message as its Executor sees it, `replies_to`, receiving Tickets, and the reminder that Executors decide it while the main Session may only stop work |
| `worker_report` | Ticket card, originating Trigger, state and summary up to 600 characters; `chars` and a read pointer when truncated |
| `worker_attention` | Ticket card carrying the question |

Other notices are injected without waking the main Session: `ticket_ended`, `settings_saved`, prompt saves, Trigger requeues, dropped Subscriptions and context follows. A settings notice names the block, changed paths and `read: settings/<block>`. The main Session receives no redundant notice for a save, requeue, unsubscribe or attach it performed itself.

Workers receive assignments and Inputs inline. The first message includes the title, up to 1,500 characters of assignment text and the source Trigger card. Inputs carry a Trigger card with up to 600 characters and `replies_to`, or plain Input text. Read pointers appear only for truncated content.

### Panel-only actions

There is no tool for dismissing an unavailable Decision, rerunning setup, refreshing Source display names, or sending an Executor-owned human follow-up to Eval. The last action is deliberately refused by `orchestrator_trigger_requeue`. Other panel actions have equivalent tools.

Most built-in instructions live in `prompts/*.md`, with one sentence per line joined by `promptFile`. Source skills live in `skills/dsh-superagent-*/SKILL.md`. Tool descriptions and fixed notices such as restart recovery notes remain in code. Assessment instructions live only in `prompts/admission.md`.

`tests/model-surface.spec.ts` checks these surfaces for drift. [004 Prompts](004-prompts.md) explains the team's editable parts.

## Configuration reload

Every plugin configuration key except `stateDir` is volatile. The panel's Deployment settings and DeepSeek Harness's Plugin Manager edit them through DeepSeek Harness's configuration form; the host writes `cordis.patch.yml` and updates the values in place, and dsh-superagent reads each limit when it uses it, so a change applies without a restart.

A settings save that changes a Source field setup reads, such as an account's CLI, and any save while setup waits, restarts dsh-superagent. DeepSeek Harness's settings service does not serve the entry during that restart, so after its own restart dsh-superagent asks it to read the entry again, and an open form becomes editable again.

## Reviewing a change against real data

Point `DSH_HOME` at a temporary directory and create a new profile there. Copy the database from a backup, disable every Source, pause processing and remove the main Session id. Give the GitHub and Feishu CLIs read-only stand-ins.

## Open questions

- Trust: which Trigger fields are trusted, such as the Source's actor and Thread membership, and which are not, such as the body and quotes.
- Deployment isolation: the agent's profile on its own pinned DeepSeek Harness installation, so upgrading DeepSeek Harness elsewhere does not break it.

## 本仓库的实现差异

本篇正文保留英文（上游写法），只改了模块表和测试表：本仓新增的 33 个 `src` 文件都已列进表里，包括 `src/sources/dingtalk.ts`、`telegram.ts`、`qq.ts`、`wecom.ts`、`approval.ts`、`feishu-api.ts`，以及 `src/app/role-*.ts`、`memory.ts`、`knowledge.ts`、`skills.ts` 和治理页客户端。正文描述仍是上游架构，读的时候以表格里的模块清单为准。
