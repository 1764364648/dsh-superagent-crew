/** Process-node skills: six primary packages plus two node specialists, release left to a human signature. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DEFECT_LOOP_SKILL_NAMES, FLOW_SKILL_NAMES, FLOW_SKILLS, FLOW_SPECIALIST_SKILLS, ROLE_EVIDENCE_SKILL_NAMES, flowSkillFor, flowSkillGate, flowSkillGateForSkills, flowSkillHealth, flowSkillsFor, flowStageFor } from '../src/app/flow-skills.ts'
import { skillManifest } from '../src/app/role-skills.ts'

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'flow-skills-')) })
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

const writeSkill = (name: string, body: string, script = false) => {
  const folder = join(home, 'skills', name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), body, 'utf8')
  if (script) { mkdirSync(join(folder, 'scripts'), { recursive: true }); writeFileSync(join(folder, 'scripts', 'run.sh'), 'echo hi', 'utf8') }
}

it('maps six primary process nodes plus two specialists and leaves release to a human signature', () => {
  expect(FLOW_SKILL_NAMES).toHaveLength(8)
  expect(Object.keys(FLOW_SKILLS)).toEqual(['intake', 'dispatch', 'work', 'review', 'quality', 'done'])
  expect(FLOW_SPECIALIST_SKILLS.work?.map(spec => spec.skill)).toEqual(['flow-debug'])
  expect(FLOW_SPECIALIST_SKILLS.review?.map(spec => spec.skill)).toEqual(['flow-security'])
  expect(flowSkillsFor('work').map(spec => spec.skill)).toEqual(['flow-execute', 'flow-debug'])
  expect(flowSkillsFor('review').map(spec => spec.skill)).toEqual(['flow-review', 'flow-security'])
  expect(flowSkillsFor('release')).toEqual([])
  expect(flowSkillFor('release')).toBeUndefined()
  expect(flowSkillFor('intake')?.skill).toBe('flow-intake')
  expect(flowSkillFor('done')?.skill).toBe('flow-closeout')
})

it('certifies every flow package and exposes a per-node state', () => {
  for (const name of [...FLOW_SKILL_NAMES, ...ROLE_EVIDENCE_SKILL_NAMES, ...DEFECT_LOOP_SKILL_NAMES]) writeSkill(name, `---\nname: ${name}\ndescription: ${name} test pack.\n---\nDo the flow work.\n`)
  const health = flowSkillHealth(home)
  expect(health.ready).toBe(true)
  expect(health.byNode.intake).toBe('clean')
  expect(health.byNode.release).toBe('human')
  expect(health.specs).toHaveLength(8)
})

it('certifies role evidence and defect-loop packages together with the flow packages', () => {
  for (const name of FLOW_SKILL_NAMES) writeSkill(name, `---\nname: ${name}\ndescription: ${name} test pack.\n---\nDo the flow work.\n`)
  const health = flowSkillHealth(home)
  expect(health.roleSkills.missing).toEqual(expect.arrayContaining([...ROLE_EVIDENCE_SKILL_NAMES, ...DEFECT_LOOP_SKILL_NAMES]))
  expect(health.missing).toContain('role-engineering-evidence')
  expect(health.missing).toContain('orch-fix-defect')
  expect(health.ready).toBe(false)
  for (const name of [...ROLE_EVIDENCE_SKILL_NAMES, ...DEFECT_LOOP_SKILL_NAMES]) writeSkill(name, `---\nname: ${name}\ndescription: ${name} evidence pack.\n---\nState the evidence.\n`)
  const fixed = flowSkillHealth(home)
  expect(fixed.roleSkills.ready).toBe(true)
  expect(fixed.missing).not.toContain('role-engineering-evidence')
  expect(fixed.missing).not.toContain('orch-fix-defect')
  expect(fixed.ready).toBe(true)
})

it('labels every flow package with explicit provenance, never local/unverified', () => {
  for (const name of FLOW_SKILL_NAMES) writeSkill(name, `---\nname: ${name}\ndescription: ${name} test pack.\n---\nDo the flow work.\n`)
  for (const name of FLOW_SKILL_NAMES) {
    const manifest = skillManifest(name, home)
    expect(manifest.found).toBe(true)
    expect(manifest.source).not.toBe('local/unverified')
    expect(manifest.license).not.toBe('unknown')
  }
})

it('marks a missing flow package and a script-bearing package, never silently', () => {
  writeSkill('flow-intake', '---\nname: flow-intake\ndescription: intake.\n---\nWork.\n')
  writeSkill('flow-staffing', '---\nname: flow-staffing\ndescription: staffing.\n---\nWork.\n', true)
  const health = flowSkillHealth(home)
  expect(health.byNode.intake).toBe('clean')
  expect(health.byNode.dispatch).toBe('review')
  expect(health.byNode.work).toBe('missing')
  expect(health.ready).toBe(false)
  expect(health.missing).toContain('flow-execute')
})

it('certifies a node specialist separately from its primary package', () => {
  for (const name of FLOW_SKILL_NAMES.filter(name => name !== 'flow-security')) {
    writeSkill(name, `---\nname: ${name}\ndescription: ${name} test pack.\n---\nDo the flow work.\n`)
  }
  const health = flowSkillHealth(home)
  expect(health.byNode.review).toBe('missing')
  expect(health.missing).toContain('flow-security')
  expect(health.ready).toBe(false)
})

it('gates a stage until the named package has actually loaded', () => {
  expect(flowSkillGate('work', new Set())).toContain('flow-execute')
  expect(flowSkillGate('work', new Set(['flow-execute']))).toBeUndefined()
  expect(flowSkillGate('review', new Set(['flow-review']))).toBeUndefined()
})

it('resolves a project ticket to the node of its own work item', () => {
  expect(flowStageFor({ itemId: 'pm-brief' })).toMatchObject({ node: 'intake', skills: ['flow-intake'] })
  expect(flowStageFor({ itemId: 'tech-design' })).toMatchObject({ node: 'dispatch', skills: ['flow-staffing'] })
  expect(flowStageFor({ itemId: 'implement' })).toMatchObject({ node: 'work', skills: ['flow-execute'] })
  expect(flowStageFor({ itemId: 'review-2' })).toMatchObject({ node: 'review', skills: ['flow-review'] })
  expect(flowStageFor({ itemId: 'ui-e2e' })).toMatchObject({ node: 'quality', skills: ['flow-quality'] })
  expect(flowStageFor({ itemId: 'release' })).toMatchObject({ node: 'release', skills: [] })
  expect(flowStageFor({ itemId: 'deploy' })).toMatchObject({ node: 'release', skills: [] })
})

it('routes bug fixes and security work to their specialists', () => {
  expect(flowStageFor({ itemId: 'fix' })).toMatchObject({ node: 'work', skills: ['flow-debug'] })
  expect(flowStageFor({ itemId: 'triage' })).toMatchObject({ node: 'work', skills: ['flow-debug'] })
  expect(flowStageFor({ itemId: 'threat-model' })).toMatchObject({ node: 'work', skills: ['flow-security'] })
  expect(flowStageFor({ itemId: 'security-review' })).toMatchObject({ node: 'review', skills: ['flow-security'] })
  expect(flowStageFor({ role: 'security' })).toMatchObject({ node: 'review', skills: ['flow-security'] })
  expect(flowStageFor({ role: 'debugger' })).toMatchObject({ node: 'work', skills: ['flow-debug'] })
})

it('falls back to what an ad-hoc ticket role actually does', () => {
  expect(flowStageFor({ role: 'reviewer' })).toMatchObject({ node: 'review', skills: ['flow-review'] })
  expect(flowStageFor({ role: 'LogLens 质量与构建工程师（QA / Build）' })).toMatchObject({ node: 'quality', skills: ['flow-quality'] })
  expect(flowStageFor({ role: 'LogLens 产品经理' })).toMatchObject({ node: 'intake', skills: ['flow-intake'] })
  expect(flowStageFor({ role: 'LogLens 项目经理（Project Lead / PM）' })).toMatchObject({ node: 'dispatch', skills: ['flow-staffing'] })
  expect(flowStageFor({ role: '项目经理' })).toMatchObject({ node: 'dispatch', skills: ['flow-staffing'] })
  expect(flowStageFor({ role: 'implementer' })).toMatchObject({ node: 'work', skills: ['flow-execute'] })
})

it('requires every process skill named by a dynamic stage', () => {
  expect(flowSkillGateForSkills(['flow-execute', 'flow-review'], new Set(['flow-execute']))).toContain('flow-review')
  expect(flowSkillGateForSkills(['flow-execute', 'flow-review'], new Set(['flow-execute', 'flow-review']))).toBeUndefined()
  expect(flowSkillGateForSkills([], new Set())).toBeUndefined()
})
