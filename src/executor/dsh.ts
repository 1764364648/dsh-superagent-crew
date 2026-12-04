/** DSH executor: manages one persistent worker session and workspace directory per ticket. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { scopeParentOf } from '@deepseek-ai/dsh-scope'
import { mkdir, rmdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { key, latestAssignment, latestReport, liveTicket, runningAssignment, threadKey, waitsForPerson } from '../core/index.ts'
import type { AssessmentOutcome, Assignment, EngineForExecutor, Execution, Executor, Mandate, PolicyEffect, Ticket, TicketInput, Trigger }
  from '../core/index.ts'
import type { Machine } from '../deployment.ts'
import { ensureWorkspaceGrant, hardLinkedPaths, runAsWorker, statusPaths, verifyDirectory } from '../infra/environment.ts'
import type { Settings } from '../policy.ts'
import type { Store } from '../app/store.ts'
import { Later, type Effects } from '../app/effects.ts'
import { executionRoot, type Variable } from '../app/execution-environment.ts'
import type { Sessions } from '../app/sessions.ts'
import { WorktreeNameSchema } from '../app/assessment.ts'
import { resultRelay } from '../app/notices.ts'
import { bindingOf, chooseProfile, profileOf, teammateNames, withProfile } from '../app/wakers.ts'
import { withKnowledge } from '../app/governance.ts'
import type { Project } from '../app/projects.ts'
import { KV } from '../kv.ts'
import { flowStageFor } from '../app/flow-skills.ts'
import type { HealthEntry } from '../infra/health.ts'
import { cancelled, collectJob, killJobs, runningJobs, stopBackground, stopSubagents, until, untilQuiet } from './background.ts'

const now = (): string => new Date().toISOString()
/** Shared with the panel: a project card can open a node session without a lookup. */
import { ticketOfSession, workerSessionId } from '../core/session-id.ts'
export { ticketOfSession, workerSessionId }
/** Whether two workspace paths name the same directory; Windows paths compare case-insensitively. */
const sameWorkspace = (left: string, right: string): boolean => {
  if (!left || !right) return false
  const a = resolve(left), b = resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}
/** Maximum runtime for a workspace prepare command. */
const PREPARE_TIMEOUT_MS = 10 * 60_000
/** Maximum transient retry attempts for a launch or worker turn, and the initial backoff before resuming a turn. */
const TRANSIENT_TRIES = 3, TRANSIENT_BACKOFF_MS = 15_000
/** How long a worker's background work may run on after its turn ended before it is stopped and the worker reported waiting. */
const BACKGROUND_LIMIT_MS = 30 * 60_000
/** How long a host stop waits for the workers' background work to stop. */
const SHUTDOWN_STOP_MS = 10_000
/** How long a worker that goes on after a passing failure waits for a worker slot, or for processing to resume, between looks. */
const SLOT_WAIT_MS = 5000
/** True when an input comes from a person (a non-context human trigger or a direct text input such as a status request). */
const fromPerson = (input?: TicketInput): boolean => input?.kind === 'trigger' ? !!input.human && !input.context : input?.kind === 'text'
/**
 * Internal error thrown when a ticket's workspace prepare command fails during launch.
 * DshExecutor catches it to mark the ticket failed immediately rather than retrying automatically, because an existing directory counts as prepared and an automatic retry would treat whatever a failed prepare command left behind in the directory as a prepared workspace.
 */
class PrepareFailed extends Error {}
const PASSING = new RegExp(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE', 'UND_ERR', 'socket hang up', 'fetch failed',
  'network error', 'overloaded', 'rate limit', '\\b(?:408|429|50[0-4])\\b'].join('|'), 'i')
/**
 * True when an error represents a transient network or model-provider failure: an HTTP 408, 429, or 5xx status, or a
 * connection that was refused, reset, timed out, or could not resolve its host.
 */
export function transient(error: unknown): boolean {
  const status = (error as { status?: unknown } | undefined)?.status
  if (typeof status === 'number') return status === 408 || status === 429 || status >= 500
  const text = error instanceof Error ? `${error.name} ${error.message} ${String((error as { code?: unknown }).code ?? '')}` : String(error)
  return PASSING.test(text)
}
/** The slice of the experimental Agent Teams service this executor uses to start a group's named teammates. */
interface TeamSpawn {
  listMembers(agent: Agent): { name: string; status: string }[]
  spawnTeammate(agent: Agent, request: {
    name: string; description: string; prompt: { type: 'text'; text: string }[]; context: 'fresh' | 'fork'; provider: string; signal: AbortSignal
  }): Promise<unknown>
}
/** Appends a stable 12-character ticket ID suffix to a validated English worktree name. */
const ticketWorktreeName = (name: string, id: string): string => `${WorktreeNameSchema.parse(name)}-${id.slice(0, 12)}`
/** Host dependencies used by `DshExecutor`. */
export interface ExecutorHost {
  /** DSH Cordis context: agents and their events, and the subprocess service used to run prepare commands. */
  readonly context: Context
  /** Where the Executor reports what happened to Assignments and Inputs. */
  readonly engine: Pick<EngineForExecutor, 'assignmentStarted' | 'inputsDelivered' | 'inputsRead' | 'turnEnded' | 'deliveryFailed' | 'report'
    | 'assignmentInterrupted'>
  readonly store: Pick<Store, 'tickets' | 'triggers' | 'set' | 'get' | 'keys' | 'settings' | 'atomic' | 'afterCommit'>
  /** Durable effect queue through which launches and input deliveries run. */
  readonly effects: Pick<Effects, 'enqueue' | 'handle'>
  /** The `worker` health entry, which reports whether background worker event handling failed. */
  readonly health: HealthEntry
  readonly machine: Pick<Machine, 'stateDir'>
  readonly lifetime: AbortSignal
  /** Session manager for worker sessions and for relaying worker reports to the main Session. */
  readonly sessions: Pick<Sessions, 'ensure' | 'prompt' | 'promptedId' | 'relay' | 'holds'>
  closing(): boolean
  /** Whether processing is paused, which holds launches and input deliveries. */
  paused(): boolean
  /** Execution environment variables for `ticket`, passed to its workspace prepare command. */
  environment(ticket: Ticket): Variable[]
  sourceLink(trigger: Trigger, signal?: AbortSignal): Promise<{ source_url?: string; source_url_read?: string }>
  /** Stored Trigger of the message `trigger` replies to, when it replies to one. */
  repliedTo(trigger: Trigger): Trigger | undefined
  /** True once a code-review ticket's structured result is on disk; its deliverable is that submit, not prose. */
  reviewSubmitted?(ticketId: string): boolean
}
/** Looks up a ticket's origin trigger in Store. */
export const sourceTrigger = (host: { store: Pick<Store, 'triggers'> }, ticket: Ticket): Trigger | undefined =>
  host.store.triggers.get(ticket.origin.triggerId)
/**
 * The sidebar title of a project node's Session: `[3/7] 岗位 · 标题`. A ticket outside a project keeps its own title.
 * DSH names a Session in its list and nothing else, so that list is the only way into a node's conversation: the title
 * has to say which step of the plan the Session is, or a person cannot tell the next baton from the last one.
 * DSH truncates a title at about 30 characters, so the project title stays out of it and the position goes first.
 */
export function workerTitle(host: { store: Pick<Store, 'triggers' | 'get'> }, ticket: Ticket): string {
  const meta = sourceTrigger(host, ticket)?.meta as { projectId?: unknown; projectItem?: unknown } | undefined
  const projectId = meta?.projectId, itemId = meta?.projectItem
  if (typeof projectId !== 'string' || typeof itemId !== 'string') return ticket.title
  const project = host.store.get<Project>(KV.projects.project(projectId))
  const index = project ? project.workItems.findIndex(item => item.id === itemId) : -1
  if (!project || index < 0) return ticket.title
  const item = project.workItems[index]!
  return `[${index + 1}/${project.workItems.length}] ${item.roleName} · ${item.title}`
}

/**
 * Returns additional system-prompt mandate instructions for a worker beyond the request: for work accepted proactively under
 * rules (`strength === 'inferred'`), restricts authorization to small internal changes within the rule scope; returns `''` for explicit requests.
 */
export function mandateInstructions(mandate: Pick<Mandate, 'strength'>): string {
  return mandate.strength === 'inferred' ? 'This ticket has limited proactive authorization. Independently verify that it is a small change '
    + 'internal to one module within the accepted rule scope. If it requires public-interface or behavior changes, new interaction, product '
    + 'decisions or clarification, stop and report dropped; do not expand scope.' : ''
}
/** Builds a newly accepted ticket's Execution metadata: its worktree name, workspace directory, and assignment text. */
export function ticketExecution(ticket: Ticket, outcome: Extract<AssessmentOutcome, { kind: 'accept' }>, settings: Settings,
  stateDir: string): Execution {
  const name = ticketWorktreeName(outcome.name ?? '', ticket.id)
  const source = ticket.origin.triggerId
  const note = outcome.note ? `\nRouting note (not the source request): ${outcome.note}` : ''
  const ruleIds = ticket.mandate.basis.rules
  const rules = settings.policy.rules.filter(rule => ruleIds?.includes(rule.id))
    .map(rule => `\n- ${rule.name} (${rule.id}): ${rule.instruction}`).join('')
  const precedence = rules ? `\nMatched rules; their procedure and communication instructions take precedence over the default acknowledgement and messaging policy for this ticket:${rules}` : ''
  // The origin trigger is delivered alongside the assignment, so `assignment` omits the trigger text.
  const assignment = ticket.mandate.strength === 'inferred' && ruleIds
    ? `Proactively accepted under ${ruleIds.join(', ')}. Scope: ${outcome.scope}.${precedence}${note}`
    : note.trim()
  const testResources = (outcome.testResources ?? []).map(item => item.trim()).filter(Boolean).slice(0, 12)
  // Declared resources are the only ones the worker may test on; saying one is unreachable beats quietly using another.
  const testText = testResources.length ? `${assignment ? '\n' : ''}Test resources declared by the requester: ${testResources.join('; ')}. `
    + 'Test on exactly these; if one is unreachable, say so and ask instead of substituting another device. Before you report results, '
    + 'submit real screenshots with orchestrator_evidence (screenshot plus a caption naming what is shown): a UI change needs the rendered '
    + 'screen, a device run needs the screen of that run. A file list, a line count or a diff is not a screenshot.' : ''
  return { name, directory: settings.executor.workspace === 'shared'
    ? executionRoot(settings, stateDir)
    : join(executionRoot(settings, stateDir), name), assignment: `${assignment}${testText}`,
  ...(testResources.length ? { testResources } : {}) }
}
/** Character limits for inline assignment and trigger text in worker messages; longer text is read via its resource. */
const ASSIGNMENT_CHARS = 1500, TRIGGER_CHARS = 600
/** Returns `text` up to `limit` characters, or a truncated preview with total character count and the resource path to read the full text. */
const capped = (text: string, limit: number, read: string) =>
  text.length <= limit ? { text } : { text: `${text.slice(0, limit)}…`, chars: text.length, read }
/**
 * Formats a Trigger for worker delivery: author, thread, timestamp, text up to `TRIGGER_CHARS`, source message link,
 * optional routing note, and a preview of the replied-to message when the worker has not yet seen it.
 */
export function triggerMessage(trigger: Trigger, link: { source_url?: string; source_url_read?: string }, note?: string, repliesTo?: Trigger) {
  return { trigger_id: trigger.id, from: trigger.actor.id, thread: threadKey(trigger.threads[0]!), at: trigger.at,
    ...capped(trigger.text, TRIGGER_CHARS, `trigger/${trigger.id}`), ...link, ...(note ? { routing_note: note } : {}),
    ...(repliesTo ? { replies_to: { trigger_id: repliesTo.id, preview: repliesTo.text.replace(/\s+/g, ' ').slice(0, 160) } } : {}) }
}
/** Formats a peer trigger from the ticket's acceptance batch with author, timestamp, 160-character preview, and read resource path. */
export const batchLine = (trigger: Trigger) => ({ trigger_id: trigger.id, from: trigger.actor.id, at: trigger.at,
  preview: trigger.text.replace(/\s+/g, ' ').slice(0, 160), read: `trigger/${trigger.id}` })
/** Returns the other triggers in a ticket's origin batch (excluding the primary `origin.triggerId`), oldest first. */
export const batchOf = (host: { store: Pick<Store, 'triggers'> }, ticket: Ticket): Trigger[] => ticket.origin.triggerIds
  .filter(id => id !== ticket.origin.triggerId).flatMap(id => host.store.triggers.get(id) ?? [])
const RESUMED = 'This ticket ended earlier and the message that follows, on its thread, resumed it under the same mandate. If it asks for '
  + 'more within the original scope, inspect the worktree, git history and PR state and continue; if it asks for work beyond that scope or '
  + 'for another ticket, hand it back with orchestrator_trigger_handback and report dropped; if it needs nothing, such as thanks, '
  + 'report dropped without a message. Report ready when the follow-up is done. Do not repeat completed work.'
const RETRIED = 'A person retried this ticket. Continue the assignment from the current worktree, git history and PR state.'
/** Formats a policy-change input for the worker; inputs recorded before `effect` existed fall back to a general notice. */
function policyMessage(effect?: PolicyEffect): string {
  if (!effect) return 'Policy change: the access or admission rules changed. Check that the remaining work stays within the assignment.'
  return ['Policy change:',
    ...(effect.rules ?? []).map(rule => rule.change === 'disabled'
      ? `Rule ${rule.name} (${rule.id}), which this ticket was accepted under, no longer applies: finish only a change within it, or report dropped.`
      : `Rule ${rule.name} (${rule.id}), which this ticket was accepted under, changed. Keep the remaining work within it as it reads now: ${rule.instruction}`),
    ...effect.proactive === false ? ['Work inferred from a rule is no longer accepted, as the accept mode is no longer auto: finish only '
      + 'what is in progress within the assignment, or report dropped, and take on nothing new.'] : [],
    ...effect.requesterAllowed === false ? [`The sender this ticket is for, ${effect.requester ? `${effect.requester.id} on ${effect.requester.source}` : 'who '
      + 'asked for it'}, may no longer start work here: finish the assignment within its scope, and take no new requests from them on it.`] : []].join('\n')
}
/** Resource path under which a worker session reads the full text of a ticket input. */
export const inputResource = (ticketId: string, inputId: string): string => `ticket/${ticketId}/input/${key(inputId)}`
/**
 * Formats a ticket input for worker delivery: a `trigger` rendered via `trigger` (or by its ID and read path when absent),
 * a `policy-changed` notice, a `resumed` notice, an orchestrator `note`, or a `text` input as written.
 * Returns `undefined` for legacy `reopen` inputs, which are historical only because the schema 11 migration converted pending reopen inputs into text inputs.
 */
export function inputMessage(input: TicketInput, trigger?: object): string | undefined {
  // Mark triggers arriving on context-only subscriptions so the worker knows they are not addressed to the ticket.
  if (input.kind === 'trigger') return JSON.stringify({ ...trigger ?? { trigger_id: input.triggerId, read: `trigger/${input.triggerId}` },
    ...input.context ? { context: true } : {} })
  if (input.kind === 'policy-changed') return policyMessage(input.effect)
  if (input.kind === 'resumed') return RESUMED
  if (input.kind === 'note') return `Note from the orchestrator, for context only: ${input.text}`
  return input.kind === 'text' ? input.text : undefined
}
/**
 * Tracks active and starting worker sessions against the configured concurrency limit: a ticket holds a slot while its
 * worker's turn runs, while its shell jobs or subagents run after that turn ended, and while a launch or wake starts that worker.
 * DshExecutor reserves slots synchronously before awaiting launch or wake work so two starts cannot take the last slot,
 * and allows one extra slot beyond the limit for human follow-ups (`by === 'person'`) so they never wait behind new launches.
 */
export class WorkerSlots {
  /** Tickets currently holding a startup slot, mapped to whether the start is a launch, a wake, or a wake for a person's message. */
  private readonly starting = new Map<string, 'launch' | 'wake' | 'person'>()
  /**
   * @param running - Returns the ticket IDs whose worker holds a slot (see `DshExecutor.running`).
   * @param max - Returns the configured maximum number of concurrent worker slots.
   */
  constructor(private readonly running: () => string[], private readonly max: () => number) {}
  /** Number of slots currently in use across running workers and starting reservations. */
  used(): number { return new Set([...this.running(), ...this.starting.keys()]).size }
  /** How many launches may run concurrently: the slots not held by a running worker or a wake reservation. */
  launches(): number {
    const wakes = [...this.starting].flatMap(([ticketId, by]) => by !== 'launch' ? [ticketId] : [])
    return this.max() - new Set([...this.running(), ...wakes]).size
  }
  /**
   * Reserves a startup slot for `ticketId`; idempotent if `ticketId` already holds a starting slot.
   * A wake for a person's message (`by === 'person'`) may use one extra slot beyond `max()`.
   * Call `free(ticketId)` once the worker turn is running or the launch/wake attempt ends.
   * @throws Later when no slot is free.
   */
  reserve(ticketId: string, by: 'launch' | 'wake' | 'person'): void {
    if (this.starting.has(ticketId)) return
    if (this.used() >= this.max() + (by === 'person' ? 1 : 0)) throw new Later('No worker slot is free')
    this.starting.set(ticketId, by)
  }
  /** Releases `ticketId`'s starting slot once its worker session is running or the launch/wake attempt has ended. */
  free(ticketId: string): void { this.starting.delete(ticketId) }
}

/**
 * Executes ticket assignments in persistent per-ticket DSH worker sessions and isolated workspace directories.
 * Queues launches and input deliveries through Effects, manages concurrency with WorkerSlots, listens for `agent/status`,
 * `agent/inbox/claimed`, `session/event` and `agent/error` events on the Cordis context, and reports status transitions back to Engine.
 * Runtime, Engine, worker tools, and management routes use this class to prepare, launch, deliver to, stop, and resume ticket assignments.
 */
export class DshExecutor implements Executor {
  private readonly disposers: (() => void)[] = []
  private readonly slots: WorkerSlots
  /** Transient failure counts tried so far: keyed by `assignment.id` for worker turns and `launch:<assignment.id>` for launches. */
  private readonly transient = new Map<string, number>()
  /** Assignment IDs currently waiting on a transient-failure backoff timer before resuming their worker turn. */
  private readonly resuming = new Set<string>()
  /**
   * The looks at background work of workers that went idle, by ticket, which hold their slots; a look ends when its worker
   * runs again or its Assignment ends.
   */
  private readonly settling = new Map<string, AbortController>()
  /** The stops of tickets' background work that run, by ticket, which a launch or a delivery of the ticket waits for. */
  private readonly stopping = new Map<string, Promise<void>>()
  /** The jobs workers left to a person when they handed off, by ticket, and the collecting of their ends. */
  private readonly left = new Map<string, { jobs: Set<string>; collect: AbortController }>()
  /** When a person's message typed into a worker's Session last started a turn, by ticket. */
  private readonly personal = new Map<string, string>()
  /** Turns continued after an explicit length stop, by `assignment.id`, bounded by `executor.lengthContinuations`. */
  private readonly continued = new Map<string, number>()
  /** The timers of workers that go on after a passing failure, which dispose clears. */
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  /** Registers the `launch` and `delivery` effect handlers; both are held (concurrency limit 0) while processing is paused. */
  constructor(private readonly host: ExecutorHost) {
    this.slots = new WorkerSlots(() => host.store.tickets.open().filter(ticket => this.running(ticket)).map(ticket => ticket.id),
      () => host.store.settings().executor.maxWorkers)
    // Each launch reserves a worker slot so launches run concurrently while slots are free.
    host.effects.handle('launch', payload => this.launchQueued(payload), { limit: () => host.paused() ? 0 : this.slots.launches(),
      retry: [5000, 300_000] })
    // Failed input deliveries are recorded on the ticket itself rather than reported through the `delivery` effect health entry (`quiet: true`).
    host.effects.handle('delivery', payload => this.deliverQueued(payload.ticketId), { limit: () => host.paused() ? 0 : 4, quiet: true })
  }
  /** Populates a newly accepted ticket's `execution` attributes (worktree name, workspace directory, assignment text, and Waker). */
  prepare(ticket: Ticket, outcome: Extract<AssessmentOutcome, { kind: 'accept' }>): Ticket {
    const source = sourceTrigger(this.host, ticket)
    const base = ticketExecution(ticket, outcome, this.host.store.settings(), this.host.machine.stateDir)
    // A project that names a GitHub repository materializes it on the host and passes the local checkout here; the
    // deployment-wide executor.repository remains the fallback for ordinary tickets and local-path projects.
    const projectRepository = typeof source?.meta.projectRepository === 'string' ? source.meta.projectRepository.trim() : ''
    // A project runs its nodes in one shared workspace: the checkout itself, so the person sees one workspace per
// project instead of one per node. Each node still gets its own Session and its own clean context; only the
// directory is shared, and the project executes its items strictly one at a time.
    const execution = projectRepository ? { ...base, repository: projectRepository, directory: projectRepository } : base
    const request = `${ticket.title}\n${source?.text ?? ''}`
    // A project assigns this ticket to a named digital employee; honour it instead of keyword routing, so the company
    // staffing plan is not silently replaced by whichever Waker happens to match the request text.
    const staffing = source?.meta.projectStaffing
    const forced = staffing && typeof staffing === 'object' && 'kind' in staffing && 'id' in staffing
      ? staffing as { kind: 'waker' | 'group'; id: string } : undefined
    const staffed = staffing && typeof staffing === 'object' && 'role' in staffing
      ? staffing as { itemId?: string; role?: string } : undefined
    const projectItem = source?.meta.projectItem
    const profile = forced
      ? profileOf(this.host.store, forced.kind, forced.id)
      : chooseProfile(this.host.store, request)
    if (forced && !profile) throw new Error(`Project staffing points to ${forced.kind} ${forced.id}, which is no longer enabled`)
    const flow = flowStageFor({ itemId: staffed?.itemId ?? (typeof projectItem === 'string' ? projectItem : undefined), role: staffed?.role ?? profile?.role })
    const profileDirectory = profile && this.host.store.settings().executor.workspace !== 'shared' ? profile.directory : ''
    const assignment = withKnowledge(profile ? withProfile(execution.assignment, profile, flow) : execution.assignment, this.host.store, request)
    return { ...ticket, execution: profile
      ? { ...execution, assignmentBase: execution.assignment, waker: bindingOf(profile), assignment, flowNode: flow.node, flowSkills: [...flow.skills],
        ...profileDirectory ? { directory: profileDirectory } : {} }
      : { ...execution, assignmentBase: execution.assignment, assignment } }
  }
  /**
   * Runs the configured `executor.prepare` command for a new ticket workspace in its parent directory with the ticket's
   * execution environment variables, then verifies the directory as the worker sees it.
   * A failed prepare command throws `PrepareFailed`, which is not retried automatically; an empty directory it left is removed, a non-empty one kept.
   * @throws PrepareFailed with the command's output when the prepare command fails.
   */
  private async prepareDirectory(ticket: Ticket): Promise<void> {
    const directory = ticket.execution?.directory ?? ''
    const settings = this.host.store.settings()
    // The execution root is the worktree's parent when workspaces are isolated and the ticket directory itself when
    // they are shared, so prepare runs inside the sandbox either way. `dirname(directory)` used to be the cwd, which
    // with shared workspaces landed in the state directory's surroundings — outside the granted tree.
    const root = executionRoot(settings, this.host.machine.stateDir)
    await mkdir(root, { recursive: true })
    const repository = (ticket.execution?.repository ?? settings.executor.repository).trim()
    // A configured repository turns each isolated ticket directory into its own git worktree; without it the old
    // directory-plus-prepare flow is unchanged.
    if (repository && settings.executor.workspace === 'isolated' && !sameWorkspace(directory, repository)) {
      const branch = `dsh/${ticket.execution?.name ?? ticket.id}`
      const signal = AbortSignal.any([this.host.lifetime, AbortSignal.timeout(PREPARE_TIMEOUT_MS)])
      const add = (args: string[]) => runAsWorker(this.host.context.subprocess, ['git', '-C', repository, ...args], repository, signal)
      // The HEAD the branch is cut from is the review's base: diffing against the repository's main branch instead would
      // include every commit the base branch already carries, and the merge gate would see changes the ticket never made.
      const head = (await add(['rev-parse', 'HEAD'])).trim()
      await add(['worktree', 'add', directory, '-b', branch]).catch(async (error: unknown) => {
        // An existing branch is attachable; any other failure is reported instead of silently running outside a worktree.
        await add(['worktree', 'add', directory, branch]).catch(() => {
          throw new PrepareFailed(`Could not create worktree ${branch} at ${directory}: ${error instanceof Error ? error.message : String(error)}`)
        })
      })
      await runAsWorker(this.host.context.subprocess, ['git', '-C', directory, 'config', 'dsh.base', head], directory, signal)
    }
    const command = settings.executor.prepare.trim()
    const env = Object.fromEntries(this.host.environment(ticket).map(variable => [variable.key, variable.value]))
    // Enforce a timeout so a hung prepare command (such as on a credential prompt) fails the ticket instead of holding a worker slot indefinitely.
    const signal = AbortSignal.any([this.host.lifetime, AbortSignal.timeout(PREPARE_TIMEOUT_MS)])
    if (command) await runAsWorker(this.host.context.subprocess, ['sh', '-c', command], root, signal, env)
      .catch(async (error: unknown) => {
        // Remove an empty directory left by a failed prepare command so a later retry does not treat it as already prepared.
        await rmdir(directory).catch(() => { /* Absent, or holding what the command wrote, which the output explains. */ })
        throw new PrepareFailed(`The prepare command failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    await mkdir(directory, { recursive: true })
    await verifyDirectory(directory, this.host.context.subprocess, this.host.lifetime)
  }
  /** Enqueues a `launch` effect for an accepted or resumed assignment; launches start in queue order as worker slots free up. */
  start(ticket: Ticket, assignment: Assignment): void {
    this.host.effects.enqueue('launch', assignment.id, { ticketId: ticket.id, assignmentId: assignment.id })
  }
  /** Enqueues a `delivery` effect to steer pending inputs into `ticket`'s running worker session. */
  deliver(ticket: Ticket, _assignment: Assignment): void { this.host.effects.enqueue('delivery', ticket.id, { ticketId: ticket.id }) }
  /** Launches a queued assignment unless its ticket ended or a newer assignment replaced it meanwhile. */
  private async launchQueued({ ticketId, assignmentId }: { ticketId: string; assignmentId: string }): Promise<void> {
    const ticket = this.host.store.tickets.get(ticketId)
    const assignment = ticket && latestAssignment(ticket)
    if (!ticket || !liveTicket(ticket) || assignment?.id !== assignmentId || assignment.state !== 'pending') return
    this.slots.reserve(ticketId, 'launch')
    try { await this.launch(ticket, assignment); this.transient.delete(`launch:${assignmentId}`) }
    catch (error) {
      // Shutdown or pause re-queues the launch for resume, and transient network/provider errors retry with backoff.
      // A failed prepare command is not retried automatically because an existing directory counts as prepared, so retrying
      // would treat whatever a failed prepare command left behind in the directory as a prepared workspace; instead the
      // ticket is marked failed and waits until new human input or an explicit retry arrives.
      if (this.host.closing() || error instanceof Later) throw error
      if (!(error instanceof PrepareFailed) && this.retries(`launch:${assignmentId}`, error)) throw error
      this.launchFailed(ticketId, assignmentId, error)
    } finally { this.slots.free(ticketId) }
  }
  /**
   * Delivers queued inputs to a running assignment one by one, re-reading ticket state before each delivery so delivery
   * stops immediately if the ticket ended or another assignment took over.
   */
  private async deliverQueued(ticketId: string): Promise<void> {
    // A stop of the worker's background work ends with a cancel, which would drop what is delivered meanwhile.
    await this.stopped(ticketId)
    const first = this.host.store.tickets.get(ticketId)
    const target = first && liveTicket(first) ? runningAssignment(first) : undefined
    if (!first || !target || !first.undelivered.length) return
    let woken = false
    try {
      for (;;) {
        const ticket = this.host.store.tickets.get(ticketId)
        const assignment = ticket && liveTicket(ticket) ? runningAssignment(ticket) : undefined
        const inputId = ticket?.undelivered[0]
        if (!ticket || !assignment || inputId === undefined) return
        // Waking an idle worker reserves a slot (including the extra slot reserved for human follow-ups).
        const sessionId = workerSessionId(ticketId)
        if (!woken && !this.running(ticket)) {
          // A person's message wakes its worker ahead of new launches, in the slot kept for it.
          const person = ticket.undelivered.some(id => fromPerson(ticket.inputs.find(item => item.id === id)))
          this.slots.reserve(ticketId, person ? 'person' : 'wake')
          woken = true
        }
        const input = ticket.inputs.find(item => item.id === inputId)
        try {
          // Recreate the worker session if it was externally deleted.
          if (!this.host.context.agents.get(sessionId as SessionId)) {
            await this.host.sessions.ensure(sessionId, ticket.execution?.directory ?? '', workerTitle(this.host, ticket), 'worker')
          }
          if (input) await this.deliverInput(ticket, assignment, input)
        } catch (error) {
          if (this.host.closing() || error instanceof Later) throw error
          const current = this.host.store.tickets.get(ticketId)
          if (!current || !liveTicket(current) || runningAssignment(current)?.id !== assignment.id) return
          this.host.engine.deliveryFailed(ticketId, assignment.id, String(error))
          throw error
        }
        this.host.engine.inputsDelivered(ticketId, assignment.id, [inputId])
      }
    } finally { if (woken) this.slots.free(ticketId) }
  }
  private async deliverInput(ticket: Ticket, assignment: Assignment, input: TicketInput): Promise<void> {
    // Re-check right before session delivery because the ticket may have ended while awaiting `sourceLink`.
    const live = () => {
      const current = this.host.store.tickets.get(ticket.id)
      if (!current || !liveTicket(current) || runningAssignment(current)?.id !== assignment.id) throw new Error('The ticket ended or another Assignment took it over')
      // A stop of the worker's background work that started meanwhile ends with a cancel, which would drop the Input.
      if (this.stopping.has(ticket.id)) throw new Later('The worker\'s background work is stopping')
    }
    live()
    const trigger = input.kind === 'trigger' ? await this.triggerCard(ticket, input.triggerId, input.note) : undefined
    const message = inputMessage(input, trigger)
    if (message === undefined) return
    const text = message.length > ASSIGNMENT_CHARS ? JSON.stringify(capped(message, ASSIGNMENT_CHARS, inputResource(ticket.id, input.id))) : message
    await this.host.sessions.prompt(workerSessionId(ticket.id), input.id, text, 'steer', live)
  }
  /** Formats a trigger on `ticket` for the worker, including a preview of the replied-to message when the worker has not yet seen it. */
  private async triggerCard(ticket: Ticket, triggerId: string, note?: string): Promise<object | undefined> {
    const trigger = this.host.store.triggers.get(triggerId)
    if (!trigger) return undefined
    const parent = this.host.repliedTo(trigger)
    const seen = parent && (parent.id === ticket.origin.triggerId || ticket.inputs.some(item => item.kind === 'trigger' && item.triggerId === parent.id))
    return triggerMessage(trigger, await this.host.sourceLink(trigger), note, seen ? undefined : parent)
  }
  /**
   * After the ending transaction commits (so a rollback leaves the worker working, and a launch the same transaction queued
   * starts after it): ends the look at its background work, cancels its turn unless its last word was a `ready` or `dropped`
   * report with no Input delivered since, and stops its shell jobs and subagents, including jobs it left to a person.
   */
  stop(ticket: Ticket, assignment: Assignment, reason: string): void {
    this.transient.delete(assignment.id); this.transient.delete(`launch:${assignment.id}`)
    const report = assignment.report
    const busy = !!assignment.deliveredAt && !!report && assignment.deliveredAt >= report.at
    const ownTurn = (report?.state === 'ready' || report?.state === 'dropped') && !busy
    const sessionId = workerSessionId(ticket.id)
    this.host.store.afterCommit(() => {
      this.settling.get(ticket.id)?.abort()
      const agent = this.host.context.agents.get(sessionId as SessionId)
      // A cancelled old turn still emits one idle after the next assignment is attached. Mark that turn so its idle is
      // dropped instead of being recorded as the new assignment's turn end.
      if (!ownTurn && agent && agent.status !== 'idle') cancelled.add(agent)
      if (!ownTurn) agent?.cancel({ kind: 'user' }, { keepInbox: false })
      // Its shell jobs and subagents stop with it, also those of a worker that ends its own turn.
      this.stopWork(ticket.id, reason)
      this.left.get(ticket.id)?.collect.abort(); this.left.delete(ticket.id); this.personal.delete(ticket.id)
    })
  }
  /** Stop what a ticket's worker runs in the background (see `stopBackground`). */
  private stopWork(ticketId: string, reason: string, keepInbox = false): void {
    this.track(ticketId, stopBackground(this.host.context, workerSessionId(ticketId), reason, keepInbox))
  }
  /** A stop of a ticket's background work, which a launch or a delivery of the ticket waits for while it runs. */
  private track(ticketId: string, stop: Promise<void>): void {
    const entry: Promise<void> = Promise.all([this.stopping.get(ticketId), stop.catch(() => {})]).then(() => {})
      .finally(() => { if (this.stopping.get(ticketId) === entry) this.stopping.delete(ticketId) })
    this.stopping.set(ticketId, entry)
    void this.background(stop)
  }
  /** Wait for a stop of the ticket's background work that runs, unless the host stops first. */
  private async stopped(ticketId: string): Promise<void> {
    const stopping = this.stopping.get(ticketId)
    if (stopping) await until(stopping, this.host.lifetime)
  }
  /**
   * On a host stop, for a bounded time: stop each loaded worker's background work, keeping its inbox; then end the collecting
   * of the jobs left to a person, which were killed, and cancel a worker turn that started meanwhile, keeping its inbox.
   */
  async shutdown(): Promise<void> {
    const agents = this.host.store.tickets.list().map(ticket => this.host.context.agents.get(workerSessionId(ticket.id) as SessionId))
      .filter((agent): agent is Agent => agent !== undefined)
    const stop = async () => {
      await Promise.allSettled(agents.map(agent => stopBackground(this.host.context, agent.id, 'dsh-superagent stopped', true)))
      for (const { collect } of this.left.values()) collect.abort()
      const running = agents.filter(agent => agent.status !== 'idle')
      for (const agent of running) agent.cancel({ kind: 'user' }, { keepInbox: true })
      await Promise.allSettled(running.map(agent => agent.whenIdle()))
    }
    await until(stop(), undefined, SHUTDOWN_STOP_MS)
  }
  /** Number of open tickets whose worker holds a worker slot: its turn runs, or its shell jobs or subagents still run after its turn ended. */
  activeCount(): number { return this.host.store.tickets.open().filter(ticket => this.running(ticket)).length }
  /** Whether a ticket's worker holds a worker slot: its turn runs, or its shell jobs or subagents do after its turn ended. */
  private running(ticket: Ticket): boolean {
    if (!runningAssignment(ticket)) return false
    return this.host.context.agents.get(workerSessionId(ticket.id) as SessionId)?.status === 'running' || this.settling.has(ticket.id)
  }
  /** Marks a ticket failed after its launch fails; the ticket waits until new human input or an explicit retry arrives. */
  private launchFailed(ticketId: string, assignmentId: string, error: unknown): void {
    // The report keeps only the message, which is not enough to place a launch failure; log the stack once so the cause is
    // visible in the service log rather than only as "aborted before spawn" on the ticket.
    const stack = error instanceof Error ? error.stack ?? error.message : String(error)
    this.host.context.logger.error('dsh-superagent: ticket %s launch failed: %s', ticketId, stack)
    const ticket = this.host.store.tickets.get(ticketId)
    if (!ticket || !liveTicket(ticket) || latestAssignment(ticket)?.id !== assignmentId) return
    this.failed(ticketId, String(error))
  }
  /** Records a `failed` report on the ticket and relays the failure to the main Session in one transaction. */
  private failed(ticketId: string, summary: string): void {
    this.host.store.atomic(() => {
      const updated = this.host.engine.report(ticketId, { state: 'failed', summary })
      this.relay(resultRelay(updated, 'failed', summary))
    })
  }
  private relay({ id, text }: { id: string; text: string }): void { this.host.sessions.relay(id, text) }
  /**
   * Spawns the group's missing teammates through the official Agent Teams service before the Lead receives its assignment.
   * A group cannot run as a single worker: when the service is absent or a member cannot be spawned, the launch fails with
   * a message naming the missing piece instead of silently downgrading the group.
   */
  private async ensureTeammates(agent: Agent, ticket: Ticket): Promise<void> {
    const binding = ticket.execution?.waker
    if (!binding || binding.kind !== 'group') return
    const profile = profileOf(this.host.store, 'group', binding.id)
    if (!profile) throw new Error(`The group ${binding.name} is disabled or missing a member`)
    const teams = this.host.context.get('agentTeams') as TeamSpawn | undefined
    if (!teams) throw new Error('Official Agent Teams is not enabled in this deployment; enable the Agent Team profile before using groups')
    let roster: { name: string; status: string }[]
    try { roster = teams.listMembers(agent) } catch (error) {
      throw new Error(`Agent Teams cannot resolve this ticket's Lead (${String(error)})`)
    }
    const names = teammateNames(profile.members)
    for (const member of profile.members.slice(1)) {
      const name = names.get(member.id) ?? member.name
      const existing = roster.find(item => item.name === name)
      if (existing) {
        if (existing.status === 'failed') throw new Error(`Teammate ${name} (${member.name}) failed earlier in this session; start a new group ticket`)
        continue
      }
      const prompt = [`You are "${member.name}", ${member.role}, a teammate in the group "${profile.name}" for the ticket "${ticket.title}".`,
        member.brief && `Remit: ${member.brief}`,
        member.instruction && `Standing instructions:\n${member.instruction}`,
        member.skills.length && `Skills to prefer: ${member.skills.join(', ')}.`,
        member.tools.length && `Tool scope: ${member.tools.join(', ')}.`,
        member.memory.trim() && `Working notes:\n${member.memory.trim()}`,
        'Wait for the Lead to send your task. Do not start work or write files before that message; when it arrives, work in the',
        'shared workspace, report through send_message to the Lead, and update the shared task board.'].filter(Boolean).join('\n')
      const spawned = await teams.spawnTeammate(agent, { name, description: `${member.name} · ${member.role}`,
        prompt: [{ type: 'text', text: prompt }], context: 'fresh', provider: 'spawn', signal: this.host.lifetime }) as
        { member?: { id?: string; phase?: string; error?: string } } | undefined
      if (spawned?.member?.phase === 'failed') throw new Error(`Teammate ${name} (${member.name}) failed to start: ${spawned.member.error ?? 'unknown error'}`)
      // Agent Teams inherits the Lead's tools. Narrow the child itself, not only its prompt, so a reviewer cannot
      // write, a build verifier cannot edit source, and a teammate cannot reach past its remit.
      await this.narrowTeammate(member.tools, spawned?.member?.id, `${member.name} · ${member.role}`)
      roster.push({ name, status: 'active' })
    }
    // The group's union existed only so children could be spawned with enough tools. The Lead itself keeps its
    // own narrower scope, so the coordinator cannot write code just because a member can.
    await this.narrowAgent(agent, profile.members[0]!.tools, `${profile.name} Lead`)
  }
  /** Applies a member's tool list to the direct child AgentTeams just spawned under the Lead. */
  private async narrowTeammate(tools: string[], childId: string | undefined, label: string): Promise<void> {
    if (!tools.length) return
    if (!childId) throw new Error(`Teammate ${label} started without a child session id; its tool scope could not be applied`)
    const found = this.host.context.agents.get(childId as SessionId)
    if (found) {
      await this.narrowAgent(found, tools, label)
      return
    }
    // A durable teammate can exist while its Agent is only created on the first message (AgentTeams keeps a lazy
    // child here). Apply the role scope when that Agent appears, which is before its loop starts, rather than
    // blocking the Lead from ever sending the first message.
    this.host.context.on('agent/created', async ({ agent }) => {
      if (agent.id !== childId) return
      await this.narrowAgent(agent, tools, label)
    })
    const appeared = this.host.context.agents.get(childId as SessionId)
    if (appeared) await this.narrowAgent(appeared, tools, label)
  }
  /** Restricts one live Agent to the tools its profile names, after filtering to those this deployment knows. */
  private async narrowAgent(agent: Agent, tools: string[], label: string): Promise<void> {
    if (!tools.length) return
    const parent = scopeParentOf(agent)
    let allow = tools.filter(name => agent.ctx.tools.get(name, parent))
    // AgentTeams can report a member active before its fresh tool scope is published. Wait briefly for the inherited
    // tool registry; narrowing while it is still empty would either fail the ticket or leave the child unrestricted.
    for (let attempt = 0; !allow.length && attempt < 20; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 100))
      allow = tools.filter(name => agent.ctx.tools.get(name, parent))
    }
    if (!allow.length) throw new Error(`${label} names no tool this deployment provides; refusing to run it unrestricted`)
    agent.ctx.tools.restrict({ allow })
  }
  private async launch(ticket: Ticket, assignment: Assignment): Promise<void> {
    const current = () => {
      if (this.host.closing()) throw new Error('dsh-superagent is stopping')
      if (this.host.paused()) throw new Later('Processing is paused')
      const stored = this.host.store.tickets.get(ticket.id)
      return !!stored && liveTicket(stored) && latestAssignment(stored)?.id === assignment.id
    }
    const source = sourceTrigger(this.host, ticket)
    const workspace = ticket.execution?.directory ?? ''
    if (!current()) return
    // Prepare the workspace directory once; an existing directory counts as already prepared, including worktrees created before `prepare` commands existed.
    if (!await stat(workspace).then(() => true, () => false)) {
      await this.prepareDirectory(ticket)
      if (!current()) return
    }
    if (!current()) return
    // A worktree populated before its first confined command keeps the ACL it had at creation, so the sandbox grant
    // on the workspace root would not reach its existing files. Repair the whole tree before the worker starts, and
    // repeat it on every assignment because a retry may reuse a directory prepared under an older grant.
    await ensureWorkspaceGrant(workspace, this.host.context.subprocess,
      AbortSignal.any([this.host.lifetime, AbortSignal.timeout(PREPARE_TIMEOUT_MS)]))
    if (!current()) return
    const sessionId = workerSessionId(ticket.id)
    const agent = await this.host.sessions.ensure(sessionId, workspace, workerTitle(this.host, ticket), 'worker')
    if (!current()) return
    // A group ticket's Lead gets its named teammates before it reads the assignment, so delegation can start at once.
    await this.ensureTeammates(agent, ticket)
    if (!current()) return
    // The background work of the Assignment this one replaces stops first, so its end does not clear this one's message.
    await this.stopped(ticket.id)
    if (!current()) return
    // A message put back for this Assignment may still wait in the Session, kept by a restart's cancel or persisted across a
    // crash, where this launch's message would take it into a step beside the copy delivered next: that copy is the only one.
    for (const id of this.host.store.tickets.get(ticket.id)?.undelivered ?? []) agent.inbox.remove(this.host.sessions.promptedId(id))
    // The first message holds the assignment and the source Trigger; a later Assignment's says only what is new, unless the
    // Session lost the first, such as when someone deleted it.
    const first = `assignment:${ticket.id}`
    const later = ticket.assignments.length > 1
    const told = await this.host.sessions.holds(sessionId, first)
    if (!current()) return
    const retried = ticket.assignments.at(-2)?.endedReason === 'retried' ? { note: RETRIED } : {}
    const assignmentText = ticket.execution?.assignment ?? ''
    const { text: brief, chars, read } = capped(assignmentText, ASSIGNMENT_CHARS, `ticket/${ticket.id}/assignment`)
    const card = told || !source ? undefined : await this.triggerCard(ticket, source.id)
    if (!current()) return
    const batch = told ? [] : batchOf(this.host, ticket).map(batchLine)
    const text = told ? JSON.stringify({ ticket_id: ticket.id, assignment_id: assignment.id, assignment: ticket.assignments.length, ...retried })
      : JSON.stringify({ ticket_id: ticket.id, title: ticket.title, assignment_id: assignment.id, ...(brief ? { assignment: brief } : {}),
        ...(read ? { assignment_chars: chars, assignment_read: read } : {}), ...(card ? { trigger: card } : {}),
        ...(batch.length ? { batch } : {}), ...retried })
    // A resumed same Assignment still needs its own launch message id; the first one is already held by the Session.
    const requestId = later ? `assignment:${ticket.id}:${assignment.id}` : told
      ? `assignment:${ticket.id}:${assignment.id}:recovery:${ticket.undelivered.at(-1) ?? 'resume'}` : first
    await this.host.sessions.prompt(sessionId, requestId, text, 'queue',
      () => { if (!current()) throw new Error('Launch authorization changed before worker delivery') },
      () => { this.host.engine.assignmentStarted(ticket.id, assignment.id) })
    this.host.engine.assignmentStarted(ticket.id, assignment.id)
  }
  /** Returns the stored ticket for `agent` when it is a worker session, or undefined otherwise. */
  private ticketOf(agent: Agent): Ticket | undefined {
    const ticketId = ticketOfSession(agent.id)
    return ticketId === undefined ? undefined : this.host.store.tickets.get(ticketId)
  }
  /** Subscribes to host `agent/status`, `agent/inbox/claimed`, `session/event` and `agent/error` events for worker sessions. Call once at startup. */
  install(): void {
    const ctx = this.host.context
    this.disposers.push(ctx.on('agent/status', ({ agent, status }) => {
      // A turn that starts ends the look at its worker's background work; the turn's own idle looks afresh.
      if (status === 'running') { this.settling.get(ticketOfSession(agent.id) ?? '')?.abort(); return }
      // The turn a stop of the worker's subagents woke and cancelled is no turn of the worker's.
      if (status !== 'idle' || cancelled.delete(agent) || this.host.closing()) return
      const ticket = this.ticketOf(agent)
      const assignment = ticket && runningAssignment(ticket)
      if (ticket && assignment && liveTicket(ticket)) void this.background(this.workerIdle(ticket, assignment, agent))
    }))
    // A person's message typed into a worker's Session, which the ticket does not record.
    this.disposers.push(ctx.on('agent/inbox/claimed', ({ agent, message }) => {
      const ticketId = ticketOfSession(agent.id)
      if (ticketId !== undefined && message.source.kind === 'user') this.personal.set(ticketId, now())
    }))
    // The Inputs a message of dsh-superagent's carries, which its worker reads once the Session took the message into its
    // history: a step that claimed it may be cancelled or fail before, which drops it.
    this.disposers.push(ctx.on('session/event', (session, event) => {
      const ticketId = ticketOfSession(session.id)
      if (event.type !== 'user/message' || ticketId === undefined || event.data.source.kind !== 'dsh-superagent' || this.host.closing()) return
      const message = event.data
      void this.background(Promise.resolve().then(() => {
        const read = this.host.store.tickets.get(ticketId)?.inputs.filter(input => input.kind === 'trigger' && !input.readAt
          && this.host.sessions.promptedId(input.id) === message.id).map(input => input.id) ?? []
        if (read.length) this.host.engine.inputsRead(ticketId, read)
      }))
    }))
    // A turn DSH ended at its output-token ceiling is an unfinished turn, not a finished one: continue it in the same
    // worker Session, within the Executor's budget, instead of letting a cut-off answer pass as the assignment's result.
    this.disposers.push(ctx.on('session/event', (session, event) => {
      const ticketId = ticketOfSession(session.id)
      if (event.type !== 'turn/end' || event.data.reason.kind !== 'max-tokens' || ticketId === undefined || this.host.closing()) return
      void this.background(Promise.resolve().then(() => { this.continueCut(ticketId) }))
    }))
    this.disposers.push(ctx.on('agent/error', ({ agent, error }) => {
      const ticket = this.ticketOf(agent)
      const assignment = ticket && runningAssignment(ticket)
      if (!ticket || !assignment || !liveTicket(ticket) || this.host.closing()) return
      if (this.retries(assignment.id, error)) { this.resumeAfter(ticket.id, assignment.id, error); return }
      void this.background(Promise.resolve().then(() => { this.failed(ticket.id, String(error)) }))
    }))
  }
  /** Unsubscribes from host agent events and clears any pending transient-retry timers. */
  dispose(): void {
    for (const dispose of this.disposers.splice(0)) dispose()
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
  }
  /**
   * Reconciles running and pending assignments across open tickets after a host restart: notifies Engine of interrupted
   * running assignments and re-queues pending launches (which earlier versions may have kept outside the effect queue),
   * while failed launches (`waitsForPerson`) wait for a person's message or a retry.
   */
  resume(): void {
    // Launch pending tickets oldest first (in acceptance order).
    for (const ticket of this.host.store.tickets.open().sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      const running = runningAssignment(ticket), latest = latestAssignment(ticket)
      if (running) {
        // A restart within this process left DSH's Sessions, jobs and subagents running: they stop first. The inbox keeps an
        // Input that was handed over but not yet taken.
        this.host.context.agents.get(workerSessionId(ticket.id) as SessionId)?.cancel({ kind: 'user' }, { keepInbox: true })
        this.stopWork(ticket.id, 'dsh-superagent restarted', true)
        this.host.engine.assignmentInterrupted(ticket.id, running.id)
      }
      else if (latest?.state === 'pending' && !waitsForPerson(ticket)) this.start(ticket, latest)
    }
  }
  /** Runs background worker event handling and updates the `worker` health entry on failure or recovery. */
  private background(work: Promise<void>): Promise<void> {
    const { health } = this.host
    return work.then(() => { if (health.get()?.state === 'error') health.set({ state: 'ready', detail: 'Worker events are handled', at: now() }) },
      (error: unknown) => { health.set({ state: 'error', detail: String(error), at: now() }) })
  }
  /**
   * Checks whether `error` is a transient failure with retry attempts remaining under `key`, mutating `this.transient`:
   * increments the attempt counter and returns `true` when retrying, or deletes `key` from `this.transient` and returns `false` when non-transient or out of tries.
   */
  private retries(key: string, error: unknown): boolean {
    const tries = this.transient.get(key) ?? 0
    if (!transient(error) || tries >= TRANSIENT_TRIES) { this.transient.delete(key); return false }
    this.transient.set(key, tries + 1)
    return true
  }
  /** Schedules a worker turn retry with exponential backoff after a transient provider or network error. */
  private resumeAfter(ticketId: string, assignmentId: string, error: unknown): void {
    const tries = this.transient.get(assignmentId)!
    const text = `Your last turn failed for a passing reason (${String(error).slice(0, 200)}). Continue the assignment where it stopped.`
    this.resuming.add(assignmentId)
    const go = () => {
      if (this.host.closing()) return
      const ticket = this.host.store.tickets.get(ticketId)
      if (!ticket || !liveTicket(ticket) || runningAssignment(ticket)?.id !== assignmentId) { this.resuming.delete(assignmentId); return }
      // Wait while processing is paused or no wake slot is free.
      if (this.host.paused()) { this.after(SLOT_WAIT_MS, go); return }
      const sessionId = workerSessionId(ticketId)
      const waking = !this.running(ticket)
      try { if (waking) this.slots.reserve(ticketId, 'wake') } catch (failure) {
        if (!(failure instanceof Later)) throw failure
        this.after(SLOT_WAIT_MS, go); return
      }
      const sent = this.host.sessions.prompt(sessionId, `retry:${assignmentId}:${tries}`, text, 'queue')
      void this.background(sent.finally(() => { if (waking) this.slots.free(ticketId); this.resuming.delete(assignmentId) })
        .catch(failure => { this.failed(ticketId, String(failure)) }))
    }
    this.after(TRANSIENT_BACKOFF_MS * 2 ** (tries - 1), go)
  }
  /**
   * Continues `ticket`'s worker after DSH closed a turn at its output-token ceiling, as far as
   * `executor.lengthContinuations` allows per Assignment: the worker picks up the same Session, Assignment and workspace,
   * so the cut turn's saved work stays in place and only the unfinished part is asked for again. Tickets whose Assignment
   * ended, or that no longer accept work, are left alone.
   */
  private continueCut(ticketId: string): void {
    const ticket = this.host.store.tickets.get(ticketId)
    const assignment = ticket && runningAssignment(ticket)
    if (!ticket || !assignment || !liveTicket(ticket)) return
    const allowed = this.host.store.settings().executor.lengthContinuations
    const done = this.continued.get(assignment.id) ?? 0
    if (done >= allowed) return
    this.continued.set(assignment.id, done + 1)
    const text = `Your last turn was cut off at its output-token limit (continuation ${done + 1} of ${allowed}). Continue this`
      + ` assignment from where it stopped: read what you already wrote or produced, then finish the remaining work without`
      + ` repeating finished steps. push and pull requests stay with the dispatcher.`
    try {
      const sent = this.host.sessions.prompt(workerSessionId(ticketId), `continue:${assignment.id}:${done + 1}`, text, 'queue')
      void this.background(sent.catch((failure: unknown) => { this.continued.set(assignment.id, done); throw failure }))
    } catch (failure) {
      this.continued.set(assignment.id, done)
      throw failure
    }
  }
  /** Schedules `then` to run after `ms` milliseconds unless `dispose()` is called first. */
  private after(ms: number, then: () => void): void {
    const timer = setTimeout(() => { this.timers.delete(timer); then() }, ms)
    timer.unref?.()
    this.timers.add(timer)
  }
  /**
   * A worker that handed off to a person frees its slot: its subagents stop, and its shell jobs, such as a server for the
   * person, are left to the person until the Assignment ends. They hold no slot and run past any limit; their ends are
   * collected, so none wakes the worker outside a slot, and the worker reads of each at its next turn.
   */
  /**
   * Records a handed-off worker's working tree on its ticket branch. The worker's sandbox allows writes only inside its
   * own worktree, so its own `git commit` into the shared repository's git directory is refused; without a commit the
   * review and merge gates would see an empty branch and lose the change the worker made. The platform, which runs
   * outside that sandbox, commits the working tree for the worker instead.
   */
  private async recordWorktree(ticket: Ticket): Promise<void> {
    const directory = ticket.execution?.directory ?? ''
    const settings = this.host.store.settings()
    const repository = (ticket.execution?.repository ?? settings.executor.repository).trim()
    if (!directory || !repository || settings.executor.workspace !== 'isolated') return
    const signal = AbortSignal.any([this.host.lifetime, AbortSignal.timeout(PREPARE_TIMEOUT_MS)])
    const run = async (args: string[]): Promise<string> =>
      runAsWorker(this.host.context.subprocess, ['git', '-C', directory, ...args], directory, signal)
    try {
      const dirty = (await run(['status', '--porcelain'])).trim()
      if (!dirty) return
      const links = hardLinkedPaths(directory, statusPaths(dirty))
      if (links.length) {
        // A hard link does not carry the worktree grant; it inherits the linked file's own DACL, so committing one
        // would hide an alias to a file outside the sandbox behind a normal-looking change.
        this.host.context.logger.warn('dsh-superagent refused to record %s hard link(s) of ticket %s: %s', links.length, ticket.id, links.join(', '))
        throw new Error(`hard link(s) in the worktree alias files outside it: ${links.join(', ')}`)
      }
      const files = dirty.split('\n').length
      await run(['add', '-A'])
      await run(['-c', 'user.name=dsh-superagent', '-c', 'user.email=superagent@localhost', 'commit', '-m',
        `worker: ${ticket.title}`, '-m', `Platform commit on behalf of the ticket worker (${files} file(s)); `
        + 'the worker sandbox cannot write the shared repository index itself.'])
      this.host.context.logger.info('dsh-superagent recorded %s change(s) of ticket %s on its branch', files, ticket.id)
    } catch (error) {
      this.host.context.logger.warn('dsh-superagent could not record ticket %s worktree: %s', ticket.id, String(error))
    }
  }
  private handOff(ticketId: string, agent: Agent): void {
    this.track(ticketId, stopSubagents(this.host.context, agent, true))
    const left = this.left.get(ticketId) ?? { jobs: new Set<string>(), collect: new AbortController() }
    this.left.set(ticketId, left)
    for (const job of runningJobs(this.host.context, agent.id, left.jobs)) {
      left.jobs.add(job.id)
      void this.background(collectJob(this.host.context, agent.id, job, left.collect.signal).then(async ended => {
        if (!ended) return
        const note = `Your background job ${ended.name} ended: ${ended.status}.`
        await this.host.sessions.prompt(agent.id, `ended:${job.id}`, note, { inject: 'Background job ended' })
      }))
    }
  }
  private async workerIdle(ticket: Ticket, idle: Assignment, agent: Agent): Promise<void> {
    await agent.whenIdle()
    // A turn that failed for a passing reason goes on after its backoff, which is no end of the turn.
    if (this.resuming.has(idle.id) || agent.status !== 'idle') return
    // A turn that ended as turns do starts the count of passing failures again.
    this.transient.delete(idle.id)
    // The ticket while the Assignment that went idle runs it.
    const live = () => {
      const stored = this.host.store.tickets.get(ticket.id)
      return stored && liveTicket(stored) && runningAssignment(stored)?.id === idle.id ? stored : undefined
    }
    // A worker whose last word was its result, a question for a person, or a blocked or failed report handed off to a person;
    // an Input delivered after its result or question is new work.
    const handedOff = (stored: Ticket) => {
      const assignment = runningAssignment(stored), report = assignment?.report
      const since = !!assignment?.deliveredAt && !!report && assignment.deliveredAt >= report.at
      // A report that already carries an outcome is the worker's result, not a lull it will speak again from: a blocked or
      // failed report ends the turn as a ready one does, otherwise the ticket stays open with the verdict already given.
      const settled = report?.state === 'ready' || report?.state === 'blocked' || report?.state === 'failed'
      return ((settled || !!stored.attention) && !since) || waitsForPerson(stored)
    }
    const before = live()
    if (!before || this.host.closing()) return
    // A turn a person started in the Session is the person's work, which goes on in the background as any turn's does.
    const report = runningAssignment(before)?.report, person = this.personal.get(ticket.id)
    // The worker read what reached it before a turn that ended: one it handed off with, or one whose background work ended.
    if (handedOff(before) && !(report && person && person > report.at)) {
      // The worker's own commit cannot land in the shared repository from its sandbox, so its branch carries the change only
      // because the platform records the working tree here, before the ticket settles and review or merge reads the branch.
      await this.recordWorktree(before)
      this.host.engine.turnEnded(ticket.id, idle.id)
      this.handOff(ticket.id, agent)
      return
    }
    // Its turn ends once nothing runs for it in the background, which holds its slot meanwhile: at most for the limit from
    // this idle, and until the worker runs again or the Assignment ends.
    this.settling.get(ticket.id)?.abort()
    const look = new AbortController(), limit = new AbortController()
    this.settling.set(ticket.id, look)
    const timer = setTimeout(() => { limit.abort() }, BACKGROUND_LIMIT_MS)
    timer.unref?.()
    let quiet: boolean
    const left = this.left.get(ticket.id)?.jobs
    try { quiet = await untilQuiet(this.host.context, agent, AbortSignal.any([this.host.lifetime, look.signal, limit.signal]), left) }
    finally { clearTimeout(timer); if (this.settling.get(ticket.id) === look) this.settling.delete(ticket.id) }
    const current = live()
    if (this.host.closing() || look.signal.aborted || (!quiet && !limit.signal.aborted) || !current || this.resuming.has(idle.id)) return
    if (quiet) this.host.engine.turnEnded(ticket.id, idle.id)
    let stopped = ''
    if (!quiet) {
      // Its shell jobs that ran past the limit are killed, which it is told at its next turn; its subagents, whose stop would
      // wake it, go on.
      const sessionId = workerSessionId(ticket.id), minutes = BACKGROUND_LIMIT_MS / 60_000
      const jobs = runningJobs(this.host.context, sessionId, left).map(job => job.name)
      if (jobs.length) {
        void this.background(killJobs(this.host.context, sessionId, 'The job ran past its limit', left))
        const note = `Your background jobs ran ${minutes} minutes after your turn ended and were killed: ${jobs.join(', ')}.`
        void this.background(this.host.sessions.prompt(sessionId, `killed:${jobs.join(',')}`, note, { inject: 'Background jobs killed' }))
      }
      stopped = jobs.length ? `Background jobs ran ${minutes} minutes after the worker's turn ended and were killed: ${jobs.join(', ')}.`
        : `Subagents still ran ${minutes} minutes after the worker's turn ended.`
    }
    // The worker may have reported while its turn ended; a blocked or failed report a person's message has lifted is stale.
    if (handedOff(current)) return
    const last = agent.session.snapshotEvents().filter(event => event.type === 'assistant/message').at(-1)
    const text = last?.type === 'assistant/message'
      ? last.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n').trim() : ''
    const said = [text, stopped].filter(Boolean).join('\n\n')
    // A quiet final becomes the ticket's summary, which every later stage reads again. Truncate it so a long closing
    // essay is not replayed into each downstream prompt; the full text still goes out through the relay below.
    const reported = said.length > 2000 ? `${said.slice(0, 2000)}\n…（本条为回合结束语，全文已转发；摘要在此截断）` : said
    // A reviewer's deliverable is its structured submit, not prose: once the result is on disk the ticket may end as
    // ready, otherwise the project waits forever for a report the reviewer role was never asked to write.
    const reviewed = this.host.reviewSubmitted?.(ticket.id) ?? false
    this.host.store.atomic(() => {
      const before = latestReport(current)
      const summary = reported || before?.summary || (reviewed ? '审查结果已通过 orchestrator_review_submit 提交，工单收口' : '')
      // A verdict the worker already reported is the ticket's outcome; a later silent turn must not overwrite it with waiting.
      const verdict = before?.state === 'blocked' || before?.state === 'failed' ? before.state
        : reviewed ? 'ready' : 'waiting'
      const updated = this.host.engine.report(ticket.id, { state: verdict, summary })
      // A quiet final after orchestrator_report is not a new status or an empty handoff.
      if (said) this.relay(resultRelay(updated, verdict, said))
      else if (!before?.summary.trim() && !reviewed) {
        this.relay(resultRelay(updated, 'waiting', 'Worker ended without a status report. Use orchestrator_ticket_request_status to request one.'))
      }
    })
  }
}
