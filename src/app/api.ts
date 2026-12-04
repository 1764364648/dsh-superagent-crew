/** Type-only management API contract between the web panel and host routes, imported by the panel without bundling host code. */
import type { ModelCatalog } from '@deepseek-ai/dsh-api-session-controller/types'
import type { ChatReviewRecord } from './chat-review.ts'
import type { PromptConfig, Prompts } from './prompts.ts'
import type { PromptsView, StateView, TicketPageView } from './http.ts'
import type { HistoryView } from './settings-history.ts'
import type { OverviewView } from './views/overview.ts'
import type { SettingsView } from './views/settings.ts'
import type { SourceStatusView } from './views/sources.ts'
import type { DecisionListView, SearchView, ThreadDetailView, ThreadListView } from './views/threads.ts'
import type { TicketBoardView, TicketListView } from './views/tickets.ts'
import type { WorkforceView } from './views/workforce.ts'
import type { PermissionPreset } from './wakers.ts'
import type { ImportedSkill, SkillImportRequest } from './skill-import.ts'
import type { SkillCatalogView, SkillDetailView } from './views/skills.ts'
import type { GovernanceView } from './views/governance.ts'
import type { Approval, AuditExport, EvalCase } from './governance.ts'
import type { Project, ProjectPlanInput, ProjectRoleId, ProjectStaffing } from './projects.ts'
import type { Localized } from '../sources/kind.ts'

export const TICKET_FILTERS = ['open', 'person', 'working', 'idle', 'ended'] as const
export const THREAD_FILTERS = ['subscribed', 'evaluating', 'recent', 'all'] as const
export type TicketFilter = typeof TICKET_FILTERS[number]
export type ThreadFilter = typeof THREAD_FILTERS[number]
interface Paged { offset?: number; limit?: number }
/** Whether a context update was already injected into the main Session or is still pending delivery. */
type Delivery = 'injected' | 'pending'

export interface Api {
  'GET state': { response: StateView }
  'GET overview': { response: OverviewView }
  'GET search': { query: { q: string }; response: SearchView }
  'GET sources': { response: SourceStatusView[] }
  'GET settings': { response: SettingsView }
  'POST sources/:id/labels': { response: { added: string[] } }
  'POST sources/:id/test': { response: { ok: boolean; detail: Localized | string } }
  'GET threads': { query?: Paged & { filter?: ThreadFilter }; response: ThreadListView }
  'GET threads/:key': { query?: { limit?: number; before?: string; around?: string }; response: ThreadDetailView }
  'POST threads/:key/unsubscribe': { response: { removed: boolean; thread: string; context_delivery: Delivery } }
  'POST triggers/:id/requeue': { response: { queued: boolean } }
  'GET decisions': { query?: Paged & { kind?: string; window?: '24h' }; response: DecisionListView }
  'POST decisions/:id/dismiss': { response: { dismissed: true } }
  'GET tickets': { query?: Paged & { state?: TicketFilter }; response: TicketListView }
  'GET tickets/board': { response: TicketBoardView }
  'GET workforce': { response: WorkforceView }
  'GET skills': { response: SkillCatalogView }
  'GET skills/:name': { response: SkillDetailView }
  'POST skills/import': { body: SkillImportRequest; response: { imported: ImportedSkill; catalog: SkillCatalogView } }
  'POST workforce/roles': { body: Record<string, never>; response: { created: string[]; seats: number } }
  'GET governance': { response: GovernanceView }
  'GET github/repositories': { response: { nameWithOwner: string; private: boolean; defaultBranch: string }[] }
  'POST governance/projects/staffing': { body: Pick<ProjectPlanInput, 'requirement' | 'title' | 'type' | 'risk' | 'pinnedWakerIds'>;
    response: ProjectStaffing }
  'POST governance/projects': { body: ProjectPlanInput; response: Project }
  'POST governance/projects/intake/github-issue': { body: { url: string }; response: Project }
  'POST governance/projects/intake/:source': { body: { ref?: string; title?: string; description?: string; url?: string; repository?: string } | Record<string, unknown>; response: Project }
  'POST governance/programs': { body: { title: string; mode: 'sequential' | 'parallel'
    targets: { repository: string; requirement: string; title?: string }[] }; response: Project[] }
  'POST governance/programs/:id/start': { body: Record<string, never>; response: Project[] }
  'POST governance/projects/:id/start': { body: { itemId?: string }; response: Project | { started: false; reason: string } }
  'POST governance/projects/:id/team': { body: { role: ProjectRoleId; kind: 'waker' | 'group'; profileId: string }; response: Project }
  'POST governance/projects/:id/staff': { body: Record<string, never>; response: Project }
  'POST governance/projects/:id/items/:itemId/reopen': { body: { reason: string }; response: Project }
  'POST governance/projects/:id/pull-request': { body: { url: string }; response: Project }
  'POST governance/projects/:id/pull-request/refresh': { body: Record<string, never>; response: Project }
  'POST governance/projects/:id/gates/:gateId': { body: { state: 'approved' | 'denied'; evidence?: string }; response: Project }
  'POST governance/projects/:id/reviews/:pass': { body: { checklist?: 'correctness' | 'spec'; verdict: 'passed' | 'failed'; summary: string
    coverage?: 'complete' | 'partial'; tokens?: number; durationMs?: number
    model?: { provider: string; model: string; reasoningEffort?: string; family?: string; variant?: string }
    findings?: { severity: 'critical' | 'major' | 'minor'; file: string; line?: number; issue: string
      evidence?: string; suggestion?: string; confidence?: number; rule?: string; resolved?: boolean }[] }; response: Project }
  'POST governance/projects/:id/reviews/:pass/findings/:findingId': { body: { decision: 'open' | 'resolved' | 'ignored'; note?: string }; response: Project }
  'POST governance/projects/:id/pull-request/review-comments': { body: { pass?: '1' | '2' }; response: Project & { posted?: { summary: boolean; inline: number; errors: string[] } } }
  'PUT governance/projects/:id/verification': { body: { enforced?: boolean; mode?: 'auto' | 'single-model' | 'multi-model'
    minReviewerModels?: number; maxContextFiles?: number; maxContextChars?: number
    rules?: { path?: string; text: string }[]; knownNonIssues?: { path: string; issue?: string; reason?: string }[]
    confidenceThreshold?: number; maxReviewTokens?: number; maxReviewMinutes?: number; reviewPasses?: 1 | 2
    maxDiffLines?: number; maxReviewDiffLines?: number; sastBaseline?: string
    mutationThreshold?: number; requireHumanSignoff?: boolean; allowRiskAcceptance?: boolean
    blindReview?: boolean; required?: string[] }; response: Project }
  'PUT governance/projects/:id/build': { body: { command?: string; timeoutMinutes?: number }; response: Project }
  'POST governance/projects/:id/risk-acceptance': { body: { reason: string }; response: Project }
  'POST governance/projects/:id/release': { body: { state: 'approved' | 'denied'; evidence?: string }; response: Project }
  'POST governance/projects/:id/release/run': { body: { environment?: string; commands?: string[]; rollback?: string[]; monitor?: string[]; evidence: string }; response: Project }
  'POST governance/projects/:id/release/rollback': { body: { evidence: string }; response: Project }
  'POST governance/projects/:id/quality/run': { body: { commands?: string[]; checks?: { kind?: string; command: string }[] }; response: Project }
  'POST governance/projects/:id/defects/:defectId/prevention': { body: { rootCause?: string; regressionCase?: string }; response: Project }
  'POST governance/projects/:id/defects/:defectId/defer': { body: { reason: string }; response: Project }
  'POST governance/projects/:id/intake/refresh': { body: Record<string, never>; response: Project }
  'POST governance/projects/:id/integration/retry': { body: Record<string, never>; response: Project }
  'DELETE governance/projects/:id': { response: Project }
  'POST governance/config/restore': { body: { revision: number }; response: { restored: number } }
  'POST governance/approvals/:id': { body: { state: 'approved' | 'denied'; note?: string; challenge: string }; response: Approval }
  'GET governance/knowledge': { query?: { q?: string }; response: { items: GovernanceView['capabilities']['knowledge'] } }
  'POST governance/knowledge': { body: { id?: string; title: string; body: string; tags?: string[] };
    response: GovernanceView['capabilities']['knowledge'][number] }
  'POST governance/knowledge/:id/confirm': { response: GovernanceView['capabilities']['knowledge'][number] }
  'DELETE governance/knowledge/:id': { response: { deleted: string } }
  'GET governance/audit': { query?: { limit?: string }; response: AuditExport }
  'GET governance/alerts': { query?: { limit?: string }; response: { items: AuditExport['events'] } }
  'GET governance/memory': { query?: { role?: string; scope?: string; q?: string }; response: GovernanceView['memory'] }
  'DELETE governance/memory/:id': { response: { removed: boolean } }
  'POST governance/memory/prune': { response: { removed: number } }
  'POST governance/audit/reseal': { response: { sealed: number } }
  'POST governance/agents/sweep': { response: { swept: number } }
  'POST governance/agents/:id/retire': { body: { reason?: string }; response: { id: string; status: string } }
  'PUT governance/policy': { body: { rules: GovernanceView['policy']['rules'] }; response: GovernanceView['policy'] }
  'POST governance/kill-switch': { body: { active: boolean; reason?: string }; response: GovernanceView['killSwitch'] }
  'GET governance/metrics': { response: string }
  'GET governance/traces/:id': { response: { traceId: string; otlp: Record<string, unknown> } }
  'POST governance/merge/:id/check': { response: { allowed: boolean; checks: { key: string; label: string; ok: boolean; detail: string }[] } }
  'POST governance/merge/:id': { response: { ticket: string; mergeCommit: string } }
  'POST governance/merge/:id/revert': { response: { ticket: string; revertedAt?: string } }
  'POST governance/eval/from-ticket/:id': { response: { id: string } }
  'POST governance/eval/:id/run': { response: { caseId: string; ticketId: string } }
  'POST governance/eval/:id/promote': { response: EvalCase }
  'DELETE governance/eval/:id': { response: { deleted: string } }
  'POST workforce/wakers': { body: { id?: string; draft: unknown }; response: WorkforceView }
  'DELETE workforce/wakers/:id': { response: WorkforceView }
  'POST workforce/permissions': { body: { id?: string; draft: unknown }; response: { preset: PermissionPreset; presets: PermissionPreset[] } }
  'DELETE workforce/permissions/:id': { response: { deleted: string; presets: PermissionPreset[] } }
  'POST workforce/groups': { body: { id?: string; draft: unknown }; response: WorkforceView }
  'DELETE workforce/groups/:id': { response: WorkforceView }
  'POST workforce/fallback': { body: { kind?: 'waker' | 'group'; id?: string }; response: WorkforceView }
  'GET tickets/:id': { response: TicketPageView }
  'GET tickets/:id/review': { response: ChatReviewRecord }
  'POST tickets/:id/followup': { body: { text: string }; response: { ticket_id: string; attached: true; resumed: boolean } }
  'POST tickets/:id/retry': { response: { retried: true } }
  'POST tickets/:id/stop': { response: { stopped: true } }
  'POST executor/pause': { body: { paused: boolean }; response: { paused: boolean } }
  'PUT settings/:block': { body: { value: unknown; revision: number }; response: { revision: number; restarting: boolean } }
  'GET policy/history': { response: HistoryView }
  'POST policy-sync/:id': { response: { policy: unknown } }
  'POST setup/check': { response: { restarting: true } }
  'GET models': { response: ModelCatalog }
  'GET prompts': { query?: { revision?: number; offset?: number }; response: PromptsView }
  'PUT prompts': { body: { config: PromptConfig; baseRevision: number }; response: { revision: number; context_delivery: Delivery } }
  'POST prompts/preview': { body: PromptConfig; response: ReturnType<Prompts['preview']> }
}
type Path<K> = K extends `${string} ${infer P}` ? P : never
type Params<P> = P extends `${string}:${infer Name}/${infer Rest}` ? Record<Name, string> & Params<Rest>
  : P extends `${string}:${infer Name}` ? Record<Name, string> : unknown
export type RouteParams<K extends keyof Api> = Params<Path<K>>
export type ApiRequest<K extends keyof Api> = RouteParams<K> & Omit<Api[K], 'response'>
export type ApiResponse<K extends keyof Api> = Api[K]['response']
