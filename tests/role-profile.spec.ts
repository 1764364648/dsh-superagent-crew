/** Role profiles, the skill-load gate and the skill manifest contract. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { PROJECT_ROLE_IDS, ROLE_LIBRARY, backfillRoleProfiles } from '../src/app/projects.ts'
import { listWakers, profileOf, profilePrompt, saveWaker } from '../src/app/wakers.ts'
import { normalizeLoadedSkill, roleToolAllowed, skillGateReason } from '../src/app/role-gate.ts'
import { roleSkillHealth, skillDirectory, skillManifest } from '../src/app/role-skills.ts'
import { DshExecutor } from '../src/executor/dsh.ts'
import type { ExecutorHost } from '../src/executor/dsh.ts'
import type { Ticket, Trigger } from '../src/core/index.ts'

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'role-profile-'))
  store = new Store(join(directory, 'db.sqlite'))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

const waker = (name: string, role: string, extra: Partial<Parameters<typeof saveWaker>[1]> = {}) =>
  saveWaker(store, { name, role, brief: '', instruction: '', directory: '', skills: [], tools: [], memory: '', match: [], enabled: true, ...extra })

it('gives every role a complete versioned profile with a real gate skill', () => {
  for (const role of PROJECT_ROLE_IDS) {
    const profile = ROLE_LIBRARY[role].profile
    expect(profile.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(profile.instructions.length).toBeGreaterThan(300)
    expect(profile.instructions).toContain('不承担：')
    expect(profile.instructions).toContain('完成定义：')
    expect(profile.instructions).toContain('输出契约：')
    if (role === 'delivery') {
      expect(profile.instructions).not.toContain('执行顺序：')
      expect(profile.version).toBe('2.0.1')
    } else {
      expect(profile.instructions).toContain('执行顺序：')
      expect(profile.instructions).toContain('事实纪律：')
      expect(profile.version).toBe('2.0.2')
    }
    expect(Array.isArray(profile.permissions.allowPaths)).toBe(true)
    expect(Array.isArray(profile.permissions.allowCommands)).toBe(true)
    expect(Array.isArray(profile.permissions.allowDomains)).toBe(true)
    expect(profile.tools.length).toBeGreaterThan(8)
    expect(new Set(profile.tools).size).toBe(profile.tools.length)
    expect(profile.knowledge.length).toBeGreaterThan(0)
    for (const label of profile.knowledge) {
      expect(profile.knowledgeSources[label], `${role} missing source for ${label}`).toBeDefined()
    }
    expect(profile.memoryScopes.working).toMatchObject({ read: true, write: true, ttlHours: 24 })
    expect(profile.memoryScopes.episodic).toMatchObject({ read: true, write: true, ttlDays: 30 })
    expect(profile.memoryScopes.semantic).toMatchObject({ read: true, write: true, ttlDays: 365, requiresSource: true })
    expect(profile.approval?.tier).toMatch(/^(standard|elevated|critical)$/)
    expect(profile.approval?.expiresMinutes).toBe(0)
    expect(profile.tools).toContain('orchestrator_memory')
    expect(profile.tools).toContain('orchestrator_knowledge')
    expect(profile.instructions).toContain('审批阈值：')
    expect(profile.budget.maxTokens).toBe(0)
    expect(profile.budget.maxMinutes).toBe(0)
    expect(profile.budget.maxCostCny).toBe(0)
    expect(profile.instructions).toContain('预算：未设置上限')
    expect(profile.memory.length).toBeGreaterThan(0)
    expect(profile.permissions).toBeDefined()
    expect(profile.gateSkills.length).toBeGreaterThan(0)
    expect(profile.gateSkills.every(name => ROLE_LIBRARY[role].skills.includes(name))).toBe(true)
    expect(profile.flowSkills.length).toBeGreaterThan(0)
    expect(profile.flowSkills.every(name => ROLE_LIBRARY[role].skills.includes(name))).toBe(true)
    expect(new Set(profile.flowSkills).size).toBe(profile.flowSkills.length)
    expect(profile.evals).toHaveLength(3)
    expect(new Set(profile.evals).size).toBe(3)
  }
  expect(ROLE_LIBRARY.reviewer.profile.tools).not.toContain('write')
  expect(ROLE_LIBRARY.release.profile.permissions.deploy).toBe(true)
  expect(ROLE_LIBRARY.release.profile.permissions.merge).toBe(true)
  expect(ROLE_LIBRARY['ui-operator'].profile.tools).toContain('bash')
  expect(ROLE_LIBRARY['ui-operator'].profile.tools).toContain('write')
  expect(ROLE_LIBRARY['ui-operator'].profile.permissions.write).toBe(true)
  expect(ROLE_LIBRARY['ui-operator'].profile.permissions.shell).toBe(true)
  expect(ROLE_LIBRARY['ui-operator'].skills).toContain('ui-e2e-playwright')
  expect(ROLE_LIBRARY['ui-operator'].skills).not.toContain('webapp-testing')
  expect(ROLE_LIBRARY.qa.skills).toContain('ui-e2e-playwright')
  expect(ROLE_LIBRARY.qa.skills).not.toContain('webapp-testing')
})

it('grounds every knowledge label in a file and heading that actually exists', () => {
  for (const role of PROJECT_ROLE_IDS) {
    for (const [label, source] of Object.entries(ROLE_LIBRARY[role].profile.knowledgeSources)) {
      const path = join(process.cwd(), source.path)
      expect(existsSync(path), `${role}/${label} -> ${source.path}`).toBe(true)
      expect(readFileSync(path, 'utf8'), `${role}/${label} -> ${source.path}#${source.section}`)
        .toContain(`## ${source.section}`)
    }
  }
})

it('writes the profile into a new employee and renders its permissions and gate in the prompt', () => {
  const seat = waker('前端', ROLE_LIBRARY.frontend.name, { skills: ROLE_LIBRARY.frontend.skills,
    tools: ROLE_LIBRARY.frontend.profile.tools, roleProfile: ROLE_LIBRARY.frontend.profile })
  const profile = profileOf(store, 'waker', seat.id)!
  const version = ROLE_LIBRARY.frontend.profile.version
  expect(profile.roleProfile?.version).toBe(version)
  expect(profilePrompt(profile)).toContain(`Role profile v${version}`)
  expect(profilePrompt(profile)).toContain('Hard gate: before write/edit')
  expect(profilePrompt(profile)).toContain('Flow gate: also load every process-node skill')
  expect(profilePrompt(profile)).toContain('frontend-design')
  expect(profilePrompt(profile)).toContain('flow-execute')
  expect(profilePrompt(profile)).toContain('write=yes')
  expect(profilePrompt(profile)).toContain('Grounded sources:')
  expect(profilePrompt(profile)).toContain('Memory scopes: working')
  expect(profilePrompt(profile)).not.toContain('Ticket budget:')
  expect(profilePrompt(profile)).toContain('Skill catalogue for this role:')
  expect(profilePrompt(profile)).toContain('load only the 1-3 catalogue skills')
  expect(profilePrompt(profile)).toContain('frontend-task-router')
  expect(profilePrompt(profile)).not.toContain('Skills this role must load before planning')
})

it('backfills missing profiles and tools without touching custom tools', () => {
  const at = '2026-10-28T00:00:00Z'
  const base = { brief: '', instruction: '', directory: '', skills: [], tools: [], memory: '', match: [], enabled: true, createdAt: at, updatedAt: at }
  store.set(KV.workers.waker('old'), { ...base, id: 'old', name: '前端员工', role: ROLE_LIBRARY.frontend.name })
  store.set(KV.workers.waker('custom'), { ...base, id: 'custom', name: '审查员工', role: ROLE_LIBRARY.reviewer.name, tools: ['read', 'grep'] })
  const changed = backfillRoleProfiles(store)
  expect(changed).toBe(2)
  expect(listWakers(store).find(seat => seat.id === 'old')?.roleProfile?.version).toBe(ROLE_LIBRARY.frontend.profile.version)
  expect(listWakers(store).find(seat => seat.id === 'old')?.tools).toEqual(ROLE_LIBRARY.frontend.profile.tools)
  expect(listWakers(store).find(seat => seat.id === 'custom')?.tools).toEqual(['read', 'grep', 'orchestrator_review_submit'])
})

it('converts a legacy USD budget from a 1.3.0 profile to CNY', () => {
  const at = '2026-10-28T00:00:00Z'
  const legacy = { ...ROLE_LIBRARY.frontend.profile, version: '1.3.0',
    budget: { maxTokens: 1_000, maxMinutes: 10, maxCostUsd: 1.5 } }
  store.set(KV.workers.waker('legacy'), { id: 'legacy', name: '前端员工', role: ROLE_LIBRARY.frontend.name,
    brief: '', instruction: '', directory: '', skills: [], tools: [], memory: '', match: [], enabled: true,
    createdAt: at, updatedAt: at, roleProfile: legacy } as never)
  expect(listWakers(store).find(seat => seat.id === 'legacy')?.roleProfile?.budget.maxCostCny).toBe(10.8)
})

it('denies mutating and command tools until a successful skill load is recorded, while reads stay open', () => {
  const front = { roleProfile: { gateSkills: ['frontend-design'], flowSkills: ['flow-execute'] }, tools: ['read', 'write', 'edit', 'bash', 'pwsh'] }
  const empty = new Set<string>()
  expect(skillGateReason(front, empty, 'read')).toBeUndefined()
  expect(skillGateReason(front, empty, 'write')).toContain('frontend-design')
  expect(skillGateReason(front, empty, 'bash')).toContain('frontend-design')
  expect(skillGateReason(front, new Set(['frontend-design']), 'edit')).toContain('flow-execute')
  expect(skillGateReason(front, new Set(['frontend-design', 'flow-execute']), 'edit')).toBeUndefined()
  expect(skillGateReason(front, new Set(['frontend-design']), 'edit', ['flow-review'])).toContain('flow-review')
  expect(skillGateReason(front, new Set(['frontend-design']), 'edit', [])).toBeUndefined()
  expect(skillGateReason(undefined, empty, 'bash')).toBeUndefined()
  expect(normalizeLoadedSkill('dsh-superagent-tdd')).toBe('tdd')
  expect(roleToolAllowed({ tools: ['read', 'grep'] }, 'write')).toBe(false)
  expect(roleToolAllowed({ tools: [] }, 'write')).toBe(true)
})

it('binds the ticket to the node of its project work item, ahead of the seat default', () => {
  waker('审查员', ROLE_LIBRARY.reviewer.name)
  const reviewer = listWakers(store).find(item => item.name === '审查员')!
  const trigger = { id: 'tr-flow', source: 'chat', threads: [], actor: { source: 'chat', id: 'chat' }, human: true,
    addressed: 'direct', at: '2026-10-28T00:00:00Z', text: '实现这个任务',
    meta: { projectStaffing: { kind: 'waker', id: reviewer.id, name: reviewer.name, role: 'reviewer', itemId: 'implement' } } } as unknown as Trigger
  store.triggers.save(trigger)
  const ticket = { id: 'ticket-flow01', title: '实现这个任务', origin: { triggerId: 'tr-flow', triggerIds: [] },
    mandate: { strength: 'explicit', policyVersion: 'v1', basis: { rules: [] }, actor: { source: 'chat', id: 'chat' }, scope: '' } } as unknown as Ticket
  const host = { store, machine: { stateDir: join(directory, 'state') }, closing: () => false, paused: () => false,
    effects: { handle: () => undefined, enqueue: () => undefined }, environment: () => [], sourceLink: async () => ({}), repliedTo: () => undefined } as unknown as ExecutorHost
  const prepared = new DshExecutor(host).prepare(ticket,
    { kind: 'accept', title: '实现这个任务', scope: '', reason: { code: 'explicitRouted' }, name: 'flow-test' } as never)
  expect(prepared.execution?.flowNode).toBe('work')
  expect(prepared.execution?.flowSkills).toEqual(['flow-execute'])
})

it('binds a bug-fix ticket to the debug specialist ahead of the seat default', () => {
  waker('调试员', ROLE_LIBRARY.debugger.name)
  const debuggerSeat = listWakers(store).find(item => item.name === '调试员')!
  const trigger = { id: 'tr-flow-debug', source: 'chat', threads: [], actor: { source: 'chat', id: 'chat' }, human: true,
    addressed: 'direct', at: '2026-10-28T00:00:00Z', text: '修这个 bug',
    meta: { projectStaffing: { kind: 'waker', id: debuggerSeat.id, name: debuggerSeat.name, role: 'debugger', itemId: 'fix' } } } as unknown as Trigger
  store.triggers.save(trigger)
  const ticket = { id: 'ticket-flow02', title: '修这个 bug', origin: { triggerId: 'tr-flow-debug', triggerIds: [] },
    mandate: { strength: 'explicit', policyVersion: 'v1', basis: { rules: [] }, actor: { source: 'chat', id: 'chat' }, scope: '' } } as unknown as Ticket
  const host = { store, machine: { stateDir: join(directory, 'state') }, closing: () => false, paused: () => false,
    effects: { handle: () => undefined, enqueue: () => undefined }, environment: () => [], sourceLink: async () => ({}), repliedTo: () => undefined } as unknown as ExecutorHost
  const prepared = new DshExecutor(host).prepare(ticket,
    { kind: 'accept', title: '修这个 bug', scope: '', reason: { code: 'explicitRouted' }, name: 'flow-test' } as never)
  expect(prepared.execution?.flowNode).toBe('work')
  expect(prepared.execution?.flowSkills).toEqual(['flow-debug'])
})

it('briefs the worker with its actual ticket node, not the role fallback', () => {
  waker('前端员工', ROLE_LIBRARY.frontend.name)
  const seat = listWakers(store).find(item => item.name === '前端员工')!
  const profile = profileOf(store, 'waker', seat.id)!
  const review = profilePrompt(profile, { node: 'review', skills: ['flow-review'], reason: 'independent review' })
  expect(review).toContain('Flow stage')
  expect(review).toContain('flow-review')
  expect(review).not.toContain('Flow gate: also load every process-node skill')
  const release = profilePrompt(profile, { node: 'release', skills: [], reason: 'human signature' })
  expect(release).toContain('named human signature')
  expect(release).not.toContain('Flow gate: also load every process-node skill')
})

it('certifies a skill with provenance, hash and scan, and blocks a missing or script-bearing pack', () => {
  const home = join(directory, 'home')
  const writeSkill = (name: string, body: string, script = false) => {
    const folder = join(home, 'skills', name)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'SKILL.md'), body, 'utf8')
    if (script) { mkdirSync(join(folder, 'scripts'), { recursive: true }); writeFileSync(join(folder, 'scripts', 'run.sh'), 'echo hi', 'utf8') }
  }
  writeSkill('clean-pack', '---\nname: clean-pack\ndescription: A clean pack.\n---\nDo the work.\n')
  writeSkill('script-pack', '---\nname: script-pack\ndescription: A script pack.\n---\nRun the script.\n', true)
  const clean = skillManifest('clean-pack', home)
  expect(clean.found).toBe(true)
  expect(clean.scan.status).toBe('clean')
  expect(clean.sha256).toMatch(/^[0-9a-f]{64}$/)
  expect(clean.version).toBe('1.0.0')
  expect(skillManifest('script-pack', home).scan.status).toBe('review')
  expect(skillManifest('missing-pack', home).scan.status).toBe('blocked')
  const health = roleSkillHealth(['clean-pack', 'missing-pack'], home)
  expect(health.ready).toBe(false)
  expect(health.missing).toEqual(['missing-pack'])
})

it('falls back to the skills a checkout ships when the deployment home lacks them', () => {
  const home = join(directory, 'deploy-home')
  const shipped = join(directory, 'checkout-skills')
  const write = (root: string, name: string) => {
    const folder = join(root, name)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} pack.\n---\nDo the work.\n`, 'utf8')
  }
  write(join(shipped), 'vendored-pack')
  write(join(home, 'skills'), 'vendored-pack')
  write(join(shipped), 'only-vendored')
  expect(skillDirectory('vendored-pack', home, shipped)).toBe(join(home, 'skills', 'vendored-pack'))
  expect(skillDirectory('only-vendored', home, shipped)).toBe(join(shipped, 'only-vendored'))
  expect(skillDirectory('absent-pack', home, shipped)).toBe(join(home, 'skills', 'absent-pack'))
  expect(skillManifest('only-vendored', home, shipped).found).toBe(true)
  expect(roleSkillHealth(['only-vendored', 'absent-pack'], home, shipped).missing).toEqual(['absent-pack'])
})
