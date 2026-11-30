/**
 * Process-node skills, separate from the 21 role skills.
 *
 * A role skill answers "who is this employee"; a flow skill answers "what must happen at this stage of the ticket".
 * Release is deliberately left without a flow skill: it is a human signature plus a real command, not a model playbook.
 */
import type { FlowEvent } from './governance.ts'
import { roleSkillHealth, type RoleSkillHealth, type SkillManifest } from './role-skills.ts'

export type FlowSkillNode = Exclude<FlowEvent['node'], 'release'>
export type FlowSkillState = 'clean' | 'review' | 'blocked' | 'missing' | 'human'
export type FlowNodeKey = FlowEvent['node']

/** What one ticket must load at its current node: a real package for model stages, none for the human release stage. */
export interface FlowStage {
  node: FlowNodeKey
  skills: string[]
  reason: string
}

export interface FlowSkillSpec {
  node: FlowSkillNode
  skill: string
  source: string
  license: string
  installs: string
  reason: string
}

export const FLOW_SKILLS: Record<FlowSkillNode, FlowSkillSpec> = {
  intake: {
    node: 'intake', skill: 'flow-intake', source: 'mattpocock/skills (triage)', license: 'MIT', installs: '366.3K',
    reason: '把原始请求变成可执行简报，避免没验收就开工。',
  },
  dispatch: {
    node: 'dispatch', skill: 'flow-staffing', source: 'obra/superpowers (writing-plans + subagent-driven-development)',
    license: 'MIT', installs: '191.2K + 100.5K',
    reason: '把需求拆成无环 DAG，并给每个任务唯一负责人。',
  },
  work: {
    node: 'work', skill: 'flow-execute', source: 'obra/superpowers (executing-plans)', license: 'MIT', installs: '256.7K',
    reason: '按简报逐片实现，先红后绿，留下可复核台账。',
  },
  review: {
    node: 'review', skill: 'flow-review', source: 'mattpocock/skills (code-review)', license: 'MIT', installs: '937K',
    reason: '规格轴和标准轴分开审，P0/P1 直接阻断。',
  },
  quality: {
    node: 'quality', skill: 'flow-quality', source: 'obra/superpowers (verification-before-completion)', license: 'MIT', installs: '269K',
    reason: '只认新鲜命令和退出码，不接受口头通过。',
  },
  done: {
    node: 'done', skill: 'flow-closeout', source: 'obra/superpowers (finishing-a-development-branch)', license: 'MIT', installs: '89.9K',
    reason: '关闭前复核证据、选择真实结局、清理本任务临时资源。',
  },
}

/**
 * Node-specific specialists. They share the same process node as the primary package but are only required for
 * tickets that actually need them: a bug fix loads `flow-debug`, a threat model or security review loads
 * `flow-security`. Ordinary implement/review tickets keep the lighter primary path.
 */
export const FLOW_SPECIALIST_SKILLS: Partial<Record<FlowSkillNode, FlowSkillSpec[]>> = {
  work: [{
    node: 'work', skill: 'flow-debug', source: 'obra/superpowers (systematic-debugging)', license: 'MIT', installs: '—',
    reason: '先建立能稳定变红的失败信号，再做根因定位和最小修复；两次修不好就停，不靠猜。',
  }],
  review: [{
    node: 'review', skill: 'flow-security', source: 'Anthropic security guidance (reference-only)', license: 'Reference-only', installs: '—',
    reason: '安全专项覆盖威胁建模、沙箱验证、发现/确认/分诊/修补；普通代码审查不能替代。',
  }],
}

/** Release is not a skill: it needs a person's signature, the real release command, and a rollback path. */
export const RELEASE_FLOW_SKILL = 'human-signature + real release command'

const stage = (node: FlowNodeKey, reason: string): FlowStage =>
  ({ node, skills: node === 'release' ? [] : [FLOW_SKILLS[node].skill], reason })
const specialized = (node: FlowSkillNode, skill: string, reason: string): FlowStage => ({ node, skills: [skill], reason })

/**
 * Resolve a ticket's process node from its actual work item, not from a static role table. A project ticket follows
 * the item it was created for (`qa`, `review`, `implement`…); an ad-hoc ticket falls back to what its role does.
 */
export function flowStageFor(input: { itemId?: string; role?: string }): FlowStage {
  const item = (input.itemId ?? '').trim()
  if (/^pm-brief/i.test(item)) return stage('intake', 'product brief defines the ticket outcome and acceptance')
  if (/^(tech-design|sec-design|ux-spec|role-ux|delivery-plan)$/i.test(item)) return stage('dispatch', 'design or delivery plan task splits the work into an executable plan')
  if (/^(fix|triage)$/i.test(item)) return specialized('work', 'flow-debug', 'bug triage or repair needs a reproducible failure signal and a root cause before a patch')
  if (/^threat-model$/i.test(item)) return specialized('work', 'flow-security', 'threat modelling defines assets, entry points and trust boundaries before scanning')
  if (/^security-review$/i.test(item)) return specialized('review', 'flow-security', 'security review needs threat model, exploit verification and a patching loop, not only a diff review')
  if (/^(review(-2)?|compliance-check)$/i.test(item)) return stage('review', 'independent review of the delivered diff or risk surface')
  if (/^(qa|ui-e2e|perf-check)$/i.test(item)) return stage('quality', 'build and acceptance evidence before release')
  if (/^(deploy|release)$/i.test(item)) return stage('release', 'deployment and release checks wait for a human release signature')
  if (/^(docs|delivery-check)$/i.test(item)) return stage('done', 'documentation and delivery closeout evidence are handed over')
  if (/^(research|dba-spec|implement|frontend-impl|backend-impl|mobile-impl|data-work)/i.test(item)) return stage('work', 'implementation or investigation work on the approved plan')

  const role = (input.role ?? '').toLowerCase()
  if (/product|产品经理/.test(role)) return stage('intake', 'the product role owns requirement intake')
  if (/delivery|tech-lead|技术负责人|架构|交付经理|项目经理|project lead|project manager|ux|设计/i.test(role)) return stage('dispatch', 'the delivery, tech lead or design role owns task split and assignment')
  if (/security|安全/.test(role)) return specialized('review', 'flow-security', 'the security role owns the security-review specialist stage')
  if (/debugger|调试/.test(role)) return specialized('work', 'flow-debug', 'the debugger role owns the bug diagnosis stage')
  if (/reviewer|review|审查员|代码审查|合规|compliance/.test(role)) return stage('review', 'the review role owns the code-review node')
  if (/\bqa\b|quality|质量|测试工程师|构建/.test(role)) return stage('quality', 'the QA role owns the quality-and-build node')
  if (/devops|运维|docs|文档|release|发布/.test(role)) return stage('done', 'the release or documentation role owns closeout; release itself stays human')
  return stage('work', 'default execution node for a role without a process-specific stage')
}

export function flowSkillFor(node: FlowEvent['node']): FlowSkillSpec | undefined {
  return node === 'release' ? undefined : FLOW_SKILLS[node]
}

/** Every process package attached to one node, primary first and node-specific specialists after it. */
export function flowSkillsFor(node: FlowEvent['node']): FlowSkillSpec[] {
  if (node === 'release') return []
  return [FLOW_SKILLS[node], ...(FLOW_SPECIALIST_SKILLS[node] ?? [])]
}

/** All required process packages in node order: primary packages first, then their node specialists. */
export const FLOW_SKILL_NAMES = [
  ...(Object.values(FLOW_SKILLS) as FlowSkillSpec[]).map(item => item.skill),
  ...(Object.values(FLOW_SPECIALIST_SKILLS).flatMap(items => items ?? []) as FlowSkillSpec[]).map(item => item.skill),
]

/** Role evidence packages every role gate can demand. Certify them together with the flow packages so a missing one is visible. */
export const ROLE_EVIDENCE_SKILL_NAMES = ['role-engineering-evidence', 'role-assurance-evidence', 'role-planning-evidence']

/** Upstream defect-loop packages bound to the seats that run the rework cycle. Missing one blocks the gate the same way a missing flow package does. */
export const DEFECT_LOOP_SKILL_NAMES = ['defect-loop-standard', 'module-regression', 'verification-loop', 'orch-fix-defect', 'requesting-code-review', 'receiving-code-review']

/** A hard gate for a model-driven stage: every named skill must have loaded successfully, not merely be mentioned. */
export function flowSkillGateForSkills(skills: string[], loaded: ReadonlySet<string>, tool?: string): string | undefined {
  const missing = skills.filter(name => !loaded.has(name))
  return missing.length ? `Flow gate: load ${missing.join(', ')} with the skill tool before ${tool ? `using ${tool}` : 'continuing'}; every process-node skill is required, and the host has not recorded a successful load for this worker.` : undefined
}

export function flowSkillGate(node: FlowSkillNode, loaded: ReadonlySet<string>): string | undefined {
  return flowSkillGateForSkills([FLOW_SKILLS[node].skill], loaded, `entering ${node}`)
}

export interface FlowSkillHealth extends RoleSkillHealth {
  byNode: Record<FlowEvent['node'], FlowSkillState>
  specs: FlowSkillSpec[]
  roleSkills: RoleSkillHealth
}

const stateOf = (manifest: SkillManifest | undefined): FlowSkillState => {
  if (!manifest?.found) return 'missing'
  return manifest.scan.status
}

const stateRank: Record<FlowSkillState, number> = { clean: 0, review: 1, missing: 2, blocked: 3, human: -1 }
const worstState = (states: FlowSkillState[]): FlowSkillState =>
  states.reduce((worst, state) => stateRank[state] > stateRank[worst] ? state : worst, 'clean')

/** Certify every process-node package. A missing package is visible and can block a stage, never silently ignored. */
export function flowSkillHealth(home?: string): FlowSkillHealth {
  const health = roleSkillHealth(FLOW_SKILL_NAMES, home)
  const roles = roleSkillHealth([...ROLE_EVIDENCE_SKILL_NAMES, ...DEFECT_LOOP_SKILL_NAMES], home)
  const manifests = new Map([...health.manifests, ...roles.manifests].map(manifest => [manifest.name, manifest]))
  const byNode = Object.fromEntries((['intake', 'dispatch', 'work', 'review', 'quality', 'release', 'done'] as const).map(node => {
    if (node === 'release') return [node, 'human']
    return [node, worstState(flowSkillsFor(node).map(spec => stateOf(manifests.get(spec.skill))))]
  })) as Record<FlowEvent['node'], FlowSkillState>
  const specs = [
    ...(Object.values(FLOW_SKILLS) as FlowSkillSpec[]),
    ...(Object.values(FLOW_SPECIALIST_SKILLS).flatMap(items => items ?? []) as FlowSkillSpec[]),
  ]
  return { ready: health.ready && roles.ready, missing: [...health.missing, ...roles.missing],
    blocked: [...health.blocked, ...roles.blocked], review: [...health.review, ...roles.review],
    manifests: [...manifests.values()], byNode, specs, roleSkills: roles }
}
