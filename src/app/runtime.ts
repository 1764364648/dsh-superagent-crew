/** Application composition root and lifecycle manager for dsh-superagent. */
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-session-controller/types'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-subprocess'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { access, constants } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { lockSync } from 'proper-lockfile'
import { Engine, key, reasonText, threadKey, type EngineForSettings, type ReceiveResult, type Ticket, type Trigger } from '../core/index.ts'
import { allowedSender, settingsPolicy } from '../policy.ts'
import { SourceRegistry } from '../sources/registry.ts'
import { Commands } from '../infra/commands.ts'
import type { Deployment, Machine } from '../deployment.ts'
import { environmentOf, executionRoot, ticketEnvironment, type Variable } from './execution-environment.ts'
import { MAX_SCREENSHOT_BYTES, androidWork, describesUiWork, isScreenshotPath, screenshotImageOk, screenshotRequirement } from './evidence.ts'
import { KNOWN_WORKER_TOOLS, governanceView, memoryPanelView, type DoctorCheck, type DoctorReport, type GovernanceView, type MergeCheck } from './views/governance.ts'
import type { SkillCatalogView } from './views/skills.ts'
import { installedSkills } from './installed-skills.ts'
import { listGroups, listWakers, profileOf } from './wakers.ts'
import { attachProjectPullRequest as attachProjectPullRequestModel, attachProjectTicket, blockProjectItem, cancelProject, decideProjectGate as decideProjectGateModel, finishProjectItem, getProject,
  assertProjectStageOpen as assertProjectStageOpenModel, projectStageOpen as projectStageOpenModel, projectStartGate,
  listProjects, needsExecutionOrder, nextReadyItem, nextReadyItems, planProject, projectItemRequest, projectItemThreadKey, recordDefectPrevention, reopenProjectItem as reopenProjectItemModel, requeueAfterFailedQuality, saveProject, setProjectExecutionOrder, settleDefectsAfterQuality, syncProjectGates, syncProjectStatus, takeProjectItem, assignProjectMember, IMPLEMENT_ROLES,
  acceptProjectRisk, deferProjectDefect, recordProjectReview as recordProjectReviewModel, recordProjectReviewFailure,
  applyStaffingAfterBrief, classifyRequirement,
  triageProjectReviewFinding, updateProjectVerification, updateProjectBuild, refreshProjectStates, ProjectHoldError, type Project, type ProjectPlanInput, type ProjectRoleId, type ProjectStaffing, type ProjectWorkItem } from './projects.ts'
import { proposeStaffing } from './staffing.ts'
import { verifyShell } from '../executor/verification.ts'
import { forbiddenCommand } from './command-guard.ts'
import { MemoryService, type MemoryLayer } from './memory.ts'
import { KnowledgeIndex } from './knowledge.ts'
import { roleProfileByName } from './projects.ts'
/** Whether two workspace paths name the same directory; Windows paths compare case-insensitively. */
const samePath = (left: string, right: string): boolean => {
  if (!left || !right) return false
  const a = resolve(left), b = resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}
import { buildReviewPacket, checkBlockers, CHECK_LABELS, classifyCheckKind, dropReviewNoise, effectiveVerificationMode, ensureReviewDirectory, initVerification, parseMutationScore,
  partitionReviewDiff,
  projectMergeBlockers,
  parseReviewInput, readReviewFile, recordReviewFailure, reviewFilePath, falsifyBlocker, VERIFICATION_CHECK_KINDS, workflowGateBlockers, writeReviewPacket, type ReviewChecklist, type ReviewInput, type ReviewTriage,
  type VerificationCheck, type VerificationCheckKind } from './verification.ts'
import { collectReviewContext, worktreeReader } from './review-context.ts'
import { postGitHubReviewComments } from './review-comments.ts'
import { defaultGhRunner, ensureGitHubPullRequest, inspectGitHubIssue, inspectGitHubPullRequest, issueFingerprint, parseGitHubRemote } from './github-pr.ts'
import { normalizeExternalIntake } from './external-intake.ts'
import type { SetupProblem } from '../setup.ts'
import { DshExecutor, sourceTrigger, triggerMessage, workerSessionId, workerTitle } from '../executor/dsh.ts'
import { Verification } from '../executor/verification.ts'
import { Build } from '../executor/build.ts'
import { runAsWorker } from '../infra/environment.ts'
import { ticketCard } from './cards.ts'
import { MasterAssessor } from './assessment.ts'
import { KV } from '../kv.ts'
import { Store } from './store.ts'
import { evalsHealth } from './views/overview.ts'
import { TextCache } from './cache.ts'
import { Effects } from './effects.ts'
import { Prompts } from './prompts.ts'
import { StallWatch } from './stall-watch.ts'
import { ChatProgress } from './chat-progress.ts'
import { ProjectNarrator } from './project-narrator.ts'
import { chatLinkOf, markBriefAttempt, markBriefSent, rememberChatLink, restoreChatLinks, type ChatLink } from './chat-links.ts'
/** Failed brief deliveries a link survives before it counts as undeliverable, so a dead chat cannot retry forever. */
const BRIEF_ATTEMPTS = 3
/**
 * A quality command's failure that came from the machine rather than the code: a tool that is not installed, a
 * package script the shell refuses to run, a registry missing the audit endpoint, a sandbox that cannot spawn child
 * workers, a deadline that fired. These must not count as product evidence.
 */
const ENVIRONMENT_FAILURE = /NOT_IMPLEMENTED|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENOENT|spawn .*(failed|ENOENT)|timed? ?out|超时|UnauthorizedAccess|SecurityError|不是内部或外部命令|is not recognized|无法将|权限不足|Access is denied|EACCES|EPERM/i
import { findingSummary, scanContent } from './guardrails.ts'
import { Governance, type Approval, type AttemptEvidence, type EvalResult, type MergeRecord } from './governance.ts'
import { approvalChannel, approvalMessage } from './approval-card.ts'
import { roleBudgetBreach } from './role-budget.ts'
import { formatTokenBudget } from './token-budget.ts'
import { captureChatReview } from './chat-review.ts'
import { shardSessionIds, triggerSessionId } from './shards.ts'
import { chatKind } from '../sources/chat.ts'
import { briefOf, openChatTickets, teamRole } from '../chat-router/config.ts'
import { chatThreadKey } from '../chat-router/match.ts'
import { chatRouterTools, type DispatchedTask } from '../chat-router/tools.ts'
import { registerHttp, type HttpHost } from './http.ts'
import type { LinkTarget } from './views/records.ts'
import { candidateCard, repliedTo, sourceLink, type LinkHost } from './links.ts'
import { eventNotice, followupNotice } from './notices.ts'
import { pullEndNotices } from '../sources/github-pull.ts'
import { HealthBoard } from '../infra/health.ts'
import { Outbox } from './outbox.ts'
import { Passes } from './passes.ts'
import { Setup } from './setup.ts'
import { feishuSettings } from '../sources/feishu.ts'
import { health, type Health, type SourceContext, type SourceHost } from '../sources/host.ts'
import { Sessions } from './sessions.ts'
import { Settings } from './settings.ts'
import { sourceContextOf, type SourceContextDeps } from './source-context.ts'
import type { ResourceHost } from './resources.ts'
import { mainTools, type MainToolsHost } from './tools/main.ts'
import { executorTools, type ExecutorToolsHost } from './tools/executor.ts'

// Source plugins interact with dsh-superagent exclusively through the `SourceHost` service interface.
declare module '@deepseek-ai/cordis' { interface Context { orchestrator: SourceHost } }
const now = (): string => new Date().toISOString()

/**
 * The ticket a refused main-Session routing actually reached. `workerDecides` means a Thread's own ticket took the
 * message and its worker will decide; it is a hand-off, not a dispatch failure, and the ticket it names is the live one.
 */
const resumedTicketId = (error: unknown): string | undefined => {
  const shaped = error as { code?: unknown; values?: { tickets?: unknown } } | undefined
  if (!shaped || shaped.code !== 'workerDecides') return undefined
  const tickets = shaped.values?.tickets
  const first = typeof tickets === 'string' ? tickets.split(',')[0]?.trim() : undefined
  return first || undefined
}

/**
 * Composition root of dsh-superagent that connects `Store`, `Setup`, `Engine`, `SourceRegistry`, `Effects`, `Outbox`, `Passes`, `Sessions`, `Settings`, `Prompts`, `DshExecutor`, and `MasterAssessor`.
 * Exposes the `SourceHost` service on the Cordis context for source plugins and coordinates startup, setup checks, HTTP route registration, and graceful shutdown.
 * Locks the state directory before opening SQLite so concurrent processes cannot corrupt or double-migrate state.
 */
export class Runtime extends Service implements SourceHost {
  readonly store: Store
  readonly setup: Setup
  readonly prompts: Prompts
  readonly effects: Effects
  readonly sources: SourceRegistry
  readonly commands: Commands
  readonly sessions: Sessions
  readonly settings: Settings
  readonly executor: DshExecutor
  readonly assessor: MasterAssessor
  readonly governance: Governance
  readonly outbox: Outbox
  readonly engine: Engine
  /** The stall watch: open Tickets that run without progress, reported once per episode. */
  readonly stallWatch: StallWatch
  /** Relays worker state changes to the chat that dispatched the ticket while `reply.onProgress` is on. */
  readonly chatProgress: ChatProgress
  /** Posts each project's real workflow transitions into the main chat, without waking it. */
  readonly projectNarrator: ProjectNarrator
  readonly passes: Passes
  readonly ready: Promise<void>
  private readonly board = new HealthBoard()
  private readonly runtimeHealth = this.board.claim('runtime', { state: 'starting', detail: '' })
  readonly masterId: string
  /** Router Sessions serving Triggers: the master alone, or its shards while `executor.routerShards` is above one. */
  private readonly routerIdsValue: string[]
  /** The main chat each dispatched ticket belongs to; hydrated from the durable link records at startup so a restart keeps progress, briefs and follow-ups. */
  private readonly chatTickets = new Map<string, string>()
  private readonly sourceLinks = new TextCache(200_000)
  /** Tickets already stopped or paused once for crossing a token ceiling, so one crossing produces one event. */
  private readonly budgetStopped = new Set<string>()
  private readonly stopped = new AbortController()
  private readonly disposers: (() => void)[] = []
  private releaseLock?: () => Promise<void>
  private closingFlag = false
  private stopping?: Promise<void>
  private readonly sourceDeps: SourceContextDeps
  private readonly toolHost: MainToolsHost & ExecutorToolsHost
  /** Non-zero while a main-Session tool is executing an Engine command, suppressing self-triggered domain event notices. */
  private quiet = 0
  constructor(ctx: Context, readonly machine: Machine, restart: () => void) {
    super(ctx, 'orchestrator')
    const runtime = this
    // Lock the state directory before opening the database so another process cannot migrate or write concurrently.
    mkdirSync(machine.stateDir, { recursive: true, mode: 0o700 })
    const compromised = (error: Error) => { this.runtimeHealth.set({ state: 'error', detail: error.message }); this.stopped.abort() }
    const release = lockSync(machine.stateDir, { stale: 30_000, onCompromised: compromised })
    this.releaseLock = async () => { release() }
    let opened: Store | undefined
    try {
      const report = (error: unknown) => { ctx.logger.warn('dsh-superagent: %s', String(error)) }
      const store = opened = this.store = new Store(join(machine.stateDir, 'orchestrator.sqlite'), report)
      const governance = this.governance = new Governance(store)
      governance.onDenied(approval => {
        if (approval.kind !== 'checkpoint') return
        void this.reworkFromApproval(approval).catch(error => {
          ctx.logger.warn('dsh-superagent could not start rework for denied approval %s: %s', approval.id, String(error))
          // A denial without a reason is its own case: the person said no but nobody can act on it. Record it as a
          // skip, not a dispatch failure, so a terminal rework does not look retried.
          const noReason = !(approval.note ?? '').trim()
          governance.audit({ kind: 'approval', actor: 'system',
            action: noReason ? 'rework-skipped-no-reason' : 'rework-failed', ticket: approval.ticket,
            detail: noReason ? `${approval.id}：拒绝时没写理由，未派返工；请在审批卡里写清要改什么`
              : `${approval.id}: ${String(error).slice(0, 240)}` })
        })
      })
      // A new approval goes into the ticket's chat as a card, so a person can decide it where the work was asked for.
      governance.onOpened(approval => {
        const ticket = store.tickets.get(approval.ticket)
        const channel = approvalChannel(ticket)
        // A ticket without a chat (a run from the panel alone) has nowhere to send the card; the panel still lists it.
        if (!channel) return
        this.outbox.send(approvalMessage(approval, ticket, channel))
      })
      const memory = new MemoryService(store, event => { governance.audit(event) })
      const repoRoot = process.env.DSH_SUPERAGENT_ROOT ? join(process.env.DSH_SUPERAGENT_ROOT, 'repo') : process.cwd()
      const knowledge = new KnowledgeIndex(repoRoot, event => { governance.audit(event) })
      // The registered sources describe the repository under work, not the framework's own checkout. Rooting every
      // worker at the host tree made `orchestrator_knowledge` name files outside the ticket's worktree, and the read
      // guard then refused exactly the path the tool had returned, which read as a fatal error to the worker.
      const knowledgeByDirectory = new Map<string, KnowledgeIndex>()
      const knowledgeFor = (ticketId?: string): KnowledgeIndex => {
        const directory = ticketId ? store.tickets.get(ticketId)?.execution?.directory : undefined
        if (!directory) return knowledge
        const cached = knowledgeByDirectory.get(directory)
        if (cached) return cached
        const index = new KnowledgeIndex(directory, event => { governance.audit(event) })
        knowledgeByDirectory.set(directory, index)
        return index
      }
      memory.prune()
      // A process that died mid-ticket leaves a registry row with no live owner; mark it instead of pretending it is healthy.
      governance.sweepAgents()
      governance.expireApprovals()
      // Keep one baseline snapshot so the workforce always has a known-good configuration to restore before the first edit.
      if (!governance.snapshots(1).length) governance.snapshot('system', 'baseline')
      const setup = this.setup = new Setup({ context: ctx, machine, lifetime: this.lifetime, restart })
      const deployed = () => setup.configured()
        ? environmentOf({ deployment: setup.deployment, sources: this.sources, settings: store.settings() }) : undefined
      const feishu = () => setup.configured() && !!setup.deployment.feishu
      const prompts = this.prompts = new Prompts(store, () => machine.promptMaxChars.get(), deployed, feishu)
      const masterId = this.masterId = store.get(KV.runtime.masterId) ?? `orchestrator-${key(machine.stateDir)}`
      store.set(KV.runtime.masterId, masterId)
      this.routerIdsValue = shardSessionIds(masterId, store.settings().executor.routerShards)
      const commands = this.commands = new Commands(() => setup.deployment, setup.commandEnvironment, this.lifetime)
      const board = this.board
      const effects = this.effects = new Effects(store, board)
      const sources = this.sources = new SourceRegistry(() => store.settings(), board, kind => {
        // Sync source member lists once startup completes when a source plugin loads dynamically.
        if (kind.policy?.sync) void this.ready?.then(() => this.settings.syncable().includes(kind.kind) ? this.settings.sync(kind.kind) : undefined)
          .catch(() => { /* sync() records its failure in health. */ })
        return () => {}
      })
      // The virtual `chat` kind carries the sender identity of tasks a chief-of-staff chat dispatches.
      sources.register(chatKind)
      const links: LinkHost = { store, links: this.sourceLinks, commands, sources, lifetime: this.lifetime }
      const link = (trigger: Trigger, signal?: AbortSignal) => sourceLink(links, trigger, signal)
      const environment = (ticket: Ticket) => this.ticketEnvironment(ticket)
      const resources: ResourceHost = { store, pages: new TextCache(4_000_000), prompts, commands, masterId, context: ctx,
        promptVersion: id => this.sessions.promptVersion(id), mayRead: (id, revision) => this.sessions.mayRead(id, revision),
        feishuPageSize: () => feishuSettings(sources).readPageSize, sourceLink: link }
      const sessions = this.sessions = new Sessions({ context: ctx, store, prompts, effects, health: board.claim('models'), masterId,
        routerIds: () => this.routerIdsValue,
        lifetime: this.lifetime, stateDir: machine.stateDir,
        contextPolicy: { enabled: machine.contextGovernor.get(), keepToolTurns: machine.contextKeepToolTurns.get(),
          minToolChars: machine.contextMinToolChars.get(), headChars: 2000, tailChars: 1000 },
        closing: () => this.closing(), environment,
        usage: (ticket, value, assignment) => {
          governance.recordUsage(ticket, value, assignment)
          const config = store.settings().executor
          const usage = governance.usage(ticket)
          const total = usage?.totalTokens ?? 0
          // A cache read is still a token sent through the model and still pays the context bill. Ceilings therefore count
          // every token the ticket used, not just cache misses: otherwise a cached 338k-token context looked almost free
          // while it was the very thing burning the account down.
          const billable = total
          // Price the ticket from the same counters the panel shows; cache reads use the
          // input price and cache writes the output price as a conservative estimate.
          const costCny = usage
            ? ((usage.inputTokens + usage.cacheReadTokens) * config.inputPricePerMillion
              + (usage.outputTokens + usage.cacheWriteTokens) * config.outputPricePerMillion) / 1_000_000
            : undefined
          const ticketRecord = store.tickets.get(ticket)
          const owner = ticketRecord?.execution?.waker?.kind === 'waker'
            ? listWakers(store).find(item => item.id === ticketRecord.execution?.waker?.id) : undefined
          const roleBudget = owner?.roleProfile?.budget
          if (roleBudget && !this.budgetStopped.has(`role:${ticket}`)) {
            const started = Date.parse(ticketRecord?.createdAt ?? '')
            const elapsedMinutes = Number.isFinite(started) ? Math.max(0, (Date.now() - started) / 60_000) : 0
            const breach = roleBudgetBreach(roleBudget, { totalTokens: billable, elapsedMinutes, costCny })
            if (breach) {
              this.budgetStopped.add(`role:${ticket}`)
              governance.audit({ kind: 'budget', actor: 'executor', action: `role-${breach.metric}-limit`, ticket,
                detail: `${owner?.name ?? owner?.role ?? 'role'} reached ${breach.used} ${breach.metric} (limit ${breach.limit}); stopping the ticket` })
              this.engine?.stopTicket(ticket)
              const label = breach.metric === 'tokens' ? 'token' : breach.metric === 'minutes' ? '耗时' : '人民币成本'
              sessions.notify(`budget:role:${ticket}`, { ticket, metric: breach.metric, limit: breach.limit, used: breach.used },
                `工单 ${ticket} 已达到岗位 ${owner?.name ?? owner?.role ?? ''} 的 ${label}上限 ${breach.limit}，已自动停止；调整岗位预算或拆分任务后重试。`)
            }
          }
          // A project ceiling comes from the user's requirement text, not from settings. It is cumulative across every
          // ticket in the project, so a single chatty ticket cannot spend the whole project's allowance and pretend the
          // next item still has budget.
          const project = listProjects(store).find(candidate => candidate.workItems.some(item => item.ticketId === ticket))
          const projectBudget = project?.tokenBudget
          if (project && projectBudget && !projectBudget.exhaustedAt && !this.budgetStopped.has(`proj-budget:${project.id}`)) {
            // Ended tickets are already folded into consumedTokens. Only a live ticket's current total is added here;
            // counting every work item's latest ticket would lose rework tickets and counting all tickets twice would
            // stop the project early.
            const live = project.workItems.reduce((sum, item) => {
              if (!item.ticketId) return sum
              const record = store.tickets.get(item.ticketId)
              return sum + (record && !record.ended ? governance.usage(item.ticketId)?.totalTokens ?? 0 : 0)
            }, 0)
            const used = (projectBudget.consumedTokens ?? 0) + live
            if (used >= projectBudget.maxTokens) {
              this.budgetStopped.add(`proj-budget:${project.id}`)
              projectBudget.exhaustedAt = new Date().toISOString()
              projectBudget.consumedTokens = used
              // The running ticket is part of `used`; mark it settled so its end cannot add the same tokens again.
              projectBudget.settledTickets = [...new Set([...(projectBudget.settledTickets ?? []), ticket])]
              project.events.push({ at: projectBudget.exhaustedAt, actor: 'executor', action: 'budget',
                detail: `项目 token 预算已用尽：${used} / ${projectBudget.maxTokens}（用户原文“${projectBudget.statement}”）` })
              syncProjectStatus(project)
              saveProject(store, project)
              governance.audit({ kind: 'budget', actor: 'executor', action: 'project-token-limit', ticket,
                detail: `项目 ${project.id} reached ${used} tokens (limit ${projectBudget.maxTokens}); stopping the ticket and blocking the project` })
              this.engine?.stopTicket(ticket)
              sessions.notify(`budget:proj:${project.id}`, { project: project.id, ticket, limit: projectBudget.maxTokens, used },
                `项目「${project.title}」已达到你在需求里设置的 token 上限 ${formatTokenBudget(projectBudget.maxTokens)}`
                + `（已用 ${formatTokenBudget(used)}），工单和项目都已停止；提高预算或拆分项目后重试。`)
            }
          }
          if (config.ticketTokenLimit > 0 && billable >= config.ticketTokenLimit && !this.budgetStopped.has(`ticket:${ticket}`)) {
            this.budgetStopped.add(`ticket:${ticket}`)
            governance.audit({ kind: 'budget', actor: 'executor', action: 'ticket-limit', ticket,
              detail: `Ticket reached ${billable} tokens (limit ${config.ticketTokenLimit}); stopping it` })
            this.engine?.stopTicket(ticket)
            sessions.notify(`budget:${ticket}`, { ticket, limit: config.ticketTokenLimit, used: billable },
              `工单 ${ticket} 已达到单工单 token 上限 ${config.ticketTokenLimit}，已自动停止；调整预算或拆分任务后重试。`)
          }
          if (config.monthTokenLimit > 0 && governance.monthUsage().totalTokens >= config.monthTokenLimit && !this.budgetStopped.has('month')) {
            this.budgetStopped.add('month')
            governance.audit({ kind: 'budget', actor: 'executor', action: 'month-limit',
              detail: `Month reached ${governance.monthUsage().totalTokens} tokens (limit ${config.monthTokenLimit}); pausing the executor` })
            void this.settings.pause(true, 'tool').catch(() => {})
          }
        },
        gate: (ticket, name, input) => governance.commandGate(ticket, name, input),
        stageOpen: ticket => this.projectStageOpen(ticket),
        audit: (kind, action, detail, ticket) => { governance.audit({ kind, actor: 'executor', action, detail, ...ticket ? { ticket } : {} }) },
        chat: {
          settings: () => store.settings().chatRouter,
          tools: agent => chatRouterTools({
            submit: (title, request, context, name, role, testResources) => this.dispatchChatTask(agent.id, title, request, context, name, role, true,
              undefined, testResources),
            status: async () => this.chatStatus(),
            answer: (ticketId, text) => this.answerChatTicket(agent.id, ticketId, text),
            followUp: (ticketId, text) => this.followUpChatTicket(agent.id, ticketId, text),
            planProject: input => this.planChatProject(agent.id, input),
            startProject: projectId => this.startChatProject(agent.id, projectId),
            orderProject: (projectId, order, reason) => this.orderChatProject(agent.id, projectId, order, reason),
          }),
        },
        tools: (agent, ticket) => ticket ? executorTools(this.toolHost, ticket) : mainTools(this.toolHost, agent) })
      // The deterministic half of the official Watchdog: a Ticket that runs but stops changing is reported to the main
      // Session once per stall episode. It never stops a Ticket and never calls a model on its own.
      this.stallWatch = new StallWatch({
        tickets: () => store.tickets.active(),
        report: ticket => sessions.notify(`stall:${ticket.id}`, {
          ticket: ticket.id, title: ticket.title, quiet_minutes: Math.round(ticket.quiet),
          guidance: 'The worker may be spinning without progress: read its Session, then retry or stop the Ticket from the panel.',
        }, `工单「${ticket.title}」已静默 ${Math.round(ticket.quiet)} 分钟，疑似卡住`),
        log: message => { ctx.logger.warn('dsh-superagent: %s', message) },
      })
      this.chatProgress = new ChatProgress({
        enabled: () => !this.quiet && store.settings().chatRouter.enabled && store.settings().chatRouter.reply.onProgress,
        items: () => this.chatProgressItems(),
        send: (chatId, requestId, text) => sessions.prompt(chatId, requestId, text, 'queue'),
        log: message => { ctx.logger.warn('dsh-superagent: %s', message) },
      })
      this.projectNarrator = new ProjectNarrator({
        enabled: () => !this.quiet,
        projects: () => listProjects(store),
        cursor: projectId => store.get(KV.projects.narrated(projectId)),
        saveCursor: (projectId, events) => store.set(KV.projects.narrated(projectId), events),
        send: (projectId, sequence, text) => sessions.narrate(`project-narrator:${projectId}:${sequence}`, text),
        log: message => { ctx.logger.warn('dsh-superagent: %s', message) },
      })
      const policyChanged: EngineForSettings['policyChanged'] = (from, to, effects) => { this.engine.policyChanged(from, to, effects) }
      this.settings = new Settings({ store, sources, engine: { policyChanged }, health: board, context: ctx, lifetime: this.lifetime, sessions,
        sourceHost: this, setup, requestPass: () => { this.passes.request() } })
      // Host-run checks: with `executor.verify` set, a ready report needs a receipt that matches this request and this code.
      const verification = new Verification({ store,
        run: (argv, cwd, signal) => runAsWorker(ctx.subprocess, argv, cwd, AbortSignal.any([signal, this.lifetime])) })
      // Windows ACL workers cannot create pipes for Java/Gradle, so a project's build runs on the host under the
      // operator's token; the worker still calls it and sees the real output. The command is project config, not model input.
      const build = new Build({ store,
        commandFor: ticketId => listProjects(store)
          .find(project => project.workItems.some(item => item.ticketId === ticketId))?.build,
        run: (argv, cwd, signal) => runAsWorker(ctx.subprocess, argv, cwd, AbortSignal.any([signal, this.lifetime])) })
      this.executor = new DshExecutor({ context: ctx, get engine() { return runtime.engine }, store, effects, health: board.claim('worker'), machine,
        lifetime: this.lifetime, sessions, closing: () => this.closing(), paused: () => this.paused(), environment, sourceLink: link,
        repliedTo: trigger => repliedTo({ store, sources }, trigger),
        reviewSubmitted: ticketId => runtime.reviewResultSubmitted(ticketId) })
      this.assessor = new MasterAssessor({ get engine() { return runtime.engine }, commands, get deployment() { return setup.deployment }, effects,
        settings: () => store.settings(), paused: () => this.paused(), threadContext: trigger => sources.threadContext(trigger),
        deliver: (id, text, triggerId) => sessions.prompt(this.routerFor(triggerId), id, text, 'steer'), candidateCard: candidate => candidateCard(links, candidate) })
      const outbox = this.outbox = new Outbox({ store, effects, sources, commands, paused: () => this.paused() })
      const { assessor, executor } = this
      const policy = () => settingsPolicy(store.settings(), sources)
      const engine = this.engine = new Engine({ repo: store, scope: sources, policy, assessor, executor,
        outbox, prepareTicket: (ticket, outcome) => executor.prepare(ticket, outcome), emit: event => {
          // Notify the main Session only about domain events it did not initiate itself.
          const notice = this.quiet ? undefined : eventNotice(event, id => store.tickets.get(id))
          if (notice) sessions.notify(...notice)
          // A person's message that reached an open ticket is the ticket's; the main Session hears of it in the same transaction,
          // and of one for an ended ticket once it resumes, unless it routed the message there itself.
          const followed = !this.quiet && (event.type === 'trigger.received' || event.type === 'ticket.resumed' || event.type === 'trigger.followup')
          const followup = followed ? followupNotice(store, sources, event.data.triggerId) : undefined
          if (followup) sessions.relay(followup.id, followup.text)
          // Every lifecycle change is stored as an observed flow event; the view never invents a stage from the final report.
          if (event.type === 'ticket.created') {
            const created = store.tickets.get(event.data.ticketId)
            if (created) {
              const model = store.settings().executor.model
              this.governance.registerAgent(created, model ? `${model.provider}/${model.model}` : 'default')
              this.governance.recordSpan(created.id, 'ticket.created', { title: created.title, model: model?.model ?? 'default' })
            }
            this.governance.recordFlow(event.data.ticketId, 'intake', 'done', 'ticket.created')
            this.governance.recordFlow(event.data.ticketId, 'dispatch', 'active', 'waiting for an assignment')
          }
          if (event.type === 'assignment.started') {
            this.governance.touchAgent(event.data.ticketId, 'active')
            this.governance.recordSpan(event.data.ticketId, 'assignment.start', { assignment: event.data.assignmentId })
            this.governance.recordFlow(event.data.ticketId, 'dispatch', 'done', event.data.assignmentId)
            this.governance.recordFlow(event.data.ticketId, 'work', 'active', event.data.assignmentId)
            void this.captureAttempt(event.data.ticketId, event.data.assignmentId, 'start')
          }
          if (event.type === 'assignment.ended') {
            this.governance.touchAgent(event.data.ticketId, 'active')
            const current = store.tickets.get(event.data.ticketId)
            const assignment = current?.assignments.find(item => item.id === event.data.assignmentId)
            const report = assignment?.report?.state
            this.governance.recordSpan(event.data.ticketId, 'assignment.end', { assignment: event.data.assignmentId,
              report: report ?? 'unknown', status: report === 'failed' || report === 'blocked' ? 'error' : 'ok' })
            this.governance.recordFlow(event.data.ticketId, 'work', report === 'failed' || report === 'blocked' ? 'blocked' : 'done',
              event.data.reason || report)
            void this.captureAttempt(event.data.ticketId, event.data.assignmentId, 'end')
          }
          const ended = event.type === 'ticket.ended' ? store.tickets.get(event.data.ticketId) : undefined
          if (ended) {
            this.governance.retireAgent(ended.id, ended.ended?.reason ?? ended.ended?.outcome ?? 'ended')
            this.governance.recordSpan(ended.id, 'ticket.ended', { outcome: ended.ended?.outcome ?? 'unknown',
              reason: ended.ended?.reason ?? '' })
            this.governance.recordFlow(ended.id, 'done', 'done', ended.ended?.reason ?? ended.ended?.outcome)
            void this.finalizeGovernance(ended)
            void this.onProjectTicketEnded(ended)
          }
          if (ended && setup.configured()) {
            const request = store.triggers.get(ended.origin.triggerId)?.text ?? ''
            for (const message of pullEndNotices(ended, request, setup.deployment.repository)) outbox.send(message)
          }
          // A dispatched ticket sends exactly one brief back to the chat that asked; the worker session keeps the full report.
          // The link is durable, so a ticket that ends after a restart still reaches its chat, and a resumed ticket may send a second brief.
          const chat = ended ? this.chatTickets.get(ended.id) : undefined
          if (ended && chat !== undefined) void this.finishChatTicket(ended, true)
          else if (ended) void this.captureTicketReview(ended)
          // A person's follow-up resumes an ended ticket under the same mandate; its next end needs a fresh brief and diff.
          if (event.type === 'ticket.resumed') {
            const link = chatLinkOf(store, event.data.ticketId)
            if (link?.briefSent) rememberChatLink(store, event.data.ticketId, link.chatId)
          }
        } })
      // Update the `evals` health entry on every pass if an evaluation failed as unavailable within the last hour.
      const evals = board.claim('evals', { state: 'ready', detail: 'No unavailable Eval in the last hour' })
      const evaluateDue = () => { engine.evaluateDue(); evals.set(evalsHealth(store)) }
      const passes = this.passes = new Passes({ engine: { receive: trigger => engine.receive(trigger), evaluateDue }, effects,
        health: this.runtimeHealth, lifetime: this.lifetime, configured: () => setup.configured(), closing: () => this.closing() })
      this.sourceDeps = { store, engine, outbox, commands, sources, get ready() { return runtime.ready },
        get deployment() { return setup.deployment }, configured: () => setup.configured(),
        get setupProblem() { return setup.problem }, get feishuProblem() { return setup.feishuProblem }, receive: trigger => passes.receive(trigger),
        decide: (id, decision, actor, note) => {
          // A chat message carries no one-time code, so this path rests on the sender the Source admitted; the HTTP
          // endpoint is the one that also demands the code, and the two share the same decision.
          const approval = this.governance.decideVerified(id, decision, actor, note)
          return { state: approval.state, by: approval.decidedBy ?? actor }
        },
        pendingApprovals: () => this.governance.approvals()
          .filter(item => item.state === 'pending' && !item.expired)
          .map(item => ({ id: item.id, ticket: item.ticket, subject: item.subject ?? item.category,
            detail: item.detail ?? item.command, at: item.at })),
        approvalDetail: (id) => {
          const item = this.governance.approvals().find(approval => approval.id === id)
          if (!item) return undefined
          return { id: item.id, ticket: item.ticket, subject: item.subject ?? item.category, state: item.state,
            ...(item.command ? { command: item.command } : {}), ...(item.detail ? { detail: item.detail } : {}),
            ...(item.evidence ? { evidence: item.evidence } : {}), ...(item.paths ? { paths: item.paths } : {}),
            ...(item.diff ? { diff: item.diff } : {}), ...(item.diffTruncated ? { diffTruncated: true } : {}),
            ...(item.screenshots?.length ? { screenshots: item.screenshots.map(screen => ({ path: screen.path, ...(screen.caption ? { caption: screen.caption } : {}) })) } : {}),
            ...(item.expiresAt ? { expiresAt: item.expiresAt } : {}) }
        },
        canApprove: (source, actor) => {
          const allowed = store.settings().policy.sources[source]?.allowed ?? []
          return allowed.length === 0 || allowed.some(item => item.id === actor)
        } }
      this.toolHost = { context: ctx, engine, store, prompts, sessions, settings: this.settings, assessor, resources,
        memory, knowledge, knowledgeFor, fetchPage: { stateDir: machine.stateDir, subprocess: ctx.subprocess },
        profileFor: ticketId => roleProfileByName(store.tickets.get(ticketId)?.execution?.waker?.role),
        get github() { return runtime.context({ kind: 'github', health: ['github'] }) },
        verification,
        build,
        evidence: { submit: (ticketId, images, note) => this.submitScreenshots(ticketId, images, note),
          required: ticketId => this.requiredScreenshot(ticketId) },
        review: { submit: (ticketId, input) => this.submitProjectReview(ticketId, input) },
        isReviewTicket: ticketId => this.isReviewTicket(ticketId),
        falsify: { enabled: ticketId => this.isFalsifyTicket(ticketId),
          run: (ticketId, input) => this.runFalsifyCheck(ticketId, input.command) },
        requestPass: () => { passes.request() }, sendReplies: () => outbox.sent(),
        quietly: run => { this.quiet++; try { return run() } finally { this.quiet-- } } }
      this.ready = this.initialize()
    } catch (error) {
      // Release the database and state lock if initialization fails so an in-process restart can reacquire them.
      try { opened?.close() } finally { release() }
      throw error
    }
  }
  get health(): Readonly<Record<string, Health>> { return this.board.all }
  /** Aborted when dsh-superagent stops or loses its state directory lock, cancelling running reads and subprocesses. */
  get lifetime(): AbortSignal { return this.stopped.signal }
  context(kind: { kind: string; health: readonly string[] }): SourceContext { return sourceContextOf(this.sourceDeps, kind) }
  /** Resolved deployment; throws while waiting for setup (`!configured()`). */
  get deployment(): Deployment { return this.setup.deployment }
  configured(): boolean { return this.setup.configured() }
  get setupProblem(): SetupProblem | undefined { return this.setup.problem }
  /** Why the Feishu bot is unavailable even though the Feishu Source configures a CLI. */
  get feishuProblem(): SetupProblem | undefined { return this.setup.feishuProblem }
  links(): LinkTarget {
    const resolved = this.setup.configured() ? this.setup.deployment : undefined
    const links = resolved ? { repository: resolved.repository, ...(resolved.feishu ? { feishu: resolved.feishu } : {}) } : {}
    return channel => this.sources.link(channel, links)
  }
  ticketEnvironment(ticket: Ticket): Variable[] {
    const trigger = sourceTrigger(this, ticket)
    const { setup: { deployment }, sources } = this
    return ticketEnvironment({ deployment, sources, settings: this.store.settings(), ticket, ...trigger ? { trigger } : {} })
  }
  checkSetup(): void { this.setup.check() }
  /** List repositories the bound GitHub account can access, so a project can name one without the user copying its full name. */
  async listGitHubRepositories(): Promise<{ nameWithOwner: string; private: boolean; defaultBranch: string }[]> {
    const cli = this.deployment.github.cli
    if (!cli) throw new Error('还没有绑定 GitHub 账号')
    const output = await runAsWorker(this.ctx.subprocess,
      [cli, 'repo', 'list', '--json', 'nameWithOwner,isPrivate,defaultBranchRef', '--limit', '300'],
      this.machine.stateDir, this.lifetime)
    const rows = JSON.parse(output) as { nameWithOwner?: string; isPrivate?: boolean; defaultBranchRef?: { name?: string } }[]
    return rows.flatMap(row => row.nameWithOwner
      ? [{ nameWithOwner: row.nameWithOwner, private: row.isPrivate === true, defaultBranch: row.defaultBranchRef?.name ?? '' }]
      : [])
  }
  receive(trigger: Trigger): ReceiveResult { return this.passes.receive(trigger) }
  idle(): Promise<void> { return this.passes.idle() }
  pump(): Promise<void> { return this.passes.pump() }
  sendReplies(): Promise<void> { return this.outbox.sent() }
  private closing(): boolean { return this.closingFlag }
  /**
   * The Router Session that owns a Trigger's Thread: the master while sharding is off, else the shard that Thread hashes
   * to, so one conversation keeps one Router's memory.
   */
  private routerFor(triggerId: string): string {
    const thread = this.store.triggers.get(triggerId)?.threads[0]
    return triggerSessionId(thread ? { thread: threadKey(thread) } : {}, this.masterId, this.routerIdsValue.length)
  }
  /** Hold evaluation, dispatch, and outbound delivery while paused or awaiting setup; sources still record incoming triggers. */
  private paused(): boolean { return !this.setup.configured() || this.store.settings().paused }
  /**
   * Re-applies the derived title to the Sessions of a project that has not finished, so a running project reads
   * `项目 · [3/7] 岗位 · 标题` in the DSH session list even when its nodes were dispatched before the title format changed.
   * A Session that no longer exists is left to be titled when it is created; finished and cancelled projects keep theirs.
   */
  private async retitleRunningNodes(): Promise<void> {
    for (const ticket of this.store.tickets.list()) {
      const meta = sourceTrigger({ store: this.store }, ticket)?.meta as { projectId?: unknown } | undefined
      const projectId = meta?.projectId
      if (typeof projectId !== 'string') continue
      const project = this.store.get<Project>(KV.projects.project(projectId))
      if (!project || project.status === 'completed' || project.status === 'cancelled') continue
      const sessionId = workerSessionId(ticket.id)
      await this.sessions.retitle(sessionId, workerTitle({ store: this.store }, ticket)).catch((error: unknown) => {
        this.ctx.logger.warn('dsh-superagent could not retitle worker Session %s: %s', sessionId, String(error))
      })
    }
  }
  private async initialize(): Promise<void> {
    // Register management HTTP routes before setup completes so operators can fix setup problems in the UI.
    this.disposers.push(registerHttp(this.ctx, this.httpHost()))
    if (!await this.setup.run(this.store.settings())) {
      this.runtimeHealth.set({ ...health('paused', 'setupPending'), at: now() })
      return
    }
    // A chat chief of staff may only dispatch as a sender the Policy admits. Add that one row once, on an older settings file.
    await this.ensureChatSender()
    this.sessions.install()
    this.executor.install()
    await this.sessions.ensure(this.masterId, this.machine.stateDir, 'dsh-superagent orchestrator', 'orchestrator')
    // Extra Router shards serve Triggers by Thread, so a busy deployment keeps Thread memory in one Session.
    for (const [index, id] of this.routerIdsValue.entries()) {
      if (index === 0) continue
      await this.sessions.ensure(id, this.machine.stateDir, `dsh-superagent orchestrator shard ${index}`, 'orchestrator')
    }
    for (const id of this.settings.syncable()) await this.settings.sync(id).catch(() => { /* sync() records its failure in health. */ })    // If stop() was called while awaiting setup, session creation, or policy sync, do not start background loops.
    if (this.closing()) return
    await this.retitleRunningNodes()
    this.hydrateChatLinks()
    this.executor.resume()
    await this.reconcileProjects().catch(error => {
      this.ctx.logger.warn('dsh-superagent could not reconcile projects after restart: %s', String(error))
    })
    this.passes.start()
    this.effects.start()
    this.stallWatch.start()
    this.chatProgress.start()
    this.projectNarrator.start()
    this.startProjectPullRequestPolling()
    this.runtimeHealth.set({ state: 'ready', detail: 'Orchestrator is ready', at: now() })
  }
  /**
   * After a restart, settle project items whose ticket ended while the host was down; an active item with no ticket
   * cannot be resumed and is blocked rather than left occupying a parallel slot forever.
   */
  private async reconcileProjects(): Promise<void> {
    for (const initial of listProjects(this.store)) {
      if (initial.status === 'completed' || initial.status === 'cancelled' || !initial.startedAt) continue
      let project = initial
      for (const item of initial.workItems) {
        if (item.status !== 'active') continue
        const ticket = item.ticketId ? this.store.tickets.get(item.ticketId) : undefined
        if (ticket && !ticket.ended) continue
        if (ticket?.ended) {
          project = this.settleProjectTokenUsage(finishProjectItem(this.store, ticket, 'System') ?? project, ticket)
          const settled = project.workItems.find(candidate => candidate.id === item.id)
          if (settled) this.collectProjectReview(project, settled, ticket)
          if (settled?.status === 'done') await this.publishProjectItem(project, item.id, 'System').catch(() => { /* recorded on integration.error */ })
          this.governance.audit({ kind: 'system', actor: 'System', action: 'project-recover-ticket',
            detail: `${project.id}/${item.id}: ticket ${ticket.id} ended as ${ticket.ended.outcome}` })
        } else {
          project = blockProjectItem(this.store, project.id, item.id, '服务重启时工单已丢失，请核对后重开', 'System')
          this.governance.audit({ kind: 'system', actor: 'System', action: 'project-recover-block',
            detail: `${project.id}/${item.id}: no ticket after restart` })
        }
      }
      try { await this.startProject(project.id, undefined, 'System') } catch { /* gate, capacity or terminal state */ }
    }
  }

  /** Adds the `chat` sender row to Policy when a settings file written before this feature lacks it; leaves everything else alone. */
  private async ensureChatSender(): Promise<void> {
    const settings = this.store.settings()
    if (settings.policy.sources.chat) return
    await this.settings.save('policy', { ...settings.policy,
      sources: { ...settings.policy.sources, chat: { allowed: [{ id: 'chat' }], admission: {} } } },
      this.store.blockRevision('policy'), 'tool').catch(error => {
        this.ctx.logger.warn('dsh-superagent could not add the chat sender to Policy: %s', String(error))
      })
  }
  /**
   * Hands one task from a chief-of-staff chat to the Engine as an explicit Trigger on the chat's Thread, and accepts it
   * without an assessment: the person already stated the request, and the chat has no tools to plan it with.
   *
   * A named team role is validated before anything is created: an unknown id throws, so the tool reports a failed task
   * instead of quietly dispatching to a default worker. The role travels on the Trigger's meta — never on the Ticket —
   * which keeps the core byte-identical to upstream while the worker Session still reads it.
   */
  private async dispatchChatTask(sessionId: string, title: string, request: string, context?: string, name?: string, role?: string,
    link = true, staffing?: { projectId: string; itemId: string; kind: 'waker' | 'group'; id: string; name: string; role: string; repository?: string },
    testResources?: string[]): Promise<DispatchedTask> {
    const at = now()
    if (this.governance.killSwitch().active) throw new Error('全局刹车已启用：新工单不会派发。请在治理页解除后再派。')
    const requestGuard = scanContent(request, 'input')
    if (requestGuard.action === 'block') {
      this.governance.audit({ kind: 'guard', actor: 'guardrail', action: 'block-input',
        detail: findingSummary(requestGuard.findings) })
      throw new Error(`输入护栏拦截：${findingSummary(requestGuard.findings)}。工单没有创建，请改写请求后再派。`)
    }
    if (requestGuard.action === 'redact') {
      request = requestGuard.text
      this.governance.audit({ kind: 'guard', actor: 'guardrail', action: 'redact-input',
        detail: findingSummary(requestGuard.findings) })
    }
    const settings = this.store.settings().chatRouter
    const profile = role === undefined ? undefined : teamRole(settings, role)
    if (role !== undefined && profile === undefined) {
      const known = settings.team.roles.map(item => item.id).join(', ')
      throw new Error(`Unknown team role "${role}"; this deployment configures: ${known || 'no roles'}. Dispatch without a role or use a listed id.`)
    }
    const open = openChatTickets(this.chatTickets, id => this.store.tickets.get(id), sessionId)
    if (open.length >= settings.worker.maxParallel) {
      throw new Error(`This chat already has ${open.length} open ticket(s) (limit ${settings.worker.maxParallel}): ${open.join(', ')}. `
        + 'Wait for one to end, or raise “Open tickets per chat”(单对话并行工单数) in Settings → Chat.')
    }
    const id = key('chat-dispatch', sessionId, String(Date.now()), Math.random().toString(36).slice(2, 8))
    const text = context ? `${title}\n\n${request}\n\nBackground from the conversation:\n${context}` : `${title}\n\n${request}`
    const trigger: Trigger = { id, source: 'chat', threads: [{ source: 'chat', id: chatThreadKey(sessionId) }],
      actor: { source: 'chat', id: 'chat' }, human: true, addressed: 'direct', at, text,
      meta: { session: sessionId, chatTicket: true, workerPreset: settings.worker.preset,
        ...(profile ? { role: profile.id, roleName: profile.name } : {}),
        ...(staffing ? { projectId: staffing.projectId, projectItem: staffing.itemId,
          projectStaffing: { kind: staffing.kind, id: staffing.id, name: staffing.name, role: staffing.role, itemId: staffing.itemId },
          ...(staffing.repository ? { projectRepository: staffing.repository } : {}) } : {}) } }
    const received = this.engine.receive(trigger)
    if (received !== 'stored') return { triggerId: id, result: received === 'duplicate' ? 'duplicate' : 'filtered' }
    const short = title.trim().slice(0, 120)
    let decision: { kind: string; ticketId?: string }
    try {
      decision = this.engine.decide(id, { kind: 'accept', title: short, scope: short, reason: { code: 'explicitRouted' },
        acknowledgement: `已为「${short}」建立独立工单并派出执行。`,
        name: name ?? `chat-task-${Date.now().toString(36).slice(-5)}`,
        ...(testResources?.length ? { testResources: testResources.map(item => item.trim()).filter(Boolean).slice(0, 12) } : {}) })
    } catch (error) {
      // A Thread that already carried this ticket keeps it: DSH hands the message to that ticket's worker and refuses to
      // route it from the main Session. For a project re-run that is this run's ticket, resumed on purpose, so the item
      // must attach to it instead of being blocked as a dispatch failure.
      const resumed = resumedTicketId(error)
      if (resumed && this.store.tickets.get(resumed)) {
        if (link) {
          this.chatTickets.set(resumed, sessionId)
          rememberChatLink(this.store, resumed, sessionId)
        }
        return { ticketId: resumed, triggerId: id, result: 'stored' }
      }
      throw error
    }
    if (decision.kind !== 'accept' || !decision.ticketId) throw new Error(`The Engine did not create a ticket for "${short}"`)
    if (link) {
      this.chatTickets.set(decision.ticketId, sessionId)
      // Persist before any worker runs: a crash between this line and the worker's first turn leaves a link, not an orphan.
      rememberChatLink(this.store, decision.ticketId, sessionId)
    }
    return { ticketId: decision.ticketId, triggerId: id, result: 'stored' }
  }
  /**
   * A main-chat project request. Two-stage staffing: the chat opens the project with the product manager alone, and the
   * project-manager model decides head-count after the brief exists. A one-line request is not a work breakdown, so it
   * must not be the thing that fixes the team.
   */
  private async planChatProject(actor: string, input: ProjectPlanInput): Promise<Project> {
    const plan = this.stagedPlan(input)
    if (plan.staffingStage === 'brief') return this.createProject(plan, actor)
    const staffing = await this.proposeStaffing({ requirement: input.requirement, ...(input.title ? { title: input.title } : {}),
      ...(input.type ? { type: input.type } : {}), ...(input.risk ? { risk: input.risk } : {}),
      ...(input.pinnedWakerIds?.length ? { pinnedWakerIds: input.pinnedWakerIds } : {}),
      ...(input.executionOrder?.length ? { executionOrder: input.executionOrder,
        ...(input.executionOrderReason ? { executionOrderReason: input.executionOrderReason } : {}) } : {}) })
    return this.createProject({ ...plan, staffing }, actor)
  }
  /**
   * Applies the two-stage rule to a plan built from a request alone. Types whose pipeline has no brief step (release,
   * bugfix, ops) still need the model up front, because there is no document for it to read later.
   */
  private stagedPlan(input: ProjectPlanInput): ProjectPlanInput {
    const type = input.type ?? classifyRequirement(`${input.title ?? ''} ${input.requirement}`).type
    const staged = type === 'feature' || type === 'ui' || type === 'architecture' || type === 'security'
    return { ...input, type, ...(staged ? { staffingStage: 'brief' as const } : {}) }
  }
  /** A person's confirmed go-ahead from the main chat; starts only the ready work and returns the same project. */
  private async startChatProject(actor: string, projectId: string): Promise<Project> {
    const project = getProject(this.store, projectId)
    if (!project) throw new Error('项目不存在')
    // Only the chat that planned this project may start it, and only after a real human message arrived after the plan.
    // A model can call plan and start in one turn; without this check its own call would count as the person's consent.
    const refused = projectStartGate(project, actor, this.sessions.lastHumanAt(actor))
    if (refused) throw new Error(refused)
    return this.startProject(projectId, undefined, actor)
  }
  /** A person's explicit implementation order from the main chat, including a legacy project planned in an older chat. */
  private async orderChatProject(actor: string, projectId: string, order: readonly ProjectRoleId[],
    reason?: string): Promise<Project> {
    const project = getProject(this.store, projectId)
    if (!project) throw new Error('项目不存在')
    // Ordering starts no work, so unlike start it does not have to come from the planning chat. It still needs a real
    // human message after the plan, so a model cannot declare a sequence on its own.
    const lastHuman = this.sessions.lastHumanAt(actor) ?? 0
    if (!(lastHuman > project.createdAt)) throw new Error('确认执行顺序前，需要先有一条你本人的消息')
    return setProjectExecutionOrder(this.store, projectId, order, actor, reason?.trim() || '用户指定')
  }
  /** Loads the durable chat links before progress polling starts; retries one brief a crash may have left unsent. */
  private hydrateChatLinks(): void {
    const { links, pending } = restoreChatLinks(this.store)
    this.chatTickets.clear()
    for (const [ticketId, chatId] of links) this.chatTickets.set(ticketId, chatId)
    for (const { ticket } of pending) void this.finishChatTicket(ticket, false)
  }
  /** Capture the net diff for a ticket that has no chat to receive it, so its Attempt row still has a merge-gate record. */
  private async captureTicketReview(ticket: Ticket): Promise<void> {
    const directory = ticket.execution?.directory
    if (!directory) return
    const head = await this.git(directory, ['rev-parse', 'HEAD']).catch(() => '')
    const tree = head ? await this.workingTree(directory, head) : ''
    const record = await captureChatReview((argv, cwd, signal) => runAsWorker(this.ctx.subprocess, argv, cwd, signal), directory,
      this.lifetime, new Date().toISOString(), undefined, tree || undefined).catch(() => undefined)
    if (record) this.store.set(KV.chat.review(ticket.id), record)
    else this.store.delete(KV.chat.review(ticket.id))
  }
  /** Run one git command in a workspace, returning trimmed stdout or throwing with stderr. */
  private async git(directory: string, args: string[]): Promise<string> {
    return (await runAsWorker(this.ctx.subprocess, ['git', ...args], directory, this.lifetime)).trim()
  }
  /** Run git with an explicit environment, used for a throwaway index that never touches the worker's own index. */
  private async gitWithEnv(directory: string, args: string[], env: Record<string, string>): Promise<string> {
    return (await runAsWorker(this.ctx.subprocess, ['git', ...args], directory, this.lifetime, env)).trim()
  }
  /** The tree of the whole worktree, including untracked and already-staged (even ignored) files, built in a
   * temporary copy of the real index so `git add -A` at merge time cannot commit anything the review never saw. */
  private async workingTree(directory: string, revision: string): Promise<string> {
    if (!revision) return ''
    const scratch = mkdtempSync(join(tmpdir(), 'dsh-tree-'))
    try {
      const env = { GIT_INDEX_FILE: join(scratch, 'index') }
      // Starting from HEAD alone would drop a force-added ignored file that is already in the real index; merge's
      // `git add -A` still commits it. Copy the real index first, then fold in the working tree.
      const indexPath = await this.git(directory, ['rev-parse', '--git-path', 'index']).catch(() => '')
      const source = indexPath ? (isAbsolute(indexPath) ? indexPath : join(directory, indexPath)) : ''
      if (source && existsSync(source)) copyFileSync(source, env.GIT_INDEX_FILE)
      else await this.gitWithEnv(directory, ['read-tree', revision], env)
      await this.gitWithEnv(directory, ['add', '-A'], env)
      const tree = await this.gitWithEnv(directory, ['write-tree'], env)
      return /^[0-9a-f]{7,40}$/.test(tree) ? tree : ''
    } catch { return '' } finally { rmSync(scratch, { recursive: true, force: true }) }
  }
  /**
   * Capture one Assignment's own start/end evidence. A dirty tree is fingerprinted with `git stash create`, so the
   * next Attempt's diff starts after the previous edits instead of inheriting them as if they were its own work.
   */
  private async captureAttempt(ticketId: string, assignmentId: string, phase: 'start' | 'end'): Promise<void> {
    const ticket = this.store.tickets.get(ticketId)
    const assignment = ticket?.assignments.find(item => item.id === assignmentId)
    const directory = ticket?.execution?.directory
    if (!ticket || !assignment || !directory) return
    const previous = this.governance.attempt(ticketId, assignmentId)
    try {
      if (phase === 'start') {
        if (previous) return
        const head = await this.git(directory, ['rev-parse', 'HEAD']).catch(() => '')
        const status = await this.git(directory, ['status', '--porcelain']).catch(() => '')
        const dirty = !!status
        // Review the diff from HEAD, not from a stash snapshot. Merge commits the whole worktree with `git add -A`,
        // so any tracked edit that already existed at start must stay inside the reviewed diff instead of riding in
        // after approval. `dirtyAtStart` still records that the baseline itself was not clean.
        const base = head
        const untracked = status.split(/\r?\n/).filter(line => line.startsWith('?? ')).map(line => line.slice(3))
        const evidence: AttemptEvidence = { ticket: ticketId, assignmentId, index: ticket.assignments.findIndex(item => item.id === assignmentId) + 1,
          at: new Date().toISOString(), ...(assignment.startedAt ? { startedAt: assignment.startedAt } : {}),
          ...(base ? { base } : {}), ...(head ? { head } : {}), dirtyAtStart: dirty, untracked,
          stat: '', patch: '', files: [], truncated: false,
          ...(assignment.report ? { reportState: assignment.report.state, reportSummary: assignment.report.summary } : {}) }
        this.governance.saveAttempt(evidence)
        return
      }
      if (previous?.endedAt) return
      const committed = await this.git(directory, ['rev-parse', 'HEAD']).catch(() => previous?.head ?? '')
      // Record the end snapshot of the worktree, not just HEAD: a worker often leaves its reviewed edits uncommitted.
      const working = await this.git(directory, ['status', '--porcelain']).catch(() => '')
      const snapshot = working ? await this.git(directory, ['stash', 'create']).catch(() => '') : ''
      const head = snapshot && /^[0-9a-f]{7,40}$/.test(snapshot) ? snapshot : committed
      // A stash commit hash changes on every `stash create`, even for identical content, and a stash excludes untracked
      // files that `mergeTicket`'s `git add -A` would still commit. The stable tree is built from a temporary index that
      // includes both tracked edits and untracked files, so a new file cannot ride in behind an old screenshot binding.
      const tree = committed ? await this.workingTree(directory, committed) : ''
      const record = await captureChatReview((argv, cwd, signal) => runAsWorker(this.ctx.subprocess, argv, cwd, signal), directory,
        this.lifetime, new Date().toISOString(), previous?.base, tree || undefined).catch(() => undefined)
      // A capture timeout or truncated diff leaves no record. If the worktree tree moved since the previous capture,
      // keeping the old patch would let the approver see a small diff while the merge commits a different tree. Fail
      // closed: drop the stale patch/files whenever the tree is new or could not be computed.
      const treeIsSame = !!tree && tree === previous?.tree
      const keepPrevious = !record && treeIsSame
      const evidence: AttemptEvidence = { ticket: ticketId, assignmentId,
        index: previous?.index ?? ticket.assignments.findIndex(item => item.id === assignmentId) + 1,
        at: new Date().toISOString(), ...((assignment.startedAt ?? previous?.startedAt) ? { startedAt: assignment.startedAt ?? previous?.startedAt } : {}),
        ...(assignment.endedAt ? { endedAt: assignment.endedAt } : {}), ...((record?.base ?? previous?.base) ? { base: (record?.base ?? previous?.base)! } : {}),
        ...(head ? { head } : {}), ...(tree ? { tree } : {}), dirtyAtStart: previous?.dirtyAtStart ?? false, untracked: previous?.untracked ?? [],
        stat: record?.stat ?? (keepPrevious ? previous?.stat ?? '' : ''), patch: record?.patch ?? (keepPrevious ? previous?.patch ?? '' : ''),
        files: record?.files ?? (keepPrevious ? previous?.files ?? [] : []), truncated: record?.truncated ?? (keepPrevious ? previous?.truncated ?? false : false),
        ...(assignment.report ? { reportState: assignment.report.state, reportSummary: assignment.report.summary } : {}) }
      this.governance.saveAttempt(evidence)
    } catch (error) {
      this.ctx.logger.warn('dsh-superagent could not capture attempt evidence for %s/%s: %s', ticketId, assignmentId, String(error))
    }
  }
  /** Finish a ticket's governance record once: attempt evidence, review/quality events, retrospective knowledge, and eval result. */
  private readonly finalizing = new Set<string>()
  private async finalizeGovernance(ticket: Ticket): Promise<void> {
    if (this.finalizing.has(ticket.id)) return
    this.finalizing.add(ticket.id)
    try {
      const last = ticket.assignments.at(-1)
      if (last && !this.governance.attempt(ticket.id, last.id)?.endedAt) await this.captureAttempt(ticket.id, last.id, 'end')
      if (last?.endedAt) {
        const work = this.governance.flows(ticket.id).filter(event => event.node === 'work').at(-1)
        if (work?.status !== 'done' && work?.status !== 'blocked') {
          this.governance.recordFlow(ticket.id, 'work', last.report?.state === 'failed' || last.report?.state === 'blocked' ? 'blocked' : 'done',
            'assignment ended')
        }
      }
      const directory = ticket.execution?.directory
      // Finalization recaptures the review instead of trusting one written earlier: a rework or a new untracked file
      // must not leave the checkpoint bound to an old diff.
      if (directory) await this.captureTicketReview(ticket)
      const review = this.store.get(KV.chat.review(ticket.id))
      if (review) {
        this.governance.recordFlow(ticket.id, 'review', 'done', `${review.files.length} file(s) reviewed`)
      }
      if (last?.report?.state === 'ready') this.governance.recordFlow(ticket.id, 'quality', 'done', 'report ready + diff captured')
      if (review) this.governance.captureKnowledge(ticket, review)
      const report = last?.report
      const outcome = ticket.ended?.outcome
      const success = !!ticket.ended && ['completed', 'merged'].includes(outcome ?? '') && report?.state === 'ready'
      // A page/check read must not mutate approvals: only the actual merge action may withdraw a stale card or deny
      // an approved one. Finalization is an observation, so it uses the read-only form too.
      const mergeAllowed = this.mergeCheck(ticket.id, { raise: false }).allowed
      const result: Omit<EvalResult, 'at'> = { ticketId: ticket.id, success, ...report?.state ? { report: report.state } : {},
        mergeAllowed, tokens: this.governance.usage(ticket.id)?.totalTokens ?? 0,
        durationMs: ticket.ended && last?.startedAt ? Math.max(0, Date.parse(ticket.ended.at) - Date.parse(last.startedAt)) : null,
        attempts: ticket.assignments.length }
      this.governance.settleEval(ticket, result)
    } catch (error) {
      this.ctx.logger.warn('dsh-superagent could not finalize governance for %s: %s', ticket.id, String(error))
    } finally { this.finalizing.delete(ticket.id) }
  }
  /** Whether an observed flow node reached `done`. */
  private flowDone(ticket: string, node: 'review' | 'quality' | 'release'): boolean {
    return this.governance.flows(ticket).some(event => event.node === node && event.status === 'done')
  }
  /** The ticket-level review only when it was captured from the same worktree tree as the current attempt. */
  private currentReview(ticketId: string) {
    const review = this.store.get(KV.chat.review(ticketId))
    const last = this.store.tickets.get(ticketId)?.assignments.at(-1)
    const evidence = last ? this.governance.attempt(ticketId, last.id) : undefined
    if (review?.tree && evidence?.tree && review.tree !== evidence.tree) return undefined
    return review
  }
  /** The files the approver is shown: the attempt's own diff first, the ticket-level review as fallback. */
  private filesForReview(ticketId: string) {
    const last = this.store.tickets.get(ticketId)?.assignments.at(-1)
    const review = this.currentReview(ticketId)
    const evidence = last ? this.governance.attempt(ticketId, last.id) : undefined
    return evidence?.files?.length ? evidence.files : review?.files ?? []
  }
  /** Refresh the ticket-level review whenever the attempt itself has no reviewed files, so a stale review cannot
   * become the binding for a newer tree and then be invalidated at finalize time. */
  private async ensureReview(ticket: Ticket): Promise<void> {
    const last = ticket.assignments.at(-1)
    const evidence = last ? this.governance.attempt(ticket.id, last.id) : undefined
    if (evidence?.files?.length) return
    const review = this.currentReview(ticket.id)
    // An existing review with no tree can only be trusted when the attempt itself has no tree to compare. Once a tree
    // exists, a legacy review (or one from another tree) must be recaptured before it can bind a screenshot.
    if (!review || (evidence?.tree && (!review.tree || review.tree !== evidence.tree))) await this.captureTicketReview(ticket)
  }
  /** The screenshot rule this ticket has not met yet, or undefined when none applies or a screenshot already exists. */
  async requiredScreenshot(ticketId: string): Promise<string | undefined> {
    const ticket = this.store.tickets.get(ticketId)
    if (!ticket) return undefined
    const last = ticket.assignments.at(-1)
    // Ready is the hand-in moment. If the worker edited after submitting a screenshot, recapture the real end diff
    // now so the stale screen is refused before the ticket ends instead of only failing later at the merge gate.
    if (last) await this.captureAttempt(ticketId, last.id, 'end')
    // A UI-only attempt has no attempt-level files until the review is captured, which normally happens at ticket end.
    // Refresh it whenever the attempt has no files, not only when it is absent: an older review from a different tree
    // would otherwise be bound to the new tree here and invalidated at finalize.
    await this.ensureReview(ticket)
    // Ready must carry a reviewable diff, even for a UI-only ticket: a screenshot without code cannot be merged, and
    // passing ready here would only move the failure to the merge gate after the work is already handed in.
    const files = this.filesForReview(ticketId)
    // A UI ticket with no diff and no declared device cannot be merged; fail at hand-in instead of after the worker
    // can no longer submit. A declared test resource is different: its screenshot is the evidence of the run.
    const ticketText = `${ticket.title} ${ticket.execution?.assignment ?? ''}`
    if (!files.length && !(ticket.execution?.testResources ?? []).length && describesUiWork(ticket)
      && !androidWork(files, ticketText)) {
      return '还没有可审的代码改动：先把改动留在工单工作树，再交截图和 ready'
    }
    // The ready report must apply the same file list the merge gate sees, otherwise UI-only work whose diff lives in
    // the ticket-level review is allowed to report ready without a screenshot and only fails later at merge.
    const requirement = screenshotRequirement(ticket, files)
    if (!requirement) return undefined
    // Screenshots from an earlier assignment say nothing about the current hand-in: after a rework they are stale.
    const record = this.governance.screenshots(ticketId)
    // A record from before assignment ids, or from an earlier diff in the same assignment, cannot prove this hand-in.
    const images = !record || (last && record.assignmentId !== last.id)
      || record.binding !== this.checkpointBinding(ticketId) ? [] : record.images
    return images.length > 0 ? undefined : requirement
  }
  /**
   * Copy screenshots a worker submitted out of its worktree into the state directory, then record them as this ticket's
   * evidence. A path outside the worktree, a non-image, or a stub too small to be a real capture is refused.
   */
  async submitScreenshots(ticketId: string, images: { path: string; caption?: string }[], note?: string) {
    const ticket = this.store.tickets.get(ticketId)
    if (!ticket) throw new Error('Ticket not found')
    const root = ticket.execution?.directory
    if (!root) throw new Error('This ticket has no workspace, so it has no screenshots to submit')
    if (!images.length) throw new Error('Submit at least one screenshot')
    const dest = join(this.machine.stateDir, 'screenshots', ticketId.replace(/[^A-Za-z0-9_.-]/g, '_'))
    mkdirSync(dest, { recursive: true, mode: 0o700 })
    const saved: { path: string; caption?: string; bytes: number }[] = []
    for (const image of images) {
      if (!isScreenshotPath(image.path)) throw new Error(`"${image.path}" is not an image; submit a PNG or JPEG screenshot of the screen`)
      const source = resolve(root, image.path)
      const inside = relative(resolve(root), source)
      if (inside.startsWith('..') || isAbsolute(inside)) throw new Error(`"${image.path}" is outside this ticket's workspace; screenshots must come from the work you did here`)
      const bytes = statSync(source, { throwIfNoEntry: false })?.size ?? 0
      if (bytes < 8_000) throw new Error(`"${image.path}" is ${bytes} bytes, which is not a real screenshot; capture the actual interface or device screen`)
      if (bytes > MAX_SCREENSHOT_BYTES) throw new Error(`"${image.path}" is ${bytes} bytes; screenshots above ${MAX_SCREENSHOT_BYTES} bytes are not accepted`)
      // Size and extension are easy to fake: read the whole image, not just a header, and decode enough of it to prove
      // the pixels/chunks are there. Reading only 64 KB used to reject a normal large screenshot as a truncated chunk.
      const buffer = readFileSync(source)
      if (buffer.length !== bytes) throw new Error(`"${image.path}" changed while it was being read; submit the screenshot again`)
      const problem = screenshotImageOk(image.path, buffer)
      if (problem) throw new Error(`"${image.path}" 不是可用的截图：${problem}`)
      const target = join(dest, `${saved.length + 1}-${randomUUID().slice(0, 8)}-${basename(source).replace(/[^A-Za-z0-9_.-]/g, '_')}`)
      copyFileSync(source, target)
      saved.push({ path: target, ...(image.caption ? { caption: image.caption } : {}), bytes })
    }
    // Freeze the diff this screenshot is meant to prove before binding it. At attempt start the evidence has an empty
    // patch; without this capture the binding recorded now would differ from the one mergeCheck computes later.
    const last = ticket.assignments.at(-1)
    if (last) await this.captureAttempt(ticketId, last.id, 'end')
    // A UI-only attempt can have no attempt-level files; refresh the ticket review before binding so the screen the
    // worker is handing in is bound to the same diff ready and merge will validate. Refresh even when an older review
    // exists: that review may describe a different tree.
    await this.ensureReview(ticket)
    const record = this.governance.saveScreenshots(ticketId, saved, last?.id, note,
      this.checkpointBinding(ticketId))
    const requirement = screenshotRequirement(ticket, this.filesForReview(ticketId))
    return { saved: saved.length, total: record.images.length, paths: saved.map(item => item.path),
      ...(requirement ? { requirement } : {}) }
  }
  /** The exact attempt/head/patch a merge checkpoint authorizes; screenshots and diff must share this binding. */
  private checkpointBinding(ticketId: string): string {
    const last = this.store.tickets.get(ticketId)?.assignments.at(-1)
    const evidence = last ? this.governance.attempt(ticketId, last.id) : undefined
    const review = this.currentReview(ticketId)
    const patchText = evidence?.patch?.trim() ? evidence.patch : review?.patch ?? ''
    // Prefer the tree hash: a dirty worktree's stash commit gets a new hash each capture, which made a screenshot
    // submitted before the report stale by the time mergeCheck recomputed the same content.
    const revision = evidence?.tree ?? evidence?.head ?? ''
    return createHash('sha256').update(`${last?.id ?? ''}|${revision}|${patchText}`).digest('hex').slice(0, 20)
  }
  /** Recompute the real merge gate; this is the single authority used by the panel and the merge action. A read-only
   *  caller (the governance page) passes `raise: false`, so looking at the board never creates a hold or withdraws one. */
  mergeCheck(ticketId: string, { raise = true }: { raise?: boolean } = {}): { allowed: boolean; checks: { key: string; label: string; ok: boolean; detail: string }[]; record?: MergeRecord } {
    const ticket = this.store.tickets.get(ticketId)
    if (!ticket) throw new Error('Ticket not found')
    if (this.governance.killSwitch().active) throw new Error('Global kill switch is active; merge is disabled until a person releases it')
    const last = ticket.assignments.at(-1)
    const report = last?.report?.state
    const review = this.currentReview(ticketId)
    const evidence = last ? this.governance.attempt(ticketId, last.id) : undefined
    const record = this.store.get(KV.governance.merge(ticketId))
    let checkpoint = this.governance.approvedCheckpoint(ticketId, 'merge')
    // The patch a person is asked to sign off on: the attempt's own diff first, the ticket-level review as fallback.
    const patchText = (evidence?.patch?.trim() ? evidence.patch : review?.patch ?? '')
    // A checkpoint authorizes one exact attempt/head/patch. A quality rework or a new attempt changes that binding, so an
    // older pending or approved card must not be able to wave the new change through.
    const binding = this.checkpointBinding(ticketId)
    if (checkpoint && checkpoint.binding !== binding) {
      const reason = 'attempt、head 或 diff 已变，旧合并审批卡作废，必须对新改动重新人审'
      // A page read must not mutate approvals or dispatch rework: it simply stops treating the stale card as valid.
      // Only the real merge action withdraws the pending card or denies the approved one.
      if (raise) {
        if (checkpoint.state === 'pending') this.governance.withdrawCheckpoint(checkpoint.id, reason)
        else this.governance.decideApproval(checkpoint.id, 'denied', 'system', reason)
      }
      checkpoint = undefined
    }
    const filesForReview = this.filesForReview(ticketId)
    // A UI change or a run on a declared device must hand over the real screen; the gate refuses without one. The
    // interface check reads the same file list the approver sees, so a ticket whose only diff is in the ticket-level
    // review is not silently exempt.
    const needShots = screenshotRequirement(ticket, filesForReview)
    const shotRecord = this.governance.screenshots(ticketId)
    const shots = !shotRecord || (last?.id && shotRecord.assignmentId !== last.id) || shotRecord.binding !== binding
      ? [] : shotRecord.images
    // A merge checkpoint with no line-level diff is a card a person cannot judge ("0 个文件"): withdraw it here and
    // leave the gate shut, instead of parking an empty approval in the queue.
    if (raise && !patchText.trim()) {
      for (const item of this.governance.approvals()) {
        if (item.kind !== 'checkpoint' || item.subject !== 'merge' || item.ticket !== ticketId || item.state !== 'pending') continue
        this.governance.withdrawCheckpoint(item.id, '没有逐行改动（patch 为空）：先让执行者把改动留在工单工作树，再发起合并审批')
      }
    }
    const pending = this.governance.approvals().some(item => item.ticket === ticketId && item.state === 'pending')
    // A merge is a human checkpoint by default: the first check raises one pending request with the head and report as evidence.
    // A reverted merge is not merged, so it needs a fresh checkpoint before it can be merged again.
    // Nothing to read means nothing to sign: without a line-level diff the gate refuses and sends the work back instead of
    // parking an empty card in the approval queue (the exact card a person cannot judge).
    if (raise && !checkpoint && (!record || record.revertedAt) && patchText.trim()) {
      const repository = this.store.settings().executor.repository || 'repository'
      const files = filesForReview
      const patch = patchText
      const fileLines = files.slice(0, 10).map(file => {
        const add = file.additions === null ? '?' : `+${file.additions}`
        const del = file.deletions === null ? '?' : `-${file.deletions}`
        return `${file.path}  ${add} ${del}`
      })
      const evidenceText = [
        `仓库：${repository}`,
        `提交：${evidence?.base?.slice(0, 8) ?? '?'}..${evidence?.head?.slice(0, 8) ?? '?'}`,
        `改动：${files.length} 个文件`,
        ...fileLines,
        files.length > 10 ? `…还有 ${files.length - 10} 个文件` : '',
        evidence?.stat ? `统计：\n${evidence.stat.slice(0, 1200)}` : '',
        evidence?.reportSummary ? `报告：${evidence.reportSummary.slice(0, 300)}` : '',
      ].filter(Boolean).join('\n').slice(0, 3800)
      this.governance.requestCheckpoint({ ticket: ticketId, subject: 'merge',
        detail: `Merge ${ticket.title} into ${repository}`,
        evidence: evidenceText,
        diff: patch,
        diffTruncated: evidence?.truncated ?? review?.truncated,
        binding,
        ...(last?.id ? { attemptId: last.id } : {}),
        ...(shots.length ? { screenshots: shots.map(image => ({ path: image.path,
          ...(image.caption ? { caption: image.caption } : {}) })) } : {}) })
    }
    const repository = this.store.settings().executor.repository
    // A ticket that came from a project inherits that project's hard verification gate. Without this, a failed blind
    // review, a red typecheck, or an open defect could still merge through the ticket route while the project route
    // stays shut — the exact hole where a model's broken edit slips into the repository.
    const owner = listProjects(this.store).find(item => item.workItems.some(work => work.ticketId === ticketId))
    const projectBlockers = owner ? projectMergeBlockers(owner) : []
    const projectDetail = !owner ? '不属于任何项目，靠合并人审'
      : !owner.verification?.policy?.enforced ? '项目未启用强验证，靠合并人审'
        : projectBlockers.length ? projectBlockers.slice(0, 4).join('；') : '验证证据齐全'
    const checks = [
      { key: 'ended', label: '工单已结束', ok: !!ticket.ended, detail: ticket.ended?.at ?? '仍开放' },
      { key: 'report', label: '最新报告 ready', ok: report === 'ready', detail: report ?? '没有报告' },
      { key: 'diff', label: '最新 Attempt 有改动文件', ok: filesForReview.length > 0,
        detail: filesForReview.length
          ? (evidence?.files.length ? `attempt ${evidence.files.length} 文件` : `工单 review 兜底 ${filesForReview.length} 文件（attempt 未捕获到 diff）`)
          : (evidence ? 'attempt 与工单 review 都没有改动文件' : '没有 attempt 证据') },
      { key: 'evidence', label: '有可审的逐行改动', ok: !!patchText.trim(),
        detail: patchText.trim() ? `${filesForReview.length} 文件 · diff ${patchText.length} 字符`
          : '没有逐行改动（patch 为空）：先把改动留在工单工作树，再发起合并（未发起人审）' },
      { key: 'base', label: '起点/终点已记录', ok: !!evidence?.base && !!evidence.head, detail: evidence ? `${evidence.base?.slice(0, 8) ?? '?'}..${evidence.head?.slice(0, 8) ?? '?'}` : '缺失' },
      { key: 'review', label: '代码审查事件已记录', ok: this.flowDone(ticketId, 'review'), detail: this.flowDone(ticketId, 'review') ? 'done' : 'pending' },
      { key: 'quality', label: '质量门事件已记录', ok: this.flowDone(ticketId, 'quality'), detail: this.flowDone(ticketId, 'quality') ? 'done' : 'pending' },
      { key: 'project', label: '项目验证与门禁', ok: projectBlockers.length === 0, detail: projectDetail },
      { key: 'screenshots', label: '界面/测试截图已交', ok: !needShots || shots.length > 0,
        detail: !needShots ? '不适用' : shots.length
          ? `${shots.length} 张：${shots.slice(0, 2).map(image => image.caption ?? basename(image.path)).join('、')}`
          : `缺少：${needShots}` },
      { key: 'approval', label: '没有待审批命令', ok: !pending, detail: pending ? '仍有 pending 审批' : '无' },
      { key: 'checkpoint', label: '合并人审已通过', ok: !!checkpoint,
        detail: checkpoint ? `审批 ${checkpoint.id}` : patchText.trim()
          ? (raise ? '需要一位人审批准合并检查点（已发起）' : '需要一位人审批准合并检查点（当前只是查看，未发起）')
          : '缺 diff，未发起人审：先补齐改动再走审批' },
      { key: 'repository', label: '仓库已配置', ok: !!repository, detail: repository || 'execution.repository 为空' },
      { key: 'merged', label: '未重复合并', ok: !record || !!record.revertedAt, detail: record?.revertedAt ? '已回滚' : record ? '已合并' : '尚未合并' },
    ]
    return { allowed: checks.every(check => check.ok), checks, ...record ? { record } : {} }
  }
  /** Merge the ticket worktree into the repository's current branch as a real merge commit, then record the exact commit. */
  async mergeTicket(ticketId: string, actor: string): Promise<MergeRecord> {
    const check = this.mergeCheck(ticketId)
    if (!check.allowed) throw new Error(`Merge gate blocked: ${check.checks.find(item => !item.ok)?.label ?? 'unknown check'}`)
    const ticket = this.store.tickets.get(ticketId)!
    const directory = ticket.execution?.directory ?? ''
    const repository = this.store.settings().executor.repository
    if (!directory || !repository) throw new Error('Ticket has no worktree or repository')
    // The gate checked evidence from an earlier capture. Recompute the whole tree (including staged/ignored files)
    // immediately before committing, so a file added after the review cannot ride along in `git add -A`.
    const reviewed = ticket.assignments.length ? this.governance.attempt(ticketId, ticket.assignments.at(-1)!.id)?.tree ?? '' : ''
    const head = await this.git(directory, ['rev-parse', 'HEAD']).catch(() => '')
    const currentTree = head ? await this.workingTree(directory, head) : ''
    if (!reviewed || !currentTree || currentTree !== reviewed) {
      throw new Error('Workspace changed after the reviewed tree; submit a new screenshot and ready again before merging')
    }
    // A project node runs inside the project's own checkout, so committing its edits is the whole merge; a ticket in
    // its own worktree still merges that branch into the repository.
    const inPlace = samePath(directory, repository)
    if (!inPlace) {
      const repoStatus = await this.git(repository, ['status', '--porcelain'])
      if (repoStatus) throw new Error('Target repository has uncommitted changes; clean it before merging')
    }
    // A worker commonly leaves edits uncommitted; commit them so the merge carries all of the reviewed diff.
    if (await this.git(directory, ['status', '--porcelain'])) {
      await this.git(directory, ['add', '-A'])
      await this.git(directory, ['commit', '-m', `dsh: ${ticket.title.slice(0, 100)}`])
    }
    const commit = await this.git(directory, ['rev-parse', 'HEAD'])
    const branch = await this.git(directory, ['rev-parse', '--abbrev-ref', 'HEAD'])
    if (!inPlace) await this.git(repository, ['merge', '--no-ff', '--no-edit', commit])
    const mergeCommit = inPlace ? commit : await this.git(repository, ['rev-parse', 'HEAD'])
    const record: MergeRecord = { ticket: ticketId, at: new Date().toISOString(), actor, repository, branch, commit, mergeCommit }
    this.store.set(KV.governance.merge(ticketId), record)
    this.governance.consumeCheckpoint(ticketId, 'merge')
    this.governance.recordFlow(ticketId, 'release', 'done', `merge ${mergeCommit.slice(0, 12)}`)
    this.governance.audit({ kind: 'merge', actor, action: 'merge', ticket: ticketId, detail: `${branch} ← ${commit.slice(0, 12)} (${mergeCommit.slice(0, 12)})` })
    this.governance.recordSpan(ticketId, 'merge', { branch, commit, mergeCommit, status: 'ok' })
    return record
  }
  /** Revert the exact merge commit recorded for this ticket; never guesses from the branch tip. */
  async revertMerge(ticketId: string, actor: string): Promise<MergeRecord> {
    const record = this.store.get(KV.governance.merge(ticketId))
    if (!record || record.revertedAt) throw new Error('No active merge record for this ticket')
    const status = await this.git(record.repository, ['status', '--porcelain'])
    if (status) throw new Error('Target repository has uncommitted changes; clean it before reverting')
    await this.git(record.repository, ['revert', '--no-edit', '-m', '1', record.mergeCommit])
    const next: MergeRecord = { ...record, revertedAt: new Date().toISOString() }
    this.store.set(KV.governance.merge(ticketId), next)
    this.governance.recordFlow(ticketId, 'release', 'blocked', `reverted ${record.mergeCommit.slice(0, 12)}`)
    this.governance.audit({ kind: 'merge', actor, action: 'revert', ticket: ticketId, detail: `reverted ${record.mergeCommit}` })
    return next
  }
  /** Plan a project from a real GitHub issue, preserving the issue title/body and its link as intake evidence. */
  async createProjectFromGitHubIssue(url: string, actor: string): Promise<Project> {
    const issue = await inspectGitHubIssue(url)
    const requirement = issue.body.trim() || issue.title
    // External intake follows the same two-stage rule as the panel: brief first, then the model decides the team.
    const plan = this.stagedPlan({ requirement, title: issue.title.slice(0, 120) })
    const staffing = plan.staffingStage === 'brief' ? undefined : await this.proposeStaffing({ requirement, title: issue.title })
    const project = this.createProject({ ...plan, ...(staffing ? { staffing } : {}),
      intake: { source: 'github-issue', ref: `${issue.repository}#${issue.number}`, url: issue.url,
        snapshot: { title: issue.title, body: issue.body, fingerprint: issueFingerprint(issue.title, issue.body), checkedAt: now() } } }, actor)
    this.governance.audit({ kind: 'config', actor, action: 'project-issue-intake',
      detail: `${project.id} from ${issue.repository}#${issue.number}: ${issue.title}` })
    return project
  }

  /**
   * Intake normalized by an external adapter (Jira webhook, Linear AgentSession, or an internal relay).
   * The adapter is responsible for verifying its own webhook signature; this endpoint only records the payload.
   */
  async createProjectFromExternal(source: 'jira' | 'linear', payload: unknown, actor: string): Promise<Project> {
    const input = normalizeExternalIntake(source, payload)
    const title = input.title
    const description = input.description
    const ref = input.ref || `${source}-${Date.now().toString(36)}`
    const requirement = description.slice(0, 2000)
    const plan = this.stagedPlan({ requirement, title: title.slice(0, 120) })
    const staffing = plan.staffingStage === 'brief' ? undefined : await this.proposeStaffing({ requirement, title })
    const project = this.createProject({ ...plan, ...(staffing ? { staffing } : {}),
      repository: input.repository,
      intake: { source, ref, ...(input.url ? { url: input.url } : {}),
        snapshot: { title, body: description, fingerprint: issueFingerprint(title, description), checkedAt: now() } } }, actor)
    this.governance.audit({ kind: 'config', actor, action: 'project-external-intake',
      detail: `${project.id} from ${source} ${ref}: ${title}` })
    return project
  }

  /** Re-read a linked GitHub Issue and flag requirement drift instead of silently planning against stale text. */
  async refreshProjectIntake(id: string, actor: string): Promise<Project> {
    const project = getProject(this.store, id)
    if (!project) throw new Error('项目不存在')
    if (project.intake?.source !== 'github-issue' || !project.intake.url) throw new Error('这个项目没有关联 GitHub Issue')
    const issue = await inspectGitHubIssue(project.intake.url)
    const previous = project.intake.snapshot
    const next = { title: issue.title, body: issue.body, fingerprint: issueFingerprint(issue.title, issue.body), checkedAt: now() }
    project.intake = { ...project.intake, url: issue.url, ref: `${issue.repository}#${issue.number}`, snapshot: next }
    if (previous && previous.fingerprint !== next.fingerprint) {
      const field = previous.title !== next.title ? 'title' as const : 'body' as const
      project.drift = { at: now(), field, previous: field === 'title' ? previous.title : previous.body,
        current: field === 'title' ? next.title : next.body, url: issue.url }
      project.events.push({ at: now(), actor, action: 'requirement-drift',
        detail: `Issue ${field} 变了：${(field === 'title' ? previous.title : previous.body).slice(0, 80)} → ${(field === 'title' ? next.title : next.body).slice(0, 80)}` })
    } else {
      project.drift = undefined
      project.events.push({ at: now(), actor, action: 'requirement-check', detail: `Issue 未变化（${next.fingerprint}）` })
    }
    saveProject(this.store, project)
    this.governance.audit({ kind: 'config', actor, action: 'project-intake-refresh',
      detail: `${id} ${issue.repository}#${issue.number}: ${project.drift ? `drift ${project.drift.field}` : 'unchanged'}` })
    return project
  }

  /** Plan a project from a requirement and save it as a draft; no employee is dispatched until a person starts it. */
  async proposeStaffing(input: { requirement: string; title?: string; type?: Project['type']; risk?: Project['risk'];
    pinnedWakerIds?: string[]; executionOrder?: ProjectRoleId[]; executionOrderReason?: string; briefed?: boolean }): Promise<ProjectStaffing> {
    return proposeStaffing(this.ctx, this.store, input)
  }
  createProject(input: ProjectPlanInput, actor: string): Project {
    // A project plan may create seats. Keep a preflight snapshot like the staff-all-roles route, then plan, save and
    // audit inside one transaction so a failure leaves no half-built team or project behind.
    this.governance.snapshot(actor, 'plan project (preflight)')
    return this.store.atomic(() => {
    // The panel says an omitted repository falls back to the configured execution repository; make the saved project
    // carry that path so PR/merge and worktree checks see the same repository the executor will use.
    const repository = input.repository?.trim() || this.store.settings().executor.repository.trim()
    const project = planProject(this.store, { ...input, ...(repository ? { repository } : {}),
      verification: { enforced: true, ...(input.verification ?? {}) } }, actor)
    saveProject(this.store, project)
    this.governance.audit({ kind: 'config', actor, action: 'project-plan',
      detail: `${project.id} ${project.title}: ${project.type}/${project.risk}, PM selected ${project.team.length} roles, DRI ${project.dri}${project.blockers.length ? `, blockers ${project.blockers.length}` : ''}` })
    return project
    })
  }
  /**
   * One program covering several repositories: each target becomes a normal single-repository project.
   * Sequential programs release one repository at a time; parallel programs start every target together.
   */
  async createProgram(input: { title: string; mode: 'sequential' | 'parallel'; targets: { repository: string; requirement: string; title?: string }[] },
    actor: string): Promise<Project[]> {
    const title = input.title.trim()
    if (!title) throw new Error('多仓项目名称不能为空')
    if (input.targets.length < 2 || input.targets.length > 12) throw new Error('多仓项目需要 2–12 个仓库目标')
    const repositories = new Set(input.targets.map(target => target.repository.trim()))
    if (repositories.size !== input.targets.length || [...repositories].some(repository => !repository)) {
      throw new Error('每个仓库目标必须是唯一的本地绝对路径')
    }
    const id = key('program', String(Date.now()), Math.random().toString(36).slice(2, 6))
    // Ask the project manager model for each target's named team before creating any project. A failed proposal for
    // one repository leaves no half-built program behind.
    const planned: { requirement: string; title: string; repository: string; staffing: Project['staffing'] }[] = []
    for (const [index, target] of input.targets.entries()) {
      const requirement = target.requirement
      const projectTitle = target.title ?? `${title} · ${target.repository.split(/[\\/]/).pop() || `仓库${index + 1}`}`
      const staffing = await this.proposeStaffing({ requirement, title: projectTitle })
      planned.push({ requirement, title: projectTitle, repository: target.repository, staffing })
    }
    return planned.map(entry => this.createProject({
      requirement: entry.requirement, title: entry.title,
      repository: entry.repository, program: { id, title, mode: input.mode, order: planned.indexOf(entry) + 1 },
      ...(entry.staffing ? { staffing: entry.staffing } : {}),
    }, actor))
  }

  /** Start the next eligible repository project (sequential) or all remaining targets (parallel). */
  async startProgram(id: string, actor: string): Promise<Project[]> {
    const members = listProjects(this.store).filter(project => project.program?.id === id).sort((a, b) => (a.program?.order ?? 0) - (b.program?.order ?? 0))
    if (!members.length) throw new Error('多仓项目不存在')
    const mode = members[0]?.program?.mode ?? 'sequential'
    const candidates = mode === 'sequential' ? members.filter(project => !['completed', 'cancelled'].includes(project.status)).slice(0, 1) : members
    const started: Project[] = []
    for (const project of candidates) {
      if (['completed', 'cancelled', 'blocked'].includes(project.status)) continue
      if (project.status === 'active') { started.push(project); continue }
      try { started.push(await this.startProject(project.id, undefined, actor)) } catch (error) {
        if (mode === 'sequential') throw error
        this.ctx.logger.warn('dsh-superagent could not start program project %s: %s', project.id, String(error))
      }
    }
    if (!started.length) throw new Error('没有可启动的仓库项目：前序项目未完成、被阻塞，或项目已在执行')
    this.governance.audit({ kind: 'config', actor, action: 'program-start', detail: `${id} ${mode}: ${started.map(project => project.id).join(', ')}` })
    return started
  }

  /** Continue a sequential program after one repository project completed; a blocked project stops the chain. */
  private async advanceProgram(id: string, actor: string): Promise<void> {
    const members = listProjects(this.store).filter(project => project.program?.id === id).sort((a, b) => (a.program?.order ?? 0) - (b.program?.order ?? 0))
    if (!members.length || members[0]?.program?.mode !== 'sequential') return
    const next = members.find(project => !['completed', 'cancelled'].includes(project.status))
    if (!next || next.status !== 'planned') return
    try { await this.startProject(next.id, undefined, actor) } catch (error) {
      this.ctx.logger.warn('dsh-superagent could not advance program %s: %s', id, String(error))
    }
  }

  /** Reopen a blocked item and dispatch a fresh ticket for the same role. */
  async reopenProjectItem(id: string, itemId: string, reason: string, actor: string): Promise<Project> {
    const project = reopenProjectItemModel(this.store, id, itemId, reason, actor)
    this.governance.audit({ kind: 'config', actor, action: 'project-reopen', detail: `${id} ${itemId}: ${reason}` })
    // A reopened item only becomes pending, and nothing else wakes the scheduler for a project whose last ticket already
    // ended; the promise this method makes of a fresh ticket needs the dispatch here or the item waits forever.
    if (project.status === 'active' && nextReadyItems(project).some(ready => ready.id === itemId)) {
      try { return await this.startProject(id, itemId, actor) } catch (error) {
        this.ctx.logger.warn('dsh-superagent could not dispatch reopened item %s of %s: %s', itemId, id, String(error))
      }
    }
    return project
  }
  /** Attach a real GitHub PR and its check rollup to the project; the release gate reads the rollup. */
  async attachProjectPullRequest(id: string, url: string, actor: string): Promise<Project> {
    const pullRequest = await inspectGitHubPullRequest(url)
    const project = attachProjectPullRequestModel(this.store, id, pullRequest, actor)
    this.governance.audit({ kind: 'approval', actor, action: 'project-pull-request',
      detail: `${id} ${pullRequest.repository}#${pullRequest.number}: ${pullRequest.state}/${pullRequest.checksStatus}` })
    return project
  }

  /** Re-read the attached PR now; a pending check that finished since the last snapshot must not stay stale. */
  async refreshProjectPullRequest(id: string, actor: string): Promise<Project> {
    const project = getProject(this.store, id)
    if (!project?.pullRequest) throw new Error('项目还没有关联 PR')
    const pullRequest = await inspectGitHubPullRequest(project.pullRequest.url)
    const next = attachProjectPullRequestModel(this.store, id, pullRequest, actor)
    this.governance.audit({ kind: 'system', actor, action: 'project-pr-refresh',
      detail: `${id} ${pullRequest.repository}#${pullRequest.number}: ${pullRequest.checksStatus}` })
    return next
  }

  /** Retry the last finished item's integration after a push, merge or PR creation failure. */
  async retryProjectIntegration(id: string, actor: string): Promise<Project> {
    let project = getProject(this.store, id)
    if (!project) throw new Error('项目不存在')
    if (project.status === 'cancelled' || project.status === 'completed') throw new Error('项目已经结束')
    const item = [...project.workItems].reverse().find(candidate => candidate.status === 'done')
    if (!item) throw new Error('项目还没有已完成的任务可重试')
    project.integration = project.integration ? { ...project.integration, error: undefined } : undefined
    saveProject(this.store, project)
    await this.publishProjectItem(project, item.id, actor)
    project = getProject(this.store, id) ?? project
    this.governance.audit({ kind: 'system', actor, action: 'project-integration-retry',
      detail: `${id}/${item.id}: ${project.integration?.error ?? 'ok'}` })
    return project
  }

  /** Commit a worktree's tracked edits so its branch carries the reviewed change. */
  private async commitProjectWorktree(directory: string, message: string): Promise<string> {
    if (await this.git(directory, ['status', '--porcelain']).catch(() => '')) {
      await this.git(directory, ['add', '-A'])
      await this.git(directory, ['commit', '-m', message.slice(0, 200)])
    }
    return this.git(directory, ['rev-parse', 'HEAD'])
  }

  /**
   * Accumulate a finished item into the project's integration branch and push it. The first source-changing worktree
   * becomes the integration branch, not only the literal `implementer`: a UI project's implementation seat is
   * `frontend`, and specialist frontend/backend/mobile work must not be left outside the project branch. Later
   * review/QA commits are merged into it so one PR carries the whole project, not one phase.
   * A push/PR failure is recorded on the project and never turns a done task into a failed one.
   */
  /**
   * Record what this stage changed, from git itself: the commit the integration branch took and the files it touched.
   * `git show` reads a commit without touching the index, and a huge refactor is capped so the panel stays readable.
   */
  private async recordProjectDelivery(directory: string, item: ProjectWorkItem, commit: string): Promise<void> {
    const nameStatus = await this.git(directory, ['show', '--name-status', '--format=', commit]).catch(() => '')
    const files = nameStatus.split('\n')
      .map(line => line.replace(/\r$/, ''))
      .filter(Boolean)
      .slice(0, 60)
      .map(line => {
        const [status, ...rest] = line.split('\t')
        return { status: (status ?? '').trim().slice(0, 1) || 'M', path: rest.join(' ').trim() }
      })
      .filter(file => file.path)
    const stat = await this.git(directory, ['show', '--shortstat', '--format=', commit]).catch(() => '')
    item.delivery = { ...item.delivery, summary: item.delivery?.summary ?? item.detail ?? '',
      at: item.delivery?.at ?? now(), commit: commit.slice(0, 8), files, stat: stat.trim() }
  }
  /**
   * Fold a finished item into the local integration branch and, once the independent review gate has passed, push it
   * and open or refresh its PR. A done implementation item alone is not enough: an unreviewed diff must not reach the
   * remote just because the author reported done.
   */
  private async publishProjectItem(project: Project, itemId: string, actor: string): Promise<void> {
    const item = project.workItems.find(candidate => candidate.id === itemId)
    try {
      const integrated = await this.integrateProjectItem(project, itemId, actor)
      await this.publishProjectIntegration(integrated.id, actor)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      if (project.integration) project.integration.error = detail.slice(0, 500)
      project.events.push({ at: now(), actor, action: 'push-failed', detail: `${item?.title ?? itemId}: ${detail.slice(0, 300)}` })
      this.governance.audit({ kind: 'system', actor, action: 'project-push-failed', detail: `${project.id}: ${detail}` })
      saveProject(this.store, project)
    }
  }
  /** Whether the independent review gate no longer holds the change: waived, absent, or passed. */
  private reviewSettled(project: Project): boolean {
    const gate = project.gates.find(candidate => candidate.id === 'code-review')
    return !gate || !gate.required || gate.status === 'passed' || gate.status === 'waived'
  }
  /**
   * Record a finished item in the local integration branch: commit its worktree and merge it. Nothing leaves the machine
   * here, so the review packet can be built from a real branch without the remote seeing an unreviewed change.
   */
  private async integrateProjectItem(project: Project, itemId: string, actor: string): Promise<Project> {
    const item = project.workItems.find(candidate => candidate.id === itemId)
    const ticket = item?.ticketId ? this.store.tickets.get(item.ticketId) : undefined
    const directory = ticket?.execution?.directory
    if (!item || item.status !== 'done' || !directory) return project
    // Only implementation work carries the change. A reviewer's or QA's worktree starts from the base branch, so merging
    // it adds nothing and could undo the very change it was asked to check.
    if (!IMPLEMENT_ROLES.includes(item.role)) return project
    // 按提交而不是按工单去重：同一工单返工后会产生新提交，不能因为它名字已在 mergedItems 里就不合入集成树
    const itemHead = (await this.git(directory, ['rev-parse', 'HEAD']).catch(() => '')).trim()
    if (itemHead && project.integration?.itemCommits?.[item.id] === itemHead) return project
    if (!project.integration) {
      const repositoryPath = project.repository.trim() || this.store.settings().executor.repository
      if (!repositoryPath) throw new Error('项目没有配置仓库，无法 push')
      const commit = await this.commitProjectWorktree(directory, `dsh project: ${project.title} / ${item.title}`)
      let branch = await this.git(directory, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')
      if (!branch || branch === 'HEAD') {
        branch = `dsh/project-${project.id.slice(5)}`
        await this.git(directory, ['switch', '-c', branch])
      }
      const remoteUrl = await this.git(directory, ['remote', 'get-url', 'origin']).catch(() => '')
      const repository = parseGitHubRemote(remoteUrl)
      // A local repository without a GitHub origin still needs its integration branch: the falsify seat and the review
      // packet both read the integrated tree, and refusing to build one parked the relay at exactly this step. Such a
      // project simply never reaches a push or a PR.
      const base = repository
        ? await defaultGhRunner(['repo', 'view', repository, '--json', 'defaultBranchRef'])
          .then(output => (JSON.parse(output) as { defaultBranchRef?: { name?: string } }).defaultBranchRef?.name ?? 'main')
          .catch(() => 'main')
        // Without a remote the falsify baseline is the trunk the branch was cut from, so the unrepaired tree is the
        // state before this project's implementation rather than the implementation itself.
        : await this.git(directory, ['rev-parse', '--verify', '--quiet', 'main'])
          .then(() => 'main')
          .catch(() => this.git(directory, ['rev-parse', '--verify', '--quiet', 'master']).then(() => 'master').catch(() => 'HEAD'))
      project.integration = { directory, branch, base, repository: repository ?? undefined, remote: remoteUrl || undefined, commit, mergedItems: [item.id], itemCommits: { [item.id]: commit } }
      await this.recordProjectDelivery(directory, item, commit)
    } else {
      const integration = project.integration
      let head: string | undefined
      if (integration.directory !== directory) {
        head = await this.commitProjectWorktree(directory, `dsh project: ${project.title} / ${item.title}`)
        try {
          await this.git(integration.directory, ['merge', '--no-ff', '--no-edit', '-m',
            `dsh project: merge ${item.title} (${head.slice(0, 8)})`, head])
        } catch (error) {
          await this.git(integration.directory, ['merge', '--abort']).catch(() => '')
          throw error
        }
      }
      integration.commit = await this.commitProjectWorktree(integration.directory, `dsh project: ${project.title}`)
      integration.mergedItems = [...new Set([...(integration.mergedItems ?? []), item.id])]
      integration.itemCommits = { ...(integration.itemCommits ?? {}), [item.id]: head ?? integration.commit ?? '' }
      // The stage's own commit is the honest diff; only when the item worked in the integration tree itself is there
      // nothing separate to show.
      await this.recordProjectDelivery(head ? directory : integration.directory, item, head ?? integration.commit)
    }
    project.integration.error = undefined
    this.governance.audit({ kind: 'system', actor, action: 'project-integrate',
      detail: `${project.id} ${item.id}: 本地集成分支 ${project.integration.branch}` })
    return saveProject(this.store, project)
  }
  /**
   * Push the reviewed integration branch and open or refresh its PR. Runs only after the independent review gate passed,
   * so what reaches the remote has been reviewed; a retry after a failed push still works the same way.
   */
  private async publishProjectIntegration(projectId: string, actor: string): Promise<Project | undefined> {
    let project = getProject(this.store, projectId)
    if (!project?.integration) return project
    const integration = project.integration
    if (integration.pushedAt && project.pullRequest) return project
    // No GitHub origin means no push and no PR; the branch simply stays local. That is a settled outcome, not a failure
    // worth retrying on every tick.
    if (!integration.repository) return project
    if (!this.reviewSettled(project)) {
      this.governance.audit({ kind: 'system', actor, action: 'project-push-held',
        detail: `${project.id}: 独立代码评审门未通过，集成分支留在本地（${integration.branch}）` })
      return project
    }
    try {
      await this.git(integration.directory, ['push', '-u', 'origin', 'HEAD'])
      integration.pushedAt = now()
      // Persist the push before opening the PR: a PR failure must not lose the fact that the branch is already remote,
      // or the next retry would look like an unpublished change.
      saveProject(this.store, project)
      const pullRequest = await ensureGitHubPullRequest({ repository: integration.repository, head: integration.branch,
        base: integration.base, title: `[${project.title}] ${project.requirement.slice(0, 120)}`,
        body: [`项目：${project.title}`, `类型/风险：${project.type}/${project.risk}`, '', '已完成任务：',
          ...project.workItems.filter(work => work.status === 'done').map(work => `- ${work.title}`), '',
          `由 DSH Superagent 项目模式自动创建；集成分支 ${integration.branch}。`].join('\n') })
      integration.error = undefined
      const next = attachProjectPullRequestModel(this.store, project.id, pullRequest, actor)
      this.governance.audit({ kind: 'system', actor, action: 'project-push',
        detail: `${project.id} ${integration.repository} ${integration.branch} → PR #${pullRequest.number}` })
      return next
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      project = getProject(this.store, projectId) ?? project
      if (project.integration) project.integration.error = detail.slice(0, 500)
      project.events.push({ at: now(), actor, action: 'push-failed', detail: detail.slice(0, 300) })
      this.governance.audit({ kind: 'system', actor, action: 'project-push-failed', detail: `${project.id}: ${detail}` })
      return saveProject(this.store, project)
    }
  }
  /** Every minute: push and open the PR for a project whose review gate has passed since the last tick. */
  private async publishReviewedIntegrations(): Promise<void> {
    for (const project of listProjects(this.store)) {
      if (project.status === 'completed' || project.status === 'cancelled') continue
      if (!project.integration || (project.integration.pushedAt && project.pullRequest)) continue
      if (!project.integration.repository) continue
      if (!this.reviewSettled(project)) continue
      await this.publishProjectIntegration(project.id, 'System')
        .catch(error => { this.ctx.logger.warn('dsh-superagent could not publish %s: %s', project.id, String(error)) })
    }
  }
  /**
   * Whether a ticket belongs to a project item that still holds the baton. Non-project tickets are always open while
   * live; a project ticket stops working the moment its item is done, blocked, or the project is no longer running.
   */
  private projectStageOpen(ticketId: string): boolean {
    return projectStageOpenModel(this.store, ticketId)
  }
  /** Refuse to resume a project ticket whose item no longer holds the baton; a generic message explains the right path. */
  private assertProjectStageOpen(ticketId: string): void {
    assertProjectStageOpenModel(this.store, ticketId)
  }
  /**
   * Start the one ready item that holds the baton. A specific itemId only starts that item; an omitted itemId is the
   * panel's "run now" action and always picks exactly one successor, because the relay is strictly serial.
   */
  async startProject(id: string, itemId: string | undefined, actor: string): Promise<Project> {
    if (itemId) return this.startOneProjectItem(id, itemId, actor)
    const project = getProject(this.store, id)
    if (!project) throw new Error('项目不存在')
    const ready = nextReadyItems(project)
    if (!ready.length) {
      if (needsExecutionOrder(project)) throw new Error('项目有多个实现岗位，但还没有声明执行顺序；请先确认顺序再开工')
      throw new ProjectHoldError('没有可启动的任务：当前还有任务在跑、前置任务未完成，或项目在等待门禁判定')
    }
    // Strict serial relay: take at most one item per call. A concurrent caller must lose the claim rather than start a
    // second digital employee beside the one that already holds the baton.
    return this.startOneProjectItem(id, ready[0]!.id, actor)
  }

  /** Record the implementation sequence a person or the project-manager model declared, before implementation starts. */
  async orderProject(id: string, order: readonly ProjectRoleId[], actor: string, reason = '用户指定'): Promise<Project> {
    return setProjectExecutionOrder(this.store, id, order, actor, reason)
  }

  /**
   * Build the reviewer's only evidence: a bounded diff from the implementer worktree plus the recorded tool checks.
   * The production history, implementer report and upstream worktrees are deliberately left out.
   */
  private async prepareReviewPacket(project: Project, item: ProjectWorkItem, actor: string): Promise<{ packet: string; resultPath: string } | undefined> {
    if (item.role !== 'reviewer') return undefined
    const resultPath = reviewFilePath(project.id, item.id)
    ensureReviewDirectory(resultPath)
    // A retry must not inherit the previous attempt's verdict: if this reviewer never submits, collection must fail
    // closed instead of reading a stale review.json from the same project/item path. Clear it even when blind review
    // is disabled, because collectProjectReview still runs for every reviewer ticket.
    rmSync(resultPath, { force: true })
    const policy = project.verification?.policy
    if (!policy?.enforced || !policy.blindReview) return undefined
    const dependency = item.dependsOn.map(id => project.workItems.find(candidate => candidate.id === id))
      .find(candidate => candidate && IMPLEMENT_ROLES.includes(candidate.role))
      ?? project.workItems.filter(candidate => candidate.status === 'done' && IMPLEMENT_ROLES.includes(candidate.role)).at(-1)
      // A release project has no implementation item; QA's worktree is the branch that carries the release change.
      ?? item.dependsOn.map(id => project.workItems.find(candidate => candidate.id === id && candidate.ticketId)).find(Boolean)
    const ticket = dependency?.ticketId ? this.store.tickets.get(dependency.ticketId) : undefined
    // Review the project branch, not one contributor's checkout: parallel frontend/backend work is merged into the
    // integration branch, and a packet built from a single ticket would silently miss the other contributor.
    const directory = project.integration?.directory || ticket?.execution?.directory
    if (!directory) throw new Error('没有可读取的实现工作树，不能生成盲审包')
    const base = project.integration?.base || 'main'
    let committed = ''
    try { committed = await this.git(directory, ['diff', '--no-ext-diff', '--unified=3', `${base}...HEAD`]) } catch {}
    if (!committed) committed = await this.git(directory, ['diff', '--no-ext-diff', '--unified=3', 'HEAD~1', 'HEAD']).catch(() => '')
    const working = await this.git(directory, ['diff', '--no-ext-diff', '--unified=3']).catch(() => '')
    const staged = await this.git(directory, ['diff', '--cached', '--no-ext-diff', '--unified=3']).catch(() => '')
    const untracked = await this.git(directory, ['ls-files', '--others', '--exclude-standard']).catch(() => '')
    const newFiles = untracked.split(/\r?\n/).filter(Boolean).slice(0, 40).flatMap(file => {
      try {
        const content = readFileSync(join(directory, file), 'utf8')
        if (content.includes('\0')) return []
        return [`diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n`
          + content.split(/\r?\n/).slice(0, 400).map(line => `+${line}`).join('\n')]
      } catch { return [] }
    })
    const raw = [committed, working, staged, ...newFiles].filter(Boolean).join('\n')
    if (!committed.trim() && !working.trim() && !staged.trim() && !newFiles.length) throw new Error('实现工作树没有可审查的 diff，不能生成盲审包')
    // Lockfiles and build output are never judged by a reviewer; keeping them used to spend the whole packet budget and
    // leave every src/ file invisible, which forced an honest reviewer to answer coverage=partial.
    const noise = dropReviewNoise(raw)
    // Two blind passes do not argue: each reviews its own scope of the change, so neither has to swallow a packet
    // larger than one context window. `reviewPasses` decides how many scopes exist.
    const scope = partitionReviewDiff(noise.text, policy.reviewPasses ?? 1)
    const pass: 1 | 2 = item.id === 'review-2' ? 2 : 1
    const diff = scope.diffs[Math.min(pass - 1, scope.diffs.length - 1)] || noise.text
    const checklist: ReviewChecklist = pass === 2 ? 'spec' : 'correctness'
    const changed = [...new Set([...diff.matchAll(/^diff --git a\/(.+?) b\//gm)].map(match => match[1] ?? '').filter(Boolean))]
    const reader = worktreeReader(directory, path => {
      try { return readFileSync(path, 'utf8') } catch { return undefined }
    })
    reader.grep = async term => {
      try {
        const output = await this.git(directory, ['grep', '-l', '-F', '-e', term])
        return output.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      } catch { return [] }
    }
    const context = await collectReviewContext({ files: changed, maxFiles: policy.maxContextFiles ?? 6,
      maxChars: policy.maxContextChars ?? 48_000, reader }).catch(() => [])
    const built = buildReviewPacket({ project, itemTitle: item.title, acceptance: item.acceptance, diff,
      checks: project.verification?.checks ?? [], pass, checklist, maxDiffLines: policy.maxDiffLines,
      maxReviewDiffLines: policy.maxReviewDiffLines, base, omitted: noise.dropped,
      scope: { pass, passes: policy.reviewPasses ?? 1 },
      context, rules: policy.rules ?? [], knownNonIssues: policy.knownNonIssues ?? [] })
    project.verification ??= initVerification({ enforced: true }, project.risk, project.type)
    project.verification.pendingReview = built.pending
    saveProject(this.store, project)
    this.governance.audit({ kind: 'system', actor, action: 'review-packet',
      detail: `${project.id} ${item.id}: ${built.pending.diffLines} lines, ${built.pending.chunks} chunk(s), ${built.pending.truncated ? 'truncated' : 'complete'}`
        + `${built.pending.contextFiles ? `, ${built.pending.contextFiles} context file(s)` : ''}` })
    return { packet: built.text, resultPath }
  }

  /** Read the reviewer's structured result. A missing/malformed file is recorded as a failed pass, never as approval. */
  private collectProjectReview(project: Project, item: ProjectWorkItem, ticket: Ticket): Project {
    if (item.role !== 'reviewer') return project
    const pass: 1 | 2 = item.id === 'review-2' ? 2 : 1
    const expected = pass === 2 ? 'spec' : 'correctness'
    const path = reviewFilePath(project.id, item.id)
    const result = readReviewFile(path)
    if (!result) {
      const reason = ticket.ended?.reason ? `评审工单结束但没有可读的 .dsh-review.json：${ticket.ended.reason}` : '评审工单结束但没有可读的 .dsh-review.json'
      const failed = recordProjectReviewFailure(this.store, project.id, pass, reason, 'System')
      this.governance.audit({ kind: 'system', actor: 'System', action: 'review-missing', detail: `${project.id} ${item.id}: ${reason}` })
      return this.requeueReviewFailure(project.id, pass, reason, failed)
    }
    if (result.checklist && result.checklist !== expected) {
      const reason = `第 ${pass} 遍盲审必须使用 ${expected} 清单，收到 ${result.checklist}`
      const failed = recordProjectReviewFailure(this.store, project.id, pass, reason, 'System')
      this.governance.audit({ kind: 'system', actor: 'System', action: 'review-checklist-mismatch', detail: `${project.id} ${item.id}` })
      return this.requeueReviewFailure(project.id, pass, reason, failed)
    }
    const staffing = item.owner ? profileOf(this.store, item.owner.profileKind, item.owner.profileId) : undefined
    // In multi-model mode the global executor default is never accepted as the reviewer fingerprint; otherwise an
    // inherited Pro default would be recorded as if the user had explicitly staffed it.
    const inheritedDefault = effectiveVerificationMode(project) === 'multi-model' ? undefined : this.store.settings().executor.model
    const model = staffing?.model ?? inheritedDefault ?? item.owner?.model ?? result.model
    const usage = this.store.get(KV.governance.usage(ticket.id))
    const started = Date.parse(ticket.createdAt)
    const ended = Date.parse(ticket.ended?.at ?? new Date().toISOString())
    const durationMs = Number.isFinite(started) && Number.isFinite(ended) ? Math.max(0, ended - started) : result.durationMs
    const recorded = recordProjectReviewModel(this.store, project.id,
      { ...result, checklist: expected as ReviewChecklist, ...(model ? { model } : {}),
        ...(usage?.totalTokens ? { tokens: usage.totalTokens } : result.tokens !== undefined ? { tokens: result.tokens } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}) }, pass, 'System')
    this.governance.audit({ kind: 'system', actor: 'System', action: 'review-recorded',
      detail: `${project.id} ${item.id}: ${result.verdict}, ${result.findings?.length ?? 0} findings, ${result.coverage ?? 'complete'}`
        + `${model ? `, model ${model.provider}/${model.model}` : ', model unknown'}`
        + `${usage?.totalTokens ? `, ${usage.totalTokens} tokens` : ''}${durationMs !== undefined ? `, ${Math.round(durationMs / 1000)}s` : ''}` })
    // A failed blind review is the same contract as a failed check: the work goes back, with the finding.
    if (result.verdict === 'failed') {
      const run = recorded.verification?.reviews.filter(item => item.pass === pass).at(-1)
      const blocking = (run?.findings ?? []).filter(finding =>
        !finding.ignored && !finding.resolved && (finding.severity === 'critical' || finding.severity === 'major'))
      const summary = result.summary ? `：${result.summary}` : ''
      const reason = `盲审第 ${pass} 遍未通过（${blocking.length} 条阻塞发现）${summary}`
      this.governance.audit({ kind: 'system', actor: 'System', action: 'project-rework',
        detail: `${project.id} ${item.id}: ${reason.slice(0, 200)}` })
      // One defect per blocking finding: severity travels with it, so a `major` cannot be closed as a cosmetic note.
      return requeueAfterFailedQuality(this.store, project.id, reason, 'System', 3,
        blocking.map(finding => ({ title: `盲审：${finding.issue}`, severity: finding.severity,
          evidence: finding.evidence ?? finding.issue })))
    }
    return recorded
  }
  /**
   * A blind review that produced no usable result is a failed pass, but a failed pass that only sits on the gate lets the
   * relay start QA against code nobody reviewed. Send the work back the same way a `failed` verdict does, and keep the
   * recorded failure when the project can no longer be reworked.
   */
  private requeueReviewFailure(projectId: string, pass: number, reason: string, failed: Project): Project {
    try {
      const requeued = requeueAfterFailedQuality(this.store, projectId, reason, 'System', 3,
        [{ title: `盲审第 ${pass} 遍没有产出可用结论`, severity: 'major', evidence: reason }])
      this.governance.audit({ kind: 'system', actor: 'System', action: 'project-rework',
        detail: `${projectId}: ${reason.slice(0, 200)}` })
      return requeued
    } catch {
      return failed
    }
  }

  /** Dispatch exactly one project item and attach its ticket. */
  /**
   * Resolve the repository a project works in. A local absolute path is used as-is; `owner/name` is a GitHub repository
   * that is cloned into `<stateDir>/repositories/<owner>/<name>` and refreshed before its first item starts. The account
   * binding supplies the credential, so one connected GitHub account can serve any repository the user names.
   */
  private async materializeProjectRepository(project: Project): Promise<string | undefined> {
    const declared = project.repository.trim()
    if (!declared) return project.repositoryPath?.trim() || undefined
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(declared)) {
      if (project.repositoryPath !== declared) saveProject(this.store, { ...project, repositoryPath: declared })
      return declared
    }
    const [owner, name] = declared.split('/') as [string, string]
    const root = join(this.machine.stateDir, 'repositories')
    const target = join(root, owner, name)
    const cli = this.deployment.github.cli
    if (!cli) throw new Error(`项目仓库 ${declared} 需要先绑定 GitHub 账号（GitHub CLI 为空）`)
    mkdirSync(join(root, owner), { recursive: true })
    const run = (argv: string[], cwd: string) => runAsWorker(this.ctx.subprocess, argv, cwd, this.lifetime)
    if (!existsSync(join(target, '.git'))) {
      if (existsSync(target)) {
        if (readdirSync(target).length > 0) throw new Error(`缓存目录 ${target} 已存在但不是 Git 仓库，请先清理后重试`)
        rmSync(target, { recursive: true, force: true })
      }
      await run([cli, 'repo', 'clone', declared, target, '--', '--quiet'], root)
    } else {
      await run(['git', '-C', target, 'fetch', '--prune', 'origin'], target)
    }
    const base = (await run([cli, 'repo', 'view', declared, '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'], root)).trim()
    if (!base) throw new Error(`无法读取 ${declared} 的默认分支`)
    // The cache checkout is only the base for new worktrees, never a place a worker edits; keep it exactly at origin.
    await run(['git', '-C', target, 'checkout', base], target).catch(() => '')
    await run(['git', '-C', target, 'reset', '--hard', `origin/${base}`], target)
    if (project.repositoryPath !== target) saveProject(this.store, { ...project, repositoryPath: target })
    return target
  }
  private async startOneProjectItem(id: string, itemId: string, actor: string): Promise<Project> {
    const taken = this.store.atomic(() => takeProjectItem(this.store, id, itemId, actor))
    const { project, item, member } = taken
    let repositoryPath: string | undefined
    try {
      repositoryPath = await this.materializeProjectRepository(project)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      const blocked = blockProjectItem(this.store, project.id, item.id, detail, actor)
      this.governance.audit({ kind: 'config', actor, action: 'project-block', detail: `${project.id} ${item.title}: ${detail}` })
      return blocked
    }
    if (item.role === 'reviewer' && effectiveVerificationMode(project) === 'multi-model') {
      const reviewer = project.team.find(candidate => candidate.role === 'reviewer')
      const reviewerProfile = reviewer?.profileKind && reviewer.profileId
        ? profileOf(this.store, reviewer.profileKind, reviewer.profileId) : undefined
      if (!reviewer?.model || reviewer.modelSource !== 'explicit' || !reviewerProfile?.model) {
        const detail = '多模型审查需要用户先在 reviewer 岗位显式配置第二个模型；不能自动使用默认 Pro，也不能使用全局 fallback'
        const blocked = blockProjectItem(this.store, project.id, item.id, detail, actor)
        this.governance.audit({ kind: 'config', actor, action: 'project-block', detail: `${project.id} ${item.title}: ${detail}` })
        return blocked
      }
    }
    let blind: { packet: string; resultPath: string } | undefined
    try {
      blind = await this.prepareReviewPacket(project, item, actor)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      const blocked = blockProjectItem(this.store, project.id, item.id, detail, actor)
      this.governance.audit({ kind: 'config', actor, action: 'project-block', detail: `${project.id} ${item.title}: ${detail}` })
      return blocked
    }
    const request = projectItemRequest(this.store, project, item, blind ?? undefined)
    try {
      const dispatched = await this.dispatchChatTask(projectItemThreadKey(project, item), `[${project.title}] ${item.title}`, request,
        undefined, `project-${project.id.slice(5)}-${item.id}`, undefined, false,
        { projectId: project.id, itemId: item.id, kind: member.profileKind!, id: member.profileId!,
          name: member.profileName!, role: item.roleName, ...(repositoryPath ? { repository: repositoryPath } : {}) })
      if (dispatched.result !== 'stored' || !dispatched.ticketId) throw new Error(`项目工单没有落库：${dispatched.result}`)
      // The packet is addressed to this ticket, so it can only be written once the dispatch assigned the ticket id.
      if (blind) writeReviewPacket(dispatched.ticketId, blind.packet)
      const attached = attachProjectTicket(this.store, project.id, item.id, dispatched.ticketId, actor)
      this.governance.audit({ kind: 'config', actor, action: 'project-start',
        detail: `${project.id} ${item.title} → ${member.profileName} / ticket ${dispatched.ticketId}` })
      return attached
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      const blocked = blockProjectItem(this.store, project.id, item.id, detail, actor)
      this.governance.audit({ kind: 'config', actor, action: 'project-block', detail: `${project.id} ${item.title}: ${detail}` })
      return blocked
    }
  }
  /** Fill a project role with an existing employee; the next start uses the new owner without replanning. */
  assignProjectRole(id: string, role: Parameters<typeof assignProjectMember>[2], kind: 'waker' | 'group', profileId: string, actor: string): Project {
    const project = assignProjectMember(this.store, id, role, kind, profileId, actor)
    this.governance.audit({ kind: 'config', actor, action: 'project-staff', detail: `${id} ${role} → ${profileId}` })
    return project
  }
  /** Judge any gate with a structured verdict and evidence; the release gate keeps its PR-check precondition. */
  decideProjectGate(id: string, gateId: 'design' | 'security' | 'code-review' | 'qa' | 'release', state: 'approved' | 'denied',
    evidence: string, actor: string): Project {
    const project = decideProjectGateModel(this.store, id, gateId, state, actor, evidence)
    this.governance.audit({ kind: 'approval', actor, action: `project-gate-${state}`,
      detail: `${id} ${project.title} ${gateId}: ${evidence.slice(0, 240)}` })
    // Approval of the independent review gate is what releases the local integration branch; push it right away
    // instead of making the operator wait for the next polling tick.
    if (state === 'approved' && gateId === 'code-review' && project.integration && !project.integration.pushedAt) {
      void this.publishProjectIntegration(project.id, actor)
        .catch(error => { this.ctx.logger.warn('dsh-superagent could not publish %s: %s', project.id, String(error)) })
    }
    return project
  }

  /** The owner's one release decision for a high-risk project; ordinary projects pass internal gates without this. */
  decideProjectRelease(id: string, state: 'approved' | 'denied', actor: string, evidence = ''): Project {
    return this.decideProjectGate(id, 'release', state, evidence, actor)
  }
  /** Record a blind-review pass manually, for a reviewer that cannot write the result file. */
  recordReview(id: string, input: ReviewInput, pass: 1 | 2, actor: string): Project {
    // A reviewer reporting its own token count is a claim, not evidence, and it is what produced the absurd
    // 5.7M/10M figures that used to shut the code-review gate. Measure the pass on the host instead and count only
    // the tokens that were actually paid for: fresh input plus output, never cache reads.
    const item = getProject(this.store, id)?.workItems.find(candidate => candidate.id === (pass === 2 ? 'review-2' : 'review'))
    const usage = item?.ticketId ? this.governance.usage(item.ticketId) : undefined
    const measured = usage ? usage.inputTokens + usage.outputTokens : 0
    const project = recordProjectReviewModel(this.store, id, measured > 0 ? { ...input, tokens: measured } : input, pass, actor)
    this.governance.audit({ kind: 'approval', actor, action: 'project-review', detail: `${id} pass ${pass}: ${input.verdict}` })
    return project
  }
  /**
   * Run the falsify suite twice on the host and record both exit codes. The unrepaired worktree must fail and the
   * integrated tree must pass; only the new test files are copied across, because falsify may not touch product code.
   * A worker's own "I ran it" is never evidence.
   */
  private async runFalsifyCheck(ticketId: string, command: string): Promise<{ ok: boolean; reason?: string
    red: { exit: number; output: string; directory: string }; green: { exit: number; output: string; directory: string } }> {
    const ticket = this.store.tickets.get(ticketId)
    if (!ticket) throw new Error('Ticket not found')
    const triggerId = ticket.origin.triggerId
    const meta = triggerId ? this.store.triggers.get(triggerId)?.meta : undefined
    const projectId = typeof meta?.projectId === 'string' ? meta.projectId : undefined
    const project = projectId ? getProject(this.store, projectId) : undefined
    if (!project) throw new Error('这个工单不属于项目，不能做证伪复核')
    const item = project.workItems.find(candidate => candidate.id === 'falsify')
    if (!item) throw new Error('这个项目没有证伪工序')
    const redDirectory = ticket.execution?.directory
    const greenDirectory = project.integration?.directory
    if (!redDirectory || !existsSync(redDirectory)) throw new Error('证伪工单没有可用的工作目录')
    if (!greenDirectory || !existsSync(greenDirectory)) throw new Error('项目还没有集成分支：实现项完成并合入之后宿主才有可跑的修复树')
    const base = project.integration?.base || 'main'
    const lines = async (args: string[]) => (await this.git(redDirectory, args)).split('\n').map(line => line.trim()).filter(Boolean)
    // 证伪只该新增测试文件：以集成 base 为基准算改动，返工后的实现代码不算证伪的改动。
    // 已经提交的测试也算数：worker 交付前自己提交是正常动作，红树若只看工作树未提交部分就会空成一片，
    // 门就会以"没有新增或修改过的文件"把一棒本来合格的证伪退回去。
    const isSuite = (path: string) => /(^|\/)(tests?|__tests__|spec|e2e)\//.test(path) || /\.(test|spec)\.[^./]+$/.test(path)
    const touching = new Set([
      ...(await lines(['diff', '--name-only', base])),
      ...(await lines(['ls-files', '--others', '--exclude-standard', '--exclude=.dsh-falsify-red-*'])),
    ])
    touching.delete('')
    const changed = new Set([...touching].filter(isSuite))
    if (!changed.size) throw new Error('工作树里没有新增或改过的测试文件：先把反例套件写出来再提交复核')
    if (changed.size > 200) throw new Error('新增/改动文件超过 200 个，证伪套件只应新增少量测试文件')
    const collides = [...changed].filter(path => {
      const target = join(greenDirectory, path)
      if (!existsSync(target)) return false
      try {
        return readFileSync(target, 'utf8') !== readFileSync(join(redDirectory, path), 'utf8')
      } catch {
        return true
      }
    })
    if (collides.length) throw new Error(`证伪工序只能新增测试文件，不能改产品代码：${collides.slice(0, 5).join('、')}`)
    // 未修复树必须是基线（集成 base）+ 本次新增的反例套件，而不是返工后已修好的工作树。
    // 它必须落在受限工人能写的位置：仓库父目录不在它的 ACL 里，git 会在建 .git 时报 Permission denied。
    // 放在工作树内，并在绿跑之前移除，集成树里不会留下任何东西。
    const scratch = join(redDirectory, `.dsh-falsify-red-${ticketId.slice(0, 8)}`)
    rmSync(scratch, { recursive: true, force: true })
    await this.git(redDirectory, ['worktree', 'add', '--detach', '--force', scratch, base])
    const carried: string[] = []
    try {
      for (const path of [...changed]) {
        const target = join(scratch, path)
        mkdirSync(dirname(target), { recursive: true })
        copyFileSync(join(redDirectory, path), target)
        carried.push(target)
      }
    } catch (error) {
      await this.git(redDirectory, ['worktree', 'remove', '--force', scratch]).catch(() => '')
      throw error
    }
    const shell = verifyShell()
    const refused = forbiddenCommand(shell.name, { command })
    if (refused) throw new Error(refused)
    const execute = async (directory: string) => {
      try {
        const output = await runAsWorker(this.ctx.subprocess, [...shell.argv, command], directory,
          AbortSignal.any([this.lifetime, AbortSignal.timeout(10 * 60_000)]))
        return { exit: 0, output: output.slice(-4000), directory }
      } catch (error) {
        const exit = typeof (error as { exitCode?: number }).exitCode === 'number' ? (error as { exitCode: number }).exitCode! : 1
        return { exit, output: (error instanceof Error ? error.message : String(error)).slice(-4000), directory }
      }
    }
    const red = await execute(scratch)
    await this.git(redDirectory, ['worktree', 'remove', '--force', scratch]).catch(() => '')
    rmSync(scratch, { recursive: true, force: true })
    const created: string[] = []
    let green: { exit: number; output: string; directory: string }
    try {
      for (const path of changed) {
        const target = join(greenDirectory, path)
        if (existsSync(target)) continue
        mkdirSync(dirname(target), { recursive: true })
        copyFileSync(join(redDirectory, path), target)
        created.push(target)
      }
      green = await execute(greenDirectory)
    } finally {
      for (const file of created) rmSync(file, { force: true })
    }
    const actor = ticket.execution?.waker?.name ?? 'QA'
    const fresh = getProject(this.store, project.id) ?? project
    fresh.falsify = { command, at: now(), actor, red, green }
    const reason = falsifyBlocker(fresh)
    fresh.events.push({ at: now(), actor, action: reason ? 'falsify-rejected' : 'falsify-verified',
      detail: `${project.id}: ${reason ?? `${command}（未修复 exit ${red.exit} → 修复后 exit ${green.exit}）`}` })
    saveProject(this.store, fresh)
    this.governance.audit({ kind: 'system', actor, action: reason ? 'project-falsify-rejected' : 'project-falsify-verified',
      detail: `${project.id}: ${command.slice(0, 200)} red=${red.exit} green=${green.exit}${reason ? ` ${reason}` : ''}` })
    return { ok: !reason, ...(reason ? { reason } : {}), red, green }
  }
  /** True only for the project's falsify stage; no other worker may claim a red/green result. */
  private isFalsifyTicket(ticketId: string): boolean {
    const ticket = this.store.tickets.get(ticketId)
    const triggerId = ticket?.origin.triggerId
    const meta = triggerId ? this.store.triggers.get(triggerId)?.meta : undefined
    const projectId = typeof meta?.projectId === 'string' ? meta.projectId : undefined
    return !!projectId && meta?.projectItem === 'falsify' && !!getProject(this.store, projectId)?.workItems.some(item => item.id === 'falsify')
  }
  /** True only for a project item launched into the reviewer seat; the submit tool is not offered to other workers. */
  private isReviewTicket(ticketId: string): boolean {
    const ticket = this.store.tickets.get(ticketId)
    const triggerId = ticket?.origin.triggerId
    const meta = triggerId ? this.store.triggers.get(triggerId)?.meta : undefined
    const projectId = typeof meta?.projectId === 'string' ? meta.projectId : undefined
    const itemId = typeof meta?.projectItem === 'string' ? meta.projectItem : undefined
    return !!projectId && !!itemId && getProject(this.store, projectId)?.workItems.find(item => item.id === itemId)?.role === 'reviewer'
  }
  /**
   * Store a reviewer's structured blind-review result from its tool call. The reviewer role deliberately has no
   * file-write permission, so the host owns this one narrow write: it resolves the reviewer ticket to its project item,
   * validates the payload against the same parser the gate uses, and writes only that pass's result path.
   */
  submitProjectReview(ticketId: string, input: unknown): { saved: true; path: string; pass: 1 | 2; checklist: 'correctness' | 'spec' } {
    const ticket = this.store.tickets.get(ticketId)
    if (!ticket) throw new Error('Ticket not found')
    const project = listProjects(this.store).find(candidate =>
      candidate.workItems.some(work => work.ticketId === ticketId && work.role === 'reviewer'))
    if (!project) throw new Error('This ticket is not a project code-review ticket; structured review submit is unavailable')
    const item = project.workItems.find(work => work.ticketId === ticketId && work.role === 'reviewer')!
    if (item.status !== 'active') throw new Error(`Review item ${item.id} is ${item.status}; it cannot accept a new result`)
    if (!project.verification?.pendingReview) throw new Error('No blind review packet is pending for this project; the review result cannot be bound to a diff')
    const pass: 1 | 2 = item.id === 'review-2' ? 2 : 1
    const expected: 'correctness' | 'spec' = pass === 2 ? 'spec' : 'correctness'
    const review = parseReviewInput(input)
    if (review.checklist && review.checklist !== expected) throw new Error(`Pass ${pass} requires the ${expected} checklist; received ${review.checklist}`)
    const path = reviewFilePath(project.id, item.id)
    ensureReviewDirectory(path)
    writeFileSync(path, JSON.stringify({ ...review, checklist: expected }, null, 2), { encoding: 'utf8', mode: 0o600 })
    const actor = ticket.execution?.waker?.name ?? 'Reviewer'
    this.governance.audit({ kind: 'system', actor, action: 'review-result-submit',
      detail: `${project.id} ${item.id}: ${review.verdict}, ${review.findings?.length ?? 0} findings, ${review.coverage ?? 'complete'}` })
    return { saved: true, path, pass, checklist: expected }
  }
  /**
   * True when this reviewer ticket already holds its structured result. The reviewer's deliverable is that one tool
   * call, not prose: without this, a reviewer that submits and then says nothing leaves the ticket open forever and the
   * project never reaches the next pass.
   */
  reviewResultSubmitted(ticketId: string): boolean {
    const project = listProjects(this.store).find(candidate =>
      candidate.workItems.some(work => work.ticketId === ticketId && work.role === 'reviewer'))
    const item = project?.workItems.find(work => work.ticketId === ticketId && work.role === 'reviewer')
    if (!project || !item) return false
    return readReviewFile(reviewFilePath(project.id, item.id)) !== undefined
  }
  /** Human triage of a finding; resolved/ignored findings stop blocking but remain in the audit trail. */
  triageReviewFinding(id: string, pass: 1 | 2, findingId: string, decision: ReviewTriage, note: string, actor: string): Project {
    const project = triageProjectReviewFinding(this.store, id, pass, findingId, decision, note, actor)
    this.governance.audit({ kind: 'approval', actor, action: `project-review-triage-${decision}`,
      detail: `${id} pass ${pass} finding ${findingId}: ${note.slice(0, 200)}` })
    return project
  }
  /** Export a recorded pass as a PR summary plus best-effort inline comments; posting is never automatic. */
  async postReviewComments(id: string, pass: 1 | 2, actor: string): Promise<Project & { posted?: { summary: boolean; inline: number; errors: string[] } }> {
    const project = getProject(this.store, id)
    if (!project) throw new Error('项目不存在')
    if (!project.pullRequest) throw new Error('项目还没有关联 PR')
    const run = project.verification?.reviews.filter(item => item.pass === pass).at(-1)
    if (!run) throw new Error('这一遍还没有审查结果')
    const posted = await postGitHubReviewComments({ repository: project.pullRequest.repository, number: project.pullRequest.number,
      ...(project.pullRequest.headSha ? { headSha: project.pullRequest.headSha } : {}), title: project.title, run })
    this.governance.audit({ kind: 'system', actor, action: 'review-pr-comments',
      detail: `${project.id} pass ${pass}: summary=${posted.summary}, inline=${posted.inline}, errors=${posted.errors.length}` })
    return { ...project, posted }
  }
  /** Change verification policy for an existing project; recorded reviews and checks are preserved. */
  updateVerification(id: string, input: Partial<Parameters<typeof updateProjectVerification>[2]>, actor: string): Project {
    const project = updateProjectVerification(this.store, id, input, actor)
    this.governance.audit({ kind: 'config', actor, action: 'project-verification-update', detail: `${id}: ${Object.keys(input).join(',')}` })
    return project
  }
  /** Stores the project's host-run build command; workers can call it but cannot change it. */
  updateBuild(id: string, input: { command?: string; timeoutMinutes?: number }, actor: string): Project {
    const project = updateProjectBuild(this.store, id, input, actor)
    this.governance.audit({ kind: 'config', actor, action: 'project-build-update',
      detail: `${id}: ${project.build?.command ?? 'cleared'}` })
    return project
  }
  /** Explicit high-risk risk acceptance by the one human owner; it does not relax deterministic evidence or replace the signer. */
  acceptRisk(id: string, reason: string, actor: string): Project {
    const project = acceptProjectRisk(this.store, id, reason, actor)
    this.governance.audit({ kind: 'approval', actor, action: 'project-risk-acceptance', detail: `${id}: ${reason.slice(0, 200)}` })
    return project
  }
  /** Run tool evidence as QA: commands are classified so the gate can tell typecheck/build/test/SAST/mutation apart. */
  /**
   * A person (or the fixer's report pipeline) records the cause and the regression case a defect owes. Nothing here
   * closes a defect: the QA run still has to come back green afterwards.
   */
  deferProjectDefect(id: string, defectId: string, reason: string, actor: string): Project {
    const project = deferProjectDefect(this.store, id, defectId, reason, actor)
    this.governance.audit({ kind: 'system', actor, action: 'defect-deferred',
      detail: `${id} ${defectId}: ${reason.slice(0, 240)}` })
    return project
  }
  recordProjectDefectPrevention(id: string, defectId: string, input: { rootCause?: string; regressionCase?: string }, actor: string): Project {
    const project = recordDefectPrevention(this.store, id, defectId, input, actor)
    this.governance.audit({ kind: 'system', actor, action: 'defect-prevention',
      detail: `${id} ${defectId}: 根因 ${input.rootCause ? '已记' : '未给'}；回归用例 ${input.regressionCase ? '已记' : '未给'}` })
    return project
  }

  /**
   * A red project quality run invalidates screenshots on the project's tickets, not on the project id. The screenshot
   * record is keyed by ticket id, so clearing `project.id` used to leave the old image valid for the reworked ticket.
   */
  private clearProjectScreenshots(project: Project, reason: string): void {
    const tickets = new Set(project.workItems.map(item => item.ticketId).filter((id): id is string => !!id))
    for (const ticketId of tickets) this.governance.clearScreenshots(ticketId, reason)
  }
  async runProjectQuality(id: string, input: string[] | { commands?: string[]; checks?: { kind?: string; command: string }[] }, actor: string): Promise<Project> {
    const project = getProject(this.store, id)
    if (!project) throw new Error('项目不存在')
    const declared = project.repository.trim()
    const localRepository = declared && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/.test(declared) ? declared : ''
    const directory = project.integration?.directory || project.repositoryPath || localRepository || this.store.settings().executor.repository
    if (!directory) throw new Error('项目没有可执行的仓库目录')
    const entries = Array.isArray(input)
      ? input.map(command => ({ command }))
      : [...(input.commands ?? []).map(command => ({ command })), ...(input.checks ?? [])]
    const clean = entries.flatMap(entry => {
      const command = entry.command.trim()
      if (!command) return []
      const prefixed = command.match(/^([a-z][a-z-]{2,20}):\s*(.+)$/i)
      const explicit = (entry as { kind?: string }).kind
      const supplied = explicit && (VERIFICATION_CHECK_KINDS as readonly string[]).includes(explicit)
        ? explicit as VerificationCheckKind : undefined
      const kind = supplied ?? (prefixed && (VERIFICATION_CHECK_KINDS as readonly string[]).includes(prefixed[1]!.toLowerCase())
        ? prefixed[1]!.toLowerCase() as VerificationCheckKind : classifyCheckKind(command))
      return [{ kind, command: prefixed ? prefixed[2]!.trim() : command }]
    }).slice(0, 16)
    if (!clean.length) throw new Error('至少给一条质量检查命令（测试、lint、SAST、变异测试…）')
    const checks: VerificationCheck[] = []
    const sastBaseline = project.verification?.policy.sastBaseline?.trim()
    for (const entry of clean) {
      const at = now()
      try {
        const command = entry.kind === 'sast' && sastBaseline
          ? this.withSastBaseline(entry.command, sastBaseline) : entry.command
        const output = await this.runProjectCommand(directory, command)
        checks.push({ kind: entry.kind, command: entry.command, ok: true, output, at,
          ...(entry.kind === 'mutation' ? { mutationScore: parseMutationScore(output) } : {}) })
      } catch (error) {
        const output = (error instanceof Error ? error.message : String(error)).slice(-4000)
        checks.push({ kind: entry.kind, command: entry.command, ok: false, output, at,
          ...(entry.kind === 'mutation' ? { mutationScore: parseMutationScore(output) } : {}) })
      }
    }
    project.verification ??= initVerification({ enforced: true }, project.risk, project.type)
    project.verification.checks = [...project.verification.checks, ...checks].slice(-80)
    project.verification.lastRunAt = now()
    const ranOk = checks.every(check => check.ok)
    // A command that never reached the code — a package script blocked by the PowerShell execution policy, a registry
    // without the audit endpoint, a sandbox that cannot spawn child workers — proves nothing about the product. Filing
    // it as a failure reopened the whole DAG and spent a rework round on a project whose tests were green, so a run
    // where every red check is environmental is recorded as such and neither requeues the implementer nor files defects.
    const environmental = !ranOk && checks.filter(check => !check.ok).every(check => ENVIRONMENT_FAILURE.test(check.output))
    const status = environmental ? 'environmental'
      : ranOk && checkBlockers(project, false).length === 0 ? 'passed' : 'failed'
    project.qualityRun = { at: now(), actor, status, checks: checks.map(check => ({ kind: check.kind, command: check.command, ok: check.ok,
      output: check.output, ...(check.mutationScore !== undefined ? { mutationScore: check.mutationScore } : {}) })) }
    syncProjectGates(project)
    syncProjectStatus(project)
    saveProject(this.store, project)
    this.governance.audit({ kind: 'system', actor, action: 'project-quality',
      detail: `${id}: ${checks.filter(check => check.ok).length}/${checks.length} check(s) passed · ${checks.map(check => `${check.kind}${check.mutationScore !== undefined ? ` ${check.mutationScore}%` : ''}`).join(', ')}` })
    if (status === 'failed') {
      const failed = checks.filter(check => !check.ok)
      const reason = failed.length ? `质量检查不合格：${failed.map(check => `${CHECK_LABELS[check.kind]}未通过：${check.command}`).join('；')}`
        : `质量检查不合格：${checkBlockers(project, false).join('；')}`
      // Each failing command is its own defect carrying the command and its output tail.
      const failures = failed.length
        ? failed.map(check => ({ title: `${CHECK_LABELS[check.kind]}未通过：${check.command}`, severity: 'major' as const,
          checkKind: check.kind, command: check.command,
          evidence: `${check.command}\n${check.output.slice(-1200)}` }))
        : checkBlockers(project, false).map(blocker => ({ title: blocker, severity: 'major' as const, evidence: blocker }))
      const requeued = requeueAfterFailedQuality(this.store, id, reason, actor, 3, failures)
      // A red quality run invalidates the screenshots too: the next hand-in has to show the screen from this code,
      // not the attempt that just failed. Clearing the record keeps old approval cards readable by file name.
      this.clearProjectScreenshots(project, `质量检查失败，返工后旧截图作废：${reason.slice(0, 200)}`)
      this.governance.audit({ kind: 'system', actor, action: 'project-rework',
        detail: `${id}: ${reason.slice(0, 200)}` })
      return requeued
    }
    // Environmental failures are reported, not punished: the evidence stays on record for a human, the item and its
    // downstream nodes keep their state, and the next run decides.
    if (status === 'environmental') {
      this.governance.audit({ kind: 'system', actor, action: 'project-quality-environment',
        detail: `${id}: ${checks.filter(check => !check.ok).length} 条检查因环境原因没跑起来，不计为产品缺陷、不触发返工：${checks.filter(check => !check.ok).map(check => check.command).join('、')}` })
      return project
    }
    // A green run is the verification evidence: defects the implementer fixed close only when cause and regression
    // case are on record; otherwise they stay in `verification` and the gate keeps refusing. A defect a red run
    // reopened is settled by the same rule, otherwise one red attempt left it blocking every later green run.
    if ((project.defects ?? []).some(defect => defect.status === 'fixed' || defect.status === 'verification' || defect.status === 'reopened')) {
      const proof = checks.map(check => `${check.kind} ✓ ${check.command}`).join('；')
      const settled = settleDefectsAfterQuality(this.store, id, true, proof, actor, checks)
      this.governance.audit({ kind: 'system', actor, action: 'defect-closed',
        detail: `${id}: 关闭 ${settled.closed.join('、') || '无'}，验证证据 ${proof.slice(0, 160)}` })
      if (settled.refused.length) {
        this.governance.audit({ kind: 'system', actor, action: 'defect-close-refused',
          detail: `${id}: 质检全绿但 ${settled.refused.join('；')}，缺陷留在验证中，门禁继续拦` })
      }
      return settled.project
    }
    return project
  }

  /** Run one release command in the integration worktree and keep a bounded output tail. */
  /** SAST tools read the project baseline from `DSH_SAST_BASELINE`; the command still decides how to consume it. */
  private withSastBaseline(command: string, baseline: string): string {
    const quoted = process.platform === 'win32' ? `'${baseline.replace(/'/g, "''")}'` : `'${baseline.replace(/'/g, `'\\''`)}'`
    return process.platform === 'win32'
      ? `$env:DSH_SAST_BASELINE = ${quoted}; ${command}`
      : `export DSH_SAST_BASELINE=${quoted}; ${command}`
  }

  private async runProjectCommand(directory: string, command: string): Promise<string> {
    const argv = process.platform === 'win32'
      ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', command]
      : ['/bin/sh', '-lc', command]
    // A quality command is a build or test runner a person or the panel asked for, not worker-driven code: under the
    // AppContainer launcher it cannot create the temp files or child workers that `node --test` and Vitest need, so the
    // command hung forever instead of failing. It runs with the service's own authority and a bounded deadline.
    const output = await runAsWorker(this.ctx.subprocess, argv, directory,
      AbortSignal.any([this.lifetime, AbortSignal.timeout(20 * 60_000)]), undefined, { host: true })
    return output.trim().slice(-4000)
  }

  /**
   * Execute the project's release plan. The release gate must be passed first; a failing deploy command stops the run,
   * records the exact command and output, and leaves the project blocked instead of pretending it shipped.
   */
  async runProjectRelease(id: string, input: { environment?: string; commands?: string[]; rollback?: string[]; monitor?: string[]
    evidence: string }, actor: string): Promise<Project> {
    const project = getProject(this.store, id)
    if (!project) throw new Error('项目不存在')
    if (project.status === 'cancelled' || project.status === 'completed') throw new Error('项目已经结束')
    const gate = project.gates.find(candidate => candidate.id === 'release')
    if (!gate || gate.status !== 'passed') throw new Error('发布门尚未通过，不能执行发布')
    // The gate object alone is not enough: a direct HTTP call must not skip the upstream review/QA gates, and the
    // project must have reached the one status that means every required gate has actually passed.
    if (project.status !== 'awaiting-release') throw new Error('项目还没有进入待发布状态，不能执行发布')
    const blockers = workflowGateBlockers(project, 'release')
    if (blockers.length) throw new Error(`发布前置检查未完成：${blockers.join('；')}`)
    const evidence = input.evidence.trim()
    if (!evidence) throw new Error('执行发布必须写发布说明或审批依据')
    const directory = project.integration?.directory || project.repositoryPath || this.store.settings().executor.repository
    if (!directory) throw new Error('项目没有可执行的仓库目录')
    const clean = (values: string[] | undefined): string[] => (values ?? []).map(value => value.trim()).filter(Boolean).slice(0, 12)
    const commands = clean(input.commands ?? project.releasePlan?.commands)
    const rollback = clean(input.rollback ?? project.releasePlan?.rollback)
    const monitor = clean(input.monitor ?? project.releasePlan?.monitor)
    const environment = input.environment?.trim() || project.releasePlan?.environment || 'production'
    project.releasePlan = { environment, commands, rollback, monitor }
    project.releaseRun = { at: now(), actor, status: 'running', environment, commands: [], monitor: [], evidence }
    project.status = 'awaiting-release'
    saveProject(this.store, project)
    this.governance.audit({ kind: 'merge', actor, action: 'project-release-start', detail: `${id} ${environment}: ${commands.length} command(s)` })
    try {
      for (const command of commands) {
        try {
          const output = await this.runProjectCommand(directory, command)
          project.releaseRun.commands.push({ command, ok: true, output })
        } catch (error) {
          const output = error instanceof Error ? error.message : String(error)
          project.releaseRun.commands.push({ command, ok: false, output: output.slice(-4000) })
          throw new Error(`发布命令失败：${command}\n${output.slice(0, 800)}`)
        }
      }
      for (const command of monitor) {
        try {
          const output = await this.runProjectCommand(directory, command)
          project.releaseRun.monitor.push({ command, ok: true, output })
        } catch (error) {
          const output = error instanceof Error ? error.message : String(error)
          project.releaseRun.monitor.push({ command, ok: false, output: output.slice(-4000) })
          throw new Error(`发布后监控失败：${command}\n${output.slice(0, 800)}`)
        }
      }
      project.releaseRun.status = 'succeeded'
      project.releaseRun.endedAt = now()
      syncProjectStatus(project)
      saveProject(this.store, project)
      this.governance.audit({ kind: 'merge', actor, action: 'project-release-ok',
        detail: `${id} ${environment}: ${commands.length} deploy, ${monitor.length} monitor` })
      if (project.program && (project.status as Project['status']) === 'completed') await this.advanceProgram(project.program.id, 'System')
      return project
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      project.releaseRun.status = 'failed'
      project.releaseRun.error = detail.slice(0, 1200)
      project.releaseRun.endedAt = now()
      project.status = 'blocked'
      saveProject(this.store, project)
      this.governance.audit({ kind: 'merge', actor, action: 'project-release-failed', detail: `${id}: ${detail.slice(0, 500)}` })
      return project
    }
  }

  /** Execute the configured rollback commands; a rollback without commands is refused rather than faked. */
  async rollbackProjectRelease(id: string, evidence: string, actor: string): Promise<Project> {
    const project = getProject(this.store, id)
    if (!project?.releaseRun) throw new Error('项目还没有发布记录')
    const commands = project.releasePlan?.rollback ?? []
    if (!commands.length) throw new Error('发布计划没有配置回滚命令，无法执行回滚')
    if (!evidence.trim()) throw new Error('执行回滚必须写原因')
    const directory = project.integration?.directory || project.repositoryPath || this.store.settings().executor.repository
    if (!directory) throw new Error('项目没有可执行的仓库目录')
    for (const command of commands) {
      try { await this.runProjectCommand(directory, command) }
      catch (error) { throw new Error(`回滚命令失败：${command}\n${error instanceof Error ? error.message : String(error)}`) }
    }
    project.releaseRun.rolledBackAt = now()
    project.releaseRun.status = 'failed'
    project.releaseRun.error = `已回滚：${evidence.trim().slice(0, 240)}`
    syncProjectStatus(project)
    saveProject(this.store, project)
    this.governance.audit({ kind: 'merge', actor, action: 'project-rollback', detail: `${id}: ${evidence.trim().slice(0, 240)}` })
    return project
  }

  cancelProject(id: string, actor: string): Project {
    const before = getProject(this.store, id)
    const live = before?.workItems.filter(item => item.status === 'active' && item.ticketId) ?? []
    const project = cancelProject(this.store, id, actor)
    for (const item of live) {
      if (!item.ticketId) continue
      try { this.engine?.stopTicket(item.ticketId) } catch { /* an already-ended ticket needs no stop */ }
      this.governance.audit({ kind: 'system', actor, action: 'project-ticket-stop', ticket: item.ticketId,
        detail: `${id} ${item.title} stopped by project cancel` })
    }
    this.governance.audit({ kind: 'config', actor, action: 'project-cancel',
      detail: `${id} ${project.title}; stopped ${live.length} live ticket(s)` })
    return getProject(this.store, id) ?? project
  }
  /**
  * Fold an ended ticket's usage into its project's user-declared token budget. The ticket id is recorded first, so a
  * restart recovery that settles the same ticket again cannot double-count it.
  */
  private settleProjectTokenUsage(project: Project, ticket: Ticket): Project {
    const budget = project.tokenBudget
    if (!budget || (budget.settledTickets ?? []).includes(ticket.id)) return project
    const used = this.governance.usage(ticket.id)?.totalTokens ?? 0
    budget.consumedTokens = (budget.consumedTokens ?? 0) + used
    budget.settledTickets = [...(budget.settledTickets ?? []), ticket.id]
    project.events.push({ at: new Date().toISOString(), actor: 'executor', action: 'budget',
      detail: `工单 ${ticket.id} 结束，项目累计消耗 ${budget.consumedTokens} / ${budget.maxTokens} tokens` })
    syncProjectStatus(project)
    return saveProject(this.store, project)
  }
  /**
   * A falsify ticket whose worker never called the tool still has to be judged. Requiring the tool call alone meant the
   * stage blocked forever ("还没有宿主复核") and burned a whole round on every retry. The host now runs the suite on the
   * two trees itself; the worker's own "I ran it" stays worthless either way.
   */
  private async autoFalsifyEvidence(ticket: Ticket): Promise<void> {
    if (!this.isFalsifyTicket(ticket.id)) return
    const triggerId = ticket.origin.triggerId
    const meta = triggerId ? this.store.triggers.get(triggerId)?.meta : undefined
    const projectId = typeof meta?.projectId === 'string' ? meta.projectId : undefined
    const project = projectId ? getProject(this.store, projectId) : undefined
    if (!project || !falsifyBlocker(project)) return
    const directory = ticket.execution?.directory
    if (!directory || !existsSync(directory)) return
    const suites = (() => {
      try {
        return readdirSync(join(directory, 'falsify'))
          .filter(name => /\.(test|spec)\.(mjs|cjs|js|ts)$/.test(name))
          .sort()
          .map(name => `falsify/${name}`)
      } catch { return [] }
    })()
    if (!suites.length) return
    const tmp = process.env.DSH_HOME ? join(process.env.DSH_HOME, 'tmp') : undefined
    const command = project.falsify?.command?.trim()
      || `${tmp ? `$env:TMP='${tmp}'; $env:TEMP=$env:TMP; ` : ''}node --test --test-isolation=none ${suites.join(' ')}`
    try {
      const result = await this.runFalsifyCheck(ticket.id, command)
      this.governance.audit({ kind: 'system', actor: 'System', action: 'project-falsify-auto',
        detail: `${project.id}: ${result.ok ? 'host re-ran the suite red before and green after' : result.reason ?? 'red/green not established'}` })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.ctx.logger.warn('dsh-superagent could not auto-verify the falsify suite for %s: %s', ticket.id, detail)
      this.governance.audit({ kind: 'system', actor: 'System', action: 'project-falsify-auto-failed',
        detail: `${project.id}: ${detail.slice(0, 300)}` })
    }
  }
  /**
   * A project item's ticket ended: settle it, then fill every free parallel slot with ready work. Independent
   * branches (for example review and QA after the same implementation) now run together; dependent stages still wait.
   */
  private async onProjectTicketEnded(ticket: Ticket): Promise<void> {
    try {
      await this.autoFalsifyEvidence(ticket)
      const settledProject = finishProjectItem(this.store, ticket, 'System')
      if (!settledProject) return
      const project = this.settleProjectTokenUsage(settledProject, ticket)
      this.governance.audit({ kind: 'system', actor: 'project', action: 'project-settle', ticket: ticket.id,
        detail: `${project.id} ${project.title}: ${project.status}` })
      const item = project.workItems.find(work => work.ticketId === ticket.id && work.status === 'done')
      // Capturing the review packet is bookkeeping for one seat; it must never cost the whole settle. An exception here
      // used to skip everything below it, including the second staffing stage and the next dispatch, which left the
      // pipeline parked with no failed step to point at.
      if (item) {
        try {
          this.collectProjectReview(project, item, ticket)
        } catch (error) {
          this.ctx.logger.warn('dsh-superagent could not capture the review packet of %s: %s', ticket.id, String(error))
        }
      }
      if (item) await this.publishProjectItem(project, item.id, 'System')
      let latest = getProject(this.store, project.id) ?? project
      // Two-stage staffing, second half: the brief exists now, so the project-manager model can decide head-count from
      // the actual document instead of a one-line request. It has to run before the next dispatch, because no node
      // exists yet for any seat the model is about to add.
      // The trigger reads the ticket that just handed in its brief rather than a status flag: a reopened or retried
      // item can be rewritten to another state, and a stuck first stage is indistinguishable from a finished one on
      // the project alone.
      const brief = latest.workItems.find(work => work.id === 'pm-brief')
      const briefReady = brief?.ticketId === ticket.id && !!ticket.assignments.at(-1)?.report?.summary?.trim()
      if (latest.staffingStage === 'brief' && (briefReady || item?.id === 'pm-brief')) {
        await this.staffAfterBrief(latest)
        latest = getProject(this.store, project.id) ?? latest
      }
      if (latest.program && latest.status === 'completed') { await this.advanceProgram(latest.program.id, 'System') }
      if (latest.status !== 'active') return
      if (nextReadyItems(latest).length) await this.startProject(latest.id, undefined, 'System')
    } catch (error) {
      this.ctx.logger.warn('dsh-superagent could not settle project after ticket %s: %s', ticket.id, String(error))
    }
  }
  /**
   * Two-stage staffing, second half: the brief exists, so the project-manager model reads it and decides how many seats
   * the work needs. Its answer rebuilds the DAG. A failed answer blocks the project and says how to retry; it never
   * invents a roster, because a made-up team is exactly what this stage exists to prevent.
   */
  private async staffAfterBrief(project: Project): Promise<void> {
    const briefItem = project.workItems.find(item => item.id === 'pm-brief')
    const ticket = briefItem?.ticketId ? this.store.tickets.get(briefItem.ticketId) : undefined
    const report = ticket?.assignments.at(-1)?.report
    const brief = [report?.summary?.trim(),
      report?.handoff?.artifacts?.length ? `交付物：${report.handoff.artifacts.join('、')}` : '',
      report?.handoff?.open?.length ? `未决项：${report.handoff.open.join('、')}` : ''].filter(Boolean).join('\n')
    try {
      const staffing = await this.proposeStaffing({
        requirement: `${project.requirement}\n\n产品方案（产品经理已交付，下面是方案要点）：\n${(brief || '（方案要点为空，按需求原文判断）').slice(0, 6000)}`,
        title: project.title, type: project.type, risk: project.risk, briefed: true })
      // The product manager is already on the team and stays: the brief is its deliverable, and it is the seat that
      // explains scope later. The model is only staffing the work after that brief, so the seat is merged back here
      // instead of being asked for twice.
      const pm = project.team.find(member => member.role === 'pm' && member.profileId)
      const proposal = pm
        ? { ...staffing, roles: ['pm' as const, ...staffing.roles.filter(role => role !== 'pm')],
            assignments: [{ role: 'pm' as const, wakerId: pm.profileId! },
              ...(staffing.assignments ?? []).filter(entry => entry.role !== 'pm')] }
        : staffing
      const updated = applyStaffingAfterBrief(this.store, project.id, proposal, 'project-manager')
      this.governance.audit({ kind: 'system', actor: 'project-manager', action: 'staff-after-brief',
        detail: `${project.id}: 产品方案已出，模型 ${staffing.model ?? '已配置模型'} 定编制 ${updated.team.length} 人，DRI ${updated.dri}` })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const failed = getProject(this.store, project.id)
      if (failed) {
        failed.blockers = [...new Set([...failed.blockers,
          `编制未定：${message}。产品方案已交付，等项目经理模型重试（POST governance/projects/${project.id}/staff）`])]
        failed.status = 'blocked'
        saveProject(this.store, failed)
      }
      this.governance.audit({ kind: 'system', actor: 'project-manager', action: 'staff-after-brief-failed',
        detail: `${project.id}: ${message}` })
      this.ctx.logger.warn('dsh-superagent could not staff project %s after its brief: %s', project.id, message)
    }
  }

  /** Retries the second staffing stage after a failed model call, then resumes the pipeline. */
  async staffProject(id: string, actor: string): Promise<Project> {
    const project = getProject(this.store, id)
    if (!project) throw new Error('项目不存在')
    if (project.staffingStage !== 'brief') throw new Error('这个项目已经完成编制')
    await this.staffAfterBrief(project)
    const latest = getProject(this.store, id) ?? project
    if (latest.staffingStage === 'staffed' && latest.status === 'active') await this.startProject(id, undefined, actor)
    return latest
  }

  /** Copy a real ticket into the evaluation set; the request text is preserved verbatim. */
  saveEvalFromTicket(ticketId: string, actor: string): ReturnType<Governance['saveEval']> {
    const ticket = this.store.tickets.get(ticketId)
    if (!ticket) throw new Error('Ticket not found')
    const request = this.store.triggers.get(ticket.origin.triggerId)?.text ?? ticket.title
    const saved = this.governance.saveEval({ title: ticket.title, request, sourceTicket: ticket.id,
      tags: [ticket.execution?.waker?.name, ticket.execution?.waker?.role].filter(Boolean) as string[] })
    this.governance.audit({ kind: 'system', actor, action: 'eval-from-ticket', ticket: ticketId, detail: `Created ${saved.id}` })
    return saved
  }
  /** Run one eval case as a normal worker ticket, without a chat link, and remember which ticket is its replay. */
  async runEvalCase(id: string): Promise<{ caseId: string; ticketId: string }> {
    const item = this.governance.evalCases().find(caseItem => caseItem.id === id)
    if (!item) throw new Error('Eval case not found')
    if (item.runTicket) throw new Error('This eval is already running')
    const runKey = `eval:${id}:${Date.now().toString(36)}`
    const dispatched = await this.dispatchChatTask(runKey, item.title, item.request, undefined, undefined, undefined, false)
    if (dispatched.result !== 'stored' || !dispatched.ticketId) throw new Error('The eval task was filtered before it became a ticket')
    this.governance.markEvalRun(id, dispatched.ticketId)
    this.governance.audit({ kind: 'system', actor: 'eval', action: 'eval-run', detail: `${id} → ${dispatched.ticketId}` })
    return { caseId: id, ticketId: dispatched.ticketId }
  }

  /**
   * Ends one chat ticket's reporting: captures the diff review and sends the one brief if it was not already sent.
   * `fresh` is true for a live end event, which recaptures the review after a follow-up changed the worktree.
   */
  private async finishChatTicket(ticket: Ticket, fresh: boolean): Promise<void> {
    const chatId = this.chatTickets.get(ticket.id)
    if (chatId === undefined) return
    const link = chatLinkOf(this.store, ticket.id) ?? { chatId, briefSent: false }
    const review = this.store.get(KV.chat.review(ticket.id))
    const jobs: Promise<unknown>[] = []
    if (fresh || review === undefined) jobs.push(this.captureReview(ticket))
    if (!link.briefSent) jobs.push(this.sendChatBrief(ticket, { ...link, chatId }))
    await Promise.allSettled(jobs)
  }
  /**
   * Sends the brief in `brief` mode, then records that it was sent. A failure leaves the flag false for the next start to
   * retry, but only up to `BRIEF_ATTEMPTS`: a chat whose Session no longer exists fails identically every time, and an
   * unbounded retry would re-open that chat on every start for a brief nobody can receive.
   */
  private async sendChatBrief(ticket: Ticket, link: ChatLink): Promise<void> {
    // Quiet events are the main Session's own work; it already has the report, and a later restart must not re-send it.
    if (!this.quiet && this.store.settings().chatRouter.reply.mode === 'brief' && ticket.ended) {
      const raw = ticket.assignments.at(-1)?.report?.summary ?? ticket.ended.reason ?? ''
      const outputGuard = scanContent(raw, 'output')
      if (outputGuard.action !== 'pass') {
        this.governance.audit({ kind: 'guard', actor: 'guardrail', action: `${outputGuard.action}-output`, ticket: ticket.id,
          detail: findingSummary(outputGuard.findings) })
      }
      const summary = outputGuard.action === 'block' ? '报告被输出护栏拦截（检测到注入或密钥内容），未把原文发到聊天。' : outputGuard.text
      const outcome = ticket.ended.outcome
      try {
        await this.sessions.prompt(link.chatId, `chat-brief:${ticket.id}`,
          `工单「${ticket.title}」已结束（${outcome}）。\n${briefOf(summary)}`, 'queue')
      } catch (error) {
        const tried = markBriefAttempt(this.store, ticket.id, link)
        if ((tried.briefAttempts ?? 0) >= BRIEF_ATTEMPTS) {
          markBriefSent(this.store, ticket.id, tried)
          this.ctx.logger.warn('dsh-superagent gave up a chat brief after %d attempts (%s): %s', BRIEF_ATTEMPTS, link.chatId, String(error))
        } else {
          this.ctx.logger.warn('dsh-superagent could not send a chat brief; it will retry on the next start: %s', String(error))
        }
        return
      }
    }
    markBriefSent(this.store, ticket.id, link)
  }
  /** Reads the worker's worktree with git and stores the review, so the ticket page survives the worker's session ending. */
  private async captureReview(ticket: Ticket): Promise<void> {
    await this.captureTicketReview(ticket)
  }
  /** The shared ticket list as a chief-of-staff chat sees it: open tickets, their latest report brief, and open questions. */
  private chatStatus() {
    return { tickets: this.store.tickets.active().slice(0, 50).map(ticket => {
      const latest = ticket.assignments.at(-1)
      return { ticket_id: ticket.id, title: ticket.title, running: latest?.state === 'running',
        quiet_minutes: Math.round((Date.now() - Date.parse(ticket.updatedAt)) / 60_000),
        ...ticket.attention ? { question: ticket.attention.question } : {},
        ...latest?.report ? { report: { state: latest.report.state, brief: briefOf(latest.report.summary, 200) } } : {},
        ...this.store.get(KV.chat.review(ticket.id)) ? { review: true } : {} }
    }) }
  }
  /** One entry per open chat ticket whose latest assignment has reported; ended tickets are ignored. */
  private chatProgressItems() {
    return [...this.chatTickets].flatMap(([ticketId, chatId]) => {
      const ticket = this.store.tickets.get(ticketId)
      const report = ticket?.assignments.at(-1)?.report
      if (!ticket || ticket.ended || !report) return []
      return [{ ticketId, chatId, title: ticket.title, at: report.at, state: report.state, brief: briefOf(report.summary, 200) }]
    })
  }
  /** Passes a person's answer to the worker that asked, as an Input on the ticket rather than a new task. */
  private async answerChatTicket(sessionId: string, ticketId: string, text: string) {
    if (this.chatTickets.get(ticketId) !== sessionId) throw new Error(`Ticket ${ticketId} was not dispatched from this chat`)
    this.assertProjectStageOpen(ticketId)
    const at = now()
    const id = key('chat-answer', ticketId, String(Date.now()), Math.random().toString(36).slice(2, 8))
    const trigger: Trigger = { id, source: 'chat', threads: [{ source: 'chat', id: chatThreadKey(sessionId) }],
      actor: { source: 'chat', id: 'chat' }, human: true, addressed: 'direct', at, text, meta: { session: sessionId } }
    if (this.engine.receive(trigger) !== 'stored') throw new Error('This answer was already delivered')
    this.engine.attach(ticketId, id, 'Answer from the dispatching chat')
    return { ticket_id: ticketId, attached: true }
  }
  /**
   * Sends a correction or next step to an existing ticket's worker on its own Session, rather than dispatching a duplicate.
   * An ended ticket resumes under its original mandate, so the worker keeps the worktree and branch it already built.
   */
  private async followUpChatTicket(sessionId: string, ticketId: string, text: string):
    Promise<{ ticket_id: string; attached: true; resumed: boolean }> {
    if (this.chatTickets.get(ticketId) !== sessionId) throw new Error(`Ticket ${ticketId} was not dispatched from this chat`)
    const ticket = this.store.tickets.get(ticketId)
    if (!ticket) throw new Error(`Unknown ticket ${ticketId}`)
    this.assertProjectStageOpen(ticketId)
    const at = now()
    const id = key('chat-followup', ticketId, String(Date.now()), Math.random().toString(36).slice(2, 8))
    const trigger: Trigger = { id, source: 'chat', threads: [{ source: 'chat', id: chatThreadKey(sessionId) }],
      actor: { source: 'chat', id: 'chat' }, human: true, addressed: 'direct', at, text, meta: { session: sessionId } }
    if (this.engine.receive(trigger) !== 'stored') throw new Error('This follow-up was already delivered')
    this.engine.attach(ticketId, id, 'Follow-up from the dispatching chat')
    // Asking again after a stop is refused by the Engine; an ended ticket is resumed by `attach` under its Mandate.
    return { ticket_id: ticketId, attached: true, resumed: !!ticket.ended }
  }
  /** The chat that owns a ticket, for the panel's follow-up box. */
  chatLink(ticketId: string): string | undefined {
    return this.chatTickets.get(ticketId)
  }
  /** A panel follow-up reaches the same worker even when the panel is not the chat that dispatched it. */
  async followUpFromPanel(ticketId: string, text: string) {
    const chatId = this.chatLink(ticketId)
    if (chatId !== undefined) return this.followUpChatTicket(chatId, ticketId, text)
    // A project item is dispatched by the pipeline, not by a chat, so it never has a chat link. The panel is still a
    // legitimate human dispatcher: it owns one synthetic thread per ticket, the same shape a denied-approval rework uses.
    const ticket = this.store.tickets.get(ticketId)
    if (!ticket) throw new Error(`Unknown ticket ${ticketId}`)
    this.assertProjectStageOpen(ticketId)
    const id = key('panel-followup', ticketId, String(Date.now()), Math.random().toString(36).slice(2, 8))
    const trigger: Trigger = { id, source: 'chat', threads: [{ source: 'chat', id: chatThreadKey(`panel:${ticketId}`) }],
      actor: { source: 'chat', id: 'panel' }, human: true, addressed: 'direct', at: now(), text,
      meta: { panel: true, ticket: ticketId } }
    if (this.engine.receive(trigger) !== 'stored') throw new Error('This follow-up was already delivered')
    this.engine.attach(ticketId, id, 'Follow-up from the panel')
    return { ticket_id: ticketId, attached: true as const, resumed: !!ticket.ended }
  }

  /**
   * A denied checkpoint is a human rework request: attach a follow-up with the denial reason to the
   * ticket's own worker, resuming an ended ticket in the worktree it already owns. The worker must
   * triage the reason first and ask the approver when it is not actionable, rather than guessing.
   */
  async reworkFromApproval(approval: Approval): Promise<{ ticket_id: string; trigger_id: string; resumed: boolean }> {
    if (approval.state !== 'denied') throw new Error(`Approval ${approval.id} is not denied`)
    if (approval.kind !== 'checkpoint') throw new Error(`Approval ${approval.id} is not a checkpoint`)
    const reason = (approval.note ?? '').trim()
    if (!reason) throw new Error(`Approval ${approval.id} was denied without a reason; a rework needs one`)
    const ticket = this.store.tickets.get(approval.ticket)
    if (!ticket) throw new Error(`Unknown ticket ${approval.ticket}`)
    this.assertProjectStageOpen(ticket.id)
    const label = approval.subject ?? approval.category ?? 'checkpoint'
    const id = key('approval-rework', approval.id, String(Date.now()), Math.random().toString(36).slice(2, 8))
    const text = [
      '上一轮审批被拒绝，现在要求返工。',
      `审批：${approval.id}（${label}）`,
      `工单：${ticket.id}`,
      `拒绝理由：${reason}`,
      '',
      '先判断这个理由是否明确到可以直接执行，不要先改代码。',
      '只有理由能落到具体文件、位置、行为或期望结果时，才开始修改。',
      '如果理由模糊、矛盾、只表达“不对/再改改/优化一下”却没说什么不对，或你无法确定要改哪里：',
      '1. 不要猜，不要编辑任何文件，不要提交审批；',
      '2. 立即调用 orchestrator_report，state=progress，summary 写“需要审批人澄清”，human_action 用中文提出 1 到 3 个具体问题；',
      '3. 问题里要写清你已经理解的部分、卡住的地方，以及请审批人选择或补充的具体项；',
      '4. 工单保持打开，等审批人回答；回答到达后再继续。',
      '',
      '只有理由明确，或你通过提问拿到了回答后，才基于当前工作区做最小修改，只修这个理由指出的问题；不要重做已完成的工作，不要绕过审批门禁。改完重新提交当前审批，并在报告里逐条说明你如何满足该理由。',
    ].join('\n')
    const trigger: Trigger = {
      id, source: 'chat', threads: [{ source: 'chat', id: chatThreadKey(`approval:${ticket.id}`) }],
      actor: { source: 'chat', id: 'approval-gate' }, human: true, addressed: 'direct', at: now(), text,
      meta: { approval: approval.id, ticket: ticket.id, rework: true, reason },
    }
    const received = this.engine.receive(trigger)
    if (received !== 'stored') throw new Error(`Rework trigger was not stored: ${received}`)
    this.engine.attach(ticket.id, id, `Rework after denied approval ${approval.id}`)
    // A denied checkpoint invalidates the screen even when the follow-up lands on the same assignment: the next
    // hand-in must capture the changed interface, and the old record must not satisfy the merge gate.
    this.governance.clearScreenshots(ticket.id, `审批 ${approval.id} 被拒，返工后旧截图作废`)
    this.governance.audit({ kind: 'approval', actor: 'system', action: 'rework', ticket: ticket.id,
      detail: `${approval.id}: ${reason.slice(0, 240)}` })
    this.governance.recordFlow(ticket.id, 'work', 'active', `rework ${approval.id}`)
    return { ticket_id: ticket.id, trigger_id: id, resumed: !!ticket.ended }
  }

  /** Live startup diagnostics plus every governance projection; a check never changes configuration. */
  private async governanceReport(): Promise<DoctorReport> {
    const checks: DoctorCheck[] = []
    const settings = this.store.settings()
    let models: ModelCatalog | undefined
    try { models = await this.ctx.sessionController.modelCatalog() }
    catch (error) { models = undefined; checks.push({ id: 'models.catalog', area: '模型', status: 'error', title: '模型目录不可用',
      detail: String(error), fix: '检查 DSH 的模型 provider 配置后重启。' }) }
    if (models) {
      if (!models.routableProviders.length) checks.push({ id: 'models.route', area: '模型', status: 'error', title: '没有可路由的 provider',
        detail: `默认 ${models.default.provider}/${models.default.model}；没有已加载凭据的 provider。`,
        fix: '在启动环境中提供 DEEPSEEK_API_KEY，或写入 DSH credentials 后重启。' })
      else checks.push({ id: 'models.route', area: '模型', status: models.routableProviders.includes(models.default.provider) ? 'ok' : 'warn',
        title: '模型路由', detail: `可路由：${models.routableProviders.join(', ')}；默认：${models.default.provider}/${models.default.model}`,
        ...(models.routableProviders.includes(models.default.provider) ? {} : { fix: '默认 provider 不在可路由列表，检查默认模型或设置 fallback 模型。' }) })
      checks.push({ id: 'models.credential', area: '凭据', status: models.routableProviders.length ? 'ok' : 'error', title: '运行进程已加载凭据',
        detail: models.routableProviders.length ? `当前进程能路由 ${models.routableProviders.length} 个 provider；密钥值不显示。`
          : '当前进程没有加载到任何 provider 密钥，工单会在第一轮报 MISSING_CREDENTIAL。',
        ...(models.routableProviders.length ? {} : { fix: '用带凭据的启动脚本启动 3808，不要直接在裸环境里重启。' }) })
      if (settings.executor.fallbackModel) {
        const fallback = `${settings.executor.fallbackModel.provider}/${settings.executor.fallbackModel.model}`
        checks.push({ id: 'models.fallback', area: '模型', status: models.routableProviders.includes(settings.executor.fallbackModel.provider) ? 'ok' : 'warn',
          title: 'fallback 模型', detail: fallback, ...(models.routableProviders.includes(settings.executor.fallbackModel.provider) ? {}
            : { fix: 'fallback provider 当前不可路由，主模型失败时没有备用路线。' }) })
      }
    }
    const wakers = listWakers(this.store), groups = listGroups(this.store)
    const unknown: string[] = []
    for (const waker of wakers) for (const tool of waker.tools) if (!KNOWN_WORKER_TOOLS.includes(tool)) unknown.push(`${waker.name}:${tool}`)
    checks.push({ id: 'wakers.tools', area: '数字员工', status: unknown.length ? 'warn' : 'ok', title: 'Waker 工具可用性',
      detail: unknown.length ? `未识别的工具：${unknown.slice(0, 8).join(', ')}` : `${wakers.length} 个 Waker 的工具都在已知工作工具集内。`,
      ...unknown.length ? { fix: '核对插件是否在运行时注册了这些工具；否则开工会报 names no tool this deployment provides。' } : {} })
    const broken = groups.filter(group => !profileOf(this.store, 'group', group.id))
    checks.push({ id: 'groups.executable', area: '数字员工', status: broken.length ? 'error' : 'ok', title: '群组可执行',
      detail: broken.length ? `不可执行：${broken.map(group => group.name).join(', ')}` : `${groups.length} 个群组都能解析出完整成员。`,
      ...broken.length ? { fix: '补齐被禁用/删除的成员，或把群组改回完整阵容。' } : {} })
    const root = executionRoot(settings, this.machine.stateDir)
    const writable = await access(root, constants.W_OK).then(() => true, () => false)
    checks.push({ id: 'execution.directory', area: '执行环境', status: writable ? 'ok' : 'warn', title: '执行根目录',
      detail: `${root} ${writable ? '可写' : '不存在或不可写'}`, ...writable ? {} : { fix: '创建该目录或改 execution.directory。' } })
    const lock = `${this.machine.stateDir}.lock`
    const locked = await access(lock).then(() => true, () => false)
    checks.push({ id: 'runtime.lock', area: '运行状态', status: locked ? 'ok' : 'warn', title: '状态目录锁',
      detail: locked ? `${lock} 存在（当前进程持有）` : '未找到锁文件，可能刚启动或状态目录被移动。' })
    if (settings.executor.repository) {
      const repo = await access(settings.executor.repository).then(() => true, () => false)
      checks.push({ id: 'worktree.repository', area: 'Worktree', status: repo ? 'ok' : 'error', title: 'Git 仓库路径',
        detail: settings.executor.repository, ...repo ? {} : { fix: '修正 execution.repository 绝对路径。' } })
      checks.push({ id: 'worktree.workspace', area: 'Worktree', status: settings.executor.workspace === 'isolated' ? 'ok' : 'warn',
        title: '任务级 workspace', detail: `当前 workspace=${settings.executor.workspace}`,
        ...settings.executor.workspace === 'isolated' ? {} : { fix: '任务级 worktree 需要 isolated 工作区；shared 会共用同一个目录。' } })
    } else {
      checks.push({ id: 'worktree.repository', area: 'Worktree', status: 'warn', title: '未配置 Git 仓库', detail: 'execution.repository 为空',
        fix: '填写仓库绝对路径并切到 isolated，才能为每个工单自动建 worktree。' })
    }
    const pending = this.governance.approvals().filter(item => item.state === 'pending').length
    checks.push({ id: 'approvals.pending', area: '审批', status: pending ? 'warn' : 'ok', title: '待审批命令',
      detail: pending ? `${pending} 条敏感命令在等审批` : '没有待审批命令', ...pending ? { fix: '在调度台批准或拒绝后再重试工单。' } : {} })
    const overall = checks.some(check => check.status === 'error') ? 'error' : checks.some(check => check.status === 'warn') ? 'warn' : 'ok'
    return { at: new Date().toISOString(), overall, checks }
  }
  /** Background PR rollup polling: pending checks are re-read so the release gate does not wait for a manual refresh. */
  private prPoll?: ReturnType<typeof setInterval>
  private readonly prPolling = new Set<string>()

  /** Re-read every active project's attached PR whose checks are still pending. */
  async pollProjectPullRequests(): Promise<void> {
    for (const project of listProjects(this.store)) {
      if (!project.pullRequest || project.pullRequest.checksStatus !== 'pending') continue
      if (project.status === 'completed' || project.status === 'cancelled') continue
      if (this.prPolling.has(project.id)) continue
      this.prPolling.add(project.id)
      try { await this.refreshProjectPullRequest(project.id, 'System') }
      catch (error) { this.ctx.logger.warn('dsh-superagent could not refresh PR for %s: %s', project.id, String(error)) }
      finally { this.prPolling.delete(project.id) }
    }
  }

  private startProjectPullRequestPolling(): void {
    if (this.prPoll) return
    this.prPoll = setInterval(() => {
      void this.pollProjectPullRequests()
      this.settleStalledProjectTickets()
      void this.publishReviewedIntegrations()
    }, 60_000)
    this.prPoll.unref?.()
  }
  /**
   * A project stage runs unattended: its worker cannot ask a person mid-stage, so a worker that reports `blocked` or
   * `failed` and then goes quiet would hold the baton forever and keep a live session open. Settle that ticket as
   * stopped: the item and the project turn `blocked` with the worker's own reason, and the panel's retry is the single
   * action that starts the stage again. A report that keeps changing (the worker is still trying) is left alone.
   */
  private settleStalledProjectTickets(at = Date.now()): void {
    const graceMs = 10 * 60_000
    for (const project of listProjects(this.store)) {
      if (project.status !== 'active') continue
      for (const item of project.workItems) {
        if (item.status !== 'active' || !item.ticketId) continue
        const ticket = this.store.tickets.get(item.ticketId)
        if (!ticket || ticket.ended) continue
        const report = ticket.assignments.at(-1)?.report
        if (!report || (report.state !== 'blocked' && report.state !== 'failed')) continue
        // A person answering or a fresh instruction reaching the worker means the stage is not abandoned.
        if (ticket.attention) continue
        const delivered = ticket.assignments.at(-1)?.deliveredAt
        if (delivered && Date.parse(delivered) > Date.parse(report.at)) continue
        const reportedAt = Date.parse(report.at)
        if (!Number.isFinite(reportedAt) || at - reportedAt < graceMs) continue
        const wait = Math.round((at - reportedAt) / 60_000)
        this.governance.audit({ kind: 'system', actor: 'System', action: 'project-stage-settled',
          ticket: ticket.id, detail: `${project.id} ${item.id}: 报告${report.state} ${wait} 分钟无进展，按受阻结束` })
        this.engine.settleTicket(ticket.id,
          `${item.title}：岗位报告${report.state}（${wait} 分钟无进展，宿主按受阻结束；重试会带上这条原因重新派工）：${report.summary.slice(0, 300)}`)
      }
    }
  }

  async skillCatalog(): Promise<SkillCatalogView> {
    const found = new Map<string, SkillCatalogView['skills'][number]>()
    for (const skill of installedSkills()) found.set(skill.name, skill)
    // The host registry adds built-in skills that have no filesystem package in DSH_HOME.
    try {
      for (const skill of await this.ctx.skills.list({ cwd: process.cwd() })) {
        if (!found.has(skill.name)) found.set(skill.name, { name: skill.name, description: skill.description,
          source: skill.source, modelInvocable: skill.invocation.modelInvocable,
          userInvocable: skill.invocation.userInvocable })
      }
    } catch (error) { this.ctx.logger.warn('skill catalogue could not read bundled skills: %s', String(error)) }
    return { skills: [...found.values()].sort((a, b) => a.name.localeCompare(b.name)) }
  }

  async governancePage(actor = 'panel'): Promise<GovernanceView> {
    const [models, doctor] = await Promise.all([this.ctx.sessionController.modelCatalog(), this.governanceReport()])
    this.governance.expireApprovals()
    // The page shows the gate the scheduler enforces, re-derived now: a project saved before a rule changed must not
    // keep advertising an old status next to a gate the relay already treats as a stop sign.
    refreshProjectStates(this.store)
    const config = this.store.settings().executor
    // An approver must see what changed. Older checkpoints were raised with only a file count, so fill the ticket's
    // stored review into the card instead of asking the person to trust a number.
    const approvals = this.governance.approvals().map(item => {
      const review = item.ticket ? this.store.get(KV.chat.review(item.ticket)) : undefined
      const paths = item.paths ?? (review?.files.length ? review.files.map(file => file.path) : undefined)
      if (item.diff || !review?.patch) return paths ? { ...item, paths } : item
      const patch = review.patch
      return { ...item, diff: patch.slice(0, 20_000), diffTruncated: review.truncated || patch.length > 20_000,
        ...(paths ? { paths } : {}) }
    })
    // The board must show the same gate the merge action enforces: read-only, so opening the page raises no hold.
    const merge = new Map<string, { allowed: boolean; reason: string; checks: MergeCheck[] }>()
    // With the global brake on, mergeCheck throws; the row must say "disabled", never fall back to a local gate that
    // could read as green.
    if (this.governance.killSwitch().active) {
      for (const ticket of this.store.tickets.list()) {
        merge.set(ticket.id, { allowed: false, reason: '全局刹车生效：合并被禁用',
          checks: [{ key: 'brake', label: '全局刹车', ok: false, detail: '已启用，需人工解除' }] })
      }
    } else {
      for (const ticket of this.store.tickets.list()) {
        try {
          const check = this.mergeCheck(ticket.id, { raise: false })
          const failed = check.checks.find(item => !item.ok)
          merge.set(ticket.id, { allowed: check.allowed, reason: failed ? `${failed.label}：${failed.detail}` : '全部门禁通过',
            checks: check.checks })
        } catch {
          merge.set(ticket.id, { allowed: false, reason: '门禁读取失败：按不可合并处理',
            checks: [{ key: 'error', label: '门禁读取失败', ok: false, detail: '合并检查抛错，禁止合并' }] })
        }
      }
    }
    return governanceView({ store: this.store, actor, doctor, models, circuits: this.sessions.modelCircuits(), snapshots: this.governance.snapshots(30),
      approvals, merge, audit: this.governance.auditLog(80), auditIntegrity: this.governance.verifyAudit(),
      knowledge: this.governance.knowledge(), usage: this.governance.monthUsage(), ticketLimit: config.ticketTokenLimit,
      monthLimit: config.monthTokenLimit, inputPrice: config.inputPricePerMillion, outputPrice: config.outputPricePerMillion,
      policy: this.governance.policyConfig(), layeredMemory: this.toolHost.memory.inventory() })
  }
  /** The layered-memory inventory, filtered; the panel and its delete/prune actions share one source of truth. */
  memoryPanel(filter: { role?: string; scope?: MemoryLayer; q?: string } = {}): GovernanceView['memory'] {
    return memoryPanelView(this.toolHost.memory.inventory({ role: filter.role, scope: filter.scope, query: filter.q }))
  }
  deleteMemory(id: string, actor: string): boolean { return this.toolHost.memory.remove(id, actor) }
  pruneMemory(_actor: string): number { return this.toolHost.memory.prune() }
  private httpHost(): HttpHost {
    const runtime = this
    const { store, sources, prompts, sessions, settings, engine, executor, health, machine, masterId, ready, sourceLinks, setup, passes } = this
    return { store, sources, prompts, sessions, settings, engine, executor, health, machine, masterId, ready, sourceLinks,
      get deployment() { return setup.deployment },
      get setupProblem() { return setup.problem }, get feishuProblem() { return setup.feishuProblem },
      configured: () => setup.configured(), links: () => runtime.links(), ticketEnvironment: ticket => runtime.ticketEnvironment(ticket),
      chatLink: ticketId => runtime.chatLink(ticketId), followUpFromPanel: (ticketId, text) => runtime.followUpFromPanel(ticketId, text),
      checkSetup: () => { setup.check() }, requestPass: () => { passes.request() }, listGitHubRepositories: () => this.listGitHubRepositories(),
      models: () => this.ctx.sessionController.modelCatalog(),
      skillCatalog: () => this.skillCatalog(),
      teamAvailable: () => !!this.ctx.get('agentTeams'),
      governance: this.governance, governanceView: (actor?: string) => this.governancePage(actor),
      memoryPanel: filter => this.memoryPanel(filter), deleteMemory: (id, actor) => this.deleteMemory(id, actor),
      pruneMemory: actor => this.pruneMemory(actor),
      createProject: (input, actor) => this.createProject(input, actor),
      proposeStaffing: input => this.proposeStaffing(input),
      createProgram: (input, actor) => this.createProgram(input, actor),
      startProgram: (id, actor) => this.startProgram(id, actor),
      createProjectFromGitHubIssue: (url, actor) => this.createProjectFromGitHubIssue(url, actor),
      createProjectFromExternal: (source, input, actor) => this.createProjectFromExternal(source, input, actor),
      startProject: (id, itemId, actor) => this.startProject(id, itemId, actor),
      assignProjectRole: (id, role, kind, profileId, actor) => this.assignProjectRole(id, role, kind, profileId, actor),
      staffProject: (id, actor) => this.staffProject(id, actor),
      reopenProjectItem: (id, itemId, reason, actor) => this.reopenProjectItem(id, itemId, reason, actor),
      attachProjectPullRequest: (id, url, actor) => this.attachProjectPullRequest(id, url, actor),
      refreshProjectPullRequest: (id, actor) => this.refreshProjectPullRequest(id, actor),
      decideProjectGate: (id, gateId, state, evidence, actor) => this.decideProjectGate(id, gateId, state, evidence, actor),
      decideProjectRelease: (id, state, actor, evidence = '') => this.decideProjectRelease(id, state, actor, evidence),
      recordReview: (id, input, pass, actor) => this.recordReview(id, input, pass, actor),
      triageReviewFinding: (id, pass, findingId, decision, note, actor) => this.triageReviewFinding(id, pass, findingId, decision, note, actor),
      postReviewComments: (id, pass, actor) => this.postReviewComments(id, pass, actor),
      updateVerification: (id, input, actor) => this.updateVerification(id, input, actor),
      updateBuild: (id, input, actor) => this.updateBuild(id, input, actor),
      acceptRisk: (id, reason, actor) => this.acceptRisk(id, reason, actor),
      runProjectRelease: (id, input, actor) => this.runProjectRelease(id, input, actor),
      rollbackProjectRelease: (id, evidence, actor) => this.rollbackProjectRelease(id, evidence, actor),
      runProjectQuality: (id, commands, actor) => this.runProjectQuality(id, commands, actor),
      recordProjectDefectPrevention: (id, defectId, input, actor) => this.recordProjectDefectPrevention(id, defectId, input, actor),
      deferProjectDefect: (id, defectId, reason, actor) => this.deferProjectDefect(id, defectId, reason, actor),
      refreshProjectIntake: (id, actor) => this.refreshProjectIntake(id, actor),
      retryProjectIntegration: (id, actor) => this.retryProjectIntegration(id, actor),
      cancelProject: (id, actor) => this.cancelProject(id, actor),
      mergeCheck: (ticketId, options) => this.mergeCheck(ticketId, options), mergeTicket: (ticketId, actor) => this.mergeTicket(ticketId, actor),
      revertMerge: (ticketId, actor) => this.revertMerge(ticketId, actor), saveEvalFromTicket: (ticketId, actor) => this.saveEvalFromTicket(ticketId, actor),
      runEvalCase: id => this.runEvalCase(id) }
  }
  /** Idempotent stop; concurrent or repeated calls share the same shutdown promise. */
  stop(): Promise<void> { return this.stopping ??= this.shutdown() }
  private async shutdown(): Promise<void> {
    this.closingFlag = true; const passes = this.passes.stop(); this.stopped.abort()
    this.stallWatch.stop()
    this.chatProgress.stop()
    this.projectNarrator.stop()
    if (this.prPoll) { clearInterval(this.prPoll); this.prPoll = undefined }
    try {
      this.assessor.stop()
      const ids = [this.masterId, ...this.store.tickets.list().map(ticket => workerSessionId(ticket.id))]
      const agents = ids.map(id => this.ctx.agents.get(id as SessionId)).filter((agent): agent is Agent => agent !== undefined)
      for (const agent of agents) agent.cancel({ kind: 'user' }, { keepInbox: true })
      await Promise.allSettled([passes, this.effects.drain(), ...agents.map(agent => agent.whenIdle())])
      // The workers' jobs and subagents stop too: their ends would start worker turns without the tool limits released below.
      await this.executor.shutdown()
      this.executor.dispose()
      this.sessions.dispose()
      for (const dispose of this.disposers.reverse()) dispose()
      await this.ctx.sessionPersistence.flush()
    } finally {
      // Close the database before releasing the directory lock so another process cannot open the database mid-write; a compromised lock may already be released.
      this.setup.restore()
      try { this.store.close() } finally {
        const unreleased = (error: unknown) => { this.ctx.logger.warn('dsh-superagent could not release its state directory lock: %s',
          String(error)) }
        await this.releaseLock?.().catch(unreleased)
      }
    }
  }
}
