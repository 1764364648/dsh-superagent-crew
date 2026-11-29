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

/** Release is not a skill: it needs a person's signature, the real release command, and a rollback path. */
export const RELEASE_FLOW_SKILL = 'human-signature + real release command'

export function flowSkillFor(node: FlowEvent['node']): FlowSkillSpec | undefined {
  return node === 'release' ? undefined : FLOW_SKILLS[node]
}

/** The six required packages, in node order. */
export const FLOW_SKILL_NAMES = (Object.values(FLOW_SKILLS) as FlowSkillSpec[]).map(item => item.skill)

/** A hard gate for a model-driven stage: the named skill must have loaded successfully, not merely be mentioned. */
export function flowSkillGate(node: FlowSkillNode, loaded: ReadonlySet<string>): string | undefined {
  const required = FLOW_SKILLS[node].skill
  return loaded.has(required) ? undefined : `Flow gate: load ${required} with the skill tool before entering ${node}; the host has not recorded a successful load.`
}

export interface FlowSkillHealth extends RoleSkillHealth {
  byNode: Record<FlowEvent['node'], FlowSkillState>
  specs: FlowSkillSpec[]
}

const stateOf = (manifest: SkillManifest | undefined): FlowSkillState => {
  if (!manifest?.found) return 'missing'
  return manifest.scan.status
}

/** Certify every process-node package. A missing package is visible and can block a stage, never silently ignored. */
export function flowSkillHealth(home?: string): FlowSkillHealth {
  const health = roleSkillHealth(FLOW_SKILL_NAMES, home)
  const manifests = new Map(health.manifests.map(manifest => [manifest.name, manifest]))
  const byNode = Object.fromEntries((['intake', 'dispatch', 'work', 'review', 'quality', 'release', 'done'] as const).map(node => {
    if (node === 'release') return [node, 'human']
    return [node, stateOf(manifests.get(FLOW_SKILLS[node].skill))]
  })) as Record<FlowEvent['node'], FlowSkillState>
  return { ...health, byNode, specs: Object.values(FLOW_SKILLS) as FlowSkillSpec[] }
}
