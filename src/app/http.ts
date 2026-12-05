/** Loopback-only management HTTP routes with same-origin enforcement for the web panel. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { THREAD_FILTERS, TICKET_FILTERS, type Api, type ApiResponse, type RouteParams } from './api.ts'
import { sourceSkills } from './context.ts'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-session-controller/types'
import { PromptConflict, SKILL_NAME, SKILL_PREFIX, TEAM_SECTIONS, builtInBase, builtInParts, defaultPrompts, savePrompts, type Prompts }
  from './prompts.ts'
import { policyVersion } from '../policy.ts'
import { KV } from '../kv.ts'
import { screenshotMime } from './evidence.ts'
import { SettingsConflict, type Settings } from './settings.ts'
import { SetupError, type SetupProblem } from '../setup.ts'
import { UserError, type EngineForPeople, type Ticket } from '../core/index.ts'
import type { Deployment, Machine } from '../deployment.ts'
import type { DshExecutor } from '../executor/dsh.ts'
import type { Health } from '../sources/host.ts'
import { VERIFICATION_CHECK_KINDS, type ReviewInput, type VerificationPolicy } from './verification.ts'
import type { MemoryLayer } from './memory.ts'
import type { SourceRegistry } from '../sources/registry.ts'
import type { Sessions } from './sessions.ts'
import type { Store } from './store.ts'
import type { TextCache } from './cache.ts'
import type { LinkTarget, ViewHost } from './views/records.ts'
import type { Variable } from './execution-environment.ts'
import { policyHistory } from './settings-history.ts'
import { overview } from './views/overview.ts'
import { settingsView } from './views/settings.ts'
import { sourcesStatus, type SetupState } from './views/sources.ts'
import { decisionList, search, threadDetail, threadList } from './views/threads.ts'
import { executorLoad, ticketBoard, ticketDetail, ticketList } from './views/tickets.ts'
import { workforce } from './views/workforce.ts'
import type { SkillCatalogView } from './views/skills.ts'
import { WakerError, deleteGroup, deletePermissionPreset, deleteWaker, listPermissionPresets, saveGroup, savePermissionPreset, saveWaker, setFallback } from './wakers.ts'
import type { Governance } from './governance.ts'
import type { GovernanceView } from './views/governance.ts'
import type { Project, ProjectPlanInput, ProjectRoleId, ProjectStaffing } from './projects.ts'
import { PROJECT_ROLE_IDS, ProjectHoldError, ensureProjectWorkforce } from './projects.ts'
import { SkillImportError, installSkillPackage } from './skill-import.ts'
import { skillDetail } from './installed-skills.ts'

export interface HttpHost {
  readonly store: Store
  /** Feishu message links resolved since startup, used by search to match AppLink URLs. */
  readonly sourceLinks: Pick<TextCache, 'entries'>
  readonly sources: SourceRegistry
  readonly prompts: Pick<Prompts, 'current' | 'version' | 'history' | 'preview' | 'save' | 'defaultChanged'>
  readonly sessions: Pick<Sessions, 'status' | 'notify' | 'delivery'>
  readonly settings: Pick<Settings, 'view' | 'save' | 'pause' | 'sync' | 'refreshLabels' | 'probeSource'>
  readonly engine: EngineForPeople
  readonly executor: Pick<DshExecutor, 'activeCount'>
  readonly health: Record<string, Health>
  readonly machine: Machine
  readonly masterId: string
  /** Resolves once startup finishes or setup determines what is still missing. */
  readonly ready: Promise<void>
  /** Resolved deployment; throws if read while waiting for setup (`!configured()`). */
  readonly deployment: Deployment
  readonly setupProblem?: SetupProblem | undefined
  readonly feishuProblem?: SetupProblem | undefined
  configured(): boolean
  links(): LinkTarget
  ticketEnvironment(ticket: Ticket): Variable[]
  chatLink(ticketId: string): string | undefined
  followUpFromPanel(ticketId: string, text: string): Promise<{ ticket_id: string; attached: true; resumed: boolean }>
  checkSetup(): void
  /** Repositories visible to the bound GitHub account, for the project form's picker. */
  listGitHubRepositories(): Promise<{ nameWithOwner: string; private: boolean; defaultBranch: string }[]>
  requestPass(): void
  models(): Promise<ModelCatalog>
  /** Installed skill catalogue for the workforce editor; read-only and does not load a skill. */
  skillCatalog(): Promise<SkillCatalogView>
  /** Whether the official Agent Teams service is loaded; groups need it to spawn their members. */
  teamAvailable(): boolean
  /** Governance records and the projected governance page, including live startup diagnostics. */
  readonly governance: Pick<Governance, 'snapshot' | 'snapshots' | 'restore' | 'approvals' | 'decideApproval' | 'knowledge' | 'saveKnowledge'
    | 'deleteKnowledge' | 'searchKnowledge' | 'audit' | 'auditExport' | 'verifyAudit' | 'resealAudit' | 'confirmKnowledge' | 'evalCases' | 'saveEval'
    | 'deleteEval' | 'sweepAgents' | 'retireAgent' | 'policyConfig' | 'savePolicy' | 'killSwitch' | 'setKillSwitch'
    | 'metricsText' | 'otlpTrace' | 'trace' | 'promoteEval' | 'screenshots' | 'alerts'>
  governanceView(actor?: string): Promise<GovernanceView>
  /** The layered-memory inventory the operator can inspect and prune; a filter narrows it, never widens a role's access. */
  memoryPanel(filter?: { role?: string; scope?: MemoryLayer; q?: string }): GovernanceView['memory']
  /** Delete one memory row by id; false when the row is already gone. */
  deleteMemory(id: string, actor: string): boolean
  /** Delete every expired row and report how many went. */
  pruneMemory(actor: string): number
  /** Project-manager model proposes a roster; does not create a project or employees. */
  proposeStaffing(input: { requirement: string; title?: string; type?: 'feature' | 'bugfix' | 'architecture' | 'ui' | 'release' | 'security'
    risk?: 'low' | 'medium' | 'high'; pinnedWakerIds?: string[]; executionOrder?: ProjectRoleId[]; executionOrderReason?: string }): Promise<ProjectStaffing>
  createProject(input: ProjectPlanInput, actor: string): Project
  createProgram(input: { title: string; mode: 'sequential' | 'parallel'; targets: { repository: string; requirement: string; title?: string }[] }, actor: string): Promise<Project[]>
  startProgram(id: string, actor: string): Promise<Project[]>
  createProjectFromGitHubIssue(url: string, actor: string): Promise<Project>
  createProjectFromExternal(source: 'jira' | 'linear', payload: unknown, actor: string): Promise<Project>
  startProject(id: string, itemId: string | undefined, actor: string): Promise<Project>
  assignProjectRole(id: string, role: ProjectRoleId, kind: 'waker' | 'group', profileId: string, actor: string): Project
  staffProject(id: string, actor: string): Promise<Project>
  reopenProjectItem(id: string, itemId: string, reason: string, actor: string): Promise<Project>
  attachProjectPullRequest(id: string, url: string, actor: string): Promise<Project>
  refreshProjectPullRequest(id: string, actor: string): Promise<Project>
  decideProjectGate(id: string, gateId: 'design' | 'security' | 'code-review' | 'qa' | 'release', state: 'approved' | 'denied', evidence: string, actor: string): Project
  decideProjectRelease(id: string, state: 'approved' | 'denied', actor: string, evidence?: string): Project
  recordReview(id: string, input: ReviewInput, pass: 1 | 2, actor: string): Project
  triageReviewFinding(id: string, pass: 1 | 2, findingId: string, decision: 'open' | 'resolved' | 'ignored', note: string, actor: string): Project
  postReviewComments(id: string, pass: 1 | 2, actor: string): Promise<Project & { posted?: { summary: boolean; inline: number; errors: string[] } }>
  updateVerification(id: string, input: Partial<VerificationPolicy>, actor: string): Project
  updateBuild(id: string, input: { command?: string; timeoutMinutes?: number }, actor: string): Project
  acceptRisk(id: string, reason: string, actor: string): Project
  runProjectRelease(id: string, input: { environment?: string; commands?: string[]; rollback?: string[]; monitor?: string[]; evidence: string }, actor: string): Promise<Project>
  rollbackProjectRelease(id: string, evidence: string, actor: string): Promise<Project>
  runProjectQuality(id: string, input: string[] | { commands?: string[]; checks?: { kind?: string; command: string }[] }, actor: string): Promise<Project>
  recordProjectDefectPrevention(id: string, defectId: string, input: { rootCause?: string; regressionCase?: string }, actor: string): Project
  deferProjectDefect(id: string, defectId: string, reason: string, actor: string): Project
  refreshProjectIntake(id: string, actor: string): Promise<Project>
  retryProjectIntegration(id: string, actor: string): Promise<Project>
  cancelProject(id: string, actor: string): Project
  mergeCheck(ticketId: string, options?: { raise?: boolean }): { allowed: boolean; checks: { key: string; label: string; ok: boolean; detail: string }[] }
  mergeTicket(ticketId: string, actor: string): Promise<{ ticket: string; mergeCommit: string }>
  revertMerge(ticketId: string, actor: string): Promise<{ ticket: string; revertedAt?: string }>
  saveEvalFromTicket(ticketId: string, actor: string): { id: string }
  runEvalCase(id: string): Promise<{ caseId: string; ticketId: string }>
}
/**
 * Represents a client-facing 400 or 404 error raised during management route parsing or lookup.
 * Route handlers throw it when request bodies are malformed or target records are missing, and registerHttp serializes its status and message in the HTTP response.
 */
class RouteError extends Error { constructor(readonly status: 400 | 403 | 404 | 409, message: string) { super(message) } }
async function readBody(req: IncomingMessage, maxBytes = 128 * 1024): Promise<unknown> {
  let size = 0; const chunks: Buffer[] = []
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk); size += bytes.length
    if (size > maxBytes) throw new RouteError(400, `Request exceeds ${maxBytes} bytes`)
    chunks.push(bytes)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown }
  catch { throw new RouteError(400, 'The request body is not JSON') }
}
function json(res: ServerResponse, status: number, value: unknown): void {
  if (typeof value === 'string') {
    res.writeHead(status, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    res.end(value)
    return
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(JSON.stringify(value))
}
export function sameOrigin(req: Pick<IncomingMessage, 'headers'>, port: number): boolean {
  const host = req.headers.host
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false
  return req.headers['x-orchestrator-request'] === '1' && (req.headers.origin === undefined || req.headers.origin === `http://${host}`)
}
/** Maps errors to HTTP status codes and structured payloads that the panel localizes in the interface language. */
function failure(error: unknown): [number, Record<string, unknown>] {
  if (error instanceof z.ZodError) {
    const issues = error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message }))
    return [400, { error: `Invalid settings: ${issues.map(issue => issue.path).join(', ')}`, issues }]
  }
  if (error instanceof WakerError) return [error.status, { error: error.message }]
  if (error instanceof SetupError) return [400, { error: error.message, setup: error.problem }]
  if (error instanceof RouteError) return [error.status, { error: error.message }]
  if (error instanceof UserError) return [error.missing ? 404 : 400, { error: error.message, code: error.code, values: error.values }]
  if (error instanceof SettingsConflict || error instanceof PromptConflict) return [409, { error: error.message }]
  return [500, { error: error instanceof Error ? error.message : String(error) }]
}

function machineView({ stateDir, promptMaxChars, admissionContextMaxPages, admissionContextTimeoutMs }: Machine) {
  return { stateDir, promptMaxChars: promptMaxChars.get(), admissionContextMaxPages: admissionContextMaxPages.get(),
    admissionContextTimeoutMs: admissionContextTimeoutMs.get() }
}
function setupView(runtime: HttpHost) {
  const resolved = runtime.configured() ? runtime.deployment : undefined
  return {
    machine: machineView(runtime.machine), problem: runtime.setupProblem ?? null, feishuProblem: runtime.feishuProblem ?? null,
    accounts: resolved ? { repository: resolved.repository, agent: resolved.github.login, feishu: resolved.feishu ? { appId: resolved.feishu.appId, brand: resolved.feishu.brand, botId: resolved.feishu.botId, name: resolved.feishu.name } : null } : null,
  }
}
/** Build the `/orchestrator/api/state` response consumed by the management panel and `scripts/dsh-superagent status` (`docs/006-deployment.md`). */
export function stateView(runtime: HttpHost) {
  const settings = runtime.store.settings()
  return { setup: setupView(runtime), load: { ...executorLoad(runtime.store, runtime.executor.activeCount()),
    maxWorkers: settings.executor.maxWorkers },
    masterId: runtime.masterId, paused: settings.paused, health: runtime.health }
}
const views = (runtime: HttpHost): ViewHost => ({ store: runtime.store, sources: runtime.sources, links: runtime.links() })
const setupState = (runtime: HttpHost): SetupState => ({ deployment: runtime.configured() ? runtime.deployment : undefined,
  problem: runtime.setupProblem, feishuProblem: runtime.feishuProblem })
export type StateView = ReturnType<typeof stateView>
/** Builds a ticket's detail view; `environment` is empty while waiting for setup because it requires the resolved deployment. */
function ticketPage(runtime: HttpHost, id: string) {
  const detail = ticketDetail(views(runtime), id), ticket = runtime.store.tickets.get(id)
  if (!detail || !ticket) throw new RouteError(404, 'Ticket not found')
  return { ...detail, environment: runtime.configured() ? runtime.ticketEnvironment(ticket) : [] }
}
export type TicketPageView = ReturnType<typeof ticketPage>
function promptsView(runtime: HttpHost, revision: number | undefined, offset: number) {
  const current = runtime.prompts.current()
  const shown = revision === undefined || revision === current.revision ? current : runtime.prompts.version(revision)
  // Each built-in part with the key of its text, which an override records as its base, and for the overrides shown whose
  // built-in text changed since, the text they were edited from when known.
  const parts = Object.entries(builtInParts()).map(([key, part]) => ({ key, ...part, base: builtInBase(part.text) }))
  return { masterId: runtime.masterId, current: shown, defaults: defaultPrompts(), sections: TEAM_SECTIONS, skillName: SKILL_NAME.source,
    builtin: Object.keys(sourceSkills), skillPrefix: SKILL_PREFIX, parts, defaultChanged: runtime.prompts.defaultChanged(shown.config),
    ...runtime.sessions.status(), ...runtime.prompts.history(offset) }
}
export type PromptsView = ReturnType<typeof promptsView>

interface Input<K extends keyof Api> {
  params: RouteParams<K>; query: Record<string, string>; actor: string
  /** True only when the request carried this service run's panel cookie, which a browser gets and a worker's curl does not. */
  human: boolean
  body: (maxBytes?: number) => Promise<unknown>
}
type Routes = { [K in keyof Api]: (input: Input<K>) => ApiResponse<K> | Promise<ApiResponse<K>> }
const offset = z.coerce.number().int().nonnegative().catch(0)
const limit = (fallback: number, max: number) => z.coerce.number().int().positive().catch(fallback).transform(value => Math.min(max, value))
const TicketsQuery = z.object({ state: z.enum(TICKET_FILTERS).catch('open'), offset, limit: limit(20, 1000) })
const ThreadsQuery = z.object({ filter: z.enum(THREAD_FILTERS).catch('subscribed'), offset, limit: limit(20, 1000) })
const ThreadQuery = z.object({ limit: limit(50, 100), before: z.string().optional(), around: z.string().optional() })
const DecisionsQuery = z.object({ kind: z.string().default(''), window: z.literal('24h').optional().catch(undefined), offset,
  limit: limit(30, 200) })
const count = z.coerce.number().int().nonnegative()
const PromptsQuery = z.object({ revision: count.optional(), offset: count.default(0) })
const AuditQuery = z.object({ limit: limit(1000, 10_000) })
/** A panel filter over the layered memory; an unknown scope is a bad request rather than a silent full listing. */
const MemoryQuery = z.object({ role: z.string().trim().max(64).optional(),
  scope: z.enum(['working', 'episodic', 'semantic']).optional(), q: z.string().trim().max(200).optional() })
const SourceBlock = z.templateLiteral(['source:', z.string().regex(/^[a-z][a-z0-9-]*$/)])
const SettingsBlockSchema = z.union([z.enum(['policy', 'eval', 'executor', 'chatRouter']), SourceBlock])
const SaveRequest = z.object({ value: z.unknown(), revision: z.number().int().nonnegative() })

function routes(runtime: HttpHost): Routes {
  const { store } = runtime
  const ticket = (id: string) => { if (!store.tickets.get(id)) throw new RouteError(404, 'Ticket not found'); return id }
  const promptBody = (input: { body: (maxBytes?: number) => Promise<unknown> }) => input.body(4 * runtime.machine.promptMaxChars.get() + 4096)
  return {
    'GET state': () => stateView(runtime),
    'GET overview': () => overview(views(runtime), runtime.health, policyVersion(store.settings()),
      executorLoad(store, runtime.executor.activeCount()), runtime.setupProblem ?? runtime.feishuProblem),
    'GET search': ({ query }) => search(views(runtime), query.q ?? '', runtime.sourceLinks),
    'GET sources': () => sourcesStatus(views(runtime), runtime.health, setupState(runtime)),
    'GET settings': () => settingsView(store, runtime.sources, runtime.health, setupState(runtime), runtime.machine.stateDir),
    'POST sources/:id/labels': ({ params }) => runtime.settings.refreshLabels(params.id),
    'POST sources/:id/test': ({ params }) => runtime.settings.probeSource(params.id),
    'GET threads': ({ query }) => {
      const { filter, offset, limit } = ThreadsQuery.parse(query)
      return threadList(views(runtime), filter, offset, limit)
    },
    'GET threads/:key': ({ params, query }) => {
      const { limit, before, around } = ThreadQuery.parse(query)
      const detail = threadDetail(views(runtime), params.key, before, limit, around)
      if (!detail) throw new RouteError(404, 'Thread not found')
      return detail
    },
    'POST threads/:key/unsubscribe': async ({ params }) => {
      const removed = runtime.engine.unsubscribe(params.key)
      return { removed, thread: params.key, context_delivery: await runtime.sessions.delivery(`subscription:${params.key}`) }
    },
    'POST triggers/:id/requeue': ({ params }) => {
      const queued = runtime.engine.reevaluate(params.id)
      runtime.requestPass()
      return { queued }
    },
    'GET decisions': ({ query }) => {
      const { kind, window, offset, limit } = DecisionsQuery.parse(query)
      const since = window ? new Date(Date.now() - 86_400_000).toISOString() : ''
      return decisionList(views(runtime), kind.split(',').filter(Boolean), offset, limit, since)
    },
    'POST decisions/:id/dismiss': ({ params }) => { runtime.engine.dismiss(params.id); return { dismissed: true } },
    'GET tickets': ({ query }) => {
      const { state, offset, limit } = TicketsQuery.parse(query)
      return ticketList(views(runtime), state, offset, limit)
    },
    'GET tickets/board': () => ticketBoard(views(runtime)),
    'GET workforce': () => workforce(store, runtime.teamAvailable()),
    'GET skills': () => runtime.skillCatalog(),
    'GET skills/:name': ({ params }) => {
      const detail = skillDetail(params.name)
      if (!detail) throw new RouteError(404, 'Skill not found')
      return detail
    },
    'POST skills/import': async ({ actor, body }) => {
      const request = z.object({
        folder: z.string().trim().max(120).optional(),
        files: z.array(z.object({ path: z.string().trim().min(1).max(240), content: z.string().max(12_000_000) })).min(1).max(400),
        overwrite: z.boolean().optional(),
      }).strict().parse(await body(36 * 1024 * 1024))
      runtime.governance.snapshot(actor, `import skill ${request.folder ?? '(folder)'}`)
      try {
        const imported = installSkillPackage(request)
        runtime.governance.audit({ kind: 'config', actor, action: 'import-skill', detail: imported.name })
        return { imported, catalog: await runtime.skillCatalog() }
      } catch (error) {
        if (error instanceof SkillImportError) throw new RouteError(error.status, error.message)
        throw error
      }
    },
    // Fill the employee library so every role in the catalog owns one seat. A missing role is instantiated from its
    // role definition (charter, skills, tools, profile); a seat that already occupies the role is reused, never copied.
    'POST workforce/roles': ({ actor }) => {
      // Snapshot before the write, not after: if the fill aborts, the previous state is still restorable and the
      // failure is visible in the audit instead of silently leaving half a roster.
      runtime.governance.snapshot(actor ?? 'Admin', 'staff all roles (preflight)')
      let created: ReturnType<typeof ensureProjectWorkforce>
      try {
        created = ensureProjectWorkforce(store, [...PROJECT_ROLE_IDS])
      } catch (error) {
        runtime.governance.audit({ kind: 'system', actor: actor ?? 'Admin', action: 'workforce-staff-failed',
          detail: `补齐岗位库失败：${String(error instanceof Error ? error.message : error).slice(0, 300)}` })
        throw error
      }
      // Staffing changes are configuration: keep a restorable snapshot and an audit line, like every other edit.
      runtime.governance.snapshot(actor ?? 'Admin', `staff all roles (+${created.length})`)
      runtime.governance.audit({ kind: 'system', actor: actor ?? 'Admin', action: 'workforce-staff',
        detail: `补齐岗位库：新建 ${created.length} 个座位${created.length ? `（${created.map(waker => waker.name).join('、')}）` : ''}` })
      return { created: created.map(waker => waker.name), seats: workforce(store, runtime.teamAvailable()).wakers.length }
    },
    'GET governance': ({ actor }) => runtime.governanceView(actor),
    'GET github/repositories': () => runtime.listGitHubRepositories(),
    'POST governance/projects/staffing': async ({ body }) => {
      const request = z.object({ requirement: z.string().trim().min(1).max(2000),
        title: z.string().trim().max(80).optional(), type: z.enum(['feature', 'bugfix', 'architecture', 'ui', 'release', 'security']).optional(),
        risk: z.enum(['low', 'medium', 'high']).optional(),
        pinnedWakerIds: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
        executionOrder: z.array(z.enum(PROJECT_ROLE_IDS)).min(1).max(21).optional(),
        executionOrderReason: z.string().trim().max(400).optional() }).strict().parse(await body())
      return runtime.proposeStaffing(request)
    },
    'POST governance/projects': async ({ actor, body }) => {
      const request = z.object({ requirement: z.string().trim().min(1).max(2000),
        title: z.string().trim().max(80).optional(), type: z.enum(['feature', 'bugfix', 'architecture', 'ui', 'release', 'security']).optional(),
        risk: z.enum(['low', 'medium', 'high']).optional(), repository: z.string().trim().max(300).optional(),
        pinnedWakerIds: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
        staffing: z.object({ source: z.enum(['model', 'rules']),
          model: z.string().trim().max(120).nullish().transform(value => value ?? undefined),
          rationale: z.string().trim().max(800).nullish().transform(value => value ?? undefined),
          roles: z.array(z.enum(PROJECT_ROLE_IDS)).min(1),
          executionOrder: z.array(z.enum(PROJECT_ROLE_IDS)).min(1).max(21).optional(),
          executionOrderReason: z.string().trim().max(400).optional(),
          assignments: z.array(z.object({ role: z.enum(PROJECT_ROLE_IDS),
            wakerId: z.string().trim().min(1).max(64) }).strict()).min(1) })
          .strict().optional(),
        // Two-stage staffing: create with `brief` and no team, let the product manager write the brief, then let the
        // project-manager model decide head-count from that brief. The alternative — deciding seats before the document
        // exists — guesses at work nobody has described yet.
        staffingStage: z.literal('brief').optional(),
        maxParallel: z.literal(1).optional(), requiredApprovals: z.number().int().min(1).max(3).optional(),
        // The panel sends the verification block whenever it creates a project. Accepting only the old subset made every
        // panel create fail with "Unrecognized key: verification", so the first screen could not create anything.
        verification: z.object({ enforced: z.boolean().optional(),
          mode: z.enum(['auto', 'single-model', 'multi-model']).optional(),
          minReviewerModels: z.number().int().min(1).max(4).optional(),
          reviewPasses: z.union([z.literal(1), z.literal(2)]).optional(),
          required: z.array(z.enum(VERIFICATION_CHECK_KINDS)).optional(),
          maxDiffLines: z.number().int().min(10).max(2000).optional(),
          maxReviewDiffLines: z.number().int().min(100).max(60000).optional(),
          mutationThreshold: z.number().min(0).max(100).optional(),
          maxContextFiles: z.number().int().min(0).max(40).optional(),
          maxContextChars: z.number().int().min(20_000).max(400_000).optional(),
          sastBaseline: z.string().trim().max(300).optional(),
          confidenceThreshold: z.number().min(0).max(100).optional(),
          maxReviewTokens: z.number().int().min(0).max(10_000_000).optional(),
          maxReviewMinutes: z.number().min(0).max(240).optional(),
          rules: z.array(z.object({ path: z.string().trim().max(300).optional(), text: z.string().trim().min(1).max(1_000) })
            .strict()).optional(),
          knownNonIssues: z.array(z.object({ path: z.string().trim().min(1).max(300), issue: z.string().trim().max(200).optional(),
            reason: z.string().trim().max(500).optional() }).strict()).optional(),
          allowRiskAcceptance: z.boolean().optional() }).strict().optional(),
        intake: z.object({ source: z.enum(['manual', 'github-issue', 'github-pr', 'feishu']),
          ref: z.string().trim().max(200).optional(), url: z.string().trim().max(500).optional() }).strict().optional() }).strict().parse(await body())
      return runtime.createProject(request, actor)
    },
    'POST governance/projects/intake/github-issue': async ({ actor, body }) => {
      const request = z.object({ url: z.string().trim().url().max(500) }).strict().parse(await body())
      return runtime.createProjectFromGitHubIssue(request.url, actor)
    },
    'POST governance/projects/intake/:source': async ({ actor, params, body }) => {
      const source = z.enum(['jira', 'linear']).parse(params.source)
      const request = await body()
      return runtime.createProjectFromExternal(source, request, actor)
    },
    'POST governance/projects/:id/intake/refresh': async ({ actor, params }) => runtime.refreshProjectIntake(params.id, actor),
    'POST governance/projects/:id/integration/retry': async ({ actor, params }) => runtime.retryProjectIntegration(params.id, actor),
    'POST governance/programs': async ({ actor, body }) => {
      const request = z.object({ title: z.string().trim().min(1).max(80), mode: z.enum(['sequential', 'parallel']),
        targets: z.array(z.object({ repository: z.string().trim().min(1).max(300),
          requirement: z.string().trim().min(1).max(2000), title: z.string().trim().max(80).optional() }).strict()).min(2).max(12)
      }).strict().parse(await body())
      return runtime.createProgram(request, actor)
    },
    'POST governance/programs/:id/start': async ({ actor, params }) => runtime.startProgram(params.id, actor),
    'POST governance/projects/:id/start': async ({ actor, params, body }) => {
      const raw = await body().catch(() => ({}))
      const request = z.object({ itemId: z.string().trim().min(1).max(64).optional() }).strict().parse(raw)
      // "Nothing to start" is a state, not a fault: the panel's run button is clicked precisely when somebody wonders
      // whether the relay is moving, and a 500 reads as a broken frame instead of "the baton is already out".
      try {
        return await runtime.startProject(params.id, request.itemId, actor)
      } catch (error) {
        if (error instanceof ProjectHoldError) return { started: false as const, reason: error.message }
        throw error
      }
    },
    'POST governance/projects/:id/team': async ({ actor, params, body }) => {
      // The whole role catalogue, not the old eight-seat subset: a delivery seat added after the brief has to be
      // assignable, and rejecting it here was why a project could never gain a project manager mid-flight.
      const request = z.object({ role: z.enum(PROJECT_ROLE_IDS),
        kind: z.enum(['waker', 'group']), profileId: z.string().trim().min(1).max(64) }).strict().parse(await body())
      return runtime.assignProjectRole(params.id, request.role, request.kind, request.profileId, actor)
    },
    // Retries the second staffing stage after the project-manager model failed or timed out; the brief is already done.
    'POST governance/projects/:id/staff': async ({ actor, params }) =>
      runtime.staffProject(params.id, actor),
    'POST governance/projects/:id/items/:itemId/reopen': async ({ actor, params, body }) => {
      const request = z.object({ reason: z.string().trim().min(1).max(500) }).strict().parse(await body())
      return runtime.reopenProjectItem(params.id, params.itemId, request.reason, actor)
    },
    'POST governance/projects/:id/pull-request/refresh': async ({ actor, params }) =>
      runtime.refreshProjectPullRequest(params.id, actor),
    'POST governance/projects/:id/pull-request': async ({ actor, params, body }) => {
      const request = z.object({ url: z.string().trim().url().max(500) }).strict().parse(await body())
      return runtime.attachProjectPullRequest(params.id, request.url, actor)
    },
    'POST governance/projects/:id/gates/:gateId': async ({ actor, params, body }) => {
      const gateId = z.enum(['design', 'security', 'code-review', 'qa', 'release']).parse(params.gateId)
      const request = z.object({ state: z.enum(['approved', 'denied']), evidence: z.string().trim().max(1200).optional() }).strict().parse(await body())
      return runtime.decideProjectGate(params.id, gateId, request.state, request.evidence ?? '', actor)
    },
    'POST governance/projects/:id/quality/run': async ({ actor, params, body }) => {
      const request = z.object({ commands: z.array(z.string().trim().min(1).max(500)).max(16).optional(),
        checks: z.array(z.object({ kind: z.string().trim().max(30).optional(), command: z.string().trim().min(1).max(500) }))
          .max(16).optional() }).strict().parse(await body())
      if (!request.commands?.length && !request.checks?.length) throw new Error('至少给一条质量检查命令')
      return runtime.runProjectQuality(params.id, request, actor)
    },
    'POST governance/projects/:id/defects/:defectId/prevention': async ({ actor, params, body }) => {
      const request = z.object({ rootCause: z.string().trim().min(1).max(600).optional(),
        regressionCase: z.string().trim().min(1).max(600).optional() }).strict().parse(await body())
      if (!request.rootCause && !request.regressionCase) throw new Error('至少要给根因或回归用例')
      return runtime.recordProjectDefectPrevention(params.id, params.defectId, request, actor)
    },
    'POST governance/projects/:id/defects/:defectId/defer': async ({ actor, params, body }) => {
      const request = z.object({ reason: z.string().trim().min(10).max(600) }).strict().parse(await body())
      return runtime.deferProjectDefect(params.id, params.defectId, request.reason, actor)
    },
    'POST governance/projects/:id/reviews/:pass': async ({ actor, params, body }) => {
      const pass = z.enum(['1', '2']).parse(params.pass) === '2' ? 2 : 1
      const request = z.object({ checklist: z.enum(['correctness', 'spec']).optional(), verdict: z.enum(['passed', 'failed']),
        summary: z.string().trim().min(1).max(1200), coverage: z.enum(['complete', 'partial']).optional(),
        tokens: z.number().int().min(0).optional(), durationMs: z.number().int().min(0).optional(),
        model: z.object({ provider: z.string().trim().min(1).max(80), model: z.string().trim().min(1).max(160),
          reasoningEffort: z.string().trim().min(1).max(40).optional(),
          family: z.string().trim().min(1).max(80).optional(),
          variant: z.string().trim().min(1).max(80).optional() }).strict().optional(),
        findings: z.array(z.object({ severity: z.enum(['critical', 'major', 'minor']), file: z.string().trim().min(1).max(300),
          line: z.number().int().positive().optional(), issue: z.string().trim().min(1).max(600),
          evidence: z.string().trim().max(600).optional(), suggestion: z.string().trim().max(600).optional(),
          confidence: z.number().min(0).max(100).optional(), rule: z.string().trim().max(200).optional(),
          resolved: z.boolean().optional() }).strict()).max(100).optional() }).strict().parse(await body())
      return runtime.recordReview(params.id, request as ReviewInput, pass, actor)
    },
    'POST governance/projects/:id/reviews/:pass/findings/:findingId': async ({ actor, params, body }) => {
      const pass = z.enum(['1', '2']).parse(params.pass) === '2' ? 2 : 1
      const request = z.object({ decision: z.enum(['open', 'resolved', 'ignored']),
        note: z.string().trim().max(400).optional() }).strict().parse(await body())
      return runtime.triageReviewFinding(params.id, pass, params.findingId, request.decision, request.note ?? '', actor)
    },
    'POST governance/projects/:id/pull-request/review-comments': async ({ actor, params, body }) => {
      const request = z.object({ pass: z.enum(['1', '2']).optional() }).strict().parse(await body())
      return runtime.postReviewComments(params.id, request.pass === '2' ? 2 : 1, actor)
    },
    'PUT governance/projects/:id/verification': async ({ actor, params, body }) => {
      const rule = z.object({ path: z.string().trim().max(200).optional(), text: z.string().trim().min(1).max(500) }).strict()
      const ignore = z.object({ path: z.string().trim().min(1).max(200), issue: z.string().trim().max(200).optional(),
        reason: z.string().trim().max(300).optional() }).strict()
      const request = z.object({ enforced: z.boolean().optional(), mode: z.enum(['auto', 'single-model', 'multi-model']).optional(),
        minReviewerModels: z.number().int().min(1).max(4).optional(), maxContextFiles: z.number().int().min(0).max(40).optional(),
        maxContextChars: z.number().int().min(20_000).max(400_000).optional(), rules: z.array(rule).max(20).optional(),
        knownNonIssues: z.array(ignore).max(50).optional(), confidenceThreshold: z.number().min(0).max(100).optional(),
        maxReviewTokens: z.number().int().min(0).max(10_000_000).optional(), maxReviewMinutes: z.number().int().min(0).max(240).optional(),
        reviewPasses: z.number().int().min(1).max(2).optional(), maxDiffLines: z.number().int().min(10).max(2000).optional(),
        maxReviewDiffLines: z.number().int().min(100).max(60000).optional(), sastBaseline: z.string().trim().max(300).optional(),
        mutationThreshold: z.number().min(0).max(100).optional(), requireHumanSignoff: z.boolean().optional(),
        allowRiskAcceptance: z.boolean().optional(), blindReview: z.boolean().optional(),
        required: z.array(z.enum(['typecheck', 'build', 'unit', 'integration', 'sast', 'secret', 'dependency', 'mutation',
          'property', 'differential', 'fuzz', 'formal'])).optional() }).strict().parse(await body())
      return runtime.updateVerification(params.id, request as Partial<VerificationPolicy>, actor)
    },
    'PUT governance/projects/:id/build': async ({ actor, params, body }) => {
      const request = z.object({ command: z.string().trim().max(500).optional(),
        timeoutMinutes: z.number().int().min(0).max(120).optional() }).strict().parse(await body())
      return runtime.updateBuild(params.id, request, actor)
    },
    'POST governance/projects/:id/risk-acceptance': async ({ actor, params, body }) => {
      const request = z.object({ reason: z.string().trim().min(10).max(600) }).strict().parse(await body())
      return runtime.acceptRisk(params.id, request.reason, actor)
    },
    'POST governance/projects/:id/release/run': async ({ actor, params, body }) => {
      const request = z.object({ environment: z.string().trim().max(80).optional(),
        commands: z.array(z.string().trim().min(1).max(500)).max(12).optional(),
        rollback: z.array(z.string().trim().min(1).max(500)).max(12).optional(),
        monitor: z.array(z.string().trim().min(1).max(500)).max(12).optional(),
        evidence: z.string().trim().min(1).max(1200) }).strict().parse(await body())
      return runtime.runProjectRelease(params.id, request, actor)
    },
    'POST governance/projects/:id/release/rollback': async ({ actor, params, body }) => {
      const request = z.object({ evidence: z.string().trim().min(1).max(1200) }).strict().parse(await body())
      return runtime.rollbackProjectRelease(params.id, request.evidence, actor)
    },
    'POST governance/projects/:id/release': async ({ actor, params, body }) => {
      const request = z.object({ state: z.enum(['approved', 'denied']), evidence: z.string().trim().max(1200).optional() }).strict().parse(await body())
      return runtime.decideProjectRelease(params.id, request.state, actor, request.evidence ?? '')
    },
    'DELETE governance/projects/:id': ({ actor, params }) => runtime.cancelProject(params.id, actor),
    'POST governance/config/restore': async ({ actor, body }) => {
      const request = z.object({ revision: z.number().int().positive() }).strict().parse(await body())
      runtime.governance.restore(request.revision, actor)
      return { restored: request.revision }
    },
    'POST governance/approvals/:id': async ({ actor, params, body }) => {
      const request = z.object({ state: z.enum(['approved', 'denied']), note: z.string().trim().max(400).optional(),
        challenge: z.string().trim().min(4).max(32) }).strict().parse(await body())
      // A decision needs a person: the panel's own session (refused earlier, by HUMAN_ONLY) and the one-time code printed
      // on the card. A worker can send every header it likes but never sees the code, so it cannot sign off even if it
      // somehow held a session.
      // A denial without a reason cannot trigger a rework: it used to leave the card denied and skip the loop with
      // only an audit note. Refuse it at the boundary instead of accepting a silent denial.
      if (request.state === 'denied' && !request.note) throw new RouteError(400, '拒绝必须写明理由；没有理由就不会派返工，审批也不会生效')
      return runtime.governance.decideApproval(params.id, request.state, actor, request.note, request.challenge)
    },
    'GET governance/knowledge': ({ query }) => ({ items: runtime.governance.searchKnowledge(query.q ?? '') }),
    'POST governance/knowledge': async ({ body }) => {
      const request = z.object({ id: z.string().trim().min(1).optional(), title: z.string().trim().min(1).max(120),
        body: z.string().trim().max(8000), tags: z.array(z.string().trim().min(1).max(32)).max(12).optional() }).strict().parse(await body())
      return runtime.governance.saveKnowledge(request)
    },
    'POST governance/knowledge/:id/confirm': ({ actor, params }) => runtime.governance.confirmKnowledge(params.id, actor),
    'DELETE governance/knowledge/:id': ({ params }) => { runtime.governance.deleteKnowledge(params.id); return { deleted: params.id } },
    'GET governance/audit': ({ query }) => runtime.governance.auditExport(AuditQuery.parse(query).limit),
    'GET governance/alerts': ({ query }) => ({ items: runtime.governance.alerts(AuditQuery.parse(query).limit) }),
    'GET governance/memory': ({ query }) => runtime.memoryPanel(MemoryQuery.parse(query)),
    'DELETE governance/memory/:id': ({ params, actor }) => ({ removed: runtime.deleteMemory(params.id, actor) }),
    'POST governance/memory/prune': ({ actor }) => ({ removed: runtime.pruneMemory(actor) }),
    'POST governance/audit/reseal': ({ actor }) => runtime.governance.resealAudit(actor),
    'GET governance/metrics': () => runtime.governance.metricsText(),
    'GET governance/traces/:id': ({ params }) => ({ traceId: runtime.governance.trace(params.id)?.traceId ?? '',
      otlp: runtime.governance.otlpTrace(params.id) }),
    'POST governance/kill-switch': async ({ actor, body }) => {
      const request = z.object({ active: z.boolean(), reason: z.string().trim().max(240).optional() }).strict().parse(await body())
      return runtime.governance.setKillSwitch(request.active, request.reason ?? '', actor)
    },
    'PUT governance/policy': async ({ actor, body }) => {
      const Rule = z.object({ id: z.string().trim().min(1).max(64), effect: z.enum(['allow', 'deny', 'approval']),
        tools: z.array(z.string().trim().min(1).max(48)).max(24).optional(), match: z.string().max(300).optional(),
        path: z.string().max(300).optional(), domain: z.string().max(300).optional(), workspaceOnly: z.boolean().optional(),
        reason: z.string().trim().min(1).max(240), enabled: z.boolean().optional() }).strict()
      const request = z.object({ rules: z.array(Rule).max(64) }).strict().parse(await body())
      return runtime.governance.savePolicy(request.rules, actor)
    },
    'POST governance/agents/sweep': () => ({ swept: runtime.governance.sweepAgents().length }),
    'POST governance/agents/:id/retire': async ({ body, params }) => {
      const request = z.object({ reason: z.string().trim().max(200).optional() }).strict().parse(await body())
      const record = runtime.governance.retireAgent(params.id, request.reason || 'retired by operator')
      return { id: params.id, status: record?.status ?? 'missing' }
    },
    'POST governance/merge/:id/check': ({ params }) => runtime.mergeCheck(params.id, { raise: false }),
    'POST governance/merge/:id': ({ actor, params }) => runtime.mergeTicket(params.id, actor),
    'POST governance/merge/:id/revert': ({ actor, params }) => runtime.revertMerge(params.id, actor),
    'POST governance/eval/from-ticket/:id': ({ actor, params }) => ({ id: runtime.saveEvalFromTicket(params.id, actor).id }),
    'POST governance/eval/:id/run': ({ params }) => runtime.runEvalCase(params.id),
    'POST governance/eval/:id/promote': ({ actor, params }) => runtime.governance.promoteEval(params.id, actor),
    'DELETE governance/eval/:id': ({ params }) => { runtime.governance.deleteEval(params.id); return { deleted: params.id } },
    'POST workforce/wakers': async ({ actor, body }) => {
      const request = z.object({ id: z.string().trim().min(1).optional(), draft: z.unknown() }).strict().parse(await body())
      runtime.governance.snapshot(actor, `save Waker ${request.id ?? '(new)'}`)
      const saved = saveWaker(store, request.draft as never, request.id)
      runtime.governance.audit({ kind: 'config', actor, action: 'save-waker', detail: `${saved.id} ${saved.name} / ${saved.role}` })
      return workforce(store, runtime.teamAvailable())
    },
    'DELETE workforce/wakers/:id': ({ actor, params }) => {
      runtime.governance.snapshot(actor, `delete Waker ${params.id}`)
      deleteWaker(store, params.id)
      runtime.governance.audit({ kind: 'config', actor, action: 'delete-waker', detail: params.id })
      return workforce(store, runtime.teamAvailable())
    },
    'POST workforce/permissions': async ({ actor, body }) => {
      const request = z.object({ id: z.string().trim().min(1).optional(), draft: z.unknown() }).strict().parse(await body())
      runtime.governance.snapshot(actor, `save permission preset ${request.id ?? '(new)'}`)
      const saved = savePermissionPreset(store, request.draft as never, request.id)
      runtime.governance.audit({ kind: 'config', actor, action: 'save-permission-preset',
        detail: `${saved.id} ${saved.name} / ${saved.tools.length} tools` })
      return { preset: saved, presets: listPermissionPresets(store) }
    },
    'DELETE workforce/permissions/:id': ({ actor, params }) => {
      runtime.governance.snapshot(actor, `delete permission preset ${params.id}`)
      deletePermissionPreset(store, params.id)
      runtime.governance.audit({ kind: 'config', actor, action: 'delete-permission-preset', detail: params.id })
      return { deleted: params.id, presets: listPermissionPresets(store) }
    },
    'POST workforce/groups': async ({ actor, body }) => {
      const request = z.object({ id: z.string().trim().min(1).optional(), draft: z.unknown() }).strict().parse(await body())
      runtime.governance.snapshot(actor, `save group ${request.id ?? '(new)'}`)
      const saved = saveGroup(store, request.draft as never, request.id)
      runtime.governance.audit({ kind: 'config', actor, action: 'save-group', detail: `${saved.id} ${saved.name}` })
      return workforce(store, runtime.teamAvailable())
    },
    'DELETE workforce/groups/:id': ({ actor, params }) => {
      runtime.governance.snapshot(actor, `delete group ${params.id}`)
      deleteGroup(store, params.id)
      runtime.governance.audit({ kind: 'config', actor, action: 'delete-group', detail: params.id })
      return workforce(store, runtime.teamAvailable())
    },
    'POST workforce/fallback': async ({ actor, body }) => {
      const request = z.object({ kind: z.enum(['waker', 'group']).optional(), id: z.string().trim().min(1).optional() })
        .strict().parse(await body())
      if ((request.kind === undefined) !== (request.id === undefined)) throw new RouteError(400, 'Both kind and id, or neither, are required')
      runtime.governance.snapshot(actor, 'set fallback')
      setFallback(store, request.kind, request.id)
      runtime.governance.audit({ kind: 'config', actor, action: 'set-fallback', detail: request.id ?? 'none' })
      return workforce(store, runtime.teamAvailable())
    },
    'GET tickets/:id': ({ params }) => ticketPage(runtime, params.id),
    'GET tickets/:id/review': ({ params }) => {
      if (!runtime.store.tickets.get(params.id)) throw new RouteError(404, 'Ticket not found')
      const review = runtime.store.get(KV.chat.review(params.id))
      if (!review) throw new RouteError(404, 'No diff review for this ticket yet')
      return review
    },
    'POST tickets/:id/followup': async ({ params, body }) => {
      const { text } = z.object({ text: z.string().trim().min(1).max(4000) }).strict().parse(await body())
      if (!runtime.store.tickets.get(params.id)) throw new RouteError(404, 'Ticket not found')
      return runtime.followUpFromPanel(params.id, text)
    },
    'POST tickets/:id/retry': ({ params }) => { const id = ticket(params.id); runtime.engine.retryTicket(id); return { retried: true } },
    'POST tickets/:id/stop': ({ params }) => { const id = ticket(params.id); runtime.engine.stopTicket(id); return { stopped: true } },
    'POST executor/pause': async ({ body }) => runtime.settings.pause(z.object({ paused: z.boolean() }).parse(await body()).paused, 'panel'),
    'PUT settings/:block': async ({ actor, params, body }) => {
      const block = SettingsBlockSchema.parse(params.block)
      const known = !block.startsWith('source:') || runtime.sources.instances().some(instance => `source:${instance.id}` === block)
      if (!known) throw new RouteError(404, 'Source not found')
      const request = SaveRequest.parse(await body())
      return runtime.settings.save(block, request.value, request.revision, 'panel')
    },
    'GET policy/history': () => policyHistory(store, runtime.sources, policyVersion(store.settings())),
    'POST policy-sync/:id': async ({ params }) => ({ policy: await runtime.settings.sync(params.id) }),
    'POST setup/check': () => { runtime.checkSetup(); return { restarting: true } },
    'GET models': () => runtime.models(),
    'GET prompts': ({ query }) => { const { revision, offset } = PromptsQuery.parse(query); return promptsView(runtime, revision, offset) },
    'PUT prompts': async input => {
      const request = z.object({ config: z.unknown(), baseRevision: z.number().int().nonnegative() }).parse(await promptBody(input))
      return savePrompts(runtime, request.config, request.baseRevision, 'panel')
    },
    'POST prompts/preview': async input => runtime.prompts.preview(await promptBody(input)),
  }
}
function decoded(segment: string): string {
  try { return decodeURIComponent(segment) } catch { throw new RouteError(400, 'A path segment has a malformed escape') }
}
/**
 * Routes whose body is a person's verdict rather than an operation a program may perform: a gate, a release, a review
 * triage, a risk acceptance, the brake, the policy that decides what needs a person at all, or a config rollback.
 * They need this service run's panel cookie, which only a browser on this machine holds. A token plus the two management
 * headers are copyable by any process, so a token alone must not sign off work — otherwise whatever sits in the
 * sandbox could clear its own gates and the gate would only be decoration.
 */
const HUMAN_ONLY = new Set([
  'POST governance/approvals/:id',
  'POST governance/projects/:id/gates/:gateId',
  'POST governance/projects/:id/release',
  'POST governance/projects/:id/release/run',
  'POST governance/projects/:id/release/rollback',
  'POST governance/projects/:id/reviews/:pass/findings/:findingId',
  'POST governance/projects/:id/risk-acceptance',
  'POST governance/config/restore',
  'POST governance/kill-switch',
  'PUT governance/policy',
])
function match(table: Routes, method: string, segments: string[]) {
  for (const [route, run] of Object.entries(table)) {
    const [verb, path] = route.split(' ') as [string, string]
    const pattern = path.split('/')
    const fits = pattern.length === segments.length && pattern.every((part, index) => part.startsWith(':') || part === segments[index])
    if (verb !== method || !fits) continue
    const params: Record<string, string> = {}
    pattern.forEach((part, index) => { if (part.startsWith(':')) params[part.slice(1)] = decoded(segments[index]!) })
    return { run: run as (input: Input<keyof Api>) => unknown, params, pattern: route }
  }
  return undefined
}
export function registerHttp(ctx: Context, runtime: HttpHost): () => void {
  if (ctx.webServer.host !== '127.0.0.1') throw new Error('Orchestrator management requires a loopback Web server')
  const table = routes(runtime)
  /** One panel session per service start: a browser keeps it as an HttpOnly cookie, a worker's shell tool never gets one. */
  const panelSession = randomUUID().replace(/-/g, '')
  const PANEL_COOKIE = 'dsh_panel'
  const disposers = [
    // Screenshots an approver must look at: a plain <img> cannot send the management header, so this read-only route is
    // reachable from the loopback panel and serves only paths a worker already submitted for that ticket.
    ctx.webServer.register({ kind: 'prefix', path: '/orchestrator/evidence', handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const parts = url.pathname.slice('/orchestrator/evidence/'.length).split('/')
      if (req.method !== 'GET' || parts.length !== 2) { res.writeHead(404); res.end(); return }
      const record = runtime.governance.screenshots(decoded(parts[0]!))
      const key = decoded(parts[1]!)
      // Numeric keys keep the old /evidence/{ticket}/{index} links working. A file name is immutable: an approval card
      // keeps pointing at the screenshot it was approved against even after a rework replaces the current record.
      const image = /^\d+$/.test(key)
        ? record?.images[Number(key)]
        : record?.images.find(item => basename(item.path) === key)
      const immutable = !image && !/^\d+$/.test(key)
        && /^[A-Za-z0-9_.-]+$/.test(key) && key !== '.' && key !== '..' && basename(key) === key
        ? join(runtime.machine.stateDir, 'screenshots', decoded(parts[0]!).replace(/[^A-Za-z0-9_.-]/g, '_'), key)
        : undefined
      const path = image?.path ?? immutable
      const mime = path ? screenshotMime(path) : undefined
      if (!path || !mime) { res.writeHead(404); res.end(); return }
      try {
        const body = readFileSync(path)
        res.writeHead(200, { 'content-type': mime, 'content-length': String(body.length), 'cache-control': 'no-store',
          'x-content-type-options': 'nosniff' })
        res.end(body)
      } catch { res.writeHead(404); res.end() }
    } }),
    ctx.webServer.register({ kind: 'prefix', path: '/orchestrator', handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (!url.pathname.startsWith('/orchestrator/api/')) { res.writeHead(404); res.end(); return }
      if (!sameOrigin(req, ctx.webServer.port)) { json(res, 403, { error: 'Same-origin management request required' }); return }
      try {
        await runtime.ready
        const route = match(table, req.method ?? 'GET', url.pathname.slice('/orchestrator/api/'.length).split('/'))
        if (!route) throw new RouteError(404, 'Unknown operation')
        const query = Object.fromEntries(url.searchParams)
        const rawActor = req.headers['x-orchestrator-actor']
        const actor = typeof rawActor === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,63}$/.test(rawActor.trim()) ? rawActor.trim() : 'panel'
        // A person's browser proves itself with the HttpOnly cookie this service run handed out; a worker's curl has the
        // header but not the cookie, so a decision it sends is refused before any approval bookkeeping happens.
        const cookie = String(req.headers.cookie ?? '').split(';').map(part => part.trim())
          .find(part => part.startsWith(`${PANEL_COOKIE}=`))?.slice(PANEL_COOKIE.length + 1) ?? ''
        const human = cookie === panelSession
        // A verdict on a gate, a release, a risk, or the brake itself is a person's signature, not a program's operation.
        // The shared token and the two management headers are copyable by any process; this run's panel cookie is not,
        // so a sandboxed worker holding a token still cannot clear its own gates. The refusal is audited as `high`.
        if (HUMAN_ONLY.has(route.pattern) && !human) {
          runtime.governance.audit({ kind: 'approval', actor, action: 'endpoint-refused',
            detail: `${route.pattern.slice(route.pattern.indexOf(' ') + 1)}: a decision arrived without a panel session and was refused` })
          throw new RouteError(403, '这项决定必须由人在本机面板上确认：这次请求没有面板会话，程序不能代替人批准')
        }
        // The first request of a panel page carries no cookie yet, so this is where a browser gets one. A response double
        // that only records a status and a body has no header surface, hence the conditional write.
        if (!cookie && typeof res.setHeader === 'function')
          res.setHeader('set-cookie', `${PANEL_COOKIE}=${panelSession}; Path=/orchestrator; HttpOnly; SameSite=Strict; Max-Age=86400`)
        json(res, 200, await route.run({ params: route.params as never, query, actor, human, body: maxBytes => readBody(req, maxBytes) }))
      } catch (error) { json(res, ...failure(error)) }
    } })]
  return () => { for (const dispose of disposers) dispose() }
}
