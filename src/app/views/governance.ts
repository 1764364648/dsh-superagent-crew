/** Read projections for the governance page: diagnostics, scorecards, per-attempt evidence, approvals, audit, capability, flow, and eval. */
import type { ModelCatalog } from '@deepseek-ai/dsh-api-session-controller/types'
import { createHash } from 'node:crypto'
import type { Ticket } from '../../core/index.ts'
import { KV } from '../../kv.ts'
import type { Store } from '../store.ts'
import { screenshotRequirement } from '../evidence.ts'
import { listWakers } from '../wakers.ts'
import { listProjects, syncProjectGates, type Project } from '../projects.ts'
import type { AgentRecord, Approval, AuditEvent, ConfigSnapshot, EvalCase, EvalResult, FlowEvent, KillSwitch, KnowledgeEntry, MergeRecord, PolicyConfig, TokenUsage, TraceRecord } from '../governance.ts'
import { MEMORY_LAYERS, type MemoryLayer, type MemoryRecord } from '../memory.ts'
import { flowSkillHealth, flowSkillsFor, type FlowNodeKey, type FlowSkillHealth, type FlowSkillState } from '../flow-skills.ts'
import { EXECUTOR_TOOL_NAMES } from '../tools/executor.ts'

export interface DoctorCheck { id: string; area: string; status: 'ok' | 'warn' | 'error'; title: string; detail: string; fix?: string }
export interface DoctorReport { at: string; overall: 'ok' | 'warn' | 'error'; checks: DoctorCheck[] }
export interface ScoreRow {
  id: string; name: string; role: string; kind: 'waker' | 'group'
  assigned: number; working: number; completed: number; failed: number; dropped: number; stopped: number
  rework: number; firstPass: number; reviewPass: number
  tokens: number; cost: number; averageMinutes: number | null; lastAt?: string
  successRate: number; reworkRate: number; reviewPassRate: number; costPerSuccess: number | null
}
export interface AttemptView {
  id: string; index: number; state: string; startedAt?: string; endedAt?: string; durationMs: number | null
  tokens: number; cost: number
  report?: { state: string; summary: string; at: string }
  diff?: { stat: string; files: number; truncated: boolean; paths: string[]; patch: string; base?: string; head?: string }
  dirtyAtStart?: boolean; untracked?: string[]
}
export interface MergeCheck { key: string; label: string; ok: boolean; detail: string }
export interface AttemptTicket {
  ticketId: string; title: string; ended: boolean; attempts: AttemptView[]; tokens: number
  merge: { allowed: boolean; reason: string; branch: string; directory: string; checks: MergeCheck[];
    merged: boolean; mergeCommit?: string; revertedAt?: string }
}
export interface FlowNode { key: string; label: string; status: 'done' | 'active' | 'pending' | 'blocked'; at?: string; detail?: string
  skill?: string; skills?: string[]; skillState?: FlowSkillState }
export interface FlowView { ticketId: string; title: string; state: string; nodes: FlowNode[]; events: FlowEvent[]
  /** What the ticket was actually dispatched to load, resolved from its project item or role. */
  execution?: { node: FlowNodeKey; skills: string[] } }
export interface CapabilityView { skills: { name: string; owners: string[] }[]; tools: { name: string; owners: string[] }[]
  knowledge: KnowledgeEntry[]; memory: { id: string; name: string; role: string; memory: string }[] }
export interface EvalView extends EvalCase {
  baseline?: EvalResult
  last?: EvalResult
  regression: boolean
}
export interface TraceView { traceId: string; ticket: string; startedAt: string; spans: number; lastAt: string; status: 'ok' | 'error' }
export interface MemoryPanelView {
  at: string
  /** Rows the operator may read, delete or prune; the panel never widens a role's own memory permissions. */
  entries: { id: string; scope: MemoryLayer; role: string; ticket: string; text: string; source?: string; tags: string[]
    createdAt: string; expiresAt: string }[]
  layers: Record<MemoryLayer, number>
}
/** The operator's view of layered memory: live rows as they stand, and a count per layer. */
export function memoryPanelView(entries: readonly MemoryRecord[], now = new Date()): MemoryPanelView {
  return {
    at: now.toISOString(),
    entries: entries.map(item => ({ id: item.id, scope: item.scope, role: item.role, ticket: item.ticket,
      text: item.text, ...(item.source ? { source: item.source } : {}), tags: item.tags,
      createdAt: item.createdAt, expiresAt: item.expiresAt })),
    layers: Object.fromEntries(MEMORY_LAYERS.map(layer => [layer, entries.filter(item => item.scope === layer).length])) as Record<MemoryLayer, number>,
  }
}
export interface GovernanceView {
  at: string
  actor: string
  doctor: DoctorReport
  models: ModelCatalog
  circuits: { provider: string; failures: number; open: boolean }[]
  config: { revision: number; snapshots: ConfigSnapshot[] }
  scores: { rows: ScoreRow[]; totals: { assigned: number; completed: number; failed: number; dropped: number; stopped: number
    rework: number; tokens: number; cost: number; successRate: number; costPerSuccess: number | null } }
  attempts: AttemptTicket[]
  evals: EvalView[]
  approvals: Approval[]
  agents: AgentRecord[]
  policy: PolicyConfig
  traces: TraceView[]
  killSwitch: KillSwitch
  audit: AuditEvent[]
  /** The loud events alone — a browser attempt, a private fetch, a wrong code — so a page never buries them in the log. */
  alerts: AuditEvent[]
  auditIntegrity: { ok: boolean; checked: number; brokenAt?: number; reason?: string }
  capabilities: CapabilityView
  /** Layered memory: what each role wrote, how long it lives, and what the operator pruned. */
  memory: MemoryPanelView
  flows: FlowView[]
  /** Process-node skill packages, certified separately from the 21 role skills. */
  flowSkills: FlowSkillHealth
  projects: Project[]
  usage: { month: TokenUsage; ticketLimit: number; monthLimit: number; inputPrice: number; outputPrice: number }
}
const now = (): string => new Date().toISOString()
const minutes = (from: string, to: string): number => Math.max(0, (Date.parse(to) - Date.parse(from)) / 60_000)
const money = (input: number, output: number, inputPrice: number, outputPrice: number): number =>
  Math.round((input * inputPrice + output * outputPrice) / 1_000_000 * 100) / 100
const rate = (part: number, total: number): number => total > 0 ? Math.round(part / total * 1000) / 10 : 0
const nodeLabels: Record<FlowEvent['node'], string> = { intake: '接单', dispatch: '点将分派', work: '执行',
  review: '代码审查', quality: '质量与构建', release: '发布', done: '结束' }

/** Workers whose commands are currently known to the deployment; the doctor checks a Waker's tools against this set.
 *  The executor's own tools are part of it by definition: a role granted memory or knowledge is not unknown. */
export const KNOWN_WORKER_TOOLS = ['read', 'write', 'edit', 'read_image', 'glob', 'grep', 'bash', 'pwsh', 'job_output', 'job_list',
  'job_kill', 'web_search', 'web_fetch', 'skill', 'todo_write', 'subagent', 'list_subagent_models', 'send_message', 'list_agents',
  'interrupt_agent', 'spawn_teammate', 'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update', 'wait_agent',
  ...EXECUTOR_TOOL_NAMES]

/** Builds the whole governance projection; the Runtime supplies diagnostics that need live DSH services. */
export function governanceView(input: {
  store: Store; actor: string; doctor: DoctorReport; models: ModelCatalog; circuits: GovernanceView['circuits']; snapshots: ConfigSnapshot[]; approvals: Approval[];
  audit: AuditEvent[]; auditIntegrity: GovernanceView['auditIntegrity']; knowledge: KnowledgeEntry[]; usage: TokenUsage;
  /** High-severity audit rows the alert queue holds; the audit window itself is enough when it still contains them. */
  alerts?: AuditEvent[];
  ticketLimit: number; monthLimit: number; inputPrice: number; outputPrice: number; policy: PolicyConfig
  /** Live memory rows across every role; the runtime reads them through the same service the memory tool uses. */
  layeredMemory?: MemoryRecord[]
  /** The runtime's own merge gate per Ticket. When given, the page shows it instead of its local copy, so the board
   *  can never call a gate open that the merge action would refuse. */
  merge?: ReadonlyMap<string, { allowed: boolean; reason: string; checks: MergeCheck[] }>
}): GovernanceView {
  const { store, actor, doctor, models, circuits, snapshots, approvals, audit, auditIntegrity, knowledge, usage, ticketLimit, monthLimit,
    inputPrice, outputPrice, policy, layeredMemory = [], alerts = audit.filter(event => event.severity === 'high') } = input
  const tickets = store.tickets.list()
  const rates = { input: inputPrice, output: outputPrice }
  const rows = new Map<string, ScoreRow>()
  const ensure = (id: string, name: string, role: string, kind: 'waker' | 'group'): ScoreRow => {
    const existing = rows.get(`${kind}:${id}`)
    if (existing) return existing
    const row: ScoreRow = { id, name, role, kind, assigned: 0, working: 0, completed: 0, failed: 0, dropped: 0, stopped: 0,
      rework: 0, firstPass: 0, reviewPass: 0, tokens: 0, cost: 0, averageMinutes: null, lastAt: undefined,
      successRate: 0, reworkRate: 0, reviewPassRate: 0, costPerSuccess: null }
    rows.set(`${kind}:${id}`, row)
    return row
  }
  const totalMinutes = new Map<string, { sum: number; count: number }>()
  // Every registered Waker appears, even before its first Ticket, so the scorecard reads as a roster rather than a trace.
  const workforce = listWakers(store)
  for (const waker of workforce) ensure(waker.id, waker.name, waker.role, 'waker')
  for (const ticket of tickets) {
    const binding = ticket.execution?.waker
    if (!binding) continue
    const row = ensure(binding.id, binding.name, binding.role, binding.kind)
    row.assigned++
    if (!ticket.ended && ticket.assignments.at(-1)?.state === 'running') row.working++
    const last = ticket.assignments.at(-1)
    const report = last?.report?.state
    const outcome = ticket.ended?.outcome
    const review = store.get(KV.chat.review(ticket.id))
    // Completed means the ticket ended in a successful outcome, never merely because it ended without a report.
    if (ticket.ended && (outcome === 'completed' || outcome === 'merged')) row.completed++
    if (ticket.ended && outcome === 'dropped') row.dropped++
    if (ticket.ended && outcome === 'stopped') row.stopped++
    if (report === 'failed' || report === 'blocked') row.failed++
    if (ticket.assignments.length > 1) row.rework++
    if (ticket.ended && (outcome === 'completed' || outcome === 'merged') && ticket.assignments.length === 1) row.firstPass++
    if (report === 'ready' && review?.files.length) row.reviewPass++
    const bucket = totalMinutes.get(`${binding.kind}:${binding.id}`) ?? { sum: 0, count: 0 }
    if (ticket.ended) {
      const start = ticket.assignments[0]?.startedAt ?? ticket.assignments[0]?.createdAt ?? ticket.createdAt
      bucket.sum += minutes(start, ticket.ended.at); bucket.count++
    }
    totalMinutes.set(`${binding.kind}:${binding.id}`, bucket)
    if (!row.lastAt || ticket.updatedAt > row.lastAt) row.lastAt = ticket.updatedAt
  }
  for (const row of rows.values()) {
    row.tokens = 0
    for (const ticket of tickets) {
      const binding = ticket.execution?.waker
      if (!binding || binding.id !== row.id || binding.kind !== row.kind) continue
      const ticketUse = store.get(KV.governance.usage(ticket.id))
      if (ticketUse) {
        row.tokens += ticketUse.totalTokens
        row.cost += money(ticketUse.inputTokens, ticketUse.outputTokens, rates.input, rates.output)
      }
    }
    const bucket = totalMinutes.get(`${row.kind}:${row.id}`)
    row.averageMinutes = bucket?.count ? Math.round(bucket.sum / bucket.count * 10) / 10 : null
    row.successRate = rate(row.completed, row.assigned)
    row.reworkRate = rate(row.rework, row.assigned)
    row.reviewPassRate = rate(row.reviewPass, row.assigned)
    row.costPerSuccess = row.completed ? Math.round(row.cost / row.completed * 100) / 100 : null
  }
  const scoreRows = [...rows.values()].sort((a, b) => b.assigned - a.assigned)
  const totals = scoreRows.reduce((sum, row) => ({ assigned: sum.assigned + row.assigned, completed: sum.completed + row.completed,
    failed: sum.failed + row.failed, dropped: sum.dropped + row.dropped, stopped: sum.stopped + row.stopped,
    rework: sum.rework + row.rework, tokens: sum.tokens + row.tokens, cost: Math.round((sum.cost + row.cost) * 100) / 100 }),
  { assigned: 0, completed: 0, failed: 0, dropped: 0, stopped: 0, rework: 0, tokens: 0, cost: 0 })
  const totalSuccessRate = rate(totals.completed, totals.assigned)
  const totalCostPerSuccess = totals.completed ? Math.round(totals.cost / totals.completed * 100) / 100 : null

  const attempts = tickets.filter(ticket => ticket.assignments.length > 0)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 20).map(ticket => {
      const review = store.get(KV.chat.review(ticket.id))
      const ticketUse = store.get(KV.governance.usage(ticket.id))
      const last = ticket.assignments.at(-1)
      const report = last?.report?.state
      const directory = ticket.execution?.directory ?? ''
      const branch = ticket.execution?.name ? `dsh/${ticket.execution.name}` : ''
      const evidence = ticket.assignments.map(assignment => store.get(KV.governance.attempt(ticket.id, assignment.id)))
      const latest = evidence.at(-1)
      const mergeRecord = store.get(KV.governance.merge(ticket.id))
      const flowReview = (store.keys(`${KV.governance.flow.prefix}${ticket.id}:`).flatMap(key => store.get(key) ?? []) as FlowEvent[])
        .some(event => event.node === 'review' && event.status === 'done')
      const flowQuality = (store.keys(`${KV.governance.flow.prefix}${ticket.id}:`).flatMap(key => store.get(key) ?? []) as FlowEvent[])
        .some(event => event.node === 'quality' && event.status === 'done')
      // UI work and a run on a declared device must hand over the real screen; the panel shows it beside the diff.
      const needShots = screenshotRequirement(ticket, latest?.files?.length ? latest.files : review?.files ?? [])
      const shotRecord = store.get(KV.governance.screenshots(ticket.id))
      // A screenshot is evidence for one attempt and one exact diff; an old screenshot must not make the current
      // attempt look covered. Use the same attempt/tree/patch binding as the runtime merge gate.
      const shotBinding = latest ? createHash('sha256').update(`${latest.assignmentId}|${latest.tree ?? latest.head ?? ''}|${latest.patch.trim() ? latest.patch : review?.patch ?? ''}`).digest('hex').slice(0, 20) : ''
      const shotCount = shotRecord && latest && shotRecord.assignmentId === latest.assignmentId
        && shotRecord.binding === shotBinding ? shotRecord.images.length : 0
      const checks: MergeCheck[] = [
        { key: 'ended', label: '工单已结束', ok: !!ticket.ended, detail: ticket.ended ? ticket.ended.at : '仍开放' },
        { key: 'report', label: '最新报告 ready', ok: report === 'ready', detail: report ?? '没有报告' },
        { key: 'diff', label: 'Attempt diff 有改动', ok: !!latest?.files.length || !!review?.files.length,
          detail: latest ? `${latest.files.length} 个文件` : review ? `${review.files.length} 个文件（历史工单级）` : '没有 diff' },
        { key: 'evidence', label: 'Attempt 级证据完整', ok: !!latest && !!latest.head && !!latest.stat,
          detail: latest ? `${latest.assignmentId.slice(0, 12)} ${latest.base?.slice(0, 8) ?? '?'}..${latest.head?.slice(0, 8) ?? '?'}` : '缺少 attempt 证据' },
        { key: 'review', label: '代码审查事件已记录', ok: flowReview, detail: flowReview ? 'review done' : '没有 review 事件' },
        { key: 'quality', label: '质量门事件已记录', ok: flowQuality, detail: flowQuality ? 'quality done' : '没有 quality 事件' },
        { key: 'screenshots', label: '界面/测试截图已交', ok: !needShots || shotCount > 0,
          detail: !needShots ? '不适用' : shotCount ? `${shotCount} 张` : `缺少：${needShots}` },
        { key: 'approval', label: '没有待审批命令', ok: !approvals.some(item => item.ticket === ticket.id && item.state === 'pending'),
          detail: approvals.some(item => item.ticket === ticket.id && item.state === 'pending') ? '仍有 pending 审批' : '无' },
        { key: 'merged', label: '未重复合并', ok: !mergeRecord || !!mergeRecord.revertedAt,
          detail: mergeRecord ? mergeRecord.revertedAt ? `已回滚 ${mergeRecord.revertedAt}` : `已在 ${mergeRecord.at} 合并` : '尚未合并' },
      ]
      const allowed = checks.every(check => check.ok)
      const failed = checks.find(check => !check.ok)
      const reason = failed ? `${failed.label}：${failed.detail}` : '全部门禁通过'
      // The runtime gate is the authority: it also covers the project's verification evidence and the human hold.
      const gate = input.merge?.get(ticket.id)
      return { ticketId: ticket.id, title: ticket.title, ended: !!ticket.ended, tokens: ticketUse?.totalTokens ?? 0,
        merge: { allowed: gate?.allowed ?? allowed, reason: gate?.reason ?? reason, branch, directory,
          checks: gate?.checks ?? checks, merged: !!mergeRecord && !mergeRecord.revertedAt,
          ...mergeRecord?.mergeCommit ? { mergeCommit: mergeRecord.mergeCommit } : {},
          ...mergeRecord?.revertedAt ? { revertedAt: mergeRecord.revertedAt } : {} },
        attempts: ticket.assignments.map((assignment, index) => {
          const durationMs = assignment.startedAt && assignment.endedAt
            ? Math.max(0, Date.parse(assignment.endedAt) - Date.parse(assignment.startedAt)) : null
          const own = evidence[index]
          const ownUse = store.get(KV.governance.attemptUsage(ticket.id, assignment.id))
          return { id: assignment.id, index: index + 1, state: assignment.state, startedAt: assignment.startedAt,
            endedAt: assignment.endedAt, durationMs, report: assignment.report,
            tokens: ownUse?.totalTokens ?? 0,
            cost: ownUse ? money(ownUse.inputTokens, ownUse.outputTokens, rates.input, rates.output) : 0,
            ...own ? { dirtyAtStart: own.dirtyAtStart, untracked: own.untracked } : {},
            diff: own ? { stat: own.stat, files: own.files.length, truncated: own.truncated,
              paths: own.files.map(file => file.path), patch: own.patch, ...own.base ? { base: own.base } : {},
              ...own.head ? { head: own.head } : {} } : undefined }
        }) }
    })

  const skills = new Map<string, string[]>()
  const tools = new Map<string, string[]>(KNOWN_WORKER_TOOLS.map(name => [name, []]))
  const memory: CapabilityView['memory'] = []
  for (const waker of listWakers(store)) {
    for (const skill of waker.skills) skills.set(skill, [...new Set([...skills.get(skill) ?? [], waker.name])])
    for (const tool of waker.tools) tools.set(tool, [...new Set([...tools.get(tool) ?? [], waker.name])])
    if (waker.memory.trim()) memory.push({ id: waker.id, name: waker.name, role: waker.role, memory: waker.memory })
  }
  const capabilities: CapabilityView = {
    skills: [...skills].map(([name, owners]) => ({ name, owners })).sort((a, b) => a.name.localeCompare(b.name)),
    tools: [...tools].map(([name, owners]) => ({ name, owners })).sort((a, b) => a.name.localeCompare(b.name)),
    knowledge, memory,
  }
  // Every layer counts what is live now; an entry carries its own deadline, so the panel can show what will expire.
  const memoryView = memoryPanelView(layeredMemory)

  const flowSkills = flowSkillHealth()
  const flows: FlowView[] = tickets.slice(0, 12).map(ticket => {
    const events = (store.keys(`${KV.governance.flow.prefix}${ticket.id}:`).flatMap(key => store.get(key) ?? []) as FlowEvent[])
      .sort((a, b) => a.seq - b.seq)
    const latest = new Map<FlowEvent['node'], FlowEvent>()
    for (const event of events) latest.set(event.node, event)
    const nodes: FlowNode[] = (Object.keys(nodeLabels) as FlowEvent['node'][]).map(node => {
      const event = latest.get(node)
      const specs = flowSkillsFor(node)
      return { key: node, label: nodeLabels[node], status: event?.status ?? 'pending', ...event ? { at: event.at } : {},
        ...event?.detail ? { detail: event.detail } : {},
        ...specs.length ? { skill: specs[0]!.skill, skills: specs.map(spec => spec.skill) } : {},
        ...specs.length ? { skillState: flowSkills.byNode[node] } : {} }
    })
    const ended = !!ticket.ended
    const active = !ended && ticket.assignments.at(-1)?.state === 'running'
    const execution = ticket.execution?.flowNode
      ? { node: ticket.execution.flowNode, skills: ticket.execution.flowSkills ?? [] } : undefined
    return { ticketId: ticket.id, title: ticket.title, state: ended ? 'ended' : active ? 'working' : 'queued', nodes, events,
      ...execution ? { execution } : {} }
  })

  const evals: EvalView[] = store.keys(KV.governance.eval).flatMap(key => store.get(key) ?? [])
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(item => {
      const baseline = item.runs[0]
      const last = item.runs.at(-1)
      const regression = !!baseline && !!last && (baseline.success && !last.success || baseline.tokens > 0 && last.tokens > baseline.tokens * 1.3)
      return { ...item, ...baseline ? { baseline } : {}, ...last ? { last } : {}, regression }
    })

  const agents: AgentRecord[] = store.keys(KV.governance.agent).flatMap(key => store.get(key) ?? [])
    .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))
  const traces: TraceRecord[] = store.keys(KV.governance.trace).flatMap(key => store.get(key) ?? [])
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  const traceViews: TraceView[] = traces.slice(0, 12).map(trace => ({
    traceId: trace.traceId, ticket: trace.ticket, startedAt: trace.startedAt, spans: trace.spans.length,
    lastAt: trace.spans.at(-1)?.endedAt ?? trace.startedAt,
    status: trace.spans.some(span => span.status === 'error') ? 'error' : 'ok' }))
  const killSwitch = store.get(KV.governance.killSwitch) ?? { active: false, reason: '', actor: '', at: '' }

  return { at: now(), actor, doctor, models, circuits, config: { revision: snapshots[0]?.revision ?? 0, snapshots },
    scores: { rows: scoreRows, totals: { ...totals, successRate: totalSuccessRate, costPerSuccess: totalCostPerSuccess } },
    attempts, evals, approvals, agents, policy, traces: traceViews, killSwitch, audit, alerts: alerts.slice(-40).reverse(),
    auditIntegrity, capabilities, memory: memoryView,
    flows, flowSkills,
    projects: listProjects(store).map(project => {
      // Gate state is stored, but who decides a gate is a rule, not a stored fact: a saved `awaiting-review` may predate
      // the rule that a bugfix design (or a delivered code-review / QA gate) settles itself. Recompute on a copy so the
      // panel never shows a "通过 / 不通过" button for a gate the machine already owns, and never writes on a read.
      const view: Project = { ...project,
        gates: project.gates.map(gate => ({ ...gate, itemIds: [...gate.itemIds], ...(gate.approvals ? { approvals: [...gate.approvals] } : {}) })),
        events: [...project.events] }
      syncProjectGates(view)
      const tickets = view.workItems.flatMap(item => item.ticketId ? [store.tickets.get(item.ticketId)].filter((ticket): ticket is Ticket => !!ticket) : [])
      const projectUsage = tickets.reduce((sum, ticket) => {
        const usage = store.get<TokenUsage>(KV.governance.usage(ticket.id))
        return { input: sum.input + (usage?.inputTokens ?? 0), output: sum.output + (usage?.outputTokens ?? 0),
          tokens: sum.tokens + (usage?.totalTokens ?? 0) }
      }, { input: 0, output: 0, tokens: 0 })
      return { ...view, metrics: { tokens: projectUsage.tokens, cost: money(projectUsage.input, projectUsage.output, inputPrice, outputPrice),
        durationMinutes: view.startedAt ? Math.round(minutes(view.startedAt, view.endedAt ?? now())) : 0,
        taskCount: view.workItems.length, doneTasks: view.workItems.filter(item => item.status === 'done').length,
        blockedTasks: view.workItems.filter(item => item.status === 'blocked').length,
        gatesPassed: view.gates.filter(gate => gate.status === 'passed').length } }
    }),
    usage: { month: usage, ticketLimit, monthLimit, inputPrice, outputPrice } }
}
