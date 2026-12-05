/**
 * Project verification policy.
 *
 * The model may generate and may look for defects, but it never decides that the work is correct. A gate passes
 * only when deterministic tools produced green evidence, the blind review packet was reviewed without production
 * history, any cross-model requirement is met, and a human signed the gate. Review text is evidence for a person,
 * not a verdict the model can cast.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Project, ProjectGate, ProjectRisk, ProjectType } from './projects.ts'

export const VERIFICATION_CHECK_KINDS = ['typecheck', 'build', 'unit', 'integration', 'sast', 'secret', 'dependency',
  'mutation', 'property', 'differential', 'fuzz', 'formal'] as const
export type VerificationCheckKind = typeof VERIFICATION_CHECK_KINDS[number]
export type ReviewChecklist = 'correctness' | 'spec'
export type ReviewSeverity = 'critical' | 'major' | 'minor'
export type VerificationMode = 'auto' | 'single-model' | 'multi-model'

/** A team rule the reviewer must apply; `path` is an optional glob so a rule can target one part of the repository. */
export interface ReviewRule {
  path?: string
  text: string
}

/** A pattern the team has already decided is intentional; matched findings stay visible but never block a gate. */
export interface ReviewIgnoreRule {
  path: string
  /** Optional issue-text filter, so one noisy rule does not blanket-ignore every finding in the file. */
  issue?: string
  reason?: string
}

/** A read-only repository excerpt included with the diff so a reviewer can judge cross-file impact, not just the hunk. */
export interface ReviewContextFile {
  path: string
  reason: string
  content: string
  truncated?: boolean
}

/** A model identity recorded on a project member and on every review pass; no secret or provider credential. */
export interface ModelFingerprint {
  provider: string
  model: string
  reasoningEffort?: string
  /** Training/lineage family; unlike provider endpoint, this is what makes two reviewers meaningfully independent. */
  family?: string
  /** Size/variant inside a family, e.g. flash/pro; two variants of one family are weak diversity. */
  variant?: string
}

export const CHECK_LABELS: Record<VerificationCheckKind, string> = {
  typecheck: '类型检查', build: '构建', unit: '单元测试', integration: '集成 / E2E', sast: '静态安全扫描',
  secret: '密钥扫描', dependency: '依赖漏洞审计', mutation: '变异测试', property: '属性 / 契约测试',
  differential: '差分 / 回归对比', fuzz: '模糊测试', formal: '形式化验证',
}

export interface VerificationCheck {
  kind: VerificationCheckKind
  command: string
  ok: boolean
  output: string
  at: string
  mutationScore?: number
  survivingMutants?: number
}

export interface VerificationPolicy {
  /** New projects created from the panel or an external intake enable this; legacy projects without it keep old gates. */
  enforced: boolean
  /** `auto` uses a different reviewer model only when the reviewer role has an explicit second model; otherwise single-model rules apply. */
  mode: VerificationMode
  /** Force the reviewer to use at least this many distinct models; 1 keeps a single reviewer model legal. */
  minReviewerModels: number
  /** Read-only repository context included with the diff; 0 keeps the strict diff-only packet. */
  maxContextFiles: number
  /** Hard cap for the context packet in characters, so a monorepo cannot silently exhaust the reviewer window. */
  maxContextChars: number
  /** Team rules appended to the blind packet; a rule may target a path glob. */
  rules: ReviewRule[]
  /** Paths the team already accepted as intentional; matching findings are visible but non-blocking. */
  knownNonIssues: ReviewIgnoreRule[]
  /** Findings below this confidence are marked ignored; 0 disables the filter. */
  confidenceThreshold: number
  /** High-risk work must show a runnable repro for critical/major findings; unproven ones stay visible but stop blocking. */
  requireRepro?: boolean
  /** Optional per-pass reviewer token ceiling; 0 disables it. */
  maxReviewTokens: number
  /** Optional per-pass wall-clock ceiling in minutes; 0 disables it. */
  maxReviewMinutes: number
  /** Review in a fresh session with only the packet, never the production conversation or implementer report. */
  blindReview: boolean
  /** One correctness pass is mandatory; high-risk projects add a second spec/regression pass. */
  reviewPasses: 1 | 2
  /** A diff larger than this is split into chunks and the review is marked incomplete, so the gate blocks. */
  maxDiffLines: number
  /** Total diff budget across all chunks; exceeding it truncates the packet and blocks the gate. */
  maxReviewDiffLines: number
  /** Optional SAST baseline file; the scanner should report only new findings relative to this snapshot. */
  sastBaseline: string
  required: VerificationCheckKind[]
  /** Mutation score floor in percent; only enforced when `mutation` is required. */
  mutationThreshold: number
  /** Release still needs a named human; the model cannot sign a gate. */
  requireHumanSignoff: boolean
  /** A high-risk release may record an explicit, reasoned risk acceptance alongside its one human signer. */
  allowRiskAcceptance: boolean
}

export interface ReviewFinding {
  id: string
  severity: ReviewSeverity
  file: string
  line?: number
  issue: string
  evidence: string
  /** One command, or a minimal input/sequence, that reproduces the finding; critical/major are expected to carry one. */
  repro?: string
  suggestion?: string
  /** Model's own 0-100 confidence; recorded for triage and optional filtering, never treated as proof. */
  confidence?: number
  /** Team rule this finding was checked against, when the reviewer names one. */
  rule?: string
  /** Set by the policy's known-non-issues list or the confidence floor; such findings never block a gate. */
  ignored?: boolean
  ignoreReason?: string
  /** Human triage note, separate from the model's evidence. */
  triageNote?: string
  /** The human decision that owns this finding; a later policy edit must not silently override it. */
  triage?: ReviewTriage
  resolved?: boolean
}

export interface ReviewRun {
  pass: 1 | 2
  checklist: ReviewChecklist
  coverage: 'complete' | 'partial'
  at: string
  actor: string
  /** The model that produced this review; absent for a human-only/manual record, which cannot satisfy a multi-model gate. */
  model?: ModelFingerprint
  status: 'passed' | 'failed'
  findings: ReviewFinding[]
  summary: string
  packetDigest: string
  diffLines: number
  chunks: number
  /** Reviewer ticket's total model tokens, when governance recorded them. */
  tokens?: number
  /** Reviewer ticket wall-clock duration from creation to collection. */
  durationMs?: number
  /** Repository context files included with this pass, if any. */
  contextFiles?: number
}

export interface PendingReview {
  at: string
  digest: string
  diffLines: number
  chunks: number
  files: string[]
  truncated: boolean
  base?: string
  contextFiles?: number
}

export interface VerificationState {
  policy: VerificationPolicy
  checks: VerificationCheck[]
  reviews: ReviewRun[]
  /** Derived review-independence metrics; recomputed whenever a pass is recorded, never used as a gate. */
  metrics?: ReviewMetrics
  pendingReview?: PendingReview
  riskAcceptance?: { at: string; actor: string; reason: string; scope: string
    /** Two distinct people must accept; a single acceptance stays visible but does not replace the second signer. */
    approvals?: { actor: string; reason: string; at: string }[] }
  lastRunAt?: string
}

export interface ReviewMetrics {
  completedPasses: number
  failedPasses: number
  blockingFindings: number
  uniqueBlockingFindings: number
  resolvedBlockingFindings: number
  reviewerModels: number
  sameFamilyPasses: number
  crossFamilyPasses: number
  /** Findings marked ignored by known-non-issues or a confidence floor. */
  ignoredFindings: number
  /** Findings with no model confidence, or below 50, to make weak evidence visible. */
  lowConfidenceFindings: number
  /** Sum of reviewer tokens and wall-clock minutes for passes that recorded them. */
  reviewTokens: number
  reviewMinutes: number
  /** Passes that exceeded a configured token/time ceiling. */
  overBudgetPasses: number
  /** Passes that cannot be checked because a configured ceiling has no recorded usage or duration. */
  budgetMissingPasses: number
  /** 1 - Jaccard of the two passes' blocking findings; null when fewer than two passes or no findings. */
  disagreementRate: number | null
  /** Resolved unique blocking findings / unique blocking findings; a proxy for reviewer rescue, not proof. */
  rescueRate: number | null
}

export interface ReviewInput {
  checklist?: ReviewChecklist
  verdict: 'passed' | 'failed'
  summary: string
  findings?: ReviewFinding[]
  coverage?: 'complete' | 'partial'
  /** The reviewer model; the runtime fills this from the ticket's staffing when the result file omits it. */
  model?: ModelFingerprint
  /** Reviewer usage, filled by the runtime when available; manual records may omit it. */
  tokens?: number
  durationMs?: number
}

const BASE_REQUIRED: VerificationCheckKind[] = ['typecheck', 'build', 'unit', 'sast', 'secret', 'dependency']
const isKind = (value: unknown): value is VerificationCheckKind =>
  typeof value === 'string' && (VERIFICATION_CHECK_KINDS as readonly string[]).includes(value)
const clamp = (value: number, lower: number, upper: number): number => Math.max(lower, Math.min(upper, Math.round(value)))
/** A numeric policy value that keeps an explicit 0 (meaning "disabled") instead of falling back to the default. */
const bounded = (value: unknown, fallback: number, lower: number, upper: number): number => {
  const parsed = Number(value)
  return value !== undefined && value !== null && Number.isFinite(parsed) ? clamp(parsed, lower, upper) : fallback
}
const clean = (value: unknown, max: number): string => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''

/** The strongest default a project can carry without asking a person to configure every command. */
export function defaultVerificationPolicy(risk: ProjectRisk, type: ProjectType, enforced = true): VerificationPolicy {
  const required = [...BASE_REQUIRED]
  if (risk === 'medium' || risk === 'high') required.push('integration')
  if (risk === 'high') required.push('mutation', 'sast')
  if (type === 'security') required.push('sast')
  return {
    enforced,
    mode: 'auto',
    minReviewerModels: 1,
    maxContextFiles: 6,
    maxContextChars: 48_000,
    rules: [],
    knownNonIssues: [],
    confidenceThreshold: 0,
    requireRepro: risk === 'high' || type === 'security',
    maxReviewTokens: 250_000,
    maxReviewMinutes: 0,
    blindReview: true,
    reviewPasses: risk === 'high' || type === 'security' ? 2 : 1,
    maxDiffLines: 200,
    // The packet is paged, so the reviewer can read a real diff in full. A 400-line default cut every change larger
    // than a few files mid-file, and the reviewer could then only ever answer coverage=partial and block the relay.
    maxReviewDiffLines: 20_000,
    sastBaseline: '.dsh/sast-baseline.json',
    required: [...new Set(required)],
    mutationThreshold: 80,
    requireHumanSignoff: true,
    allowRiskAcceptance: true,
  }
}

/** Normalize a partial policy from the panel/API; unknown check kinds are dropped rather than silently enforced. */
export function normalizeVerificationPolicy(input: Partial<VerificationPolicy> | undefined, risk: ProjectRisk, type: ProjectType): VerificationPolicy {
  const base = defaultVerificationPolicy(risk, type, input?.enforced ?? false)
  if (!input) return base
  const required = Array.isArray(input.required) ? input.required.filter(isKind) : base.required
  return {
    ...base,
    enforced: input.enforced ?? base.enforced,
    mode: input.mode === 'single-model' || input.mode === 'multi-model' || input.mode === 'auto' ? input.mode : base.mode,
    minReviewerModels: bounded(input.minReviewerModels, base.minReviewerModels, 1, 4),
    maxContextFiles: bounded(input.maxContextFiles, base.maxContextFiles, 0, 40),
    maxContextChars: bounded(input.maxContextChars, base.maxContextChars, 20_000, 400_000),
    rules: normalizeRules(input.rules),
    knownNonIssues: normalizeIgnoreRules(input.knownNonIssues),
    confidenceThreshold: bounded(input.confidenceThreshold, base.confidenceThreshold, 0, 100),
    requireRepro: input.requireRepro ?? base.requireRepro === true,
    maxReviewTokens: bounded(input.maxReviewTokens, base.maxReviewTokens, 0, 10_000_000),
    maxReviewMinutes: bounded(input.maxReviewMinutes, base.maxReviewMinutes, 0, 240),
    blindReview: input.blindReview ?? base.blindReview,
    reviewPasses: input.reviewPasses === 2 ? 2 : 1,
    maxDiffLines: bounded(input.maxDiffLines, base.maxDiffLines, 10, 2000),
    maxReviewDiffLines: bounded(input.maxReviewDiffLines, base.maxReviewDiffLines, 100, REVIEW_PACKET_LINE_CAP),
    sastBaseline: clean(input.sastBaseline, 300) || base.sastBaseline,
    required: [...new Set(required)],
    mutationThreshold: bounded(input.mutationThreshold, base.mutationThreshold, 0, 100),
    requireHumanSignoff: input.requireHumanSignoff ?? base.requireHumanSignoff,
    allowRiskAcceptance: input.allowRiskAcceptance ?? base.allowRiskAcceptance,
  }
}

/** Bound and de-duplicate reviewer rules so a pasted policy cannot make the blind packet unbounded. */
export function normalizeRules(value: unknown): ReviewRule[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.slice(0, 20).flatMap(entry => {
    if (!entry || typeof entry !== 'object') return []
    const item = entry as Record<string, unknown>
    const text = clean(item.text, 500)
    const path = clean(item.path, 200)
    if (!text) return []
    const key = `${path}\u0000${text}`
    if (seen.has(key)) return []
    seen.add(key)
    return [{ ...(path ? { path } : {}), text }]
  })
}

/** Bound known-non-issue patterns; a blank pattern would otherwise ignore every finding. */
export function normalizeIgnoreRules(value: unknown): ReviewIgnoreRule[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.slice(0, 50).flatMap(entry => {
    if (!entry || typeof entry !== 'object') return []
    const item = entry as Record<string, unknown>
    const path = clean(item.path, 200)
    const issue = clean(item.issue, 200)
    const reason = clean(item.reason, 300)
    if (!path || seen.has(`${path}\u0000${issue}`)) return []
    seen.add(`${path}\u0000${issue}`)
    return [{ path, ...(issue ? { issue } : {}), ...(reason ? { reason } : {}) }]
  })
}

export function initVerification(input: Partial<VerificationPolicy> | undefined, risk: ProjectRisk, type: ProjectType): VerificationState {
  return { policy: normalizeVerificationPolicy(input, risk, type), checks: [], reviews: [] }
}

/** Guess the evidence category from the command so a person does not have to label every line. */
export function classifyCheckKind(command: string): VerificationCheckKind {
  const text = command.toLowerCase()
  if (/mutation|stryker|mutmut|pitest|mutant/.test(text)) return 'mutation'
  if (/gitleaks|secretlint|trufflehog|detect-secrets|secret scan/.test(text)) return 'secret'
  if (/semgrep|codeql|bandit|sonarqube|sonar-scanner|sast|security scan/.test(text)) return 'sast'
  if (/npm audit|pnpm audit|yarn audit|osv-scanner|dependency-check|audit-ci|pip-audit/.test(text)) return 'dependency'
  if (/hypothesis|fast-check|proptest|property-based|property test/.test(text)) return 'property'
  if (/differential|golden|snapshot|approval test|regression compare/.test(text)) return 'differential'
  if (/afl|libfuzzer|fuzz/.test(text)) return 'fuzz'
  if (/dafny|lean |lean4|coq|verus|smt|formal proof|proof-carrying/.test(text)) return 'formal'
  if (/tsc|typecheck|mypy|pyright|vue-tsc/.test(text)) return 'typecheck'
  if (/integration|e2e|playwright|cypress|selenium/.test(text)) return 'integration'
  if (/build|compile|bundle/.test(text)) return 'build'
  return 'unit'
}

/** Read a mutation runner's percent from a bounded log tail; unknown output is undefined, never a guessed pass. */
export function parseMutationScore(output: string): number | undefined {
  const patterns = [
    /mutation score[^0-9]*([0-9]+(?:\.[0-9]+)?)\s*%/i,
    /([0-9]+(?:\.[0-9]+)?)\s*%\s*mutation score/i,
    /mutation score[^0-9]*([0-9]+(?:\.[0-9]+)?)/i,
  ]
  for (const pattern of patterns) {
    const match = output.match(pattern)
    const value = match?.[1] ? Number(match[1]) : undefined
    if (Number.isFinite(value)) return Math.max(0, Math.min(100, value as number))
  }
  return undefined
}

export const digestText = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32)

export interface DiffPacket {
  chunks: string[]
  lines: number
  files: string[]
  truncated: boolean
  digest: string
}

/**
 * Hard ceiling on the whole blind packet. A reviewer that must read every changed line has one message budget: below
 * this the packet is still marked truncated and coverage=partial, never silently complete.
 */
export const REVIEW_PACKET_LINE_CAP = 60_000

/**
 * Generated and vendored files a reviewer never judges: lockfiles, minified output, build artifacts and binary blobs.
 * Dropping them keeps a real implementation diff inside the packet instead of letting `package-lock.json` eat the budget.
 */
const REVIEW_NOISE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|go\.sum|node_modules|dist|build|out|coverage|vendor|third_party|\.next|target)(\/|$)|\.min\.(?:js|css)$|\.map$|\.snap$/i

/** Whether a repo-relative path is generated/vendored output that a blind review must not spend its budget on. */
export const reviewNoisePath = (path: string): boolean => REVIEW_NOISE.test(path.replace(/\\/g, '/').replace(/^\.?\//, ''))

/**
 * Split a unified diff into per-file blocks and drop the generated ones, with their paths, so the packet can say what
 * was deliberately left out instead of the reviewer discovering a silent hole.
 */
export function dropReviewNoise(diff: string): { text: string; dropped: string[] } {
  const blocks = diff.split(/^(?=diff --git )/m).filter(Boolean)
  const kept: string[] = []
  const dropped: string[] = []
  for (const block of blocks) {
    const path = /^diff --git a\/(.+?) b\//.exec(block)?.[1]
    if (path && reviewNoisePath(path)) { dropped.push(path); continue }
    kept.push(block)
  }
  return { text: kept.join(''), dropped }
}

/** Per-file diff blocks keyed by path; the same path can appear twice (committed plus dirty), so the latest wins. */
function diffBlocksByPath(diff: string): { path: string; block: string; chars: number }[] {
  const map = new Map<string, { path: string; block: string; chars: number }>()
  for (const block of diff.split(/^(?=diff --git )/m).filter(Boolean)) {
    const path = /^diff --git a\/(.+?) b\//.exec(block)?.[1]
    if (!path) continue
    // The worktree/staged block is appended after the committed one and is the state the reviewer must judge.
    map.set(path, { path, block, chars: block.length })
  }
  return [...map.values()]
}

/**
 * A 300k-char implementation diff does not fit one reviewer message or one context window, however the packet is
 * paged. Batching is how production reviewers handle it: cut the diff into `passes` scopes of comparable size, each
 * complete on its own, and require every pass before the gate may pass. Returns one diff string per pass, in path order.
 */
export function partitionReviewDiff(diff: string, passes: number): { diffs: string[]; files: string[][] } {
  const blocks = diffBlocksByPath(diff).sort((left, right) => left.path.localeCompare(right.path))
  const buckets = Math.max(1, Math.min(passes, 4))
  const target = blocks.reduce((sum, item) => sum + item.chars, 0) / buckets
  const diffs: string[] = [], files: string[][] = []
  let buffer: string[] = [], paths: string[] = [], consumed = 0
  const close = (): void => { diffs.push(buffer.join('')); files.push(paths); buffer = []; paths = [] }
  for (const item of blocks) {
    // Close the scope at its size boundary so each pass carries a comparable share of the change.
    if (buffer.length && diffs.length < buckets - 1 && consumed + item.chars > target * (diffs.length + 1)) close()
    buffer.push(item.block)
    paths.push(item.path)
    consumed += item.chars
  }
  if (buffer.length) close()
  while (diffs.length < buckets) { diffs.push(''); files.push([]) }
  return { diffs, files }
}

/**
 * Pack a diff into bounded chunks. A single huge diff is deliberately marked incomplete instead of being silently
 * truncated: SWE-PRBench and real-PR evaluations show review quality collapsing as the diff grows.
 */
export function chunkDiff(diff: string, maxLines: number, maxTotalLines?: number): DiffPacket {
  const lines = diff.split(/\r?\n/)
  const limit = clamp(maxLines, 10, 2000)
  const files = [...new Set([...diff.matchAll(/^diff --git a\/(.+?) b\//gm)].map(match => match[1] ?? '').filter(Boolean))]
  const chunks: string[] = []
  const maxTotal = clamp(maxTotalLines ?? limit * 4, 10, REVIEW_PACKET_LINE_CAP)
  // Cut on a file boundary when the cap has to bite: half a file is worse than a whole one, because the reviewer then
  // sees a fragment and can only report coverage=partial forever. The packet is a paged resource, so raising the cap
  // costs the reviewer a few more reads rather than losing the change.
  let kept = lines.slice(0, maxTotal)
  if (lines.length > maxTotal) {
    for (let index = kept.length - 1; index > 0; index--) {
      if (/^diff --git /.test(kept[index] ?? '')) { kept = kept.slice(0, index); break }
    }
  }
  for (let index = 0; index < kept.length; index += limit) chunks.push(kept.slice(index, index + limit).join('\n'))
  return { chunks: chunks.length ? chunks : ['（空 diff）'], lines: lines.length, files, truncated: lines.length > maxTotal, digest: digestText(diff) }
}

/**
 * Convert a small glob subset (`*`, `**`, `?`) to a path regex. Patterns are matched against repo-relative paths,
 * and a pattern without a slash also matches a basename so `*.generated.ts` behaves as people expect.
 */
export function globMatches(pattern: string, path: string): boolean {
  const normalized = path.replace(/\\/g, '/').replace(/^\.?\//, '')
  const trimmed = pattern.trim().replace(/\\/g, '/').replace(/^\.?\//, '')
  if (!trimmed) return false
  const source = trimmed.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '.*')
  const regex = new RegExp(`^${source}$`)
  return regex.test(normalized) || (!trimmed.includes('/') && regex.test(normalized.split('/').at(-1) ?? ''))
}

/** Rules that apply to at least one changed file; a path-less rule applies to every review. */
export function applicableRules(rules: ReviewRule[], files: string[]): ReviewRule[] {
  return rules.filter(rule => !rule.path || files.some(file => globMatches(rule.path!, file)))
}

/** The first known-non-issue rule matching a finding path and (when set) its issue text. */
export function matchingIgnoreRule(rules: ReviewIgnoreRule[], path: string, issue?: string): ReviewIgnoreRule | undefined {
  return rules.find(rule => globMatches(rule.path, path)
    && (!rule.issue || (issue ?? '').toLocaleLowerCase().includes(rule.issue.toLocaleLowerCase())))
}

/** Find the strongest duplicate of a finding: severity wins, then confidence, so a weak duplicate cannot hide a real one. */
const severityRank: Record<ReviewSeverity, number> = { minor: 1, major: 2, critical: 3 }

/** De-duplicate findings within one pass by file/line/issue; keep the strongest evidence and the highest confidence. */
export function dedupeFindings(findings: ReviewFinding[]): ReviewFinding[] {
  const merged = new Map<string, ReviewFinding>()
  for (const finding of findings) {
    const key = findingKey(finding)
    const existing = merged.get(key)
    if (!existing) { merged.set(key, finding); continue }
    const stronger = severityRank[finding.severity] >= severityRank[existing.severity] ? finding : existing
    const confidence = Math.max(existing.confidence ?? 0, finding.confidence ?? 0)
    merged.set(key, {
      ...stronger,
      id: existing.id,
      evidence: stronger.evidence || existing.evidence,
      repro: stronger.repro ?? existing.repro,
      suggestion: stronger.suggestion ?? existing.suggestion,
      ...(confidence ? { confidence } : {}),
      resolved: existing.resolved || finding.resolved ? true : stronger.resolved,
    })
  }
  return [...merged.values()]
}

/** Explain why a finding is non-blocking under the policy, without dropping it from the audit trail. */
function policyIgnoreReason(finding: ReviewFinding, rules: ReviewIgnoreRule[], threshold: number, requireRepro = false): string | undefined {
  const match = matchingIgnoreRule(rules, finding.file, finding.issue)
  if (match) return `known non-issue: ${match.reason ?? match.path}`
  if (threshold > 0 && finding.confidence !== undefined && finding.confidence < threshold) {
    return `confidence ${finding.confidence} below threshold ${threshold}`
  }
  if (requireRepro && (finding.severity === 'critical' || finding.severity === 'major') && !finding.repro) {
    return '未提供可复跑的 repro：高风险项按策略只记录、不阻塞，等复现后再升级'
  }
  return undefined
}

/**
 * Re-apply a changed policy to recorded findings. A finding a person already triaged keeps that decision; only
 * policy-owned findings are recomputed, so editing known non-issues or the confidence floor takes effect without
 * silently overriding a human decision.
 */
export function applyPolicyIgnores(project: Project): void {
  const policy = project.verification?.policy
  if (!policy) return
  for (const run of project.verification?.reviews ?? []) {
    for (const finding of run.findings) {
      if (finding.triage) continue
      const reason = policyIgnoreReason(finding, policy.knownNonIssues ?? [], policy.confidenceThreshold ?? 0, policy.requireRepro === true)
      if (reason) {
        finding.ignored = true
        finding.ignoreReason = reason
      } else {
        delete finding.ignored
        delete finding.ignoreReason
      }
    }
  }
}

export interface ReviewPacketInput {
  project: Pick<Project, 'id' | 'title' | 'requirement' | 'risk' | 'type'>
  itemTitle: string
  acceptance: string
  diff: string
  checks: VerificationCheck[]
  pass: 1 | 2
  checklist: ReviewChecklist
  maxDiffLines: number
  /** Total budget for the whole packet; omitted keeps the legacy four-chunk ceiling. */
  maxReviewDiffLines?: number
  base?: string
  /** Read-only related files; content is bounded by the caller and never includes git history. */
  context?: ReviewContextFile[]
  /** Generated/vendored paths deliberately left out of the diff, named so the reviewer knows the packet is complete for code. */
  omitted?: string[]
  /** Batching position when the change was cut into several independent review scopes. */
  scope?: { pass: number; passes: number }
  rules?: ReviewRule[]
  knownNonIssues?: ReviewIgnoreRule[]
}

/** Build the only thing a reviewer sees: requirement, acceptance, tool evidence and diff. No production history. */
export function buildReviewPacket(input: ReviewPacketInput): { text: string; pending: PendingReview } {
  const packed = chunkDiff(input.diff, input.maxDiffLines, input.maxReviewDiffLines)
  const checklist = input.checklist === 'spec'
    ? '需求/契约/回归：逐条对照验收标准，找漏实现、边界、兼容和回归；不要评价代码风格。'
    : '正确性：找逻辑错误、空值/边界、并发、错误处理、资源泄漏、注入和测试盲区；不要评价代码风格。'
  const severity = '严重度定义：critical = 数据丢失、越权/鉴权绕过、金额算错、不可逆迁移、正常路径崩溃或契约破坏；'
    + 'major = 现实边界条件下会失败、吞错、竞态、重试重复、兼容性破坏；minor = 当前不产生运行时后果但脆弱。'
    + '不要报纯格式、命名、import 顺序、注释风格或“可以再抽个函数”。'
  // 取自 Anthropic 官方 code-review 插件的取舍：只留高信号问题，其余一律不报，宁缺毋滥。
  const signal = '高信号门槛：只报三类——(1) 会编译/解析失败（语法、类型、缺 import、未解析引用）；'
    + '(2) 不管输入如何都会稳定产生错误结果（明确的逻辑错误）；(3) 明确违反验收标准或团队规则，且能引用规则原文。'
    + '以下一律不报：本次改动之前就存在的问题（除非这次改动让它变可达）、看起来像 bug 其实是对的、'
    + '资深工程师不会提的吹毛求疵、linter 能抓的问题（不要为此去跑 linter）、验收标准没要求的泛泛质量建议、'
    + '以及代码里已用 ignore 注释显式静音的规则违规。同一个问题只写一条，重复的合并进 evidence。'
  const checks = input.checks.length
    ? input.checks.map(check => `- ${check.ok ? '通过' : '失败'} · ${CHECK_LABELS[check.kind]} · ${check.command}`
      + `${check.mutationScore !== undefined ? ` · 变异分数 ${check.mutationScore}%` : ''}`).join('\n')
    : '- 本遍还没有工具证据：执行类证据（测试、构建、SAST、覆盖率）由 QA/构建门单独核对，不由这一遍代替，'
      + '也不要因此把这一遍判成失败或 coverage=partial。但 summary 里不得声称“已跑通/已验证”，跳过的验证写进“未能验证”。'
  const rules = applicableRules(input.rules ?? [], packed.files)
  const ruleText = rules.length
    ? `团队规则（与本 diff 有关；违反时在 finding 的 rule 字段写明规则）：\n${rules.map(rule => `- ${rule.path ? `[${rule.path}] ` : ''}${rule.text}`).join('\n')}`
    : '团队规则：无额外规则；以需求、验收标准和通用正确性为准。'
  const ignoreText = input.knownNonIssues?.length
    ? `已确认的非问题（不要重复报；匹配的 finding 不会阻塞门禁）：\n${input.knownNonIssues.map(rule => `- ${rule.path}${rule.issue ? `（仅问题含“${rule.issue}”）` : ''}${rule.reason ? `：${rule.reason}` : ''}`).join('\n')}`
    : '已确认的非问题：无。'
  const omittedText = input.omitted?.length
    ? `已排除的生成物 / 锁文件（不计入 diff，也不要为它们提 finding）：\n${input.omitted.map(path => `- ${path}`).join('\n')}`
    : undefined
  const scopeText = input.scope && input.scope.passes > 1
    ? `分批盲审：本次改动被切成 ${input.scope.passes} 个互不重叠的范围，你是第 ${input.scope.pass} 批。`
      + '本包只包含本批文件，且本批是完整的；不要因为看不到其他批的文件而判 coverage=partial，也不要把它们写成缺失。'
    : undefined
  const contextText = input.context?.length
    ? `相关仓库上下文（只读，用来判断调用方/契约/共享类型；不是实现者报告，也不含 git 历史）：\n`
      + input.context.map(file => `--- ${file.path}（${file.reason}${file.truncated ? '，已截断' : ''}） ---\n${file.content}`).join('\n')
    : '相关仓库上下文：未提供；如果只凭 diff 无法判断跨文件影响，必须在 coverage 写 partial，不要猜。'
  const text = [
    `盲审包 · 第 ${input.pass} 遍 · ${checklist}`,
    ...scopeText ? [scopeText] : [],
    '规则：你只看到最终产物，不知道它是谁写的、怎么写的。不要读取 git 历史、提交信息、实现者报告或上游对话；'
      + '不要假设实现者已经自测。只根据下面的验收标准、工具证据、仓库上下文和 diff 判断。你不能替项目批准门禁，只能提交 findings。',
    '范围：只报 diff 新增/修改行直接导致的问题；未改代码只有在这次改动使其变为可达时才报。'
      + '没有具体触发条件、输入或调用序列的，不要写成 finding；可以省略或放进 summary 的“未能验证”部分。'
      + '没有发现问题就返回空 findings，不要凑数。行号不确定就省略 line，不要猜。',
    severity,
    signal,
    '先为每个改动文件写一句审查计划（看什么、依赖什么），再给结论；不要跳过文件。',
    `项目：${input.project.title}（风险 ${input.project.risk}）`,
    `需求：${input.project.requirement}`,
    `本任务：${input.itemTitle}`,
    `验收标准：${input.acceptance}`,
    `工具证据：\n${checks}`,
    ruleText,
    ignoreText,
    ...omittedText ? [omittedText] : [],
    contextText,
    `Diff（${packed.lines} 行，${packed.files.length} 个文件，${packed.chunks.length} 块${packed.truncated ? '，已截断' : ''}）：\n`
      + packed.chunks.map((chunk, index) => `--- chunk ${index + 1}/${packed.chunks.length} ---\n${chunk}`).join('\n'),
    '输出 JSON：{"checklist":"correctness|spec","verdict":"passed|failed","coverage":"complete|partial",'
      + '"summary":"...","findings":[{"severity":"critical|major|minor","file":"path","line":12,"issue":"...",'
      + '"evidence":"具体输入/状态/调用序列与失败结果","repro":"可复跑的命令或最小触发输入",'
      + '"confidence":0-100,"rule":"命中的团队规则（可选）","suggestion":"..."}]}。'
      + 'critical 和 major 必须给出 repro：一条别人能直接跑出同样结果的命令，或一组最小输入/调用序列；'
      + '给不出 repro 就说明你并没有验证过，直接降为 minor，不要硬写高严重度。'
      + 'confidence 必须是你对“这是真实缺陷”的判断，不是严重度；没有证据就不要给高分。'
      + '没有发现就写空 findings；覆盖不完整、diff 被截断或你看不到足够上下文时，必须写 partial，不要猜。',
  ].join('\n\n')
  return {
    text,
    pending: { at: new Date().toISOString(), digest: packed.digest, diffLines: packed.lines, chunks: packed.chunks.length,
      files: packed.files, truncated: packed.truncated, ...(input.context?.length ? { contextFiles: input.context.length } : {}),
      ...(input.base ? { base: input.base } : {}) },
  }
}

const safe = (value: string): string => value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120)

/** A review result file lives outside the worktree so it is never committed into the project's integration branch. */
export function reviewFilePath(projectId: string, itemId: string): string {
  return join(tmpdir(), 'dsh-superagent-reviews', `${safe(projectId)}-${safe(itemId)}.json`)
}

export function ensureReviewDirectory(path: string): void {
  mkdirSync(dirname(path), { recursive: true })
}

/**
 * The blind packet is delivered as a paged resource instead of one assignment message: a transport-level message cap
 * used to cut it mid-file, so the reviewer saw a fragment and could never honestly report coverage=complete.
 */
export function reviewPacketPath(ticketId: string): string {
  return join(tmpdir(), 'dsh-superagent-reviews', 'packets', `${safe(ticketId)}.md`)
}

const safeTicket = (value: string): boolean => /^[A-Za-z0-9._-]{4,80}$/.test(value) && !value.includes('..')

/** Persist a packet for the ticket that will read it; returns the path, or undefined when the id cannot be a file name. */
export function writeReviewPacket(ticketId: string, text: string): string | undefined {
  if (!safeTicket(ticketId)) return undefined
  const path = reviewPacketPath(ticketId)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
  return path
}

/** Read back a stored packet, bounded so a corrupted file cannot flood the reviewer's context. */
export function readReviewPacket(ticketId: string): string | undefined {
  if (!safeTicket(ticketId)) return undefined
  try {
    const path = reviewPacketPath(ticketId)
    if (statSync(path).size > 1_200_000) return undefined
    return readFileSync(path, 'utf8')
  } catch { return undefined }
}

/** Read the reviewer's structured result; a missing or malformed file is a blocker, never an implicit approval. */
export function readReviewFile(path: string): ReviewInput | undefined {
  try {
    if (statSync(path).size > 1_000_000) return undefined
    return parseReviewInput(JSON.parse(readFileSync(path, 'utf8')) as unknown)
  } catch { return undefined }
}

const severityOf = (value: unknown): ReviewSeverity | undefined =>
  value === 'critical' || value === 'major' || value === 'minor' ? value : undefined

/** A model identity from a review file; an empty or malformed value is treated as absent, never guessed. */
export function parseModelFingerprint(value: unknown): ModelFingerprint | undefined {
  if (!value || typeof value !== 'object') return undefined
  const item = value as Record<string, unknown>
  const provider = clean(item.provider, 80)
  const model = clean(item.model, 160)
  if (!provider || !model) return undefined
  const reasoningEffort = clean(item.reasoningEffort, 40)
  const family = clean(item.family, 80)
  const variant = clean(item.variant, 80)
  return { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(family ? { family } : {}), ...(variant ? { variant } : {}) }
}

/** Coarse family key: an explicit family wins; otherwise the provider is the best available proxy. */
export const modelFamily = (model: ModelFingerprint | undefined): string | undefined =>
  model ? `${(model.family || model.provider).trim().toLowerCase()}` : undefined

/** Roles that actually author the change; a UI project's `implement` seat is `frontend`, not `implementer`. */
const CHANGE_AUTHOR_ROLES = ['implementer', 'frontend', 'backend', 'mobile', 'debugger', 'data'] as const

/** All model fingerprints that authored the change; release-only projects fall back to release or tech lead. */
function authorMembers(project: Project): Project['team'] {
  const authors = project.team.filter(member => CHANGE_AUTHOR_ROLES.some(role => role === member.role))
  if (authors.length) return authors
  const fallback = project.team.find(member => member.role === 'release')
    ?? project.team.find(member => member.role === 'tech-lead')
  return fallback ? [fallback] : []
}

/** The first author model used by the change, preferring the literal implementer when both exist. */
function authorModelOf(project: Project): ModelFingerprint | undefined {
  const byRole = (role: typeof CHANGE_AUTHOR_ROLES[number]) => project.team.find(member => member.role === role)
  return CHANGE_AUTHOR_ROLES.map(role => byRole(role)).find(Boolean)?.model
}

const findingKey = (finding: ReviewFinding): string =>
  `${finding.file.trim().toLowerCase()}:${finding.line ?? 0}:${finding.issue.replace(/\s+/g, ' ').trim().toLowerCase()}`

const blockingKeys = (run: ReviewRun): Set<string> => new Set(run.findings
  .filter(finding => finding.severity === 'critical' || finding.severity === 'major').map(findingKey))

/**
 * Metrics are descriptive, not gate inputs. They answer whether the reviewer stack is finding different things and
 * whether findings are later confirmed, not whether the change is correct.
 */
export function computeReviewMetrics(project: Project): ReviewMetrics {
  const state = project.verification
  const reviews = state?.reviews ?? []
  const author = authorModelOf(project)
  const keys = new Set<string>()
  const blocking = new Set<string>()
  const resolved = new Set<string>()
  let blockingFindings = 0
  let ignoredFindings = 0
  let lowConfidenceFindings = 0
  let reviewTokens = 0
  let reviewMinutes = 0
  let overBudgetPasses = 0
  let budgetMissingPasses = 0
  let sameFamilyPasses = 0
  let crossFamilyPasses = 0
  const policy = state?.policy
  for (const run of reviews) {
    const key = modelKey(run.model)
    if (key) keys.add(key)
    if (run.tokens) reviewTokens += run.tokens
    if (run.durationMs) reviewMinutes += Math.round(run.durationMs / 60_000)
    if ((policy?.maxReviewTokens ?? 0) > 0 && (run.tokens ?? 0) > (policy?.maxReviewTokens ?? 0)) overBudgetPasses++
    if ((policy?.maxReviewMinutes ?? 0) > 0 && (run.durationMs ?? 0) > (policy?.maxReviewMinutes ?? 0) * 60_000) overBudgetPasses++
    if ((policy?.maxReviewTokens ?? 0) > 0 && run.tokens === undefined
      || (policy?.maxReviewMinutes ?? 0) > 0 && run.durationMs === undefined) budgetMissingPasses++
    const authorFamily = modelFamily(author)
    const reviewerFamily = modelFamily(run.model)
    if (authorFamily && reviewerFamily) {
      if (authorFamily === reviewerFamily) sameFamilyPasses++
      else crossFamilyPasses++
    }
    for (const finding of run.findings) {
      if (finding.ignored) ignoredFindings++
      if (finding.confidence === undefined || finding.confidence < 50) lowConfidenceFindings++
      if (finding.ignored || finding.severity !== 'critical' && finding.severity !== 'major') continue
      blockingFindings++
      const findingId = findingKey(finding)
      blocking.add(findingId)
      if (finding.resolved) resolved.add(findingId)
    }
  }
  const pass1 = reviews.filter(run => run.pass === 1).at(-1)
  const pass2 = reviews.filter(run => run.pass === 2).at(-1)
  let disagreementRate: number | null = null
  if (pass1 && pass2) {
    const left = blockingKeys(pass1)
    const right = blockingKeys(pass2)
    const union = new Set([...left, ...right])
    if (union.size) {
      const intersection = [...left].filter(item => right.has(item)).length
      disagreementRate = Math.round((1 - intersection / union.size) * 100)
    }
  }
  return {
    completedPasses: reviews.length,
    failedPasses: reviews.filter(run => run.status === 'failed').length,
    blockingFindings,
    uniqueBlockingFindings: blocking.size,
    resolvedBlockingFindings: resolved.size,
    reviewerModels: keys.size,
    sameFamilyPasses,
    crossFamilyPasses,
    ignoredFindings,
    lowConfidenceFindings,
    reviewTokens,
    reviewMinutes,
    overBudgetPasses,
    budgetMissingPasses,
    disagreementRate,
    rescueRate: blocking.size ? Math.round(resolved.size / blocking.size * 100) : null,
  }
}

/** Stable comparison key; the provider is part of it because the same model name under two providers is not the same run. */
export const modelKey = (model: ModelFingerprint | undefined): string | undefined =>
  model?.provider && model.model ? `${model.provider}/${model.model}` : undefined

/** `auto` becomes multi-model only when the staffed team actually carries more than one model. */
export function effectiveVerificationMode(project: Project): 'single-model' | 'multi-model' {
  const policy = project.verification?.policy
  if (!policy || policy.mode === 'single-model') return 'single-model'
  if (policy.mode === 'multi-model') return 'multi-model'
  // Auto upgrades only when the reviewer channel itself was explicitly staffed with another model. Inheriting the
  // global executor default is not enough: that is how a Pro default would otherwise slip into multi-model without
  // the user adding a second model.
  const reviewer = project.team.find(member => member.role === 'reviewer')
  if (!reviewer?.model || reviewer.modelSource !== 'explicit') return 'single-model'
  const models = new Set(project.team.map(member => modelKey(member.model)).filter(Boolean))
  return models.size > 1 ? 'multi-model' : 'single-model'
}

/** The models that authored the change this review is checking; release-only projects use the release engineer. */
function authorModelKeys(project: Project): string[] {
  return [...new Set(authorMembers(project).map(member => modelKey(member.model))
    .filter((key): key is string => Boolean(key)))]
}

/**
 * Multi-model blockers: the reviewer must be a different model from the author, and the number of distinct reviewer
 * models must meet the policy. A human-only review with no model fingerprint cannot satisfy this.
 */
export function multiModelBlockers(project: Project): string[] {
  const policy = project.verification?.policy
  if (!policy?.enforced || effectiveVerificationMode(project) !== 'multi-model') return []
  const state = project.verification
  if (!state) return ['多模型验证未初始化']
  const blockers: string[] = []
  const authors = authorModelKeys(project)
  if (!authors.length) blockers.push('多模型验证没有记录实现模型，无法证明 reviewer 是另一个模型')
  const reviewerMember = project.team.find(member => member.role === 'reviewer')
  if (reviewerMember?.modelSource !== 'explicit') {
    blockers.push('reviewer 岗位没有显式配置另一个模型；不能继承默认模型，更不能自动换成 Pro')
  }
  const required = Math.max(1, policy.minReviewerModels)
  const reviewerModels = new Set<string>()
  for (let pass = 1; pass <= policy.reviewPasses; pass++) {
    const run = state.reviews.filter(item => item.pass === pass).at(-1)
    if (!run) continue
    const key = modelKey(run.model)
    if (!key) { blockers.push(`第 ${pass} 遍盲审没有模型指纹；多模型模式不能把纯人工记录当跨模型审查`); continue }
    reviewerModels.add(key)
    if (authors.includes(key)) blockers.push(`第 ${pass} 遍盲审用的是实现模型 ${key}，不是独立模型`)
  }
  if (reviewerModels.size < required) {
    blockers.push(`多模型验证要求至少 ${required} 个不同的 reviewer 模型，当前只有 ${reviewerModels.size} 个`)
  }
  return blockers
}

export function parseReviewInput(raw: unknown): ReviewInput {
  const value = typeof raw === 'string' ? JSON.parse(raw) as unknown : raw
  if (!value || typeof value !== 'object') throw new Error('审查结果必须是 JSON 对象')
  const object = value as Record<string, unknown>
  const verdict = object.verdict === 'passed' || object.verdict === 'failed' ? object.verdict : undefined
  if (!verdict) throw new Error('审查结果必须有 verdict: passed 或 failed')
  const checklist = object.checklist === 'spec' ? 'spec' : object.checklist === 'correctness' ? 'correctness' : undefined
  const coverage = object.coverage === 'partial' ? 'partial' : 'complete'
  const model = parseModelFingerprint(object.model)
  const summary = clean(object.summary, 1200)
  if (!summary) throw new Error('审查结果必须有 summary')
  const findings = Array.isArray(object.findings) ? object.findings.slice(0, 100).flatMap((entry, index) => {
    if (!entry || typeof entry !== 'object') return []
    const item = entry as Record<string, unknown>
    const severity = severityOf(item.severity)
    const file = clean(item.file, 300)
    const issue = clean(item.issue, 600)
    const evidence = clean(item.evidence, 600)
    if (!severity || !file || !issue) throw new Error(`findings[${index}] 需要 severity、file、issue`)
    return [{ id: clean(item.id, 80) || `finding-${index + 1}`, severity, file, issue, evidence: evidence || '未附证据',
      ...(clean(item.repro, 400) ? { repro: clean(item.repro, 400) } : {}),
      ...(typeof item.line === 'number' && Number.isFinite(item.line) ? { line: Math.max(1, Math.round(item.line)) } : {}),
      ...(clean(item.suggestion, 600) ? { suggestion: clean(item.suggestion, 600) } : {}),
      ...(typeof item.confidence === 'number' && Number.isFinite(item.confidence)
        ? { confidence: clamp(item.confidence, 0, 100) } : {}),
      ...(clean(item.rule, 200) ? { rule: clean(item.rule, 200) } : {}),
      ...(item.resolved === true ? { resolved: true } : {}) }]
  }) : []
  return { verdict, summary, findings, coverage, ...(checklist ? { checklist } : {}), ...(model ? { model } : {}),
    ...(typeof object.tokens === 'number' && Number.isFinite(object.tokens) ? { tokens: clamp(object.tokens, 0, 10_000_000) } : {}),
    ...(typeof object.durationMs === 'number' && Number.isFinite(object.durationMs) ? { durationMs: clamp(object.durationMs, 0, 86_400_000) } : {}) }
}

/** Record one independent pass. Re-recording the same pass replaces it, as a re-review after fixes should. */
export function recordReview(project: Project, input: ReviewInput, actor: string, pass: 1 | 2): Project {
  const state = project.verification ??= initVerification(undefined, project.risk, project.type)
  const checklist = input.checklist ?? (pass === 2 ? 'spec' : 'correctness')
  const pending = state.pendingReview
  const coverage = pending?.truncated ? 'partial' : input.coverage ?? 'complete'
  const policy = state.policy
  const findings = dedupeFindings(input.findings ?? []).map(finding => {
    const reason = policyIgnoreReason(finding, policy.knownNonIssues ?? [], policy.confidenceThreshold ?? 0, policy.requireRepro === true)
    return reason ? { ...finding, ignored: true, ignoreReason: reason } : finding
  })
  const run: ReviewRun = { pass, checklist, coverage, at: new Date().toISOString(), actor,
    ...(input.model ? { model: input.model } : {}),
    status: input.verdict, findings, summary: input.summary,
    packetDigest: pending?.digest ?? '', diffLines: pending?.diffLines ?? 0, chunks: pending?.chunks ?? 0,
    ...(input.tokens !== undefined ? { tokens: input.tokens } : {}),
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
    ...(pending?.contextFiles ? { contextFiles: pending.contextFiles } : {}) }
  state.reviews = [...state.reviews.filter(item => item.pass !== pass), run].sort((a, b) => a.pass - b.pass)
  state.pendingReview = undefined
  state.metrics = computeReviewMetrics(project)
  project.events.push({ at: run.at, actor, action: `review-pass-${pass}`,
    detail: `${checklist} / ${run.status} / ${run.findings.length} findings / ${run.findings.filter(item => item.ignored).length} ignored` })
  return project
}

/** A failed/failed-to-produce review is visible evidence, not a silent pass. */
export function recordReviewFailure(project: Project, actor: string, pass: 1 | 2, reason: string): Project {
  return recordReview(project, { verdict: 'failed', summary: reason, findings: [], coverage: 'partial' }, actor, pass)
}

export type ReviewTriage = 'open' | 'resolved' | 'ignored'

/**
 * A person's triage of one finding. `resolved` means the change was fixed; `ignored` means the team accepts it as a
 * non-issue. Both stop the finding from blocking the next gate, but neither edits code or hides the finding.
 */
export function triageReviewFinding(project: Project, pass: 1 | 2, findingId: string, decision: ReviewTriage,
  note: string, actor: string): Project {
  const run = project.verification?.reviews.filter(item => item.pass === pass).at(-1)
  const finding = run?.findings.find(item => item.id === findingId)
  if (!run || !finding) throw new Error('审查发现不存在')
  const cleanNote = note.replace(/\s+/g, ' ').trim().slice(0, 400)
  finding.triage = decision
  finding.resolved = decision === 'resolved'
  finding.ignored = decision === 'ignored'
  if (decision === 'ignored') finding.ignoreReason = `human triage${cleanNote ? `: ${cleanNote}` : ''}`
  else delete finding.ignoreReason
  if (cleanNote) finding.triageNote = cleanNote
  else delete finding.triageNote
  project.verification!.metrics = computeReviewMetrics(project)
  project.events.push({ at: new Date().toISOString(), actor, action: `review-finding-${decision}`,
    detail: `pass ${pass} / ${finding.file}${finding.line ? `:${finding.line}` : ''} / ${finding.issue.slice(0, 120)}${cleanNote ? ` / ${cleanNote}` : ''}` })
  return project
}

const latestReview = (project: Project, pass: 1 | 2): ReviewRun | undefined =>
  project.verification?.reviews.filter(item => item.pass === pass).at(-1)

/** Every reason the blind-review half of the gate cannot pass yet. */
export function reviewBlockers(project: Project): string[] {
  const policy = project.verification?.policy
  if (!policy?.enforced) return []
  const state = project.verification
  if (!state) return ['验证未初始化']
  const blockers: string[] = []
  for (let pass = 1; pass <= policy.reviewPasses; pass++) {
    const run = latestReview(project, pass as 1 | 2)
    if (!run) { blockers.push(`缺少第 ${pass} 遍盲审`); continue }
    if (run.status === 'failed') blockers.push(`第 ${pass} 遍盲审未通过：${run.summary.slice(0, 120)}`)
    if (run.coverage !== 'complete') blockers.push(`第 ${pass} 遍盲审覆盖不完整（diff 可能过大或未审完）`)
    // Token and wall-clock spend are cost-governance numbers, not review-quality evidence: they stay visible in
    // computeReviewMetrics (overBudgetPasses / budgetMissingPasses) and in the role budget circuit breaker, but they
    // never block a gate. Blocking on them turns "the reviewer read a large packet" into "the code is unapproved",
    // and the token figure is a reviewer-reported number, which this module refuses to treat as evidence elsewhere.
    const open = run.findings.filter(item => !item.ignored && !item.resolved
      && (item.severity === 'critical' || item.severity === 'major'))
    if (open.length) blockers.push(`第 ${pass} 遍盲审还有 ${open.length} 个 critical/major 未处理`)
  }
  const checklists = new Set(state.reviews.map(item => item.checklist))
  if (policy.reviewPasses === 2 && checklists.size < 2) blockers.push('两遍盲审必须使用不同检查清单（correctness / spec）')
  blockers.push(...multiModelBlockers(project))
  return blockers
}

/** Deterministic evidence blockers; a model's prose can never substitute for a command's exit code. */
export function checkBlockers(project: Project, includeMutation = true): string[] {
  const policy = project.verification?.policy
  if (!policy?.enforced) return []
  const state = project.verification
  if (!state) return ['验证未初始化']
  const blockers: string[] = []
  for (const kind of policy.required) {
    if (kind === 'mutation' && !includeMutation) continue
    const latest = state.checks.filter(item => item.kind === kind).at(-1)
    if (!latest) { blockers.push(`缺少${CHECK_LABELS[kind]}证据`); continue }
    if (!latest.ok) { blockers.push(`${CHECK_LABELS[kind]}未通过：${latest.command}`); continue }
    if (kind === 'mutation' && (latest.mutationScore === undefined || latest.mutationScore < policy.mutationThreshold)) {
      blockers.push(`变异分数 ${latest.mutationScore ?? '未知'}% 低于 ${policy.mutationThreshold}%`)
    }
  }
  return blockers
}

const DEFECT_LABELS: Record<string, string> = { open: '待修复', 'in-progress': '修复中', fixed: '待验证',
  verification: '验证中', reopened: '复验未通过' }

/** A defect that is not `closed` keeps the gate shut; the fixer cannot self-close and QA evidence must close it. */
function defectBlockers(project: Project): string[] {
  return (project.defects ?? [])
    .filter(defect => defect.status !== 'closed' && defect.status !== 'deferred')
    .map(defect => {
      const head = `缺陷 ${defect.id}（${defect.severity}·${DEFECT_LABELS[defect.status] ?? defect.status}`
        + `${defect.recurring ? `·复发 ${defect.recurring} 次` : ''}）未关闭：${defect.title}`
      // A fixed defect still owes its definition of done; say which part is missing instead of a bare "not closed".
      if (defect.status !== 'fixed' && defect.status !== 'verification') return head
      const gaps = [!defect.rootCause?.trim() ? '根因分析' : '', !defect.regressionCase?.trim() ? '回归用例' : '']
        .filter(Boolean)
      return gaps.length ? `${head}（缺${gaps.join('、')}）` : head
    })
}

/** Gate-specific blockers, shared by the gate state machine and the approve endpoint. */
/**
 * Gates that must already be passed before a release can be approved or executed. Review and QA are the two checks
 * that make a release meaningful, so a missing or waived one is a blocker, not a shortcut. Other required gates
 * (design, security) keep their own state. This check is independent of whether verification evidence is enforced:
 * turning policy evidence off must never turn the review/QA checkpoints off.
 */
export function workflowGateBlockers(project: Project, gateId: ProjectGate['id']): string[] {
  const blockers = new Set<string>()
  // A falsify stage is machine-judged: the review and QA gates stay shut until the host saw the suite red then green.
  if (gateId === 'code-review' || gateId === 'qa' || gateId === 'release') {
    const falsify = falsifyBlocker(project)
    if (falsify) blockers.add(falsify)
  }
  if (gateId !== 'release') return [...blockers]
  const gates = project.gates ?? []
  const waived = new Set(project.assuranceWaivers ?? [])
  for (const id of ['code-review', 'qa'] as const) {
    if (waived.has(id === 'code-review' ? 'reviewer' : 'qa')) continue
    const gate = gates.find(candidate => candidate.id === id)
    if (!gate) { blockers.add(`${id === 'code-review' ? '独立代码评审' : 'QA / 构建'}门不存在`); continue }
    if (gate.status !== 'passed') blockers.add(`${gate.label}尚未通过（当前：${gate.status}）`)
  }
  for (const gate of gates) {
    if (gate.id === 'release' || gate.id === 'code-review' || gate.id === 'qa' || !gate.required) continue
    if (gate.status !== 'passed') blockers.add(`${gate.label}尚未通过（当前：${gate.status}）`)
  }
  if (project.risk === 'high' && !waived.has('security')) {
    const security = gates.find(gate => gate.id === 'security')
    if (!security) blockers.add('高风险项目的安全门不存在')
    else if (security.status !== 'passed') blockers.add('高风险项目的安全门尚未通过')
  }
  return [...blockers]
}

/** A falsify suite counts as evidence only when the host itself saw it red before the fix and green after it. */
export function falsifyVerified(project: Pick<Project, 'falsify'>): boolean {
  return !!project.falsify && project.falsify.red.exit !== 0 && project.falsify.green.exit === 0
}

/** Why the falsify stage has no machine evidence yet; `undefined` when the project has no such stage or it is proven. */
export function falsifyBlocker(project: Pick<Project, 'workItems' | 'falsify'>): string | undefined {
  if (!project.workItems.some(item => item.id === 'falsify')) return undefined
  if (!project.falsify) return '反例套件还没有宿主复核：证伪工序要调用 orchestrator_falsify，未修复的树必须红、修复后必须绿'
  if (project.falsify.red.exit === 0) return '同一条命令在未修复的树上也通过（exit 0），它证明不了缺陷：换一条真能红的反例'
  if (project.falsify.green.exit !== 0) return `同一条命令在修复后的树上仍然失败（exit ${project.falsify.green.exit}）：修复没有生效`
  return undefined
}

export function gateBlockers(project: Project, gateId: ProjectGate['id']): string[] {
  const workflow = workflowGateBlockers(project, gateId)
  const policy = project.verification?.policy
  if (!policy?.enforced) return workflow
  const defects = defectBlockers(project)
  const waived = new Set(project.assuranceWaivers ?? [])
  if (gateId === 'code-review') return [...workflow, ...(waived.has('reviewer') ? [] : reviewBlockers(project)), ...defects]
  if (gateId === 'qa') return [...workflow, ...(waived.has('qa') ? [] : checkBlockers(project, false)), ...defects]
  if (gateId === 'release') {
    return [...workflow, ...(waived.has('reviewer') ? [] : reviewBlockers(project)),
      ...(waived.has('qa') ? [] : checkBlockers(project, true)), ...defects]
  }
  return workflow
}

export function verificationBlockers(project: Project): string[] {
  // Match gateBlockers: without an enforced policy these are advisory records, and the merge relies on the human
  // approval instead. Otherwise a project whose card says “靠合并人审” would still be refused by a recorded defect.
  if (!project.verification?.policy?.enforced) return []
  const waived = new Set(project.assuranceWaivers ?? [])
  return [...(waived.has('reviewer') ? [] : reviewBlockers(project)),
    ...(waived.has('qa') ? [] : checkBlockers(project, true)), ...defectBlockers(project)]
}

/**
 * The project's verdict against a ticket that belongs to it: the same evidence the project gate refuses on, plus any
 * gate a person already denied. A ticket merge must respect this, otherwise a failed review or a red check could still
 * reach the repository through the ticket route while the project route stays shut.
 */
export function projectMergeBlockers(project: Project): string[] {
  const gates = (project.gates ?? []).filter(gate => gate.status === 'failed' || gate.decision === 'failed')
  const denied = gates.map(gate => gate.decision === 'failed'
    // A person said no: say that, with their reason.
    ? `${gate.label}已被否决：${gate.evidence?.slice(0, 120) || '未写理由'}`
    // A failed gate can also just mean its tasks are blocked: do not report that as a rejection.
    : `${gate.label}被阻塞：${gate.blockers?.[0] ?? gate.evidence?.slice(0, 120) ?? '相关任务未完成'}`)
  return [...verificationBlockers(project), ...denied]
}

/** Compact lines for the panel and events; no model verdict is presented as a passed gate. */
export function verificationSummary(project: Project): string {
  const state = project.verification
  if (!state) return '未启用强验证'
  const mode = effectiveVerificationMode(project) === 'multi-model' ? '多模型' : '单模型'
  const checks = state.checks.length ? state.checks.map(item => `${CHECK_LABELS[item.kind]}${item.ok ? '✓' : '×'}`).join(' ')
    : '无工具证据'
  const reviews = state.reviews.length ? state.reviews.map(item => `第${item.pass}遍${item.status === 'passed' ? '✓' : '×'}`).join(' ')
    : '无盲审'
  return `${mode} · ${checks} · ${reviews}`
}
