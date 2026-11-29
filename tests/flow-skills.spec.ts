/** Process-node skills: one package per stage, release left to a human signature. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { FLOW_SKILL_NAMES, FLOW_SKILLS, flowSkillFor, flowSkillGate, flowSkillHealth } from '../src/app/flow-skills.ts'

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'flow-skills-')) })
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

const writeSkill = (name: string, body: string, script = false) => {
  const folder = join(home, 'skills', name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), body, 'utf8')
  if (script) { mkdirSync(join(folder, 'scripts'), { recursive: true }); writeFileSync(join(folder, 'scripts', 'run.sh'), 'echo hi', 'utf8') }
}

it('maps six process nodes and leaves release to a human signature', () => {
  expect(FLOW_SKILL_NAMES).toHaveLength(6)
  expect(Object.keys(FLOW_SKILLS)).toEqual(['intake', 'dispatch', 'work', 'review', 'quality', 'done'])
  expect(flowSkillFor('release')).toBeUndefined()
  expect(flowSkillFor('intake')?.skill).toBe('flow-intake')
  expect(flowSkillFor('done')?.skill).toBe('flow-closeout')
})

it('certifies every flow package and exposes a per-node state', () => {
  for (const name of FLOW_SKILL_NAMES) writeSkill(name, `---\nname: ${name}\ndescription: ${name} test pack.\n---\nDo the flow work.\n`)
  const health = flowSkillHealth(home)
  expect(health.ready).toBe(true)
  expect(health.byNode.intake).toBe('clean')
  expect(health.byNode.release).toBe('human')
  expect(health.specs).toHaveLength(6)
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

it('gates a stage until the named package has actually loaded', () => {
  expect(flowSkillGate('work', new Set())).toContain('flow-execute')
  expect(flowSkillGate('work', new Set(['flow-execute']))).toBeUndefined()
  expect(flowSkillGate('review', new Set(['flow-review']))).toBeUndefined()
})
