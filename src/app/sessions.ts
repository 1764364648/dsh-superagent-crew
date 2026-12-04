/** Lifecycle, prompt/tool/skill decoration, message delivery, and budget retry tracking for orchestrator and worker DSH sessions. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import { scopeParentOf } from '@deepseek-ai/dsh-scope'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { key, liveTicket, type Ticket } from '../core/index.ts'
import { allowedChatTools, roleOfMeta, rosterOf, workerPresetOfMeta, type ChatRouterSettings, type TeamRole } from '../chat-router/config.ts'
import { isChatRouterSession } from '../chat-router/match.ts'
import { CHAT_ROUTER_PROMPT } from '../chat-router/tools.ts'
import { mandateInstructions, ticketOfSession } from '../executor/dsh.ts'
import type { HealthEntry } from '../infra/health.ts'
import { forbiddenCommand } from './command-guard.ts'
import { forbiddenRead, systemReadRoots } from './read-guard.ts'
import { CommandAudit, commandAuditFile } from './command-audit.ts'
import { governContext, type ContextPolicy } from '../context/governor.ts'
import { AgentDelivery, messageId } from './delivery.ts'
import type { Effects } from './effects.ts'
import type { Variable } from './execution-environment.ts'
import type { AuditEvent, TokenUsage } from './governance.ts'
import { RetryHealth } from './retry-health.ts'
import { initializeRoleModel, ModelCircuit, resolveRoleModel } from './role-models.ts'
import { ROLE_TIERS, roleOfName, roleRoute } from './role-routing.ts'
import { bundledSkills } from './skill-files.ts'
import { SKILL_PREFIX, type PromptVersion, type Prompts } from './prompts.ts'
import { normalizeLoadedSkill, skillGateReason } from './role-gate.ts'
import { rolePolicyReason } from './role-policy.ts'
import { profileOf } from './wakers.ts'
import type { Project } from './projects.ts'
import type { RoleModel } from '../policy.ts'
import type { Store } from './store.ts'
import { KV } from '../kv.ts'
import type { RegisterTool, Tool } from './tools/tool.ts'

/** Host dependencies used by `Sessions`. */
export interface SessionsHost {
  /** DSH Cordis context: sessions, agents, persistence, and their events. */
  readonly context: Context
  readonly store: Pick<Store, 'tickets' | 'triggers' | 'settings' | 'get' | 'set' | 'keys'>
  readonly prompts: Pick<Prompts, 'current' | 'version' | 'compose' | 'skills'>
  readonly effects: Pick<Effects, 'enqueue' | 'handle' | 'idle' | 'pending'>
  /** The `models` health entry, which reports managed sessions waiting on a model-budget retry. */
  readonly health: HealthEntry
  readonly masterId: string
  /** Router Sessions serving Triggers: the master alone, or its shards while `executor.routerShards` is above one. */
  routerIds(): string[]
  /** State directory of this instance, where the command audit lives; absent when a caller builds Sessions without one. */
  readonly stateDir?: string
  /** Deterministic context governance policy applied before every managed model step. */
  readonly contextPolicy: ContextPolicy
  readonly lifetime: AbortSignal
  closing(): boolean
  /** Execution environment variables for `ticket`, rendered into its worker's system prompt. */
  environment(ticket: Ticket): Variable[]
  /** Governance: cumulate a model response's token usage against its Ticket. */
  usage?(ticket: string, value: Partial<TokenUsage>, assignment?: string): void
  /** Governance: refuse a sensitive shell command until a person approves it; `undefined` allows it. */
  gate?(ticket: string | undefined, name: string | undefined, input: unknown): string | undefined
  /** Governance: append an audit event. */
  audit?(kind: AuditEvent['kind'], action: string, detail: string, ticket?: string): void
  /** Tools to register on the main Session (`ticket === undefined`) or on `ticket`'s worker Session. */
  tools(agent: Agent, ticket?: Ticket): Tool[]
  /** Whether a project ticket still holds the baton; absent treats every live ticket as open. */
  stageOpen?(ticket: string): boolean
  /** The chat chief-of-staff feature; absent when the host does not provide it. */
  readonly chat?: {
    settings(): ChatRouterSettings
    /** Tools registered on a chat that became a chief of staff, bound to the chat's own session. */
    tools(agent: Agent): Tool[]
  }
}

/**
 * What Sessions registered for an agent it decorated: the releases of its prompt section, tools and skill scope, the scope
 * its skills are registered in, and the skills of one prompt revision; for a worker's subagent, only its tool limits.
 */
interface SessionBinding { disposers: (() => void)[]; scope?: Context; skills?: { revision: number; dispose: () => void }; subagent?: true }

/** The agent presets Executor Sessions and the main Session are created with, which the bundle's patch defines. */
export const WORKER_PRESET = 'dsh-superagent-worker', ROUTER_PRESET = 'dsh-superagent-router'
declare module '@deepseek-ai/cordis' {
  interface Events {
    /** DSH's agent preset registry selected `agentPreset` for a Session. */
    'agent-preset/selected'(sessionId: string, agentPreset: string): void
  }
}
/**
 * The DSH tools an Executor Session works with: files, search, the shell and its jobs, the web, skills, its todo list and
 * subagents. It gets no other tool the profile has, whenever it was registered: none that asks or shows a person something,
 * changes the profile, schedules work or starts goals outside the worker slots, the pause and a person's hold, starts or
 * messages other Sessions, or edits documents.
 */
const WORK_TOOLS = ['read', 'write', 'edit', 'read_image', 'glob', 'grep', 'bash', 'pwsh', 'job_output', 'job_list', 'job_kill', 'web_search',
  'fetch_page', 'skill', 'todo_write', 'subagent', 'list_subagent_models', 'send_message', 'list_agents', 'interrupt_agent']
/**
 * The external desktop-control surface (mcp-wincu, audited 2026-12-02): window enumeration, UIA lookup, click, typing,
 * screenshots and waits. A role gets them only by carrying DESKTOP_SKILL, never by typing an mcp tool name into its tools
 * list, and the server itself is pinned to the 14 audited tools with the browser lane off.
 */
const DESKTOP_TOOLS = ['mcp__wincu__windows_computer_use_health', 'mcp__wincu__windows_computer_use_list_windows',
  'mcp__wincu__windows_computer_use_find', 'mcp__wincu__windows_computer_use_element_info',
  'mcp__wincu__windows_computer_use_click', 'mcp__wincu__windows_computer_use_type_text',
  'mcp__wincu__windows_computer_use_keypress', 'mcp__wincu__windows_computer_use_screenshot',
  'mcp__wincu__windows_computer_use_wait', 'mcp__wincu__windows_computer_use_wait_for',
  'mcp__wincu__windows_computer_use_activate_window', 'mcp__wincu__windows_computer_use_tools',
  'mcp__wincu__windows_computer_use_set_value', 'mcp__wincu__windows_computer_use_invoke']
/** The skill that grants that surface: whoever carries it operates a real desktop, so it is the grant and the audit trail. */
const DESKTOP_SKILL = 'desktop-app-verification'
/** What the main Session is told when it would wait: what it waits for comes to it, and a waiting step holds back the next. */
const NO_WAIT = 'Reports, follow_up notices, new candidates and a background job\'s end with its output arrive by themselves as messages; '  + 'end the turn instead of waiting for them.'
/** Token counts carried by an `assistant/message` event, or undefined for any other event. */
function tokenUsageOf(event: { type: string; data?: unknown }): Partial<TokenUsage> | undefined {
  if (event.type !== 'assistant/message' || !event.data || typeof event.data !== 'object') return undefined
  const usage = (event.data as { usage?: unknown }).usage
  if (!usage || typeof usage !== 'object') return undefined
  const value = usage as Record<string, unknown>
  const count = (name: string): number => typeof value[name] === 'number' && Number.isFinite(value[name]) ? Math.max(0, value[name] as number) : 0
  const total = count('totalTokens') || count('inputTokens') + count('outputTokens')
  return { inputTokens: count('inputTokens'), outputTokens: count('outputTokens'), cacheReadTokens: count('cacheReadTokens'),
    cacheWriteTokens: count('cacheWriteTokens'), totalTokens: total }
}
/** What a main Session under `standard` is told when its command would wait the shell's default. */
const DEFAULT_WAIT = 'This shell waits up to 60 seconds by default: pass timeoutMs of at most 30000, or run_in_background, '
  + 'as a waiting step holds back new candidates.'
/** `sleep` at a command position: the start, after ; & | ( { ! ` or a newline, or after a keyword or a command that runs it. */
const SLEEP = /(?:^|[;&|({!`\n]|\b(?:do|then|else|elif|if|while|until|time|exec|nohup|command|env)\s)\s*(?:\S*\/)?sleep\b/
/**
 * The main Session's guard: it refuses a bash command that runs sleep or asks to hold the step longer than 30 seconds, and a
 * job wait longer than 5 seconds. Under `standard`, as a main Session created before the router preset runs, the shell holds
 * a command 60 seconds and a job wait lasts 30 seconds by default, so a command needs a timeout or the background, and a
 * job wait its timeout; the router preset ends both after 5 seconds.
 */
function noWait({ name, arguments: input }: { name: string; arguments: unknown }, routed: () => boolean): string | undefined {
  const args = (input ?? {}) as { command?: unknown; timeoutMs?: unknown; run_in_background?: unknown; wait?: unknown; timeout_ms?: unknown }
  if (name === 'bash') {
    const sleeps = typeof args.command === 'string' && SLEEP.test(args.command)
    if (sleeps || typeof args.timeoutMs === 'number' && args.timeoutMs > 30_000) return NO_WAIT
    if (args.timeoutMs === undefined && args.run_in_background !== true && !routed()) return DEFAULT_WAIT
  }
  if (name === 'job_output' && args.wait === true && (typeof args.timeout_ms === 'number' ? args.timeout_ms > 5_000 : !routed())) return NO_WAIT
  return undefined
}

/**
 * Creates and decorates orchestrator and worker DSH `Agent` sessions with role models, system prompt sections from `Prompts`, runtime skills, and restricted tool sets.
 * `Runtime`, `DshExecutor`, `MasterAssessor`, `Settings`, and management routes/tools use it to ensure sessions, deliver deduplicated messages via `AgentDelivery`, and process ordered `relay` and `notice` effects.
 * Feeds session events into `RetryHealth` to report model budget waits on the `models` `HealthEntry`, and durably records which prompt revisions each session has worked under in `Store` (`KV.sessions.prompts`) to authorize prompt version reads.
 */
export class Sessions {
  private readonly agentDelivery: AgentDelivery
  /** Decorated agents mapped to their registered disposers and skill scope until the agent is disposed or `Sessions.dispose()` runs. */
  private readonly bindings = new Map<Agent, SessionBinding>()
  private readonly retryHealth = new RetryHealth()
  /** Provider-level transient failures, shared by session initialization and in-session fallback. */
  private readonly circuit = new ModelCircuit()
  /** Sessions that already switched model once; a second failure is delegated instead of flip-flopping. */
  private readonly fellBackSessions = new Set<string>()
  private readonly ctx: Context
  /** The record of the worker's shell calls and the guard's decisions, absent when the host names no state directory. */
  private readonly audit?: CommandAudit
  /** Skills each worker actually loaded successfully, keyed by agent id; the gate reads this, not the prompt. */
  private readonly skillLoads = new Map<string, Set<string>>()
  /** When a person last typed into a managed Session; a project plan starts only after a later human message. */
  private readonly humanMessages = new Map<string, string>()
  /** Registers ordered `relay` and `notice` effect handlers that deliver to the main Session. */
  constructor(private readonly host: SessionsHost) {
    this.ctx = host.context
    this.agentDelivery = new AgentDelivery(host.context)
    this.audit = host.stateDir ? new CommandAudit(commandAuditFile(host.stateDir)) : undefined
    // Deliver relays and notices to the main Session in the order they were queued.
    host.effects.handle('relay', ({ text }, requestId) => this.prompt(host.masterId, requestId, text, 'steer'), { ordered: true })
    host.effects.handle('notice', ({ value, summary }, name) => this.inject(name, value, summary), { ordered: true })
  }
  /** Subscribes to host agent and session events so newly created sessions are decorated and model-budget retries are reflected in health. Call once at startup. */
  install(): void {
    const ctx = this.ctx
    ctx.on('agent/disposed', ({ agent }) => {
      this.release(agent)
      this.retryHealth.clear(agent.id); this.updateModelHealth()
    })
    ctx.on('session/event', (session, event) => {
      const agent = ctx.agents.get(session.id)
      const binding = agent && agent.session === session ? this.bindings.get(agent) : undefined
      if (!agent || !binding || binding.subagent) return
      if (event.type === 'user/message' && event.data.source.kind === 'user')
        this.humanMessages.set(agent.id, new Date().toISOString())
      this.retryHealth.observe(agent.id, event)
      if (event.type === 'assistant/message') {
        const provider = (event.data as { message?: { source?: { provider?: unknown; kind?: unknown } } }).message?.source
        if (provider?.kind === 'model' && typeof provider.provider === 'string') this.circuit.success(provider.provider)
      }
      const usage = tokenUsageOf(event)
      const ticket = ticketOfSession(agent.id)
      const assignment = ticket ? this.host.store.tickets.get(ticket)?.assignments.at(-1)?.id : undefined
      if (usage && ticket) this.host.usage?.(ticket, usage, assignment)
      this.updateModelHealth()
    })
    ctx.on('agent/created', async ({ agent }) => {
      await this.decorate(agent)
      return undefined
    })
    // Opening a Session in DSH's Web UI before its first turn may select the default preset for it: select ours again. After
    // its first turn DSH refuses any selection, which leaves it as it is.
    ctx.inject(['agentPresets'], child => {
      child.on('agent-preset/selected', (sessionId, preset) => {
        const ticketId = ticketOfSession(sessionId), agent = ctx.agents.get(sessionId as SessionId)
        const ours = this.host.routerIds().includes(sessionId) ? ROUTER_PRESET
          : ticketId ? this.workerPresetOf(ticketId) : undefined
        if (!ours || preset === ours || !agent) return
        const presets = child.get('agentPresets') as { select(agent: Agent, preset: string): Promise<string> }
        presets.select(agent, ours).catch(() => {})
      })
    })
    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle' && !this.host.closing()) { this.retryHealth.clear(agent.id); this.updateModelHealth() }
    })
  }
  /** When a person last typed into `sessionId`, or undefined when that Session has seen no human message here. */
  lastHumanAt(sessionId: string): string | undefined { return this.humanMessages.get(sessionId) }
  /** Resolves or creates session `id` in workspace `cwd`, initializes its role model, decorates it with prompts/skills/tools, sets workers to `workspace-write`, and renames it to `title`. */
  async ensure(id: string, cwd: string, title: string, role: 'orchestrator' | 'worker'): Promise<Agent> {
    const ctx = this.ctx
    // A restart or a second panel load may find the session already live in this host. Resolving it again would fail
    // with "already owned by an active write handle" and abort the whole plugin, leaving the panel unmounted.
    let agent = ctx.agents.get(id as SessionId)
    if (!agent) {
      let result = await ctx.sessionController.resolveAgent(id as SessionId)
      if ('error' in result && result.error.code === 'session/not-found') {
        const workspace = await ctx.workspaceRegistry.create(cwd)
        // A Session keeps the preset it was created with: the chat's configured worker preset, or the bundle's own rows.
        const preset = role === 'worker' ? this.workerPresetOf(ticketOfSession(id)) : ROUTER_PRESET
        await ctx.sessionController.create({ sessionId: id as SessionId, workspaceId: workspace.id, agentPreset: preset })
        result = await ctx.sessionController.resolveAgent(id as SessionId)
      }
      if ('error' in result) throw result.error
      agent = result.agent
    }
    const settings = this.host.store.settings()
    // A ticket dispatched to a named team role seeds that role's model; without one (or without a model) the worker
    // keeps the executor's model, exactly as before team roles existed.
    const profile = role === 'worker' ? this.teamRoleOf(id) : undefined
    const projectModel = role === 'worker' ? this.projectModelOf(id) : undefined
    // A seat with no model of its own starts on its role tier's route (lead/deep/build/fast); an unset tier inherits the
    // executor model, so the routing table changes nothing until an operator fills it in.
    const tierModel = role === 'worker' ? this.tierModelOf(id) : undefined
    // A project reviewer must not silently fall back to the global fallback model (for example a Pro model):
    // that would turn a cross-model review back into a same-model review after a provider error.
    const fallback = role === 'worker' && this.isProjectReviewer(id) ? null : settings.executor.fallbackModel
    const fellBack = await initializeRoleModel(ctx, agent, role === 'orchestrator' ? settings.eval.model
      : profile?.model ?? projectModel ?? tierModel ?? settings.executor.model,
      fallback, this.circuit)
    if (fellBack) this.host.audit?.('system', 'model-fallback', `${role} Session ${id} used the configured fallback model`)
    await this.decorate(agent)
    // The DSH host mounts a real confinement backend (windows-acl, landlock or bwrap).
    // Workers normally run under workspace-write: writes stay inside their own worktree,
    // and anything outside asks the user before escalation. On a local build host the
    // confinement backend can block the child pipes Gradle and adb need; opting in with
    // DSH_WORKER_FULL_ACCESS=1 gives the worker the full-access preset instead, so the
    // toolchain can actually run while the ticket keeps ownership of the build.
    // The orchestrator is left at the host default (workspace-write scoped to its own
    // state workspace) so control-plane bookkeeping is not widened to the whole disk.
    if (role === 'worker') {
      const workerPreset = process.env.DSH_WORKER_FULL_ACCESS === '1' ? 'danger-full-access' : 'workspace-write'
      ctx.permissionPresets.set(agent.session, workerPreset)
      // An unattended ticket has nobody to answer an escalation prompt: under the interactive 'ask' policy the first
      // write outside the worktree (a git commit into the shared repository, for one) parks the worker forever with no
      // output. Workers therefore run the deterministic headless policy, where every ask is rejected and the worker
      // must adapt; the executor records their working tree on the ticket branch at hand-off.
      const approval = ctx.get('approval')
      if (approval) approval.setPolicy(agent, 'never')
      else ctx.logger.warn('dsh-superagent: no approval service injected; worker %s keeps the interactive policy', agent.id)
    }
    await ctx.sessionController.rename({ sessionId: id as SessionId, title })
    return agent
  }
  /** Renames a live Session; a Session that is not live is titled when it is created. */
  async retitle(sessionId: string, title: string): Promise<void> {
    const result = await this.ctx.sessionController.resolveAgent(sessionId as SessionId)
    if ('error' in result) return
    await this.ctx.sessionController.rename({ sessionId: sessionId as SessionId, title })
  }
  /** Returns whether `sessionId` already holds the message delivered under `requestId`, or `false` if the session does not exist. */
  async holds(sessionId: string, requestId: string): Promise<boolean> {
    const result = await this.ctx.sessionController.resolveAgent(sessionId as SessionId)
    return !('error' in result) && await this.agentDelivery.holds(result.agent, key(requestId))
  }
  /** Deliver a message once per request id: to the next turn, the current one, or `inject`ed with its label without waking the agent. */
  async prompt(sessionId: string, requestId: string, text: string, mode: 'queue' | 'steer' | { inject: string }, authorize?: () => void,
    accepted?: () => void): Promise<void> {
    const result = await this.ctx.sessionController.resolveAgent(sessionId as SessionId)
    if ('error' in result) throw result.error
    await this.agentDelivery.send(result.agent, key(requestId), text, mode, this.host.lifetime, authorize, accepted)
  }
  /** The id of the message `prompt` delivers under `requestId`, which DSH's inbox events name it by. */
  promptedId(requestId: string): MessageId { return messageId(key(requestId)) }
  /** Posts one workflow line into the chat the person is actually looking at, as a relay from the project manager, without waking it. */
  async narrate(requestId: string, text: string): Promise<void> {
    const targets = await this.chatTargets()
    const ids = targets.length ? targets : [this.host.masterId]
    let sent = 0
    let lastError: unknown
    for (const id of ids) {
      try {
        const result = await this.ctx.sessionController.resolveAgent(id as SessionId)
        if ('error' in result) throw result.error
        await this.agentDelivery.send(result.agent, key(requestId), text, { inject: text, form: 'relay' }, this.host.lifetime)
        sent++
      } catch (error) { lastError = error }
    }
    if (!sent) throw lastError instanceof Error ? lastError : new Error('no visible chat accepted the workflow line')
  }
  /**
   * The conversations a person can actually see in the DSH UI. A project opens its own workspace, so narrating only into the
   * single most recently written chat misses the workspace the person just opened. Deliver to each visible top-level chat
   * (Desktop and project workspaces), newest first; hidden router, worker and orchestrator sessions are excluded.
   */
  private async chatTargets(): Promise<string[]> {
    const root = join(homedir(), '.dsh', 'sessions')
    const rows: { id: string; at: number }[] = []
    let workspaces
    try { workspaces = await readdir(root, { withFileTypes: true }) } catch { return [] }
    for (const workspace of workspaces) {
      if (!workspace.isDirectory()) continue
      const visible = workspace.name.startsWith('--C-Users-Admin-Desktop--')
        || workspace.name.startsWith('--D-dsh-superagent-work-web-project-')
      if (!visible) continue
      let sessions
      try { sessions = await readdir(join(root, workspace.name), { withFileTypes: true }) } catch { continue }
      for (const session of sessions) {
        if (!session.isDirectory() || !session.name.startsWith('session-')) continue
        try {
          const at = (await stat(join(root, workspace.name, session.name, 'session.v4.jsonl.zstd'))).mtimeMs
          rows.push({ id: session.name, at })
        } catch {}
      }
    }
    rows.sort((a, b) => b.at - a.at)
    return [...new Set(rows.map(row => row.id))].slice(0, 4)
  }
  /** Enqueues a steering relay to the main Session; relays are durable and retried by `Effects` until delivered, at most once per `requestId`. */
  relay(requestId: string, text: string): void { this.host.effects.enqueue('relay', requestId, { text }) }
  /** Enqueues a durable background notice for injection into the main Session; a new notice with the same `name` replaces a still-waiting notice of that `name`. */
  notify(name: string, value: Record<string, unknown>, summary: string): void { this.host.effects.enqueue('notice', name, { value, summary }) }
  /** Waits for currently runnable `notice` effects to settle and returns `'injected'` if notice `name` has reached the main Session or `'pending'` if it is still queued. */
  async delivery(name: string): Promise<'injected' | 'pending'> {
    await this.host.effects.idle('notice')
    return this.host.effects.pending('notice', name) ? 'pending' : 'injected'
  }
  /** Injects a notice into the main Session without waking it; no-op if the main Session does not exist yet. */
  private async inject(name: string, value: Record<string, unknown>, summary: string): Promise<void> {
    const resolved = await this.ctx.sessionController.resolveAgent(this.host.masterId as SessionId)
    if ('error' in resolved) return
    // Deduplicate by notice name and payload hash so retries are idempotent while updated payloads still deliver.
    const text = JSON.stringify(value)
    await this.agentDelivery.send(resolved.agent, `notice:${name}:${key(text)}`, text, { inject: summary }, this.host.lifetime)
  }
  /** Returns the current prompt revision, the active prompt revision of each loaded Session, and whether the main Session still has a pending `'prompts'` notice. */
  status() {
    const { store, prompts, effects } = this.host
    const sessions = store.keys(KV.sessions.prompts).flatMap(name => {
      const sessionId = name.slice(KV.sessions.prompts.prefix.length), revision = store.get(name)?.at(-1)
      return this.ctx.agents.get(sessionId as SessionId) && revision !== undefined ? [{ sessionId, revision }] : []
    })
    return { revision: prompts.current().revision, sessions, notificationPending: effects.pending('notice', 'prompts') }
  }
  /** Returns the prompt version a Session runs under (the one bound on its latest model request, or the current version). */
  promptVersion(sessionId: string): PromptVersion {
    const revision = this.host.store.get(KV.sessions.prompts(sessionId))?.at(-1)
    return revision === undefined ? this.host.prompts.current() : this.host.prompts.version(revision)
  }
  /** Whether a Session is authorized to read `revision` (its active revision or any revision it previously ran under). */
  mayRead(sessionId: string, revision: number): boolean {
    return revision === this.promptVersion(sessionId).revision || (this.host.store.get(KV.sessions.prompts(sessionId)) ?? []).includes(revision)
  }
  /** Returns a tool registrar for `agent` that renders tool output as JSON text and attaches `output.image` as an image when present. */
  private registerTool(agent: Agent, binding: SessionBinding): RegisterTool {
    return (name, description, schema, execute) => {
      binding.disposers.push(agent.ctx.tools.register({ name, description, parameters: z.toJSONSchema(schema),
        output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => {
          const text = { type: 'text' as const, text: JSON.stringify(value) }
          const image = value && typeof value === 'object' && 'image' in value ? (value as { image: never }).image : undefined
          return image ? [text, { type: 'image' as const, attachment: image }] : [text]
        } },
        execute: (args, execution) => execute(schema.parse(args), execution.signal) }))
    }
  }
  /** Returns `sessionId`'s active model-budget retry state (`{ model_retry }`) for status listings, or `{}` when not waiting on one. */
  modelRetry(sessionId: string | undefined) {
    const retry = sessionId ? this.retryHealth.get(sessionId) : undefined
    return retry ? { model_retry: retry } : {}
  }
  /** Provider circuit state for the Governance panel; a failure list, not a guess at provider health. */
  modelCircuits(): { provider: string; failures: number; open: boolean }[] { return this.circuit.snapshot() }
  private updateModelHealth(): void {
    const retries = this.retryHealth.list()
    this.host.health.set(retries.length
      ? { state: 'error', detail: retries.slice(0, 5).map(item => `${item.sessionId}: ${item.provider} is over its model budget; retried ${item.attempts} times, waiting since ${item.since}; the model and retry policy are unchanged`).join('; ') + (retries.length > 5 ? `; ${retries.length - 5} more Sessions` : ''), at: retries.at(-1)!.lastAt }
      : { state: 'ready', detail: 'No managed Session is waiting on a model budget retry' })
  }
  private ticketOf(agent: Agent): Ticket | undefined {
    const ticketId = ticketOfSession(agent.id)
    return ticketId === undefined ? undefined : this.host.store.tickets.get(ticketId)
  }
  /** The team role a worker's ticket was dispatched to, read through the Trigger's meta rather than the Ticket. */
  private teamRoleOf(sessionId: string): TeamRole | undefined {
    const ticketId = ticketOfSession(sessionId)
    return this.roleOf(ticketId === undefined ? undefined : this.host.store.tickets.get(ticketId))
  }
  /** The Waker/group staffing a project item was dispatched with, if any, so its per-employee model applies. */
  private projectModelOf(sessionId: string): { provider: string; model: string; reasoningEffort?: string } | undefined {
    const ticketId = ticketOfSession(sessionId)
    const ticket = ticketId === undefined ? undefined : this.host.store.tickets.get(ticketId)
    const meta = ticket ? this.host.store.triggers.get(ticket.origin.triggerId)?.meta : undefined
    const staffing = meta && typeof meta === 'object' && 'projectStaffing' in meta ? meta.projectStaffing : undefined
    if (!staffing || typeof staffing !== 'object' || !('kind' in staffing) || !('id' in staffing)) return undefined
    const kind = staffing.kind === 'group' ? 'group' : staffing.kind === 'waker' ? 'waker' : undefined
    const id = typeof staffing.id === 'string' ? staffing.id : undefined
    return kind && id ? profileOf(this.host.store, kind, id)?.model : undefined
  }
  /** The tier route this seat would start on: the role staffed on the ticket, and the route configured for its tier. */
  private tierModelOf(sessionId: string): RoleModel | undefined {
    const ticketId = ticketOfSession(sessionId)
    const ticket = ticketId === undefined ? undefined : this.host.store.tickets.get(ticketId)
    const meta = ticket ? this.host.store.triggers.get(ticket.origin.triggerId)?.meta : undefined
    const staffing = meta && typeof meta === 'object' && 'projectStaffing' in meta ? meta.projectStaffing : undefined
    if (!staffing || typeof staffing !== 'object' || !('kind' in staffing) || !('id' in staffing)) return undefined
    const kind = staffing.kind === 'group' ? 'group' : staffing.kind === 'waker' ? 'waker' : undefined
    const id = typeof staffing.id === 'string' ? staffing.id : undefined
    const profile = kind === 'waker' && id ? profileOf(this.host.store, 'waker', id) : undefined
    // A group carries no single role, so a group-staffed ticket leaves the tier route out and keeps the old chain.
    const role = profile ? roleOfName(profile.role) : undefined
    if (!role) return undefined
    const route = roleRoute(role, this.host.store.settings().executor.roleTiers)
    if (!route) return undefined
    this.host.audit?.('system', 'model-route',
      `${role} seat ${id} started on the ${ROLE_TIERS[role]} tier route ${route.provider}/${route.model}`)
    return route
  }
  /** Whether this Session is a project reviewer ticket; those tickets must not use the global fallback model. */
  private isProjectReviewer(sessionId: string): boolean {
    const ticketId = ticketOfSession(sessionId)
    const ticket = ticketId === undefined ? undefined : this.host.store.tickets.get(ticketId)
    const meta = ticket ? this.host.store.triggers.get(ticket.origin.triggerId)?.meta : undefined
    if (!meta || typeof meta !== 'object' || !('projectId' in meta) || !('projectItem' in meta)) return false
    const projectId = typeof meta.projectId === 'string' ? meta.projectId : undefined
    const itemId = typeof meta.projectItem === 'string' ? meta.projectItem : undefined
    if (!projectId || !itemId) return false
    const project = this.host.store.get<Project>(KV.projects.project(projectId))
    return project?.workItems.find(item => item.id === itemId)?.role === 'reviewer'
  }
  /** The agent preset a worker's ticket was dispatched under; non-chat tickets keep the bundle's worker preset. */
  private workerPresetOf(ticketId: string | undefined): string {
    if (ticketId === undefined) return WORKER_PRESET
    const ticket = this.host.store.tickets.get(ticketId)
    return workerPresetOfMeta(ticket ? this.host.store.triggers.get(ticket.origin.triggerId)?.meta : undefined)
  }
  private roleOf(ticket: Ticket | undefined): TeamRole | undefined {
    if (!ticket) return undefined
    return roleOfMeta(this.host.store.settings().chatRouter, this.host.store.triggers.get(ticket.origin.triggerId)?.meta)
  }
  private async decorate(agent: Agent): Promise<void> {
    if (this.bindings.has(agent)) return
    const host = this.host
    const master = host.routerIds().includes(agent.id)
    const ticket = master ? undefined : this.ticketOf(agent)
    if (!master && !ticket) {
      const chat = host.chat
      if (chat && isChatRouterSession(agent, { routerIds: host.routerIds(), settings: chat.settings() })) {
        const binding: SessionBinding = { disposers: [] }
        this.bindings.set(agent, binding)
        this.bindContext(agent, binding)
        await this.bindChat(agent, binding, chat)
        return
      }
      const binding: SessionBinding = { disposers: [] }
      this.bindings.set(agent, binding)
      this.bindContext(agent, binding)
      this.limitSubagent(agent)
      return
    }
    const binding: SessionBinding = { disposers: [] }
    this.bindings.set(agent, binding)
    this.bindContext(agent, binding)
    this.retryHealth.restore(agent.id, agent.session.snapshotEvents())
    if (agent.status === 'idle') this.retryHealth.clear(agent.id)
    this.updateModelHealth()
    if (ticket && this.host.store.settings().executor.fallbackModel) {
      // Runtime fallback: a transient provider failure is answered by selecting the fallback model and retrying the same
      // request in the same Session, so the worker keeps its context. A second failure is terminal for this Session.
      binding.disposers.push(agent.ctx.on('agent/request-error', async (payload, next) => {
        const failure = payload.failure as { status?: unknown; code?: unknown; type?: unknown; message?: unknown }
        const transient = [408, 425, 429, 500, 502, 503, 504].includes(Number(failure.status))
          || /TIMEOUT|RATE_LIMIT|OVERLOAD|SERVER|NETWORK|ECONN/i.test(String(failure.code ?? failure.type ?? ''))
        if (!transient || failure.type === 'budget_exceeded' || failure.code === 'budget_exceeded') {
          this.circuit.fail(payload.provider)
          return next()
        }
        this.circuit.fail(payload.provider)
        const fallback = this.host.store.settings().executor.fallbackModel
        if (!fallback || fallback.provider === payload.provider || this.fellBackSessions.has(agent.id)) return next()
        try {
          const selected = await resolveRoleModel(this.ctx, fallback)
          agent.session.append('model/selection', selected)
          this.fellBackSessions.add(agent.id)
          this.host.audit?.('system', 'runtime-fallback', `${payload.provider} failed (${String(failure.status ?? failure.code ?? 'unknown')}); `
            + `retrying on ${fallback.provider}/${fallback.model} in the same Session`, ticket.id)
          return { kind: 'retry' as const }
        } catch (error) {
          this.ctx.logger.warn('dsh-superagent could not switch to fallback model for %s: %s', agent.id, String(error))
          return next()
        }
      }))
    }
    // Disable variable interpolation so literal ${{ ... }} expressions in team prompts are preserved.
    binding.disposers.push(agent.ctx.systemPrompt.section({ name: 'dsh-superagent-policy', order: 9999, interpolate: false, text: context => {
      const version = this.promptFor(agent, context.signal !== undefined)
      const current = ticket && host.store.tickets.get(ticket.id)
      const composed = host.prompts.compose(version.config, master ? 'orchestrator' : 'worker', current ? host.environment(current) : undefined)
      // The role's standing instruction is part of who the worker is, so it belongs in the prompt, not in the task
      // text: the person's request stays verbatim and the role survives follow-up messages on the same ticket.
      const role = master ? undefined : this.roleOf(current)
      const section = role ? `\n\n## Team role: ${role.name}\n${role.instruction}` : ''
      return `[dsh-superagent prompt revision ${version.revision}]\n${composed}${section}\n${current ? mandateInstructions(current.mandate) : ''}`
    }, ...(master ? { complete: true } : {}) }))
    // A recreated skill scope (e.g. after the skills service restarts) starts empty, so reset `binding.skills` before rebinding.
    const skillScope = agent.ctx.inject(['skills'], scope => {
      binding.scope = scope
      binding.skills = undefined
      this.bindSkills(binding, host.prompts.current())
    })
    binding.disposers.push(() => { skillScope.dispose().catch((error: unknown) => { this.ctx.logger.warn('dsh-superagent could not release a skill scope: %s', String(error)) }) })
    await skillScope
    // Bail out if the agent was disposed while awaiting the skill scope.
    if (this.bindings.get(agent) !== binding) return
    const register = this.registerTool(agent, binding)
    for (const tool of host.tools(agent, ticket)) register(tool.name, tool.description, tool.schema, tool.execute)
    if (master) {
      // Each profile registers one shell tool for its platform, `pwsh` on Windows and `bash` elsewhere. Restrict refuses to
      // name a tool the host does not know, so the allow list follows the platform instead of naming both.
      binding.disposers.push(agent.ctx.tools.restrict({ allow: ['skill', process.platform === 'win32' ? 'pwsh' : 'bash', 'read', 'read_image', 'job_output', 'job_list', 'job_kill'] }),
        agent.ctx.tools.guard(execution => noWait(execution, () => this.routed(agent))))
    } else {
      // An Executor Session keeps the profile's work tools it has, which DSH requires to be known; its own tools are not masked.
      binding.disposers.push(...this.workOnly(agent, ticket!.id))
    }
  }
  /**
   * Register the opt-in, model-free context governor for one managed Session. Native spill and compaction own the default
   * path; when enabled, this extra pass masks only old, large observations before the request is derived.
   */
  private bindContext(agent: Agent, binding: SessionBinding): void {
    if (!this.host.contextPolicy.enabled) return
    binding.disposers.push(agent.ctx.on('agent/pre-step', async (_payload, next) => {
      try {
        await governContext(agent.session, this.host.contextPolicy, this.host.stateDir)
      } catch (error: unknown) {
        // Governance is best-effort: a failed surface rewrite must not block the turn.
        this.ctx.logger.warn('dsh-superagent context governor failed for %s: %s', agent.id, String(error))
      }
      return next()
    }))
  }
  /**
   * Whether a Session runs the router preset: as DSH's preset registry last selected it, read through the session projection
   * on a DSH whose registry has no `presetForSession`, else as it was created; `standard`, the safer caps, when unreadable.
   */
  private routed(agent: Agent): boolean {
    try {
      const presets = this.ctx.get('agentPresets') as { presetForSession?: (session: Agent['session']) => string | null } | undefined
      const projections = this.ctx.get('sessionProjections') as { stateOf?: (session: Agent['session'], key: string) => unknown } | undefined
      const selected = typeof presets?.presetForSession === 'function' ? presets.presetForSession(agent.session)
        : projections?.stateOf?.(agent.session, 'agentPreset')
      return (selected ?? agent.session.header.agentPreset) === ROUTER_PRESET
    } catch { return false }
  }
  /**
   * An Executor Session's tools: only the profile's work tools, which DSH requires to be known, and none once its ticket
   * ended. A failed or blocked worker keeps its tools, so a person may continue it in its Session; only automated input waits
   * (see the executor). Read inherited tools through the parent scope, which includes the preset's tools. The global view
   * misses preset tools; the agent's own view also includes local tools such as subagent, which restrict refuses to name.
   */
  private workOnly(agent: Agent, ticketId: string): (() => void)[] {
    const store = this.host.store
    const parent = scopeParentOf(agent)
    // A Waker may narrow the work tools to its role. An empty list keeps the executor's full work-tool set; the
    // restriction is enforced by the tool registry, not just stated in the prompt.
    const ticket = store.tickets.get(ticketId)
    const binding = ticket?.execution?.waker
    const profile = binding ? profileOf(store, binding.kind, binding.id) : undefined
    // Desktop control is a separate grant from the work tools: a role that carries DESKTOP_SKILL also gets the desktop
    // surface, everything else keeps exactly the tools it had.
    const desktop = profile?.skills.includes(DESKTOP_SKILL) ? DESKTOP_TOOLS : []
    const permitted = [...(profile?.tools.length ? profile.tools : WORK_TOOLS), ...desktop]
    const allow = permitted.filter(name => agent.ctx.tools.get(name, parent))
    // Record successful skill loads from the actual tool outcome. A model's sentence "I loaded tdd" does not open the gate.
    const loaded = this.skillLoads.get(agent.id) ?? new Set<string>()
    this.skillLoads.set(agent.id, loaded)
    const loadListener = agent.ctx.on('tools/post-execute', async (exec, result, next) => {
      if (exec.name === 'skill' && !result.isError) {
        const name = normalizeLoadedSkill((exec.arguments as { name?: unknown } | undefined)?.name)
        if (name) loaded.add(name)
      }
      return next()
    })
    // One guard for both rules: the command guard, so a ticket that ended refuses even a command the worker may otherwise run.
    return [agent.ctx.tools.restrict({ allow }), loadListener, agent.ctx.tools.guard(execution => {
      const current = store.tickets.get(ticketId)
      if (!current || !liveTicket(current)) return 'Ticket ended; new work needs a new authorized ticket'
      // A project ticket holds the baton only while its item is active. A resumed or reworked old ticket must not write
      // into the shared worktree after the project handed it to the next stage.
      if (this.host.stageOpen && !this.host.stageOpen(ticketId))
        return 'This project stage is no longer active; only the item that holds the baton may work'
      const name = execution?.name
      const gate = skillGateReason(profile, loaded, name, current.execution?.flowSkills)
      if (gate) return gate
      const policy = rolePolicyReason(profile, name, execution?.arguments, current.execution?.waker?.role)
      // The ACL backend confines writes only; a call that names a file outside the worktree — a shell command or one of
      // the file tools that name their target in an argument — is refused here. The ticket's own directory is the
      // project root for skill discovery, so a skill checked into the repository is a skill the worker can open.
      const outside = current.execution?.directory
        ? forbiddenRead(name, execution?.arguments, current.execution.directory,
          systemReadRoots(process.env.PATH ?? '', process.execPath, current.execution.directory)) : undefined
      const denied = outside ?? policy ?? forbiddenCommand(name, execution?.arguments) ?? this.host.gate?.(ticketId, name, execution?.arguments)
      this.record(ticketId, name, execution?.arguments, denied)
      return denied
    })]
  }
  /** Appends one judged shell call to the audit; a call of another tool, or a host without a state directory, records nothing. */
  private record(ticketId: string, tool: string | undefined, input: unknown, denied: string | undefined): void {
    if (!this.audit) return
    // Desktop control is a security boundary of its own: every call of the audited mcp-wincu surface lands in the same
    // journal with its arguments, so a click or a keystroke into the wrong window can be traced afterwards.
    if (tool?.startsWith('mcp__wincu__')) {
      this.audit.append({ at: new Date().toISOString(), ticket: ticketId, tool,
        command: JSON.stringify(input ?? {}).slice(0, 500), decision: denied ? 'deny' : 'allow',
        ...(denied ? { reason: denied } : {}) })
      return
    }
    if (tool !== 'bash' && tool !== 'pwsh') return
    const command = (input as { command?: unknown } | undefined)?.command
    if (typeof command !== 'string' || !command.trim()) return
    this.audit.append({ at: new Date().toISOString(), ticket: ticketId, tool, command: command.slice(0, 500),
      decision: denied ? 'deny' : 'allow', ...(denied ? { reason: denied } : {}) })
  }
  /**
   * An ordinary main chat turned into a chief of staff: it gets the dispatch tools and a prompt section, and loses every
   * tool that could do the work itself. Removing the tools is the guard: a tool the model never sees cannot be called, and
   * the allow list is also enforced per call so a tool registered after restricting cannot slip through.
   */
  private async bindChat(agent: Agent, binding: SessionBinding, chat: NonNullable<SessionsHost['chat']>): Promise<void> {
    const parent = scopeParentOf(agent)
    binding.disposers.push(agent.ctx.systemPrompt.section({ name: 'dsh-superagent-chat-router', order: 9998, interpolate: false,
      text: () => CHAT_ROUTER_PROMPT + rosterOf(chat.settings()) }))
    const register = this.registerTool(agent, binding)
    const own = chat.tools(agent)
    for (const tool of own) register(tool.name, tool.description, tool.schema, tool.execute)
    // `restrict` validates only names in the global/restrictable view; the chat tools are registered on this scope, so
    // naming them there is refused and the session cannot be created. Restrict the inherited tools only: scoped tools
    // stay visible through the scope chain, and the guard below admits them.
    const ownNames = new Set<string>(own.map(tool => tool.name))
    const allowed: string[] = [...allowedChatTools(chat.settings())]
    const allow: string[] = allowed.filter(name => agent.ctx.tools.get(name, parent) && !ownNames.has(name))
    const names = new Set<string>(allowed)
    binding.disposers.push(agent.ctx.tools.restrict({ allow }), agent.ctx.tools.guard(execution => {
      if (execution?.name !== undefined && !names.has(execution.name)) {
        return `This chat dispatches work instead of running tools itself; use chat_dispatch for a single task or chat_project for a project ("${execution.name}")`
      }
      return undefined
    }))
  }
  /**
   * A subagent of an Executor Session, or of one of its subagents, which runs under DSH's `standard` preset with the worker's
   * permissions, gets the same work tools as the worker, and none once the worker's ticket ended. Any other agent is left as
   * it is.
   */
  private limitSubagent(agent: Agent): void {
    let parent = agent.session.header.parentSession
    // Up the subagents' parents to the worker, which are loaded while their subagents run.
    for (let depth = 0; parent !== undefined && ticketOfSession(parent) === undefined && depth < 8; depth++) {
      parent = this.ctx.agents.get(parent)?.session.header.parentSession
    }
    const ticketId = parent === undefined ? undefined : ticketOfSession(parent)
    if (ticketId === undefined || !this.host.store.tickets.get(ticketId)) return
    this.bindings.set(agent, { disposers: this.workOnly(agent, ticketId), subagent: true })
  }
  /** Register the skills of a prompt version in the agent's skill scope, in place of an earlier version's. */
  private bindSkills(binding: SessionBinding, version: PromptVersion): void {
    const { scope, skills: previous } = binding
    if (!scope || previous?.revision === version.revision) return
    previous?.dispose()
    const disposers: (() => void)[] = []
    for (const [name, content] of this.host.prompts.skills(version.config)) {
      const bundled = name === 'feishu' || name === 'github' ? bundledSkills[name] : undefined
      const body = version.config.skills[name] ?? ''
      const description = bundled?.description ?? (body.replace(/\s+/g, ' ').slice(0, 120) || 'Custom dsh-superagent operational skill.')
      disposers.push(scope.skills.register({ name: `${SKILL_PREFIX}${name}`, description, content, source: 'runtime',
        ...(bundled ? { resourceBase: { kind: 'directory' as const, path: dirname(bundled.path) } } : {}) }))
    }
    binding.skills = { revision: version.revision, dispose: () => { disposers.forEach(dispose => dispose()) } }
  }
  /** Return the current prompt version, updating the agent's skills and recording the revision in Store when bound to a model request. */
  private promptFor(agent: Agent, bind: boolean): PromptVersion {
    const version = this.host.prompts.current()
    if (!bind) return version
    const binding = this.bindings.get(agent)
    if (binding) this.bindSkills(binding, version)
    const { store } = this.host
    const revisions = store.get(KV.sessions.prompts(agent.id)) ?? []
    const bound = [...revisions.filter(revision => revision !== version.revision), version.revision]
    if (revisions.at(-1) !== version.revision) store.set(KV.sessions.prompts(agent.id), bound)
    return version
  }
  /** Releases registrations for `agent` in reverse order (LIFO); disposing its skill scope releases its skills as well. */
  private release(agent: Agent): void {
    const binding = this.bindings.get(agent)
    if (!binding) return
    this.bindings.delete(agent)
    this.skillLoads.delete(agent.id)
    this.humanMessages.delete(agent.id)
    binding.skills?.dispose()
    for (const dispose of binding.disposers.splice(0).reverse()) {
      try { dispose() } catch (error) { this.ctx.logger.warn('dsh-superagent could not release what it registered for a Session: %s', String(error)) }
    }
  }
  /** Releases prompt sections, skills, and tools registered by `Sessions` across all decorated agents. */
  dispose(): void { for (const agent of [...this.bindings.keys()]) this.release(agent) }
}
