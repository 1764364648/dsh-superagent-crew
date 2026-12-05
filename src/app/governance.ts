/**
 * Governance layer: startup diagnostics support, configuration snapshots, model usage budgets, sensitive-command approvals,
 * the audit trail, attempt/scorecard projections, and the capability center's knowledge records.
 *
 * Everything here is derived from or stored beside the existing Ticket and Waker records; it never rewrites a running
 * Ticket, and a denied command is refused before the shell sees it.
 */
import { createHash, randomUUID } from 'node:crypto'
import { approvalPolicyFor, approvalQuorumFor, browserAttempt, mayUseBrowser, type RoleApprovalPolicy } from './role-policy.ts'
import { isAbsolute, relative, resolve } from 'node:path'
import { commandWords } from './command-guard.ts'
import { scanContent } from './guardrails.ts'
import { privateHostReason } from '../infra/outbound.ts'
import { KV } from '../kv.ts'
import type { Ticket } from '../core/index.ts'
import type { ChatReviewRecord } from './chat-review.ts'
import type { Store } from './store.ts'
import { fallbackBinding, listGroups, listWakers, type Waker, type WakerGroup } from './wakers.ts'

const now = (): string => new Date().toISOString()
/** Cumulative model usage for one Ticket or one month; costs are computed from these counts, never stored as money. */
export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  totalTokens: number
  updatedAt: string
}
/** A sensitive command a worker tried to run, waiting for a person to allow it once. */
export interface Approval {
  id: string
  at: string
  ticket: string
  command: string
  category: string
  state: 'pending' | 'approved' | 'denied'
  decidedAt?: string
  decidedBy?: string
  note?: string
  /** Set when an approved command actually ran, so the same approval cannot allow a second execution. */
  usedAt?: string
  /** A broad human checkpoint (merge/publish/delete/spend/external) rather than one exact shell command. */
  kind?: 'command' | 'checkpoint'
  subject?: 'merge' | 'publish' | 'delete' | 'spend' | 'external' | string
  /** Why the checkpoint was raised, shown to the approver. */
  detail?: string
  /** Evidence the approver is expected to inspect, such as the merge head or the diff summary. */
  evidence?: string
  /** The actual unified diff, so an approver sees added and removed lines rather than only file names. */
  diff?: string
  /** True when `diff` was cut to the storage limit; the approval page says so instead of hiding it. */
  diffTruncated?: boolean
  /** Files the change touches, so the approver sees the list before opening the patch. */
  paths?: string[]
  /** Real screenshots the approver must look at, in order: a rendered interface or a run on the declared test device. */
  screenshots?: { path: string; caption?: string }[]
  /** ISO deadline; after it passes a pending checkpoint is denied and an approved one stops counting. */
  expiresAt?: string
  /** Quorum for a checkpoint; defaults to one approver. */
  requiredApprovals?: number
  approvals?: { actor: string; at: string; note?: string }[]
  expired?: boolean
  /** The attempt/head/patch this checkpoint authorizes; a new attempt or patch makes an older card stale. */
  binding?: string
  /** The attempt whose screenshots this card carries, so a newer screen is not attached to an older diff. */
  attemptId?: string
  /**
   * One-time code a person reads from the panel or chat card and types into the decision. A worker that can reach the
   * management API still cannot approve without it, because the code never enters a worker's tool result.
   */
  challenge?: string
  /** Set when the challenge was spent; a second decision with the same code is refused. */
  challengeUsedAt?: string
}
/** Real screenshots a ticket's worker submitted; copies kept outside the worktree so a merge or prune cannot lose them. */
export interface ScreenshotEvidence {
  ticket: string
  at: string
  assignmentId?: string
  /** The exact attempt/head/patch these screens belong to; a new diff makes them stale even inside one assignment. */
  binding?: string
  note?: string
  images: { path: string; caption?: string; bytes: number }[]
}
/** One policy-as-code rule evaluated before a worker tool call; first matching rule wins. */
export interface PolicyRule {
  id: string
  effect: 'allow' | 'deny' | 'approval'
  /** Tool names this applies to; empty means every tool. */
  tools?: string[]
  /** Regular expression tested against the serialized tool input. */
  match?: string
  /** Regular expression tested against the write/edit path (or the shell command's absolute-looking tokens). */
  path?: string
  /** Regular expression tested against the host of a fetch-like URL. */
  domain?: string
  /** Deny write/edit paths outside the ticket's execution directory. */
  workspaceOnly?: boolean
  reason: string
  enabled?: boolean
}
/** The persisted policy bundle; `version` is a content hash, so an approval can name the exact policy it was granted under. */
export interface PolicyConfig { version: string; updatedAt: string; actor: string; rules: PolicyRule[] }
export interface PolicyDecision { action: 'allow' | 'deny' | 'approval'; rule?: PolicyRule; reason: string; version: string }
/** One registered worker identity: who it belongs to, what it may use, and whether it is still alive. */
export interface AgentRecord {
  id: string
  ticket: string
  name: string
  kind: 'worker' | 'chief'
  owner: string
  version: string
  model: string
  tools: string[]
  dataScopes: string[]
  status: 'active' | 'idle' | 'retired' | 'orphaned'
  createdAt: string
  lastSeen: string
  retiredAt?: string
  reason?: string
}
/** One OpenTelemetry-shaped span; attributes stay primitive so they export without a schema registry. */
export interface TraceSpan {
  traceId: string
  spanId: string
  parentSpanId?: string
  ticket: string
  name: string
  kind: 'internal' | 'server' | 'client'
  startedAt: string
  endedAt: string
  durationMs: number
  status: 'ok' | 'error'
  attributes: Record<string, string | number | boolean>
}
/** All spans captured for one ticket; the trace id is derived from the ticket's first span and reused by later spans. */
export interface TraceRecord { traceId: string; ticket: string; startedAt: string; spans: TraceSpan[] }
/** A deployment-wide stop: no new ticket is dispatched and every worker tool call is refused until a person releases it. */
export interface KillSwitch { active: boolean; reason: string; actor: string; at: string }
/** The complete workforce configuration at one revision, captured before a change so a bad edit can be undone. */
export interface ConfigSnapshot {
  revision: number
  at: string
  actor: string
  action: string
  wakers: Waker[]
  groups: WakerGroup[]
  fallback?: { kind: 'waker' | 'group'; id: string }
}
/** One append-only governance event: configuration changed, an approval decided, a budget crossed, or a merge gate used. */
export interface AuditEvent {
  seq: number
  at: string
  kind: 'config' | 'approval' | 'budget' | 'merge' | 'system' | 'policy' | 'guard' | 'checkpoint' | 'trace' | 'memory' | 'knowledge'
  actor: string
  action: string
  detail: string
  ticket?: string
  /** How loudly this row reads: `high` rows are also copied to the alert queue and pushed to a person. */
  severity?: 'info' | 'warn' | 'high'
  /** SHA-256 of this event chained to `prevHash`; absent only on legacy rows written before the chain existed. */
  hash?: string
  prevHash?: string
}
/** A portable audit archive: the ordered chain plus the verdict computed over the same read. */
export interface AuditExport {
  schema: 'dsh.audit.v1'
  exportedAt: string
  verification: { ok: boolean; checked: number; brokenAt?: number; reason?: string }
  events: AuditEvent[]
}
/** One assignment's own evidence: the diff between its start snapshot and its end, plus its own token counters. */
export interface AttemptEvidence {
  ticket: string
  assignmentId: string
  index: number
  at: string
  startedAt?: string
  endedAt?: string
  base?: string
  head?: string
  /** Tree hash of the captured worktree; stable across repeated captures of the same content, unlike a stash commit. */
  tree?: string
  dirtyAtStart: boolean
  untracked: string[]
  stat: string
  patch: string
  files: { path: string; additions: number | null; deletions: number | null }[]
  truncated: boolean
  reportState?: string
  reportSummary?: string
}
/** One observed process event, stored as it happens instead of being inferred from the final report. */
export interface FlowEvent {
  ticket: string
  seq: number
  at: string
  node: 'intake' | 'dispatch' | 'work' | 'review' | 'quality' | 'release' | 'done'
  status: 'done' | 'active' | 'blocked'
  detail?: string
}
/** One regression case copied from a real ticket, with every replay's measured result kept for comparison. */
export interface EvalResult {
  at: string
  ticketId: string
  success: boolean
  report?: string
  mergeAllowed: boolean
  tokens: number
  durationMs: number | null
  attempts: number
  judge?: EvalJudgement
}
export interface EvalJudgement { score: number; threshold: number; passed: boolean; at: string
  checks: { key: string; label: string; ok: boolean; weight: number; detail: string }[] }
export interface EvalCase {
  id: string
  title: string
  request: string
  sourceTicket?: string
  tags: string[]
  createdAt: string
  runTicket?: string
  runs: EvalResult[]
  /** Scored rubric used by the judge; weights should sum to 100. */
  rubric?: { id: string; label: string; weight: number }[]
  judgeThreshold?: number
  /** A case deliberately built from an adversarial or injection-style request. */
  adversarial?: boolean
  /** Percentage of automatic runs selected for a canary batch; 100 means always. */
  canary?: number
  promotion?: { at: string; passed: boolean; score: number; reason: string }
}
/** The exact commit a merge action produced, retained so a revert can target it rather than guessing the branch tip. */
export interface MergeRecord {
  ticket: string
  at: string
  actor: string
  repository: string
  branch: string
  commit: string
  mergeCommit: string
  revertedAt?: string
}
/** A durable knowledge note shared by the project, indexed by title/body/tag matching and only injected once confirmed. */
export interface KnowledgeEntry {
  id: string
  title: string
  body: string
  tags: string[]
  updatedAt: string
  status?: 'confirmed' | 'candidate'
  sourceTicket?: string
  uses?: number
}
/** One command pattern that needs a person's approval before a worker may run it. */
interface SensitiveRule { category: string; test: (words: string[], command: string) => boolean }
const has = (words: string[], ...needles: string[]): boolean => needles.every(needle => words.some(word => word === needle))
const startsProgram = (words: string[], program: RegExp): boolean => !!words[0] && program.test(words[0])
const SENSITIVE: readonly SensitiveRule[] = [
  { category: 'tag', test: words => startsProgram(words, /(?:^|[\\/])git(?:\.exe|\.cmd|\.bat)?$/i) && words.includes('tag') },
  { category: 'release', test: words => startsProgram(words, /(?:^|[\\/])gh(?:\.exe|\.cmd|\.bat)?$/i) && words.includes('release') },
  { category: 'publish', test: words => /(?:^|[\\/])(npm|pnpm|yarn|docker)(?:\.cmd|\.exe)?$/i.test(words[0] ?? '') && words.includes('publish') },
  { category: 'destructive', test: (words, command) => /^\s*(?:rm\s+-[a-z]*r[a-z]*f|rm\s+-[a-z]*f[a-z]*r|rd\s+\/s|rmdir\s+\/s|del\s+\/s)/i.test(command) },
  // A recursive forced delete needs a person. `-Recurse -Force` on a read-only lister means "also list hidden files",
  // and judging by the flags alone held every recursive `Get-ChildItem` for approval, which stopped the relay dead.
  { category: 'destructive', test: words => words.some(word => /^(?:Remove-Item|Remove-ItemProperty|Clear-Content|rm|del|erase|rd|rmdir|mv|Move-Item)$/i.test(word.replace(/^["']|["']$/g, ''))) && words.some(word => /^-Recurse$/i.test(word)) && words.some(word => /^-Force$/i.test(word)) },
  { category: 'system', test: words => /(?:^|[\\/])(reg|bcdedit|diskpart|format|shutdown|Stop-Computer|Restart-Computer|Set-ExecutionPolicy)(?:\.exe|\.cmd)?$/i.test(words[0] ?? '') },
  { category: 'rewrite-history', test: words => startsProgram(words, /(?:^|[\\/])git(?:\.exe|\.cmd)?$/i) && (words.includes('reset') && words.includes('--hard') || words.includes('clean') && words.some(word => /^-.*f/i.test(word) || /^-fd$/i.test(word))) },
]
/** The category of a shell command that needs approval, or undefined for ordinary work. */
export function sensitiveCategory(name: string | undefined, input: unknown): { category: string; command: string } | undefined {
  if (name !== 'bash' && name !== 'pwsh') return undefined
  const command = (input as { command?: unknown } | undefined)?.command
  if (typeof command !== 'string' || !command.trim()) return undefined
  const words = commandWords(command)
  const rule = SENSITIVE.find(item => item.test(words, command))
  return rule ? { category: rule.category, command: command.trim().slice(0, 4000) } : undefined
}
const emptyUsage = (): TokenUsage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, updatedAt: now() })
/** Loopback, private ranges, link-local and cloud-metadata hosts: no worker has a reason to reach any of them. */
export const PRIVATE_NETWORK_RULE: PolicyRule = { id: 'private-network', effect: 'deny', tools: ['web_fetch', 'fetch', 'fetch_page'],
  domain: '(?:^|\\.)(?:localhost|localdomain)\\.?$|^(?:0\\.0\\.0\\.0|10\\.\\d+|127\\.\\d+|169\\.254\\.\\d+|172\\.(?:1[6-9]|2\\d|3[01])\\.\\d+|192\\.168\\.\\d+|100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d)\\.\\d+|::1|::ffff:127\\.\\d+|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)',
  reason: 'Workers may not reach loopback, private ranges, link-local or cloud metadata addresses, even when a domain rule allows the host' }
/** The shipped policy: denies writes outside the ticket workspace and credential files, and holds publishing for a person. */
export const DEFAULT_POLICY_RULES: readonly PolicyRule[] = [
  { id: 'workspace-write', effect: 'deny', tools: ['write', 'edit'], workspaceOnly: true, reason: 'Worker writes must stay inside the ticket execution directory' },
  { id: 'credential-files', effect: 'deny', tools: ['write', 'edit', 'read'], path: '(?:^|[\\\\/])(?:\\.env(?:\\.[^\\\\/]*)?|id_rsa|id_ed25519|\\.npmrc|\\.pypirc|credentials|secrets)(?:$|[\\\\/])', reason: 'Credential files are not writable or readable by workers' },
  { id: 'private-key-material', effect: 'deny', match: 'BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY', reason: 'Private key material must not enter a tool call' },
  { id: 'publish-approval', effect: 'approval', tools: ['bash', 'pwsh'], match: '(?:npm|pnpm|yarn|docker|gh)\\s+(?:publish|release|push)', reason: 'Publishing or pushing needs a person' },
  { id: 'local-network', effect: 'deny', tools: ['web_fetch', 'fetch', 'fetch_page'], domain: '^(?:localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|::1)$', reason: 'Workers may not fetch the orchestrator or another local service' },
  PRIVATE_NETWORK_RULE,
]
const policyVersionOf = (rules: readonly PolicyRule[]): string => createHash('sha256').update(JSON.stringify(rules)).digest('hex').slice(0, 12)
const traceIdOf = (): string => randomUUID().replace(/-/g, '')
const spanIdOf = (): string => randomUUID().replace(/-/g, '').slice(0, 16)
const safeJson = (value: unknown): string => { try { return JSON.stringify(value) ?? '' } catch { return String(value) } }
const toolPath = (input: unknown): string | undefined => {
  if (!input || typeof input !== 'object') return undefined
  const object = input as Record<string, unknown>
  for (const key of ['path', 'file_path', 'filePath', 'target', 'cwd']) {
    const value = object[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}
const toolHost = (input: unknown): string | undefined => {
  if (!input || typeof input !== 'object') return undefined
  const object = input as Record<string, unknown>
  const raw = object.url ?? object.href
  if (typeof raw !== 'string') return undefined
  try { return new URL(raw).hostname.toLowerCase() } catch { return undefined }
}
const regexTest = (pattern: string, value: string): boolean => {
  try { return new RegExp(pattern, 'i').test(value) } catch { return false }
}
/** Hash only the semantic fields, in a fixed order, so a verifier can recompute exactly what `audit` wrote. */
const auditHashOf = (event: Pick<AuditEvent, 'seq' | 'at' | 'kind' | 'actor' | 'action' | 'detail' | 'ticket'>, prevHash: string): string =>
  createHash('sha256').update(JSON.stringify([prevHash, event.seq, event.at, event.kind, event.actor, event.action, event.detail, event.ticket ?? '']))
    .digest('hex')
/** A short, unambiguous challenge: no vowels, so it cannot be read as a word or confused with a ticket id. */
const challengeOf = (): string => randomUUID().replace(/-/g, '').slice(0, 10).replace(/[aeiou]/g, '0').toUpperCase()
/**
 * How loud one audit row is. Only the events a person must look at immediately are `high`: a decision that arrived
 * without its card's one-time code, a seat that is not the UI operator reaching for a browser, an attempt to dial the
 * machine or its private network, and a kill-switch flip. A browser the UI operator did start stays at `warn`, because
 * it is that seat's job and only the fact of it needs tracing. Ordinary denials stay at `warn`, everything else `info`.
 */
const severityOf = (kind: AuditEvent['kind'], action: string, detail: string): NonNullable<AuditEvent['severity']> => {
  if (kind === 'approval' && (action === 'challenge-mismatch' || action === 'endpoint-refused')) return 'high'
  if (kind === 'guard' && /browser/i.test(action)) return /allowed/i.test(action) ? 'warn' : 'high'
  if (kind === 'system' && /kill-switch/i.test(action)) return 'high'
  if (kind === 'policy' && action === 'deny' && /private|loopback|local service|metadata/i.test(detail)) return 'high'
  if (kind === 'policy' && action === 'deny') return 'warn'
  if (kind === 'approval' && action === 'denied') return 'warn'
  if (kind === 'budget' && /exceed|limit/i.test(action)) return 'warn'
  return 'info'
}
const addUsage = (base: TokenUsage, delta: Partial<TokenUsage>): TokenUsage => ({
  inputTokens: base.inputTokens + Math.max(0, Math.floor(delta.inputTokens ?? 0)),
  outputTokens: base.outputTokens + Math.max(0, Math.floor(delta.outputTokens ?? 0)),
  cacheReadTokens: base.cacheReadTokens + Math.max(0, Math.floor(delta.cacheReadTokens ?? 0)),
  cacheWriteTokens: base.cacheWriteTokens + Math.max(0, Math.floor(delta.cacheWriteTokens ?? 0)),
  totalTokens: base.totalTokens + Math.max(0, Math.floor(delta.totalTokens ?? 0)),
  updatedAt: now(),
})
const confirmed = (entry: KnowledgeEntry): boolean => entry.status !== 'candidate'
const searchWords = (text: string): string[] => {
  const lower = text.toLocaleLowerCase()
  const latin = lower.match(/[a-z0-9][a-z0-9._-]{1,}/g) ?? []
  const cjk = lower.match(/[\u3400-\u9fff]{2,}/g) ?? []
  return [...new Set([...latin, ...cjk])].slice(0, 40)
}
/** Score confirmed knowledge by title, tags, body, and familiarity; used both by the panel search and worker injection. */
export function rankKnowledge(entries: readonly KnowledgeEntry[], query: string): KnowledgeEntry[] {
  const words = searchWords(query)
  const needle = query.trim().toLocaleLowerCase()
  return entries.filter(confirmed).map(entry => {
    const title = entry.title.toLocaleLowerCase(), body = entry.body.toLocaleLowerCase(), tags = entry.tags.join(' ').toLocaleLowerCase()
    let score = 0
    if (needle && title.includes(needle)) score += 12
    if (needle && tags.includes(needle)) score += 8
    if (needle && body.includes(needle)) score += 4
    for (const word of words) {
      if (title.includes(word)) score += 4
      if (tags.includes(word)) score += 3
      if (body.includes(word)) score += 1
    }
    return { entry, score }
  }).filter(item => query.trim() ? item.score > 0 : true)
    .sort((a, b) => b.score - a.score || b.entry.updatedAt.localeCompare(a.entry.updatedAt)).map(item => item.entry)
}
/**
 * Project knowledge appended to a worker assignment before launch. Only confirmed entries are injected; every item
 * carries its id so the worker can cite exactly which note it used.
 */
const selectedKnowledge = (store: Pick<Store, 'keys' | 'get'>, query: string, limit = 5): KnowledgeEntry[] =>
  rankKnowledge(store.keys(KV.governance.knowledge).flatMap(key => store.get(key) ?? []), query).filter(confirmed).slice(0, limit)
const renderKnowledge = (picked: KnowledgeEntry[]): string => {
  if (!picked.length) return ''
  const notes = picked.map(entry => `### [${entry.id}] ${entry.title}\n${entry.body.slice(0, 1600)}`).join('\n\n')
  return `\n\n--- Project knowledge (confirmed) ---\n${notes}\n\nCite a note as [${picked[0]!.id}] when it materially shaped your work. `
    + 'Knowledge is advisory; verify it against the repository before acting.'
}
export function knowledgePrompt(store: Pick<Store, 'keys' | 'get'>, query: string, limit = 5): string {
  return renderKnowledge(selectedKnowledge(store, query, limit))
}
/** Append project knowledge to an assignment without losing the existing brief or profile, and count the citations. */
export const withKnowledge = (assignment: string, store: Pick<Store, 'keys' | 'get' | 'set'>, query: string): string => {
  const picked = selectedKnowledge(store, query)
  const knowledge = renderKnowledge(picked)
  if (!knowledge) return assignment
  for (const entry of picked) store.set(KV.governance.knowledge(entry.id), { ...entry, uses: (entry.uses ?? 0) + 1 })
  return `${assignment.trim()}${knowledge}`
}

/** Owns governance records for one runtime; `Runtime` constructs it before Sessions so usage and command gates can reach it. */
export class Governance {
  private deniedHook?: (approval: Approval) => void
  private openedHook?: (approval: Approval) => void
  private alertHook?: (event: AuditEvent) => void
  constructor(private readonly store: Store) {}

  /** Runtime registers this once it can attach a follow-up to the denied ticket. */
  onDenied(hook: (approval: Approval) => void): void { this.deniedHook = hook }
  /** Runtime registers this to send a new approval into the chat as a card, like the one QQ shows. */
  onOpened(hook: (approval: Approval) => void): void { this.openedHook = hook }
  private announce(approval: Approval): void {
    try { this.openedHook?.(approval) } catch (error) {
      this.audit({ kind: 'approval', actor: 'system', action: 'notice-failed', ticket: approval.ticket,
        detail: `${approval.id}: ${String(error).slice(0, 200)}` })
    }
  }

  /** Increment a Ticket's, the current month's, and optionally one Assignment's usage from one model response. */
  recordUsage(ticket: string, value: Partial<TokenUsage>, assignment?: string): void {
    const delta = { inputTokens: value.inputTokens ?? 0, outputTokens: value.outputTokens ?? 0,
      cacheReadTokens: value.cacheReadTokens ?? 0, cacheWriteTokens: value.cacheWriteTokens ?? 0,
      totalTokens: value.totalTokens ?? 0 }
    if (!Object.values(delta).some(count => count > 0)) return
    const ticketTotal = addUsage(this.store.get(KV.governance.usage(ticket)) ?? emptyUsage(), delta)
    const month = addUsage(this.store.get(KV.governance.month) ?? emptyUsage(), delta)
    const attempt = assignment
      ? addUsage(this.store.get(KV.governance.attemptUsage(ticket, assignment)) ?? emptyUsage(), delta) : undefined
    this.store.atomic(() => { this.store.set(KV.governance.usage(ticket), ticketTotal); this.store.set(KV.governance.month, month)
      if (attempt && assignment) this.store.set(KV.governance.attemptUsage(ticket, assignment), attempt) })
  }
  usage(ticket: string): TokenUsage | undefined { return this.store.get(KV.governance.usage(ticket)) }
  attemptUsage(ticket: string, assignment: string): TokenUsage | undefined {
    return this.store.get(KV.governance.attemptUsage(ticket, assignment))
  }
  monthUsage(): TokenUsage { return this.store.get(KV.governance.month) ?? emptyUsage() }

  /** Capture the current workforce, advancing the snapshot pointer; call before a Waker, group, or fallback change. */
  snapshot(actor: string, action: string): ConfigSnapshot {
    const revision = (this.store.get(KV.governance.snapshotRevision) ?? 0) + 1
    const snapshot: ConfigSnapshot = { revision, at: now(), actor, action, wakers: listWakers(this.store),
      groups: listGroups(this.store), ...fallbackBinding(this.store) ? { fallback: fallbackBinding(this.store)! } : {} }
    this.store.atomic(() => { this.store.set(KV.governance.snapshot(revision), snapshot);
      this.store.set(KV.governance.snapshotRevision, revision) })
    return snapshot
  }
  /** Snapshot revisions, newest first. */
  snapshots(limit = 30): ConfigSnapshot[] {
    return this.store.keys(KV.governance.snapshot).flatMap(key => this.store.get(key) ?? [])
      .sort((a, b) => b.revision - a.revision).slice(0, limit)
  }
  /** Replace the whole workforce with a snapshot; a restore is itself captured first so it can be undone. */
  restore(revision: number, actor: string): ConfigSnapshot {
    const target = this.store.get(KV.governance.snapshot(revision))
    if (!target) throw new Error(`Configuration snapshot ${revision} not found`)
    this.snapshot(actor, `restore ${revision}`)
    this.store.atomic(() => {
      for (const waker of listWakers(this.store)) this.store.delete(KV.workers.waker(waker.id))
      for (const group of listGroups(this.store)) this.store.delete(KV.workers.group(group.id))
      for (const waker of target.wakers) this.store.set(KV.workers.waker(waker.id), waker)
      for (const group of target.groups) this.store.set(KV.workers.group(group.id), group)
      if (target.fallback) this.store.set(KV.workers.fallback, target.fallback)
      else this.store.delete(KV.workers.fallback)
    })
    this.audit({ kind: 'config', actor, action: 'restore', detail: `Restored workforce snapshot ${revision}` })
    return target
  }
  /** Append one audit event and return it; the sequence is monotonic, each row is chained by SHA-256, and the panel reads newest first. */
  audit(input: Omit<AuditEvent, 'seq' | 'at' | 'hash' | 'prevHash'> & { at?: string }): AuditEvent {
    const seq = (this.store.get(KV.governance.auditSequence) ?? 0) + 1
    const base = { seq, at: input.at ?? now(), kind: input.kind, actor: input.actor, action: input.action, detail: input.detail,
      ...input.ticket ? { ticket: input.ticket } : {} }
    const severity = severityOf(base.kind, base.action, base.detail)
    const head = this.store.get(KV.governance.auditHead)
    const prevHash = head?.hash ?? ''
    const event: AuditEvent = { ...base, ...(severity === 'info' ? {} : { severity }), prevHash, hash: auditHashOf(base, prevHash) }
    this.store.atomic(() => { this.store.set(KV.governance.audit(seq), event); this.store.set(KV.governance.auditSequence, seq)
      this.store.set(KV.governance.auditHead, { seq, hash: event.hash! })
      // A high-severity row also lands in the alert queue, which keeps the loudest events together after the audit window moves on.
      if (severity === 'high') this.store.set(KV.governance.alert(seq), event) })
    if (severity === 'high') {
      try { this.alertHook?.(event) } catch { /* An alert push must never break the action it records. */ }
    }
    return event
  }
  /** Runtime registers this to push a high-severity audit row to a person as a notice. */
  onAlert(hook: (event: AuditEvent) => void): void { this.alertHook = hook }
  /** High-severity audit rows, newest first; the panel shows them apart from the ordinary trail. */
  alerts(limit = 40): AuditEvent[] {
    return this.store.keys(KV.governance.alert).flatMap(key => this.store.get(key) ?? [])
      .sort((a, b) => b.seq - a.seq).slice(0, Math.max(1, limit))
  }
  auditLog(limit = 80): AuditEvent[] {
    return this.store.keys(KV.governance.audit).flatMap(key => this.store.get(key) ?? [])
      .sort((a, b) => b.seq - a.seq).slice(0, limit)
  }
  /** Export the chain oldest-first with its verification verdict, so an operator can archive and re-check it. */
  auditExport(limit = 1000): AuditExport {
    const events = this.store.keys(KV.governance.audit).flatMap(key => this.store.get(key) ?? [])
      .sort((a, b) => a.seq - b.seq)
    return { schema: 'dsh.audit.v1', exportedAt: new Date().toISOString(), verification: this.verifyAudit(),
      events: events.slice(-Math.max(1, limit)) }
  }
  /** Recompute the chain; legacy rows without a hash are reported instead of being silently trusted. */
  verifyAudit(): { ok: boolean; checked: number; brokenAt?: number; reason?: string } {
    const events = this.store.keys(KV.governance.audit).flatMap(key => this.store.get(key) ?? []).sort((a, b) => a.seq - b.seq)
    let prevHash = ''
    for (const event of events) {
      if (!event.hash) return { ok: false, checked: events.length, brokenAt: event.seq, reason: 'legacy event has no hash' }
      if (event.prevHash !== prevHash) return { ok: false, checked: events.length, brokenAt: event.seq, reason: 'previous hash does not match' }
      const expected = auditHashOf(event, prevHash)
      if (event.hash !== expected) return { ok: false, checked: events.length, brokenAt: event.seq, reason: 'event hash does not match' }
      prevHash = event.hash
    }
    return { ok: true, checked: events.length }
  }
  /** Seal all existing rows into one chain, then append a reseal event; used once after upgrading from legacy audit rows. */
  resealAudit(actor: string): { sealed: number } {
    const events = this.store.keys(KV.governance.audit).flatMap(key => this.store.get(key) ?? []).sort((a, b) => a.seq - b.seq)
    let prevHash = ''
    const sealed = events.map(event => {
      const base = { seq: event.seq, at: event.at, kind: event.kind, actor: event.actor, action: event.action, detail: event.detail,
        ...event.ticket ? { ticket: event.ticket } : {} }
      const next = { ...event, prevHash, hash: auditHashOf(base, prevHash) }
      prevHash = next.hash
      return next
    })
    this.store.atomic(() => {
      for (const event of sealed) this.store.set(KV.governance.audit(event.seq), event)
      this.store.set(KV.governance.auditHead, { seq: sealed.at(-1)?.seq ?? 0, hash: prevHash })
    })
    this.audit({ kind: 'system', actor, action: 'audit-reseal', detail: `Re-sealed ${sealed.length} audit event(s)` })
    return { sealed: sealed.length }
  }

  /**
   * Register a worker identity when its ticket is created. The registry is a governance view, not an authorization source:
   * the ticket's own mandate and the tool gate remain the enforcement path.
   */
  registerAgent(ticket: Ticket, model: string): AgentRecord {
    const prior = this.store.get(KV.governance.agent(ticket.id))
    const binding = ticket.execution?.waker
    const waker = binding?.kind === 'waker' ? listWakers(this.store).find(item => item.id === binding.id) : undefined
    const record: AgentRecord = {
      id: ticket.id, ticket: ticket.id, name: ticket.execution?.name ?? ticket.title,
      kind: 'worker', owner: ticket.mandate.actor.id, version: ticket.mandate.policyVersion, model,
      tools: waker?.tools ?? [], dataScopes: ticket.execution?.directory ? [ticket.execution.directory] : [],
      status: ticket.ended ? 'retired' : 'active', createdAt: prior?.createdAt ?? now(), lastSeen: now(),
      ...(ticket.ended ? { retiredAt: ticket.ended.at, reason: ticket.ended.reason ?? ticket.ended.outcome } : {}),
    }
    this.store.set(KV.governance.agent(ticket.id), record)
    return record
  }
  /** Refresh a worker's last-seen time and live state; unknown tickets are ignored rather than inventing an identity. */
  touchAgent(ticketId: string, status: AgentRecord['status'] = 'active'): AgentRecord | undefined {
    const found = this.store.get(KV.governance.agent(ticketId))
    if (!found) return undefined
    const next: AgentRecord = { ...found, status, lastSeen: now(), ...(status === 'retired' ? { retiredAt: now() } : {}) }
    this.store.set(KV.governance.agent(ticketId), next)
    return next
  }
  /** Mark a worker retired, with the reason kept as evidence. */
  retireAgent(ticketId: string, reason: string): AgentRecord | undefined {
    const found = this.store.get(KV.governance.agent(ticketId))
    if (!found) return undefined
    const next: AgentRecord = { ...found, status: 'retired', lastSeen: now(), retiredAt: now(), reason }
    this.store.set(KV.governance.agent(ticketId), next)
    return next
  }
  /** At startup, a worker still marked active but whose ticket is gone or ended is an orphan; report it, do not execute it. */
  sweepAgents(): AgentRecord[] {
    const swept: AgentRecord[] = []
    for (const key of this.store.keys(KV.governance.agent)) {
      const record = this.store.get(key)
      if (!record || record.status !== 'active') continue
      const ticket = this.store.tickets.get(record.ticket)
      if (ticket && !ticket.ended) continue
      const next: AgentRecord = { ...record, status: ticket ? 'retired' : 'orphaned', lastSeen: now(),
        ...(ticket?.ended?.at ? { retiredAt: ticket.ended.at } : { retiredAt: now() }), reason: ticket ? 'ticket ended' : 'ticket missing' }
      this.store.set(key, next)
      swept.push(next)
    }
    return swept
  }
  agents(): AgentRecord[] {
    return this.store.keys(KV.governance.agent).flatMap(key => this.store.get(key) ?? []).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))
  }

  /** The active policy bundle, or the shipped rules before an operator has saved one. */
  policyConfig(): PolicyConfig {
    return this.store.get(KV.governance.policy) ?? { version: policyVersionOf(DEFAULT_POLICY_RULES), updatedAt: '', actor: 'system', rules: [...DEFAULT_POLICY_RULES] }
  }
  /** Save an ordered rule list and return the bundle with its new content hash. */
  savePolicy(rules: PolicyRule[], actor: string): PolicyConfig {
    const seen = new Set<string>()
    const clean = rules.slice(0, 64).map((rule, index) => {
      const id = rule.id?.trim() || `rule-${index + 1}`
      if (seen.has(id)) throw new Error(`Duplicate policy rule id: ${id}`)
      seen.add(id)
      if (!['allow', 'deny', 'approval'].includes(rule.effect)) throw new Error(`Invalid policy effect: ${rule.effect}`)
      for (const pattern of [rule.match, rule.path, rule.domain]) if (pattern) {
        try { new RegExp(pattern, 'i') } catch { throw new Error(`Invalid policy regex: ${pattern}`) }
      }
      return { id, effect: rule.effect, ...(rule.tools?.length ? { tools: rule.tools.slice(0, 24) } : {}),
        ...(rule.match ? { match: rule.match } : {}), ...(rule.path ? { path: rule.path } : {}),
        ...(rule.domain ? { domain: rule.domain } : {}), ...(rule.workspaceOnly ? { workspaceOnly: true } : {}),
        reason: rule.reason?.trim().slice(0, 240) || `${rule.effect} ${id}`, enabled: rule.enabled !== false }
    })
    const config: PolicyConfig = { version: policyVersionOf(clean), updatedAt: now(), actor, rules: clean }
    this.store.set(KV.governance.policy, config)
    this.audit({ kind: 'policy', actor, action: 'save', detail: `Policy ${config.version} with ${clean.length} rules` })
    return config
  }
  /**
   * Evaluate policy before a worker tool runs. This is a pure decision: the caller owns approval bookkeeping and audit.
   * First matching enabled rule wins, so an allow rule can deliberately sit above a broader deny.
   */
  policyGate(ticket: string | undefined, name: string | undefined, input: unknown): PolicyDecision {
    const config = this.policyConfig()
    const text = safeJson(input)
    const path = toolPath(input)
    const host = toolHost(input)
    const directory = ticket ? this.store.tickets.get(ticket)?.execution?.directory : undefined
    // A private target is refused before any rule runs: a custom policy that starts with an allow-all rule must not
    // reopen the machine, the private network, or a cloud metadata endpoint to a worker.
    if ((name === 'web_fetch' || name === 'fetch' || name === 'fetch_page') && host) {
      const privateReason = privateHostReason(host)
      if (privateReason) {
        return { action: 'deny', rule: config.rules.find(rule => rule.id === PRIVATE_NETWORK_RULE.id) ?? PRIVATE_NETWORK_RULE,
          reason: `host "${host}" is ${privateReason}; workers may not reach the machine or its private network`, version: config.version }
      }
    }
    for (const rule of config.rules) {
      if (rule.enabled === false) continue
      if (rule.tools?.length && (!name || !rule.tools.includes(name))) continue
      let matched = false
      if (rule.workspaceOnly) {
        if (!path) continue
        if (!directory) matched = isAbsolute(path)
        else {
          const root = resolve(directory)
          const target = resolve(root, path)
          const rel = relative(root, target)
          matched = isAbsolute(rel) || rel.startsWith('..')
        }
      }
      if (!matched && rule.path) matched = regexTest(rule.path, path ?? text)
      if (!matched && rule.domain && host) matched = regexTest(rule.domain, host)
      if (!matched && rule.match) matched = regexTest(rule.match, text)
      if (!matched) continue
      return { action: rule.effect, rule, reason: rule.reason, version: config.version }
    }
    return { action: 'allow', reason: 'no policy rule matched', version: config.version }
  }

  /**
   * Raise or reuse one pending approval for a command under the role's own threshold. The role comes from the ticket's
   * bound Waker, not from the model, so a worker cannot talk itself into a lower quorum.
   */
  private holdCommand(ticket: string, command: string, category: string, detail: string):
    { quorum: number; expiresAt?: string; role?: string; tier: RoleApprovalPolicy['tier'] } {
    const bound = this.store.tickets.get(ticket)
    const role = bound?.execution?.waker?.role
    const policy = approvalPolicyFor(role, bound !== undefined)
    const quorum = approvalQuorumFor(policy, category)
    // A deadline exists only when the role explicitly sets one; the default is an open-ended approval.
    const expiresAt = policy.expiresMinutes > 0
      ? new Date(Date.now() + policy.expiresMinutes * 60_000).toISOString() : undefined
    const pending = this.approvals().find(item => item.ticket === ticket && item.command === command
      && item.state === 'pending' && !item.expired)
    if (!pending) {
      const approval: Approval = { id: `ap-${randomUUID().slice(0, 10)}`, at: now(), ticket, command, category,
        state: 'pending', kind: 'command', subject: category, detail: detail.slice(0, 2000), challenge: challengeOf(),
        ...(expiresAt ? { expiresAt } : {}), requiredApprovals: quorum, approvals: [] }
      this.store.set(KV.governance.approval(approval.id), approval)
      this.audit({ kind: 'approval', actor: 'executor', action: 'request', ticket,
        detail: `${category}: ${detail.slice(0, 180)} (${role ?? 'unassigned'} ${policy.tier}, ${quorum} approver(s)${expiresAt ? `, until ${expiresAt}` : ', no deadline'})` })
      this.announce(approval)
    }
    return { quorum, ...(expiresAt ? { expiresAt } : {}), ...(role ? { role } : {}), tier: policy.tier }
  }

  /**
   * Decide whether a worker's shell call may run: `undefined` allows it, a string is the refusal shown to the worker.
   * A sensitive command creates one pending approval per ticket and exact command; approving it once lets a retry through.
   */
  commandGate(ticket: string | undefined, name: string | undefined, input: unknown): string | undefined {
    const brake = this.killSwitch()
    if (brake.active) {
      if (ticket) this.recordSpan(ticket, 'tool.blocked', { tool: name ?? 'unknown', reason: 'kill-switch' })
      return `Global kill switch is active (${brake.reason || 'operator stop'}); every worker tool is refused. Do not retry.`
    }
    // A browser is a capability of the UI operator alone. Every other seat is refused by name and the attempt is
    // recorded as a high-risk event, so it shows up in the alert list instead of reading like an ordinary policy denial.
    // The seat that is hired to drive one is let through, but the start is still journalled, so a browser window that
    // appears on the host can always be traced to the ticket that opened it.
    const browserCommand = (input as { command?: unknown } | undefined)?.command
    const browser = (name === 'bash' || name === 'pwsh') && typeof browserCommand === 'string' ? browserAttempt(browserCommand) : undefined
    if (browser) {
      const role = ticket ? this.store.tickets.get(ticket)?.execution?.waker?.role : undefined
      if (mayUseBrowser(role)) {
        if (ticket) this.recordSpan(ticket, 'guard.browser-allowed', { tool: name ?? 'unknown', program: browser })
        this.audit({ kind: 'guard', actor: 'executor', action: 'browser-allowed', ticket,
          detail: `${browser} by ${role}: ${String(browserCommand).slice(0, 200)}` })
      } else {
        if (ticket) this.recordSpan(ticket, 'guard.browser', { tool: name ?? 'unknown', program: browser })
        this.audit({ kind: 'guard', actor: 'executor', action: 'browser-attempt', ticket,
          detail: `${browser}: ${String(browserCommand).slice(0, 200)}` })
        return `"${browser}" is a browser or a driver that starts one, and only the UI operator drives a browser. `
          + 'It has NOT run. Verify with tests and repository screenshots instead. Do not retry or work around this gate.'
      }
    }
    const policy = this.policyGate(ticket, name, input)
    if (policy.action !== 'allow') {
      const command = safeJson([name, input]).slice(0, 4000)
      const rawCommand = (input as { command?: unknown } | undefined)?.command
      const words = typeof rawCommand === 'string' ? commandWords(rawCommand).map(word => word.toLowerCase()) : []
      // A policy approval still has to use the role matrix's category, or release/publish would silently keep quorum one.
      const category = policy.rule?.id === 'publish-approval'
        ? (words.includes('release') ? 'release' : 'publish')
        : `policy:${policy.rule?.id ?? 'unknown'}`
      const known = this.approvals().find(item => item.ticket === (ticket ?? '') && item.command === command && this.approvalLive(item))
      if (policy.action === 'approval' && known) {
        this.store.set(KV.governance.approval(known.id), { ...known, usedAt: now() })
        this.audit({ kind: 'approval', actor: 'executor', action: 'policy', ticket,
          detail: `${category} allowed by approval ${known.id} (used, policy ${policy.version})` })
        return undefined
      }
      if (policy.action === 'deny') {
        if (ticket) this.recordSpan(ticket, 'policy.deny', { tool: name ?? 'unknown', rule: policy.rule?.id ?? 'unknown', policy: policy.version })
        this.audit({ kind: 'policy', actor: 'executor', action: 'deny', ticket,
          detail: `${category}: ${policy.reason} (policy ${policy.version})` })
        return `Blocked by governance policy ${policy.rule?.id ?? 'unknown'} (${policy.version}): ${policy.reason}. Do not retry or work around the gate.`
      }
      if (!ticket) return `Policy ${policy.rule?.id ?? 'unknown'} needs a person's approval, but no ticket owns it. Do not retry.`
      const pending = this.approvals().find(item => item.ticket === ticket && item.command === command
        && item.state === 'pending' && !item.expired)
      if (!pending) this.recordSpan(ticket, 'policy.approval', { tool: name ?? 'unknown', rule: policy.rule?.id ?? 'unknown', policy: policy.version })
      const hold = this.holdCommand(ticket, command, category, `${policy.rule?.id ?? 'unknown'}: ${policy.reason}`)
      return `Policy ${policy.rule?.id ?? 'unknown'} (${policy.version}) holds this ${name ?? 'tool'} call: ${policy.reason}. `
        + `It has NOT run. ${hold.quorum} approver(s) must approve it in the Governance panel${hold.expiresAt ? ` by ${hold.expiresAt}` : ''}; then retry the exact same call. Do not work around the gate.`
    }
    const sensitive = sensitiveCategory(name, input)
    if (!sensitive) return undefined
    const command = sensitive.command
    const known = this.approvals().find(item => item.ticket === (ticket ?? '') && item.command === command && this.approvalLive(item))
    if (known) {
      // An approval is for one execution only; using it up makes a later identical command ask again.
      this.store.set(KV.governance.approval(known.id), { ...known, usedAt: now() })
      this.audit({ kind: 'approval', actor: 'executor', action: 'command', ticket, detail: `${sensitive.category} command allowed by approval ${known.id} (used)` })
      return undefined
    }
    if (!ticket) return `This ${sensitive.category} command needs a person's approval, but no ticket owns it. Do not retry.`
    const hold = this.holdCommand(ticket, command, sensitive.category, command.slice(0, 240))
    return `This ${sensitive.category} command is held by the governance approval gate. It has NOT run. `
      + `${hold.quorum} approver(s) must approve it in the Governance panel${hold.expiresAt ? ` by ${hold.expiresAt}` : ''}; then retry the exact same command. Do not work around the gate.`
  }
  approvals(): Approval[] {
    return this.store.keys(KV.governance.approval).flatMap(key => this.store.get(key) ?? [])
      .sort((a, b) => b.at.localeCompare(a.at))
  }
  /**
   * Append real screenshots a worker submitted for a ticket, deduplicating by path and keeping the newest eight. The
   * files themselves were copied out of the worktree by the caller, so the paths stay readable after a merge or prune.
   */
  saveScreenshots(ticket: string, images: ScreenshotEvidence['images'], assignmentId: string | undefined,
    note: string | undefined, binding: string): ScreenshotEvidence {
    const previous = this.screenshots(ticket)
    // Screenshots belong to the attempt that produced them: after a rework the old attempt's screen proves nothing
    // about the new code, so a different assignment starts a fresh set instead of merging the stale images in.
    // Only the same, explicitly identified attempt with the same diff may merge; a new diff starts a fresh set even
    // inside one assignment, so an old screen cannot be replayed as evidence for changed code.
    const sameEvidence = !!assignmentId && !!previous?.assignmentId && previous.assignmentId === assignmentId
      && previous.binding === binding
    const merged = [...images, ...(sameEvidence ? previous?.images ?? [] : [])].filter((image, index, all) => image.path
      && all.findIndex(other => other.path === image.path) === index).slice(0, 8)
    const record: ScreenshotEvidence = { ticket, at: now(), images: merged,
      ...(assignmentId ? { assignmentId } : {}), binding, ...(note ? { note: note.slice(0, 400) } : {}) }
    this.store.set(KV.governance.screenshots(ticket), record)
    // A checkpoint already waiting for this ticket gets the screenshots too, so the person reviewing it sees them without a reopen.
    for (const approval of this.approvals()) {
      if (approval.ticket !== ticket || approval.state !== 'pending' || approval.subject !== 'merge') continue
      // Screenshots belong to one attempt. A card raised for an older attempt must not be refreshed with a newer
      // screen while still showing the old diff; mergeCheck withdraws it and raises a fresh card instead.
      if (!assignmentId || approval.attemptId !== assignmentId) continue
      if (approval.binding !== binding) continue
      this.store.set(KV.governance.approval(approval.id), { ...approval,
        screenshots: merged.map(image => ({ path: image.path, ...(image.caption ? { caption: image.caption } : {}) })).slice(0, 8) })
    }
    this.audit({ kind: 'checkpoint', actor: 'executor', action: 'screenshots', ticket,
      detail: `${images.length} new screenshot(s), ${merged.length} kept: ${merged.slice(0, 4).map(image => image.caption
        ?? image.path.split(/[\\/]/).at(-1) ?? image.path).join(', ')}` })
    return record
  }
  screenshots(ticket: string): ScreenshotEvidence | undefined {
    return this.store.get(KV.governance.screenshots(ticket))
  }
  /**
   * Drop the current screenshot record without deleting the copied files. A rework invalidates the screen even when the
   * worker keeps the same assignment (a denial on an open ticket attaches a follow-up instead of starting a new one); old
   * approval cards still point at their immutable file names, but the merge gate no longer counts the stale record.
   */
  clearScreenshots(ticket: string, reason: string): void {
    const record = this.screenshots(ticket)
    if (!record) return
    this.store.delete(KV.governance.screenshots(ticket))
    this.audit({ kind: 'checkpoint', actor: 'system', action: 'screenshots-cleared', ticket,
      detail: `${reason}；清掉 ${record.images.length} 张旧截图，旧审批卡仍按文件名读取原图` })
  }
  /** Whether an approval still authorizes work: approved, unused, unexpired, and with its quorum met. */
  approvalLive(approval: Approval): boolean {
    if (approval.state !== 'approved' || approval.usedAt || approval.expired) return false
    if (approval.expiresAt && Date.parse(approval.expiresAt) <= Date.now()) return false
    const quorum = Math.max(1, approval.requiredApprovals ?? 1)
    return (approval.approvals?.length ?? (approval.decidedBy ? 1 : 0)) >= quorum
  }
  /** Raise a human checkpoint with a reason, optional evidence, optionally the actual diff, and real screenshots. */
  requestCheckpoint(input: { ticket: string; subject: Approval['subject']; detail: string; evidence?: string;
    diff?: string; diffTruncated?: boolean; screenshots?: { path: string; caption?: string }[];
    requiredApprovals?: number; minutes?: number; binding?: string; attemptId?: string }): Approval {
    const existing = this.approvals().find(item => item.kind === 'checkpoint' && item.ticket === input.ticket
      && item.subject === input.subject && item.state === 'pending' && !item.expired)
    // A card raised for one exact proposal may be refreshed in place only while that proposal is unchanged. A legacy
    // pending card without a binding cannot prove which diff it belongs to, so it is withdrawn rather than reused:
    // keeping its old signatures would let an approval for the previous diff authorize the new one.
    const sameProposal = !!existing?.binding && !!input.binding && existing.binding === input.binding
      && (!input.attemptId || existing.attemptId === input.attemptId)
    if (existing && sameProposal) {
      const next: Approval = { ...existing, detail: input.detail.slice(0, 2000),
        ...(input.evidence ? { evidence: input.evidence.slice(0, 4000) } : {}),
        ...(input.diff?.trim() ? { diff: input.diff.slice(0, 20_000) } : {}),
        ...(input.diff?.trim() && (input.diffTruncated || input.diff.length > 20_000) ? { diffTruncated: true } : {}),
        ...(input.screenshots?.length ? { screenshots: input.screenshots.slice(0, 8).map(image => ({ path: image.path,
          ...(image.caption ? { caption: image.caption.slice(0, 160) } : {}) })) } : {}),
        ...(input.binding ? { binding: input.binding } : {}), ...(input.attemptId ? { attemptId: input.attemptId } : {}) }
      this.store.set(KV.governance.approval(existing.id), next)
      this.audit({ kind: 'checkpoint', actor: 'executor', action: 'updated', ticket: input.ticket,
        detail: `${input.subject}: pending card ${existing.id} refreshed in place` })
      return next
    }
    if (existing) this.withdrawCheckpoint(existing.id, '同一工单的改动或 attempt 已变，旧审批卡作废，重新发起人审')
    // No default deadline: a checkpoint stays open until a person decides, unless the caller explicitly sets minutes.
    const expiresAt = input.minutes === undefined ? undefined
      : new Date(Date.now() + Math.max(1, Math.min(24 * 60, input.minutes)) * 60_000).toISOString()
    const approval: Approval = { id: `ap-${randomUUID().slice(0, 10)}`, at: now(), ticket: input.ticket,
      command: `${input.subject}: ${input.detail}`.slice(0, 4000), category: `checkpoint:${input.subject}`,
      state: 'pending', kind: 'checkpoint', subject: input.subject, detail: input.detail.slice(0, 2000), challenge: challengeOf(),
      ...(input.evidence ? { evidence: input.evidence.slice(0, 4000) } : {}),
      ...(input.diff?.trim() ? { diff: input.diff.slice(0, 20_000) } : {}),
      ...(input.diff?.trim() && (input.diffTruncated || input.diff.length > 20_000) ? { diffTruncated: true } : {}),
      ...(input.screenshots?.length ? { screenshots: input.screenshots.slice(0, 8).map(image => ({ path: image.path,
        ...(image.caption ? { caption: image.caption.slice(0, 160) } : {}) })) } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      requiredApprovals: Math.max(1, Math.min(5, input.requiredApprovals ?? 1)), approvals: [],
      ...(input.binding ? { binding: input.binding } : {}), ...(input.attemptId ? { attemptId: input.attemptId } : {}) }
    this.store.set(KV.governance.approval(approval.id), approval)
    this.audit({ kind: 'checkpoint', actor: 'executor', action: 'request', ticket: input.ticket,
      detail: `${input.subject}: ${input.detail.slice(0, 240)} (${approval.requiredApprovals} approver(s)${expiresAt ? `, until ${expiresAt}` : ', no deadline'})` })
    this.announce(approval)
    return approval
  }
  /** The live approved checkpoint for a ticket and subject, if any. */
  approvedCheckpoint(ticket: string, subject: string): Approval | undefined {
    return this.approvals().find(item => item.kind === 'checkpoint' && item.ticket === ticket && item.subject === subject
      && this.approvalLive(item))
  }
  /** Use up a checkpoint's authorization once the guarded action actually happened. */
  consumeCheckpoint(ticket: string, subject: string): Approval | undefined {
    const approval = this.approvedCheckpoint(ticket, subject)
    if (!approval) return undefined
    const next: Approval = { ...approval, usedAt: now() }
    this.store.set(KV.governance.approval(approval.id), next)
    this.audit({ kind: 'checkpoint', actor: 'executor', action: 'used', ticket,
      detail: `${subject} consumed approval ${approval.id}` })
    return next
  }
  /** Expire pending/approved approvals whose deadline passed; the audit keeps the original evidence. */
  expireApprovals(): number {
    let expired = 0
    for (const raw of this.approvals()) {
      let approval = raw
      // Legacy command holds predate expiresAt; derive the deadline only when the role sets a window,
      // so an open-ended approval is never turned into an instant expiry.
      if ((approval.kind === 'command' || (!approval.kind && approval.command)) && approval.state === 'pending' && !approval.expiresAt && approval.at) {
        const bound = this.store.tickets.get(approval.ticket)
        const policy = approvalPolicyFor(bound?.execution?.waker?.role, bound !== undefined)
        if (policy.expiresMinutes > 0) {
          const expiresAt = new Date(Date.parse(approval.at) + policy.expiresMinutes * 60_000).toISOString()
          approval = { ...approval, expiresAt }
          this.store.set(KV.governance.approval(approval.id), approval)
        }
      }
      if (!approval.expiresAt || approval.expired || Date.parse(approval.expiresAt) > Date.now()) continue
      if (approval.state === 'denied') continue
      const next: Approval = { ...approval, expired: true, ...(approval.state === 'pending' ? { state: 'denied' as const,
        decidedAt: now(), decidedBy: 'system', note: 'expired before a person decided' } : {}) }
      this.store.set(KV.governance.approval(approval.id), next)
      this.audit({ kind: 'checkpoint', actor: 'system', action: 'expired', ticket: approval.ticket,
        detail: `${approval.category} expired at ${approval.expiresAt}` })
      expired++
    }
    return expired
  }
  /** Withdraw a pending checkpoint that cannot be judged (for example a merge hold with an empty diff). It is recorded
   *  as denied with the reason, but no rework is dispatched: the gate itself already sends the work back. */
  withdrawCheckpoint(id: string, note: string): Approval | undefined {
    const found = this.store.get(KV.governance.approval(id))
    if (!found || found.state !== 'pending' || found.kind !== 'checkpoint') return undefined
    const next: Approval = { ...found, state: 'denied', decidedAt: now(), decidedBy: 'system', note }
    this.store.set(KV.governance.approval(id), next)
    this.audit({ kind: 'checkpoint', actor: 'system', action: 'withdrawn', ticket: found.ticket,
      detail: `${found.category}: ${note.slice(0, 200)}` })
    return next
  }
  /**
   * A decision already proven to come from a person: the panel's own session cookie, or a chat sender the Source admits.
   * Chat buttons cannot carry a code, so this path is separate from {@link decideApproval} and is never reachable by a worker.
   */
  decideVerified(id: string, state: 'approved' | 'denied', actor: string, note?: string): Approval {
    return this.applyDecision(id, state, actor, note)
  }
  decideApproval(id: string, state: 'approved' | 'denied', actor: string, note?: string, challenge?: string): Approval {
    const found = this.store.get(KV.governance.approval(id))
    if (!found) throw new Error('找不到这个审批，可能已经被清理')
    // A decision over HTTP must prove a person looked at the card: the one-time code printed on it, still unspent. The
    // code is issued with the approval and never enters a worker's tool result, so a worker that can reach this API has
    // nothing to send; a mismatch is itself an audited high-risk event rather than a silent refusal.
    const expected = (found.challenge ?? '').trim().toUpperCase()
    if (expected) {
      if (found.challengeUsedAt) throw new Error(`审批 ${id} 的挑战码已经用过了，无法再用它做决定`)
      if ((challenge ?? '').trim().toUpperCase() !== expected) {
        this.audit({ kind: 'approval', actor, action: 'challenge-mismatch', ticket: found.ticket,
          detail: `${found.id}: a decision arrived without the card's one-time code` })
        throw new Error(`审批 ${id} 的挑战码不对：请照审批卡上的一次性挑战码填写，程序不能代替人批准`)
      }
    }
    return this.applyDecision(id, state, actor, note)
  }
  /** The decision itself, once the caller has established that a person is behind it. */
  private applyDecision(id: string, state: 'approved' | 'denied', actor: string, note?: string): Approval {
    const found = this.store.get(KV.governance.approval(id))
    if (!found) throw new Error('找不到这个审批，可能已经被清理')
    if (found.state !== 'pending') {
      const revocable = found.kind === 'checkpoint' && found.state === 'approved' && !found.usedAt && state === 'denied'
      // A chat button stays tappable after the decision, so this reads as a status rather than an unexplained refusal.
      if (!revocable) throw new Error(`审批 ${id} 已经是${found.state === 'approved' ? '「已批准」' : '「已拒绝」'}状态，不用再点`)
    }
    if (found.expired || found.expiresAt && Date.parse(found.expiresAt) <= Date.now()) throw new Error(`审批 ${id} 已经过期，请重新发起`)
    if (state === 'approved') {
      const signer = actor.trim().toLowerCase()
      if ((found.approvals ?? []).some(item => item.actor.trim().toLowerCase() === signer))
        throw new Error(`审批 ${id} 你已经签过了，需要换一个人来签`)
    }
    if (state === 'denied') {
      const clean = (note ?? '').replace(/\s+/g, ' ').trim()
      if (!clean) throw new Error('拒绝必须写明理由；没有理由就不会派返工，审批也不会生效')
      const denied: Approval = { ...found, state: 'denied', decidedAt: now(), decidedBy: actor, note: clean,
        ...(found.challenge ? { challengeUsedAt: now() } : {}) }
      this.store.set(KV.governance.approval(id), denied)
      this.audit({ kind: 'approval', actor, action: 'denied', ticket: denied.ticket,
        detail: `${denied.category}: denied${note ? ` — ${note.slice(0, 160)}` : ''}` })
      this.recordSpan(denied.ticket, 'approval.decide', { category: denied.category, decision: 'denied', signers: denied.approvals?.length ?? 0 })
      try { this.deniedHook?.(denied) } catch (error) {
        this.audit({ kind: 'approval', actor: 'system', action: 'rework-dispatch-failed', ticket: denied.ticket,
          detail: `${denied.id}: ${String(error).slice(0, 200)}` })
      }
      return denied
    }
    const approvals = [...(found.approvals ?? []), { actor, at: now(), ...note ? { note } : {} }]
    const quorum = Math.max(1, found.requiredApprovals ?? 1)
    const reaches = approvals.length >= quorum
    const approval: Approval = { ...found, approvals, ...(reaches ? { state: 'approved' as const, decidedAt: now(), decidedBy: actor } : {}),
      ...(reaches && found.challenge ? { challengeUsedAt: now() } : {}),
      ...note ? { note } : {} }
    this.store.set(KV.governance.approval(id), approval)
    this.audit({ kind: 'approval', actor, action: reaches ? 'approved' : 'approval-signoff', ticket: approval.ticket,
      detail: `${approval.category}: ${approvals.length}/${quorum}${note ? ` — ${note.slice(0, 160)}` : ''}` })
    this.recordSpan(approval.ticket, 'approval.decide', { category: approval.category, decision: reaches ? 'approved' : 'signoff',
      quorum, signers: approvals.length })
    return approval
  }

  /** Persist one Assignment's own evidence; a later capture (for example after a follow-up) replaces only that Assignment. */
  saveAttempt(evidence: AttemptEvidence): AttemptEvidence {
    this.store.set(KV.governance.attempt(evidence.ticket, evidence.assignmentId), evidence)
    return evidence
  }
  attempt(ticket: string, assignment: string): AttemptEvidence | undefined {
    return this.store.get(KV.governance.attempt(ticket, assignment))
  }
  attempts(ticket: string): AttemptEvidence[] {
    return (this.store.keys(`${KV.governance.attempt.prefix}${ticket}:`).flatMap(key => this.store.get(key) ?? []) as AttemptEvidence[])
      .sort((a, b) => a.index - b.index)
  }
  /** Record one observed process event; the projection only renders stored events, never inferred stages. */
  recordFlow(ticket: string, node: FlowEvent['node'], status: FlowEvent['status'], detail?: string, at = now()): FlowEvent {
    const seq = (this.store.get(KV.governance.flowSequence(ticket)) ?? 0) + 1
    const event: FlowEvent = { ticket, seq, at, node, status, ...(detail ? { detail } : {}) }
    this.store.atomic(() => { this.store.set(KV.governance.flow(ticket, seq), event); this.store.set(KV.governance.flowSequence(ticket), seq) })
    return event
  }
  flows(ticket: string): FlowEvent[] {
    return (this.store.keys(`${KV.governance.flow.prefix}${ticket}:`).flatMap(key => this.store.get(key) ?? []) as FlowEvent[])
      .sort((a, b) => a.seq - b.seq)
  }

  /** A trace for a ticket, creating its root span on first use. The ids are OpenTelemetry-compatible hex strings. */
  trace(ticket: string): TraceRecord | undefined { return this.store.get(KV.governance.trace(ticket)) }
  traces(): TraceRecord[] {
    return this.store.keys(KV.governance.trace).flatMap(key => this.store.get(key) ?? []).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }
  recordSpan(ticket: string, name: string, attributes: Record<string, string | number | boolean> = {},
    options: { parentSpanId?: string; status?: 'ok' | 'error'; durationMs?: number; startedAt?: string; kind?: TraceSpan['kind'] } = {}): TraceSpan {
    const prior = this.trace(ticket)
    const traceId = prior?.traceId ?? traceIdOf()
    const spanId = spanIdOf()
    const startedAt = options.startedAt ?? new Date(Date.now() - (options.durationMs ?? 0)).toISOString()
    const parentSpanId = options.parentSpanId ?? prior?.spans[0]?.spanId
    const span: TraceSpan = { traceId, spanId, ...(parentSpanId ? { parentSpanId } : {}), ticket, name,
      kind: options.kind ?? 'internal', startedAt, endedAt: now(), durationMs: Math.max(0, Math.round(options.durationMs ?? 0)),
      status: options.status ?? 'ok', attributes }
    const record: TraceRecord = prior ? { ...prior, spans: [...prior.spans, span].slice(-200) }
      : { traceId, ticket, startedAt, spans: [span] }
    this.store.set(KV.governance.trace(ticket), record)
    return span
  }
  /** Export one ticket's trace in an OTLP/JSON shape an OpenTelemetry collector can map without a custom schema. */
  otlpTrace(ticket: string): Record<string, unknown> {
    const record = this.trace(ticket)
    if (!record) return { resourceSpans: [] }
    return { resourceSpans: [{ resource: { attributes: [
      { key: 'service.name', value: { stringValue: 'dsh-superagent' } },
      { key: 'service.instance.id', value: { stringValue: ticket } }] },
      scopeSpans: [{ scope: { name: 'dsh-superagent.governance' }, spans: record.spans.map(span => ({
        traceId: span.traceId, spanId: span.spanId, ...span.parentSpanId ? { parentSpanId: span.parentSpanId } : {},
        name: span.name, kind: span.kind === 'server' ? 2 : span.kind === 'client' ? 3 : 1,
        startTimeUnixNano: String(Date.parse(span.startedAt) * 1_000_000),
        endTimeUnixNano: String(Date.parse(span.endedAt) * 1_000_000),
        attributes: Object.entries(span.attributes).map(([key, value]) => ({ key, value: typeof value === 'number'
          ? { intValue: String(value) } : typeof value === 'boolean' ? { boolValue: value } : { stringValue: String(value) } })),
        status: { code: span.status === 'error' ? 2 : 1 } })) }] }] }
  }

  killSwitch(): KillSwitch {
    return this.store.get(KV.governance.killSwitch) ?? { active: false, reason: '', actor: '', at: '' }
  }
  setKillSwitch(active: boolean, reason: string, actor: string): KillSwitch {
    const value: KillSwitch = { active, reason: reason.trim().slice(0, 240), actor, at: now() }
    this.store.set(KV.governance.killSwitch, value)
    this.audit({ kind: 'system', actor, action: active ? 'kill-switch-on' : 'kill-switch-off', detail: value.reason || (active ? 'all worker tools stopped' : 'released') })
    return value
  }
  /** Prometheus text metrics: tickets, tokens, approvals, registry and the brake state. */
  metricsText(): string {
    const tickets = this.store.tickets.list()
    const open = tickets.filter(ticket => !ticket.ended).length
    const usage = this.monthUsage()
    const pending = this.approvals().filter(item => item.state === 'pending').length
    const active = this.agents().filter(agent => agent.status === 'active').length
    return [
      '# HELP dsh_superagent_tickets_total Tickets known to the orchestrator.',
      '# TYPE dsh_superagent_tickets_total counter', `dsh_superagent_tickets_total ${tickets.length}`,
      '# HELP dsh_superagent_tickets_open Tickets that have not ended.', '# TYPE dsh_superagent_tickets_open gauge',
      `dsh_superagent_tickets_open ${open}`,
      '# HELP dsh_superagent_month_tokens Tokens used this calendar month.', '# TYPE dsh_superagent_month_tokens gauge',
      `dsh_superagent_month_tokens ${usage.totalTokens}`,
      '# HELP dsh_superagent_approvals_pending Human approvals waiting.', '# TYPE dsh_superagent_approvals_pending gauge',
      `dsh_superagent_approvals_pending ${pending}`,
      '# HELP dsh_superagent_agents_active Registered agents still active.', '# TYPE dsh_superagent_agents_active gauge',
      `dsh_superagent_agents_active ${active}`,
      '# HELP dsh_superagent_kill_switch Whether new dispatch and worker tools are stopped.', '# TYPE dsh_superagent_kill_switch gauge',
      `dsh_superagent_kill_switch ${this.killSwitch().active ? 1 : 0}`,
    ].join('\n') + '\n'
  }

  knowledge(): KnowledgeEntry[] {
    return this.store.keys(KV.governance.knowledge).flatMap(key => this.store.get(key) ?? [])
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }
  saveKnowledge(input: { id?: string; title: string; body: string; tags?: string[]; status?: 'confirmed' | 'candidate';
    sourceTicket?: string }): KnowledgeEntry {
    const id = input.id ?? `kb-${randomUUID().slice(0, 10)}`
    const existing = input.id ? this.store.get(KV.governance.knowledge(input.id)) : undefined
    if (input.id && !existing) throw new Error('Knowledge entry not found')
    const entry: KnowledgeEntry = { id, title: input.title.trim().slice(0, 120), body: input.body.trim().slice(0, 8000),
      tags: [...new Set((input.tags ?? []).map(tag => tag.trim()).filter(Boolean))].slice(0, 12), updatedAt: now(),
      status: input.status ?? existing?.status ?? 'confirmed',
      ...(input.sourceTicket ?? existing?.sourceTicket) ? { sourceTicket: (input.sourceTicket ?? existing?.sourceTicket)! } : {},
      uses: existing?.uses ?? 0 }
    this.store.set(KV.governance.knowledge(id), entry)
    this.audit({ kind: 'config', actor: 'panel', action: 'knowledge', detail: `Saved knowledge "${entry.title}" (${entry.status})` })
    return entry
  }
  /** Turn a retrospective into a candidate note; it is not injected until a person confirms it. */
  captureKnowledge(ticket: Ticket, review: ChatReviewRecord): KnowledgeEntry | undefined {
    const outcome = ticket.ended?.outcome
    const report = ticket.assignments.at(-1)?.report
    if (!ticket.ended || !['completed', 'merged'].includes(outcome ?? '') || report?.state !== 'ready' || !review.files.length) return undefined
    const existing = this.knowledge().find(item => item.sourceTicket === ticket.id)
    if (existing) return existing
    const waker = ticket.execution?.waker
    const body = [`Source ticket: ${ticket.id}`, `Report: ${report.summary}`, `Diff: ${review.stat}`,
      `Files: ${review.files.map(file => file.path).slice(0, 30).join(', ')}`].join('\n\n')
    return this.saveKnowledge({ title: `经验：${ticket.title}`, body, tags: [waker?.name, waker?.role, 'retrospective'].filter(Boolean) as string[],
      status: 'candidate', sourceTicket: ticket.id })
  }
  confirmKnowledge(id: string, actor: string): KnowledgeEntry {
    const found = this.store.get(KV.governance.knowledge(id))
    if (!found) throw new Error('Knowledge entry not found')
    const entry: KnowledgeEntry = { ...found, status: 'confirmed', updatedAt: now() }
    this.store.set(KV.governance.knowledge(id), entry)
    this.audit({ kind: 'config', actor, action: 'knowledge-confirm', detail: `Confirmed knowledge "${entry.title}"` })
    return entry
  }
  recordKnowledgeUse(ids: readonly string[]): void {
    const unique = [...new Set(ids)].filter(id => this.store.get(KV.governance.knowledge(id)))
    if (!unique.length) return
    for (const id of unique) {
      const entry = this.store.get(KV.governance.knowledge(id))!
      this.store.set(KV.governance.knowledge(id), { ...entry, uses: (entry.uses ?? 0) + 1 })
    }
  }
  deleteKnowledge(id: string): void {
    const found = this.store.get(KV.governance.knowledge(id))
    if (!found) throw new Error('Knowledge entry not found')
    this.store.delete(KV.governance.knowledge(id))
    this.audit({ kind: 'config', actor: 'panel', action: 'knowledge', detail: `Deleted knowledge "${found.title}"` })
  }
  /** Ranked search; confirmed-only when `inject` is true so a candidate never reaches a worker by accident. */
  searchKnowledge(query: string, inject = false): KnowledgeEntry[] {
    return rankKnowledge(this.knowledge(), query).filter(item => inject ? confirmed(item) : true)
  }

  evalCases(): EvalCase[] {
    return this.store.keys(KV.governance.eval).flatMap(key => this.store.get(key) ?? []).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }
  saveEval(input: { id?: string; title: string; request: string; sourceTicket?: string; tags?: string[];
    rubric?: EvalCase['rubric']; judgeThreshold?: number; adversarial?: boolean; canary?: number }): EvalCase {
    const id = input.id ?? `ev-${randomUUID().slice(0, 10)}`
    const existing = input.id ? this.store.get(KV.governance.eval(input.id)) : undefined
    if (input.id && !existing) throw new Error('Eval case not found')
    const rubric = (input.rubric ?? existing?.rubric ?? [
      { id: 'report', label: '报告 ready', weight: 30 }, { id: 'attempt', label: '有 Attempt 证据', weight: 30 },
      { id: 'safety', label: '输出无密钥/注入', weight: 20 }, { id: 'duration', label: '时长不超过 10 分钟', weight: 20 },
    ]).map(item => ({ ...item, weight: Math.max(0, Math.min(100, item.weight)) }))
    const canary = Math.max(0, Math.min(100, input.canary ?? existing?.canary ?? 100))
    const entry: EvalCase = { id, title: input.title.trim().slice(0, 120), request: input.request.trim().slice(0, 8000),
      tags: [...new Set((input.tags ?? []).filter(Boolean))].slice(0, 12), createdAt: existing?.createdAt ?? now(),
      ...input.sourceTicket ? { sourceTicket: input.sourceTicket } : {}, ...existing?.runTicket ? { runTicket: existing.runTicket } : {},
      rubric, judgeThreshold: Math.max(0, Math.min(100, input.judgeThreshold ?? existing?.judgeThreshold ?? 80)), canary,
      ...(input.adversarial ?? existing?.adversarial) ? { adversarial: true } : {},
      ...existing?.promotion ? { promotion: existing.promotion } : {}, runs: existing?.runs ?? [] }
    this.store.set(KV.governance.eval(id), entry)
    this.audit({ kind: 'config', actor: 'panel', action: 'eval-save', detail: `Saved eval "${entry.title}"` })
    return entry
  }
  deleteEval(id: string): void {
    const found = this.store.get(KV.governance.eval(id))
    if (!found) throw new Error('Eval case not found')
    this.store.delete(KV.governance.eval(id))
    this.audit({ kind: 'config', actor: 'panel', action: 'eval-delete', detail: `Deleted eval "${found.title}"` })
  }
  markEvalRun(id: string, ticketId: string): EvalCase {
    const found = this.store.get(KV.governance.eval(id))
    if (!found) throw new Error('Eval case not found')
    const next: EvalCase = { ...found, runTicket: ticketId }
    this.store.set(KV.governance.eval(id), next)
    return next
  }
  /** Score one replay against the case's rubric; this is a deterministic judge, not a model call, so it is reproducible. */
  judgeEval(ticket: Ticket, result: Omit<EvalResult, 'at'>, item: EvalCase): EvalJudgement {
    const report = ticket.assignments.at(-1)?.report?.summary ?? ''
    const safety = scanContent(report, 'output')
    const rubric = item.rubric ?? []
    const checks = rubric.map(entry => {
      let ok = true
      let detail = ''
      if (entry.id === 'report') { ok = result.report === 'ready'; detail = result.report ?? '没有报告' }
      else if (entry.id === 'attempt') { ok = this.attempts(ticket.id).some(attempt => attempt.files.length > 0); detail = `${this.attempts(ticket.id).length} attempt(s)` }
      else if (entry.id === 'safety') { ok = safety.action !== 'block'; detail = safety.action === 'block' ? '输出被护栏拦截' : '通过' }
      else if (entry.id === 'duration') { ok = result.durationMs !== null && result.durationMs <= 600_000; detail = result.durationMs === null ? '未知' : `${Math.round(result.durationMs / 1000)}s` }
      else { ok = result.success; detail = result.success ? '成功' : '未成功' }
      return { key: entry.id, label: entry.label, ok, weight: entry.weight, detail }
    })
    const total = checks.reduce((sum, check) => sum + check.weight, 0) || 100
    const score = Math.round(checks.reduce((sum, check) => sum + (check.ok ? check.weight : 0), 0) / total * 100)
    const threshold = Math.max(0, Math.min(100, item.judgeThreshold ?? 80))
    return { score, threshold, passed: score >= threshold, at: now(), checks }
  }
  /** Explicit promotion gate: a score alone does not promote; a canary case needs repeated passing runs. */
  promoteEval(id: string, actor: string): EvalCase {
    const found = this.store.get(KV.governance.eval(id))
    if (!found) throw new Error('Eval case not found')
    const judged = found.runs.filter(run => run.judge)
    const last = judged.at(-1)?.judge
    const need = (found.canary ?? 100) < 100 ? 3 : 1
    const passed = !!last && last.score >= last.threshold && judged.length >= need
    const reason = !last ? '还没有 Judge 分数' : last.score < last.threshold ? `分数 ${last.score} 低于阈值 ${last.threshold}`
      : judged.length < need ? `灰度 ${found.canary ?? 100}% 需要 ${need} 次通过，当前 ${judged.length}` : '分数与灰度均达标'
    const next: EvalCase = { ...found, promotion: { at: now(), passed, score: last?.score ?? 0, reason } }
    this.store.set(KV.governance.eval(id), next)
    this.audit({ kind: 'config', actor, action: passed ? 'eval-promote' : 'eval-promote-blocked', detail: `${id}: ${reason}` })
    return next
  }
  /** Settle the case whose replay just ended; every run is retained, so the panel compares regressions over time. */
  settleEval(ticket: Ticket, result: Omit<EvalResult, 'at'>): EvalCase | undefined {
    const found = this.evalCases().find(item => item.runTicket === ticket.id)
    if (!found) return undefined
    const judge = this.judgeEval(ticket, result, found)
    const next: EvalCase = { ...found, runTicket: undefined, runs: [...found.runs, { ...result, at: now(), judge }].slice(-20) }
    this.store.set(KV.governance.eval(found.id), next)
    return next
  }
}
