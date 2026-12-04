/** Project intake tests: classification, staffing, missing-role blockers, DAG gates, and owner-only high-risk release. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { attachProjectPullRequest, backfillProjectApprovals, backfillRoleProfiles, backfillRoleSkills, bestRoleFor,
  assuranceWaiversFrom, checkedStaffingRoles, classifyRequirement, classifyRisk, decideProjectGate, ensureProjectWorkforce, gateSignatureReason,
  gateUpstreamDigest,
  getProject, nextReadyItems, planProject, projectItemRequest, roleProfileByName,
  projectItemThreadKey, refreshProjectStates, reopenProjectItem, saveProject, setProjectExecutionOrder, syncProjectGates, syncProjectStatus, takeProjectItem, PROJECT_ROLE_IDS, ROLE_LIBRARY, ROLE_SKILLS,
  type ProjectPlanInput, type ProjectRoleId, type ProjectStaffing, type ProjectType, type ProjectWorkItem,
  type ProjectDelivery } from '../src/app/projects.ts'
import { listWakers } from '../src/app/wakers.ts'
import { workflowGateBlockers } from '../src/app/verification.ts'

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orchestrator-projects-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
  const at = '2026-10-28T00:00:00Z'
  const waker = (id: string, name: string, role: string, match: string[]) => ({
    id, name, role, brief: role, instruction: '', directory: '', skills: [], tools: [], memory: '', match,
    enabled: true, createdAt: at, updatedAt: at })
  store.set(KV.workers.waker('w-pm'), waker('w-pm', '产品经理', '示例项目 产品经理 / 产品负责人', ['需求', '产品']))
  store.set(KV.workers.waker('w-tl'), waker('w-tl', '技术负责人', '示例项目 技术负责人', ['架构', '技术方案']))
  store.set(KV.workers.waker('w-dev'), waker('w-dev', '安卓实现工程师', '示例项目 安卓实现工程师', ['安卓', 'Kotlin']))
  store.set(KV.workers.waker('w-ux'), waker('w-ux', 'UI/UX 设计师', '示例项目 UI/UX 设计师', ['UI', 'UX', '交互']))
  store.set(KV.workers.waker('w-review'), waker('w-review', '代码审查员', '示例项目 代码审查员', ['审查', 'review']))
  store.set(KV.workers.waker('w-qa'), waker('w-qa', '质量与构建工程师', '示例项目 质量与构建工程师', ['质量', '测试']))
  store.set(KV.workers.waker('w-security'), waker('w-security', '安全与合规工程师', '示例项目 安全与合规工程师', ['安全', '合规']))
  store.set(KV.workers.waker('w-release'), waker('w-release', '发布与文档工程师', '示例项目 发布与文档工程师', ['发布', '发版']))
  ensureProjectWorkforce(store, PROJECT_ROLE_IDS)
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

// Test fixture only: supply a model-shaped named team. The production planner has no role baseline anymore.
const FIXTURE_ROLES: Record<ProjectType, ProjectRoleId[]> = {
  feature: ['pm', 'delivery', 'tech-lead', 'implementer', 'reviewer', 'qa', 'devops', 'release'],
  bugfix: ['debugger', 'implementer', 'reviewer', 'qa', 'devops', 'release'],
  architecture: ['pm', 'delivery', 'tech-lead', 'dba', 'implementer', 'reviewer', 'qa', 'devops', 'release'],
  ui: ['pm', 'delivery', 'ux', 'frontend', 'backend', 'reviewer', 'qa', 'ui-operator', 'devops', 'release'],
  release: ['reviewer', 'qa', 'devops', 'release'],
  security: ['pm', 'delivery', 'tech-lead', 'security', 'implementer', 'reviewer', 'qa', 'devops', 'release'],
}
const FIXTURE_SPECIALISTS: { role: ProjectRoleId; terms: string[] }[] = [
  { role: 'ui-operator', terms: ['页面', '网页', '登录页', '交互', '样式', '视觉', 'ui', 'ux'] },
  { role: 'frontend', terms: ['前端', '页面', '网页', '界面', '组件', '交互', '样式', 'react', 'vue', 'web'] },
  { role: 'backend', terms: ['后端', '接口', 'api', '服务端', '微服务', '网关', '数据库'] },
  { role: 'mobile', terms: ['android', '安卓', 'ios', '移动端', '客户端', 'app'] },
  { role: 'data', terms: ['数据', '报表', '统计', '埋点', '指标', '数据分析', '数据迁移'] },
  { role: 'performance', terms: ['性能', '卡顿', '延迟', '耗时', '内存', '启动速度', '帧率', '压测'] },
  { role: 'docs', terms: ['文档', 'readme', '使用说明', '接口文档', '教程', 'changelog', '发布说明'] },
  { role: 'compliance', terms: ['隐私', '合规', '脱敏', 'gdpr', '等保', '数据保护', '个人信息'] },
]
const fixtureRoles = (input: ProjectPlanInput, storeForPins: Store): ProjectRoleId[] => {
  const type = input.type ?? classifyRequirement(`${input.title ?? ''} ${input.requirement}`).type
  const risk = input.risk ?? classifyRisk(`${input.title ?? ''} ${input.requirement}`).risk
  const roles = [...FIXTURE_ROLES[type]]
  if (risk === 'high' && !roles.includes('security')) {
    const before = roles.indexOf('implementer')
    roles.splice(before >= 0 ? before : roles.length, 0, 'security')
  }
  const text = `${input.title ?? ''} ${input.requirement}`.toLocaleLowerCase()
  for (const rule of FIXTURE_SPECIALISTS) {
    if (!rule.terms.some(term => text.includes(term)) || roles.includes(rule.role)) continue
    const before = roles.indexOf('implementer')
    roles.splice(before >= 0 ? before : roles.length, 0, rule.role)
  }
  for (const id of input.pinnedWakerIds ?? []) {
    const pin = listWakers(storeForPins).find(candidate => candidate.id === id)
    const role = pin ? bestRoleFor(pin) : undefined
    if (role && !roles.includes(role)) roles.push(role)
  }
  return roles
}
const namedStaffing = (roles: ProjectRoleId[], pinnedWakerIds: string[] = []): ProjectStaffing => {
  const roster = listWakers(store)
  const used = new Set<string>()
  const assignments = roles.map(role => {
    const pin = roster.find(candidate => pinnedWakerIds.includes(candidate.id) && !used.has(candidate.id)
      && bestRoleFor(candidate) === role)
    const exact = pin ?? roster.find(candidate => !used.has(candidate.id) && bestRoleFor(candidate) === role)
      ?? roster.find(candidate => !used.has(candidate.id))
    if (!exact) throw new Error(`test fixture has no employee for ${role}`)
    used.add(exact.id)
    return { role, wakerId: exact.id }
  })
  return { source: 'model', model: 'test/project-manager', rationale: '测试替身：项目经理模型点名', roles, assignments }
}
const plan = (storeForPlan: Store, input: ProjectPlanInput, actor = 'Admin') => {
  const staffing = input.staffing
    ? { ...input.staffing, assignments: input.staffing.assignments ?? namedStaffing(input.staffing.roles, input.pinnedWakerIds).assignments }
    : namedStaffing(fixtureRoles(input, storeForPlan), input.pinnedWakerIds)
  return planProject(storeForPlan, { ...input, staffing }, actor)
}
// Feature/UI projects carry a 反例套件 stage; only a host-observed red then green pair lets review and QA pass.
const falsifyProof = { command: 'node --test limits.test.mjs', at: '2026-11-30T00:00:00Z', actor: 'QA',
  red: { exit: 1, output: 'not ok 1', directory: '/w/red' }, green: { exit: 0, output: 'ok 3', directory: '/w/green' } }
const signGate = (project: ReturnType<typeof planProject>, gateId: 'design' | 'security' | 'code-review' | 'qa' | 'release', evidence = '已核对产物') => {
  const gate = project.gates.find(candidate => candidate.id === gateId)!
  gate.decision = 'passed'
  gate.evidence = evidence
}

it('refuses to plan when there is no employee for the project manager model to name', () => {
  const empty = new Store(join(directory, 'empty.sqlite'))
  try {
    expect(() => planProject(empty, { requirement: '调整设置页布局，优化交互和无障碍' }, 'Admin'))
      .toThrow('没有项目经理模型的点名结果，不能立项')
    expect(empty.keys(KV.workers.waker.prefix)).toHaveLength(0)
  } finally { empty.close() }
})
it('binds a non-empty skill pack to every role when the workforce is instantiated explicitly', () => {
  for (const role of PROJECT_ROLE_IDS) {
    expect(ROLE_LIBRARY[role].skills.length).toBeGreaterThan(0)
    expect(new Set(ROLE_LIBRARY[role].skills).size).toBe(ROLE_LIBRARY[role].skills.length)
  }
  const empty = new Store(join(directory, 'skills.sqlite'))
  try {
    const seats = ensureProjectWorkforce(empty, PROJECT_ROLE_IDS)
    expect(seats).toHaveLength(PROJECT_ROLE_IDS.length)
    expect(listWakers(empty).every(seat => seat.skills.length > 0)).toBe(true)
    expect(listWakers(empty).find(seat => seat.role === ROLE_LIBRARY.frontend.name)?.skills).toEqual(ROLE_LIBRARY.frontend.skills)
  } finally { empty.close() }
})
it('gives every seat a responsibility boundary that reads upstream artifacts instead of a persona', () => {
  const empty = new Store(join(directory, 'instructions.sqlite'))
  try {
    const seats = ensureProjectWorkforce(empty, ['pm', 'implementer', 'reviewer'])
    for (const seat of seats) {
      expect(seat.instruction).toContain('只承担这个岗位的职责')
      expect(seat.instruction).toContain('岗位是责任边界，不是人格设定')
      expect(seat.instruction).toContain('读上游产物的原文')
      expect(seat.instruction).toContain('还剩什么没做')
      expect(seat.instruction).not.toContain('资深专家')
    }
  } finally { empty.close() }
})
it('merges missing role skills while preserving a custom skill', () => {
  const empty = new Store(join(directory, 'backfill.sqlite'))
  try {
    const at = '2026-10-28T00:00:00Z'
    const base = { brief: '', instruction: '', directory: '', tools: [], memory: '', match: [], enabled: true, createdAt: at, updatedAt: at }
    empty.set(KV.workers.waker('old'), { ...base, id: 'old', name: '前端员工', role: ROLE_LIBRARY.frontend.name, skills: [] })
    empty.set(KV.workers.waker('custom'), { ...base, id: 'custom', name: '质量员工', role: ROLE_LIBRARY.qa.name, skills: ['my-custom-skill'] })
    expect(backfillRoleSkills(empty)).toBe(2)
    expect(listWakers(empty).find(seat => seat.id === 'old')?.skills).toEqual(ROLE_LIBRARY.frontend.skills)
    expect(listWakers(empty).find(seat => seat.id === 'custom')?.skills).toEqual(['my-custom-skill', ...ROLE_LIBRARY.qa.skills])
  } finally { empty.close() }
})
it('removes project-specific skill packs from inherited seats but keeps hand-edited lists', () => {
  const empty = new Store(join(directory, 'generic-skills.sqlite'))
  try {
    const at = '2026-10-28T00:00:00Z'
    const base = { brief: '', instruction: '', directory: '', tools: [], memory: '', match: [], enabled: true, createdAt: at, updatedAt: at }
    const inherited = { ...base, id: 'inherited', name: '设计员工', role: ROLE_LIBRARY.ux.name, skills: ['loglens-ux'],
      roleProfile: { ...ROLE_LIBRARY.ux.profile, gateSkills: ['loglens-ux'] } }
    const edited = { ...base, id: 'edited', name: '设计员工二号', role: ROLE_LIBRARY.ux.name, skills: ['loglens-ux'],
      skillsCustom: true, roleProfile: { ...ROLE_LIBRARY.ux.profile, gateSkills: ['loglens-ux'] } }
    empty.set(KV.workers.waker('inherited'), inherited)
    empty.set(KV.workers.waker('edited'), edited)
    expect(backfillRoleProfiles(empty)).toBe(2)
    const after = listWakers(empty)
    expect(after.find(seat => seat.id === 'inherited')?.skills).toEqual(ROLE_LIBRARY.ux.skills)
    expect(after.find(seat => seat.id === 'inherited')?.roleProfile?.gateSkills).toEqual(['ui-ux-pro-max'])
    // A hand-edited skill list belongs to the person; only the profile gate follows the generic role definition.
    expect(after.find(seat => seat.id === 'edited')?.skills).toEqual(['loglens-ux'])
    expect(after.find(seat => seat.id === 'edited')?.roleProfile?.gateSkills).toEqual(['ui-ux-pro-max'])
  } finally { empty.close() }
})
it('classifies a feature, staffs the core plus specialist seats, and names the tech lead as DRI', () => {
  const project = plan(store, { requirement: '给 示例项目 增加崩溃日志一键导出，导出前脱敏，安卓 8 以上可用' }, 'Admin')
  expect(project.type).toBe('feature')
  expect(project.risk).toBe('low')
  expect(project.team).toHaveLength(10)
  expect(new Set(project.team.map(member => member.profileId)).size).toBe(10)
  expect(project.team.every(member => !member.missing)).toBe(true)
  expect(project.team.map(member => member.role)).toEqual(['pm', 'delivery', 'tech-lead', 'mobile', 'compliance',
    'implementer', 'reviewer', 'qa', 'devops', 'release'])
  expect(project.dri).toBe('技术负责人')
  expect(project.workItems.map(item => item.id)).toEqual(['pm-brief', 'delivery-plan', 'tech-design', 'implement',
    'falsify', 'mobile-impl', 'compliance-check', 'review', 'qa', 'deploy', 'delivery-check', 'release'])
  expect(project.workItems.find(item => item.id === 'tech-design')?.dependsOn).toEqual(['pm-brief', 'delivery-plan'])
  expect(project.workItems.find(item => item.id === 'review')?.dependsOn).toEqual(
    ['falsify', 'implement', 'mobile-impl', 'compliance-check'])
  expect(project.workItems.find(item => item.id === 'falsify')).toMatchObject({ role: 'qa', dependsOn: ['implement', 'mobile-impl', 'compliance-check'] })
  expect(project.workItems.find(item => item.id === 'review')).toMatchObject({ flowNode: 'review', flowSkill: 'flow-review' })
  expect(project.workItems.find(item => item.id === 'implement')).toMatchObject({ flowNode: 'work', flowSkill: 'flow-execute' })
  expect(project.workItems.find(item => item.id === 'delivery-check')).toMatchObject({ flowNode: 'done', flowSkill: 'flow-closeout' })
  expect(project.workItems.find(item => item.id === 'release')).toMatchObject({ flowNode: 'release' })
  expect(project.workItems.find(item => item.id === 'release')?.flowSkill).toBeUndefined()
})
it('adds only the specialists named by the requirement and gives each a real task', () => {
  const project = plan(store, { requirement: '给网页加登录页，接后端 API，记录埋点，优化启动性能，补使用文档，处理脱敏，支持 Android 客户端', type: 'feature' }, 'Admin')
  expect(project.type).toBe('feature')
  expect(project.team.map(member => member.role)).toEqual(expect.arrayContaining(
    ['frontend', 'backend', 'mobile', 'data', 'performance', 'docs', 'compliance']))
  expect(project.team).toHaveLength(16)
  expect(project.team.every(member => !member.missing)).toBe(true)
  expect(project.blockers).toHaveLength(0)
  expect(project.workItems.map(item => item.id)).toEqual(['pm-brief', 'delivery-plan', 'tech-design', 'implement',
    'falsify', 'backend-impl', 'frontend-impl', 'mobile-impl', 'data-work', 'compliance-check', 'perf-check',
    'review', 'qa', 'ui-e2e', 'docs', 'deploy', 'delivery-check', 'release'])
  expect(project.workItems.find(item => item.id === 'frontend-impl')?.dependsOn).not.toContain('backend-impl')
  expect(project.workItems.find(item => item.id === 'backend-impl')?.dependsOn).not.toContain('implement')
  expect(project.workItems.find(item => item.id === 'review')?.dependsOn).toEqual(
    ['falsify', 'implement', 'frontend-impl', 'backend-impl', 'mobile-impl', 'data-work', 'compliance-check', 'perf-check'])
  expect(project.workItems.find(item => item.id === 'release')?.dependsOn).toEqual(['deploy', 'docs', 'delivery-check'])
  expect(plan(store, { requirement: '给导出功能加一个开关', type: 'feature' }, 'Admin').team).toHaveLength(8)
})
it('uses a user-pinned employee for its best-fitting seat while the PM fills the rest', () => {
  const project = plan(store, { requirement: '给 示例项目 增加崩溃日志一键导出，导出前脱敏', pinnedWakerIds: ['w-release'] }, 'Admin')
  const release = project.team.find(member => member.role === 'release')!
  expect(release.profileName).toBe('发布与文档工程师')
  expect(project.pinnedWakerIds).toEqual(['w-release'])
  expect(project.team.every(member => !member.missing)).toBe(true)
  expect(project.events[0]!.detail).toContain('指定上场：发布与文档工程师')
  expect(() => plan(store, { requirement: '加一个开关', pinnedWakerIds: ['w-missing'] }, 'Admin'))
    .toThrow('指定的数字员工不存在或未启用')
})
it('gives a pinned employee real work even when its role is outside the base DAG', () => {
  const project = plan(store, { requirement: '给 示例项目 增加崩溃日志一键导出，导出前脱敏', pinnedWakerIds: ['w-ux'] }, 'Admin')
  expect(project.team.find(member => member.role === 'ux')).toMatchObject({ profileName: 'UI/UX 设计师', missing: false })
  expect(project.workItems.find(item => item.id === 'role-ux')).toMatchObject({ role: 'ux', dependsOn: ['tech-design'] })
})
it('requires the model to keep every pinned employee on the team', () => {
  store.set(KV.workers.waker('w-release2'), { id: 'w-release2', name: '备用发布工程师', role: '发布工程师',
    brief: '', instruction: '', directory: '', skills: [], tools: [], memory: '', match: ['发布'], enabled: true,
    createdAt: '2026-10-28T00:00:00Z', updatedAt: '2026-10-28T00:00:00Z' })
  // Two pinned employees are allowed when the model gives them two different seats. Dropping one is not allowed.
  expect(() => plan(store, { requirement: '给 示例项目 增加崩溃日志一键导出', pinnedWakerIds: ['w-release', 'w-release2'] }, 'Admin'))
    .toThrow('没有被项目经理模型排进这个项目')
})
it('lets the model place an existing employee in security instead of auto-creating a seat', () => {
  store.delete(KV.workers.waker('w-security'))
  const before = listWakers(store).length
  const project = plan(store, { requirement: '修复支付权限漏洞，防止越权读取账单', type: 'security', risk: 'high' }, 'Admin')
  expect(project.type).toBe('security')
  expect(project.risk).toBe('high')
  expect(project.team.find(member => member.role === 'security')).toMatchObject({ missing: false })
  expect(listWakers(store)).toHaveLength(before)
  expect(project.blockers).toHaveLength(0)
  expect(project.status).toBe('planned')
})
it('adds a security role, a security-review task, and an independent security gate to high-risk work', () => {
  const project = plan(store, { requirement: '给导出功能加一个开关', type: 'feature', risk: 'high' }, 'Admin')
  expect(project.maxParallel).toBe(1)
  expect(project.team.find(member => member.role === 'security')).toMatchObject({ profileName: '安全与合规工程师', missing: false })
  const securityItem = project.workItems.find(item => item.id === 'security-review')
  expect(securityItem?.dependsOn).toEqual(['tech-design'])
  expect(securityItem).toMatchObject({ flowNode: 'review', flowSkill: 'flow-security' })
  expect(project.workItems.find(item => item.id === 'implement')?.dependsOn).toEqual(['tech-design', 'security-review'])
  expect(project.gates.find(gate => gate.id === 'security')).toMatchObject({ ownerRoles: ['security'],
    itemIds: ['security-review'] })
})

it('passes internal gates only after the matching item is done, and leaves high-risk release for the owner', () => {
  const project = saveProject(store, plan(store, { requirement: '给导出功能加一个开关', type: 'feature', risk: 'high' }, 'Admin'))
  project.falsify = { ...falsifyProof }
  for (const item of project.workItems) item.status = item.id === 'release' ? 'pending' : 'done'
  syncProjectGates(project)
  syncProjectStatus(project)
  expect(project.gates.find(gate => gate.id === 'design')?.status).toBe('awaiting-review')
  expect(project.gates.find(gate => gate.id === 'security')?.status).toBe('awaiting-review')
  // Review and QA are the gate owner's own verdict: their item done plus complete evidence passes the gate, and a
  // person only signs the release. Design and security stay a person's call because no command decides them.
  expect(project.gates.find(gate => gate.id === 'code-review')?.status).toBe('passed')
  expect(project.gates.find(gate => gate.id === 'code-review')?.decidedBy).toBe('auto')
  expect(project.gates.find(gate => gate.id === 'qa')?.status).toBe('passed')
  expect(project.gates.find(gate => gate.id === 'release')?.status).toBe('pending')
  // 设计门和它的工序都已交完，人还没签字：项目停在这道门上，后面的发布任务不会越过它先派发。
  expect(project.status).toBe('awaiting-review')
  signGate(project, 'design')
  signGate(project, 'security')
  syncProjectGates(project)
  syncProjectStatus(project)
  expect(project.gates.filter(gate => gate.id !== 'release').every(gate => gate.status === 'passed')).toBe(true)
  expect(project.status).toBe('active')
  project.workItems.find(item => item.id === 'release')!.status = 'done'
  syncProjectGates(project)
  syncProjectStatus(project)
  expect(project.gates.find(gate => gate.id === 'release')?.status).toBe('awaiting-owner')
  expect(project.status).toBe('awaiting-owner')
  saveProject(store, project)
  const approved = decideProjectGate(store, project.id, 'release', 'approved', 'Admin', '生产发布审批：变更单 CHG-1，观察 30 分钟')
  expect(approved.gates.find(gate => gate.id === 'release')?.status).toBe('passed')
  expect(approved.status).toBe('awaiting-release')
  approved.releaseRun = { at: '2026-11-28T12:00:00Z', actor: 'Admin', status: 'succeeded', commands: [], monitor: [] }
  syncProjectStatus(approved)
  expect(approved.status).toBe('completed')
})
it('passes a bugfix design gate on the triage deliverable without a human signature', () => {
  const project = saveProject(store, plan(store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low' }, 'Admin'))
  for (const item of project.workItems) item.status = item.id === 'release' ? 'pending' : 'done'
  syncProjectGates(project)
  syncProjectStatus(project)
  // A bugfix has no design artifact: the triage report is the design step, so that gate is the owner's own verdict.
  expect(project.gates.find(gate => gate.id === 'design')).toMatchObject({ status: 'passed', decidedBy: 'auto', itemIds: ['triage'] })
  expect(project.events.some(event => event.action === 'gate-auto-passed' && event.detail.includes('设计'))).toBe(true)
  // A feature's design gate still waits for a named person.
  const feature = saveProject(store, plan(store, { requirement: '给导出功能加一个开关', type: 'feature', risk: 'low' }, 'Admin'))
  for (const item of feature.workItems) item.status = item.id === 'release' ? 'pending' : 'done'
  syncProjectGates(feature)
  expect(feature.gates.find(gate => gate.id === 'design')?.status).toBe('awaiting-review')
})

it('reopens a blocked review item, clears its old ticket, and returns the gate to pending', () => {
  const project = saveProject(store, plan(store, { requirement: '给导出功能加一个开关', type: 'feature', risk: 'high' }, 'Admin'))
  const review = project.workItems.find(item => item.id === 'review')!
  review.status = 'blocked'
  review.ticketId = 'ticket-old'
  signGate(project, 'security')
  syncProjectGates(project)
  syncProjectStatus(project)
  expect(project.gates.find(gate => gate.id === 'code-review')?.status).toBe('failed')
  expect(project.status).toBe('blocked')
  saveProject(store, project)
  const reopened = reopenProjectItem(store, project.id, 'review', '审查门被流程误伤，重开复核', 'Admin')
  const reopenedReview = reopened.workItems.find(item => item.id === 'review')!
  expect(reopenedReview.status).toBe('pending')
  expect(reopenedReview.ticketId).toBeUndefined()
  expect(reopened.gates.find(gate => gate.id === 'code-review')?.status).toBe('pending')
  expect(reopened.status).toBe('active')
})
it('plans a UI project with both frontend and API implementation tasks, without inventing their order', () => {
  const project = plan(store, { requirement: '改造设置页，并补保存偏好接口', type: 'ui', risk: 'low' }, 'Admin')
  expect(project.team.map(member => member.role)).toEqual(expect.arrayContaining(['frontend', 'backend']))
  expect(project.workItems.find(item => item.id === 'implement')).toMatchObject({ role: 'frontend' })
  expect(project.workItems.find(item => item.id === 'backend-impl')).toMatchObject({ role: 'backend' })
  // Both start from the design; neither is placed before the other until someone declares the order.
  expect(project.workItems.find(item => item.id === 'implement')?.dependsOn).not.toContain('backend-impl')
  expect(project.workItems.find(item => item.id === 'backend-impl')?.dependsOn).not.toContain('implement')
  expect(project.executionOrder).toBeUndefined()
})
it('does not make a low-risk project wait for the owner at the release gate', () => {
  const project = plan(store, { requirement: '给设置页加一个清空缓存按钮', type: 'ui', risk: 'low' }, 'Admin')
  project.falsify = { ...falsifyProof }
  for (const item of project.workItems) item.status = 'done'
  signGate(project, 'design')
  signGate(project, 'code-review')
  signGate(project, 'qa')
  syncProjectGates(project)
  expect(project.gates.find(gate => gate.id === 'release')?.status).toBe('awaiting-review')
  signGate(project, 'release')
  syncProjectGates(project)
  syncProjectStatus(project)
  expect(project.gates.find(gate => gate.id === 'release')?.status).toBe('passed')
  expect(project.status).toBe('awaiting-release')
  project.releaseRun = { at: '2026-11-28T12:00:00Z', actor: 'Admin', status: 'succeeded', commands: [], monitor: [] }
  syncProjectStatus(project)
  expect(project.status).toBe('completed')
})
it('gives every project task its own thread, so the next dispatch cannot land in the previous ticket', () => {
  const project = plan(store, { requirement: '给 示例项目 增加导出功能' }, 'Admin')
  const keys = project.workItems.map(item => projectItemThreadKey(project, item))
  expect(new Set(keys).size).toBe(project.workItems.length)
  expect(keys.every(key => key.startsWith(KV.projects.project(project.id)))).toBe(true)
})
it('gates a high-risk release on the real GitHub PR check rollup', () => {
  const project = saveProject(store, plan(store, { requirement: '接入真实 PR 门禁', type: 'feature', risk: 'high' }, 'Admin'))
  project.falsify = { ...falsifyProof }
  for (const item of project.workItems) item.status = 'done'
  signGate(project, 'security')
  syncProjectGates(project)
  syncProjectStatus(project)
  expect(project.gates.find(gate => gate.id === 'release')?.status).toBe('awaiting-owner')
  // 发布门在等负责人，但设计门还没签：项目先停在更早的那道门上，不会跨过它去等发布。
  expect(project.status).toBe('awaiting-review')
  saveProject(store, project)
  const pullRequest = {
    provider: 'github' as const, repository: 'owner/repo', number: 7, url: 'https://github.com/owner/repo/pull/7',
    state: 'open' as const, checksStatus: 'failed' as const, checkedAt: '2026-11-28T10:00:00Z',
    checks: [{ name: 'pwsh', status: 'failed' as const, detail: 'FAILURE' }],
  }
  const failed = attachProjectPullRequest(store, project.id, pullRequest, 'Admin')
  expect(failed.gates.find(gate => gate.id === 'release')?.status).toBe('failed')
  expect(failed.status).toBe('blocked')
  const passed = attachProjectPullRequest(store, project.id, { ...pullRequest,
    checksStatus: 'passed', checks: [{ name: 'pwsh', status: 'passed', detail: 'SUCCESS' }] }, 'Admin')
  expect(passed.gates.find(gate => gate.id === 'release')?.status).toBe('awaiting-owner')
  signGate(passed, 'design')
  signGate(passed, 'security')
  signGate(passed, 'code-review')
  signGate(passed, 'qa')
  syncProjectGates(passed)
  syncProjectStatus(passed)
  saveProject(store, passed)
  const approved = decideProjectGate(store, project.id, 'release', 'approved', 'Admin', '生产发布审批：变更单 CHG-1，观察 30 分钟')
  expect(approved.gates.find(gate => gate.id === 'release')?.status).toBe('passed')
  expect(approved.status).toBe('awaiting-release')
  approved.releaseRun = { at: '2026-11-28T12:00:00Z', actor: 'Admin', status: 'succeeded', commands: [], monitor: [] }
  syncProjectStatus(approved)
  expect(approved.status).toBe('completed')
})

it('keeps ready DAG branches strictly serial and forks review and QA after the falsification seat', () => {
  const project = plan(store, { requirement: '给 示例项目 增加崩溃日志一键导出，导出前脱敏' }, 'Admin')
  expect(project.maxParallel).toBe(1)
  const review = project.workItems.find(item => item.id === 'review')!
  const qa = project.workItems.find(item => item.id === 'qa')!
  const deploy = project.workItems.find(item => item.id === 'deploy')!
  const release = project.workItems.find(item => item.id === 'release')!
  expect(review.dependsOn).toEqual(['falsify', 'implement', 'compliance-check'])
  expect(review.acceptance).toContain('以找问题为目的审查')
  expect(review.acceptance).toContain('通过必须列出你实际执行过的验证命令')
  expect(review.acceptance).toContain('可复核证据')
  expect(review.acceptance).toContain('作者不能自审')
  expect(qa.dependsOn).toEqual(['falsify', 'implement', 'compliance-check'])
  const falsify = project.workItems.find(item => item.id === 'falsify')!
  expect(falsify).toMatchObject({ role: 'qa' })
  expect(falsify.acceptance).toContain('运行命令与真实输出')
  expect(falsify.acceptance).toContain('PASS / FAIL / INCONCLUSIVE')
  expect(falsify.acceptance).toContain('skills/adversarial-verify')
  expect(falsify.acceptance).toContain('交给下游只读复跑')
  expect(falsify.objective).toContain('零依赖')
  expect(ROLE_SKILLS.qa[0]).toBe('adversarial-verify')
  expect(deploy.dependsOn).toEqual(['review', 'qa'])
  expect(release.dependsOn).toEqual(['deploy', 'delivery-check'])
  project.workItems.find(item => item.id === 'pm-brief')!.status = 'done'
  project.workItems.find(item => item.id === 'delivery-plan')!.status = 'done'
  project.workItems.find(item => item.id === 'tech-design')!.status = 'done'
  project.workItems.find(item => item.id === 'compliance-check')!.status = 'done'
  expect(nextReadyItems(project).map(item => item.id)).toEqual(['implement'])
  project.workItems.find(item => item.id === 'implement')!.status = 'active'
  expect(nextReadyItems(project)).toEqual([])
  project.workItems.find(item => item.id === 'implement')!.status = 'done'
  expect(nextReadyItems(project).map(item => item.id)).toEqual(['falsify'])
  falsify.status = 'done'
  expect(nextReadyItems(project).map(item => item.id)).toEqual(['review'])
  expect(nextReadyItems(project, 1).map(item => item.id)).toEqual(['review'])
})
it('allows a gate approval without a note, requires a reason to reject, and keeps a pending PR gate unpassable', () => {
  const project = saveProject(store, plan(store, { requirement: '给导出功能加一个开关', type: 'feature', risk: 'high' }, 'Admin'))
  for (const item of project.workItems) item.status = 'done'
  syncProjectGates(project)
  expect(project.gates.find(gate => gate.id === 'design')?.status).toBe('awaiting-review')
  saveProject(store, project)
  const approved = decideProjectGate(store, project.id, 'design', 'approved', 'Admin', '   ')
  expect(approved.gates.find(gate => gate.id === 'design')?.status).toBe('passed')
  expect(approved.gates.find(gate => gate.id === 'design')?.evidence).toBe('面板批准：未填写补充说明')
  expect(() => decideProjectGate(store, project.id, 'qa', 'denied', 'Admin', '   ')).toThrow('拒绝必须写理由')
  const pullRequest = { provider: 'github' as const, repository: 'owner/repo', number: 9, url: 'https://github.com/owner/repo/pull/9',
    state: 'open' as const, checksStatus: 'pending' as const, checkedAt: '2026-11-28T10:00:00Z', checks: [] }
  const pending = attachProjectPullRequest(store, project.id, pullRequest, 'Admin')
  expect(pending.gates.find(gate => gate.id === 'release')?.status).toBe('pending')
  expect(() => decideProjectGate(store, project.id, 'release', 'approved', 'Admin', '想强行发')).toThrow('不能判定')
})

it('keeps multi-repository program membership on each planned project', () => {
  const first = plan(store, { requirement: '支付服务加退款回调', repository: 'D:\\work\\pay-api',
    program: { id: 'prog-1', title: '支付链路升级', mode: 'sequential', order: 1 } }, 'Admin')
  const second = plan(store, { requirement: '支付页展示退款进度', repository: 'D:\\work\\pay-web',
    program: { id: 'prog-1', title: '支付链路升级', mode: 'sequential', order: 2 } }, 'Admin')
  saveProject(store, first); saveProject(store, second)
  expect(first.program).toMatchObject({ id: 'prog-1', mode: 'sequential', order: 1 })
  expect(second.program?.order).toBe(2)
  expect(first.repository).toBe('D:\\work\\pay-api')
  expect(second.repository).toBe('D:\\work\\pay-web')
})

it('normalizes a stored two-signer project release threshold to one signer', () => {
  const project = saveProject(store, plan(store, { requirement: '旧项目高风险发布门', type: 'feature', risk: 'high' }, 'Admin'))
  project.requiredApprovals = 2
  const release = project.gates.find(gate => gate.id === 'release')!
  release.requiredApprovals = 2
  saveProject(store, project)
  expect(backfillProjectApprovals(store)).toBe(1)
  const loaded = getProject(store, project.id)!
  expect(loaded.requiredApprovals).toBe(1)
  expect(loaded.gates.find(gate => gate.id === 'release')?.requiredApprovals).toBe(1)
  expect(backfillProjectApprovals(store)).toBe(0)
})

it('passes a high-risk release with one named approver and refuses a second signature', () => {
  const project = saveProject(store, plan(store, { requirement: '给登录加生物识别', type: 'security', risk: 'high', requiredApprovals: 2 }, 'Admin'))
  expect(project.requiredApprovals).toBe(1)
  project.falsify = { ...falsifyProof }
  for (const item of project.workItems) item.status = 'done'
  syncProjectGates(project)
  signGate(project, 'design')
  signGate(project, 'security')
  signGate(project, 'code-review')
  signGate(project, 'qa')
  syncProjectGates(project)
  syncProjectStatus(project)
  saveProject(store, project)
  const pullRequest = { provider: 'github' as const, repository: 'owner/repo', number: 10, url: 'https://github.com/owner/repo/pull/10',
    state: 'open' as const, checksStatus: 'passed' as const, checkedAt: '2026-11-28T10:00:00Z', checks: [] }
  const attached = attachProjectPullRequest(store, project.id, pullRequest, 'Admin')
  syncProjectStatus(attached)
  saveProject(store, attached)
  const first = decideProjectGate(store, project.id, 'release', 'approved', 'Admin')
  const release = first.gates.find(gate => gate.id === 'release')
  expect(release?.status).toBe('passed')
  expect(release?.requiredApprovals).toBe(1)
  expect(release?.approvals).toHaveLength(1)
  expect(release?.evidence).toBe('面板批准：未填写补充说明')
  expect(() => decideProjectGate(store, project.id, 'release', 'approved', 'Owner-B', '再签一次')).toThrow('还不能判定')
})

it('accepts a model-selected lean roster and removes tasks for seats the model did not choose', () => {
  const staffing = {
    source: 'model' as const, model: 'deepseek-official/deepseek-v4-pro', rationale: '这次只改导出，不需要交付和调研岗。',
    roles: ['pm', 'tech-lead', 'implementer', 'reviewer', 'qa', 'devops', 'release'] as const,
  }
  const project = plan(store, { requirement: '给导出功能加一个开关', staffing: { ...staffing, roles: [...staffing.roles] } }, 'Admin')
  expect(project.staffing).toMatchObject({ source: 'model', model: 'deepseek-official/deepseek-v4-pro' })
  expect(project.team.map(member => member.role)).toEqual(['pm', 'tech-lead', 'implementer', 'reviewer', 'qa', 'devops', 'release'])
  expect(project.workItems.map(item => item.id)).toEqual(['pm-brief', 'tech-design', 'implement', 'falsify', 'review', 'qa', 'deploy', 'release'])
  expect(project.workItems.find(item => item.id === 'release')?.dependsOn).toEqual(['deploy'])
  expect(project.workItems.some(item => item.id === 'delivery-plan' || item.id === 'research' || item.id === 'ui-e2e')).toBe(false)
})
it('checks only structural validity, not core seats, head-count or UI keywords', () => {
  expect(() => checkedStaffingRoles(['pm', 'pm', 'tech-lead'] as ProjectRoleId[])).toThrow('重复岗位')
  expect(() => checkedStaffingRoles(['pm', 'cto' as never])).toThrow('未知岗位')
  expect(() => checkedStaffingRoles([])).toThrow('没有点名任何岗位')
  // The project manager may omit every gate seat, choose more than a dozen roles, or skip UI verification.
  expect(checkedStaffingRoles(['implementer'] as ProjectRoleId[])).toEqual(['implementer'])
  expect(checkedStaffingRoles(['pm', 'tech-lead', 'implementer', 'reviewer', 'qa', 'devops'] as ProjectRoleId[])).toHaveLength(6)
  expect(checkedStaffingRoles([...PROJECT_ROLE_IDS.slice(0, 14)] as ProjectRoleId[])).toHaveLength(14)
  expect(checkedStaffingRoles(['pm', 'tech-lead', 'implementer', 'reviewer', 'qa', 'devops', 'release'] as ProjectRoleId[])).toHaveLength(7)
})
it('does not put an orphan task into the DAG when a high-risk roster omits an optional specialist', () => {
  const project = plan(store, { requirement: '给登录加生物识别', type: 'security', risk: 'high', staffing: {
    source: 'model', roles: ['pm', 'tech-lead', 'security', 'implementer', 'reviewer', 'qa', 'devops', 'release'] } }, 'Admin')
  expect(project.team.map(member => member.role)).toEqual(['pm', 'tech-lead', 'security', 'implementer', 'reviewer', 'qa', 'devops', 'release'])
  expect(project.workItems.map(item => item.id)).toEqual(['pm-brief', 'sec-design', 'threat-model', 'implement', 'falsify', 'review', 'qa', 'deploy', 'release'])
  expect(project.workItems.find(item => item.id === 'threat-model')?.dependsOn).toEqual(['sec-design'])
  expect(project.workItems.find(item => item.id === 'threat-model')).toMatchObject({ flowNode: 'work', flowSkill: 'flow-security' })
  expect(project.workItems.find(item => item.id === 'review')?.dependsOn).toEqual(['falsify', 'implement'])
})

it('keeps the project manager on the delivery profile, not the product profile', () => {
  expect(ROLE_LIBRARY.pm.terms).not.toContain('项目经理')
  expect(ROLE_LIBRARY.delivery.terms).toContain('项目经理')
  expect(ROLE_LIBRARY.delivery.profile.gateSkills).toEqual(['sprint-plan'])
  expect(ROLE_LIBRARY.delivery.profile.flowSkills).toEqual(['flow-staffing'])
})

it('lets a person put the frontend before the backend, and rewrites the DAG from that order', () => {
  const project = plan(store, { requirement: '先做前端页面和交互，再补后端接口', type: 'ui',
    executionOrder: ['frontend', 'backend'] }, 'Admin')
  expect(project.executionOrder).toEqual(['frontend', 'backend'])
  expect(project.executionOrderSource).toBe('user')
  const frontend = project.workItems.find(item => item.role === 'frontend')!
  const backend = project.workItems.find(item => item.id === 'backend-impl')!
  // The template's default backend-first edge is gone; only the declared direction remains.
  expect(frontend.dependsOn).not.toContain('backend-impl')
  expect(backend.dependsOn).toContain(frontend.id)
  expect(backend.dependsOn).toEqual(expect.arrayContaining(['ux-spec', frontend.id]))
})

it('lets the same project put the backend first without changing any role name', () => {
  const project = plan(store, { requirement: '先定后端接口契约，前端再接入', type: 'ui',
    executionOrder: ['backend', 'frontend'] }, 'Admin')
  const frontend = project.workItems.find(item => item.role === 'frontend')!
  const backend = project.workItems.find(item => item.id === 'backend-impl')!
  expect(frontend.dependsOn).toContain('backend-impl')
  expect(backend.dependsOn).not.toContain(frontend.id)
})

it('takes the project-manager model order only as a declared contract, and lets the person override it', () => {
  const staffing = { ...namedStaffing(FIXTURE_ROLES.ui), executionOrder: ['backend', 'frontend'] as ProjectRoleId[],
    executionOrderReason: '接口契约先定，前端才有稳定的上游' }
  const modelOrdered = plan(store, { requirement: '先做页面再补接口', type: 'ui', staffing }, 'Admin')
  expect(modelOrdered.executionOrder).toEqual(['backend', 'frontend'])
  expect(modelOrdered.executionOrderSource).toBe('model')
  expect(modelOrdered.workItems.find(item => item.role === 'frontend')?.dependsOn).toContain('backend-impl')

  const userOrdered = plan(store, { requirement: '先做页面再补接口', type: 'ui', staffing,
    executionOrder: ['frontend', 'backend'] }, 'Admin')
  expect(userOrdered.executionOrder).toEqual(['frontend', 'backend'])
  expect(userOrdered.executionOrderSource).toBe('user')
  expect(userOrdered.workItems.find(item => item.id === 'backend-impl')?.dependsOn)
    .toEqual(expect.arrayContaining(['ux-spec', userOrdered.workItems.find(item => item.role === 'frontend')!.id]))
})

it('holds the next stage until an unsigned gate is signed, instead of letting implementation overtake design', () => {
  const project = saveProject(store, plan(store, { requirement: '给导出功能加一个开关', type: 'feature', risk: 'high' }, 'Admin'))
  project.falsify = { ...falsifyProof }
  // 设计工序交完，门在等人签，后面的安全评审和实现一行都还没动。
  for (const item of project.workItems) if (item.id === 'pm-brief' || item.id === 'tech-design') item.status = 'done'
  syncProjectGates(project)
  syncProjectStatus(project)
  saveProject(store, project)
  expect(project.gates.find(gate => gate.id === 'design')?.status).toBe('awaiting-review')
  expect(project.gates.find(gate => gate.id === 'design')?.blockers ?? []).toHaveLength(0)
  // 表单上是“待判定”，调度层也必须真的停住：既没有可启动的下一棒，硬点也会被拒。
  expect(project.status).toBe('awaiting-review')
  expect(nextReadyItems(project)).toEqual([])
  expect(() => takeProjectItem(store, project.id, 'security-review', 'Admin')).toThrow(/等待门禁判定/)
  // 人签字后接力自己回来，不需要重启项目。
  const design = project.gates.find(gate => gate.id === 'design')!
  design.decision = 'passed'
  design.evidence = '已核对方案'
  design.approvals = [{ actor: 'Admin', evidence: '已核对方案', at: '2026-11-28T00:00:00Z' }]
  syncProjectGates(project)
  syncProjectStatus(project)
  saveProject(store, project)
  expect(project.status).toBe('active')
  expect(nextReadyItems(project).length).toBeGreaterThan(0)
  expect(() => takeProjectItem(store, project.id, 'security-review', 'Admin')).not.toThrow(/等待门禁判定/)
})

it('refuses the next dispatcheven when the stored status is a stale snapshot that still says active', () => {
  const project = saveProject(store, plan(store, { requirement: '给导出功能加一个开关', type: 'feature', risk: 'high' }, 'Admin'))
  for (const item of project.workItems) if (item.id === 'pm-brief' || item.id === 'tech-design') item.status = 'done'
  syncProjectGates(project)
  // 模拟上线前写进库里的旧快照：设计门已经在等人签，但项目状态还停在 active。
  project.status = 'active'
  saveProject(store, project)
  const stored = getProject(store, project.id)!
  expect(stored.gates.find(gate => gate.id === 'design')?.status).toBe('awaiting-review')
  expect(stored.status).toBe('active')
  // 派发口自己重算，不认这个旧状态。
  expect(() => takeProjectItem(store, project.id, 'security-review', 'Admin')).toThrow(/等待门禁判定/)
})

it('re-derives a saved project on read so the panel never shows a status the scheduler has already left behind', () => {
  const project = saveProject(store, plan(store, { requirement: '给导出功能加一个开关', type: 'feature', risk: 'high' }, 'Admin'))
  for (const item of project.workItems) if (item.id === 'pm-brief' || item.id === 'tech-design') item.status = 'done'
  syncProjectGates(project)
  project.status = 'active'
  saveProject(store, project)
  expect(refreshProjectStates(store)).toBe(1)
  expect(getProject(store, project.id)?.status).toBe('awaiting-review')
  // 幂等：已经对齐的项目再打开页面不会被反复改写。
  expect(refreshProjectStates(store)).toBe(0)
})

it('stops a multi-implementation project at the implementation stage until an order is declared', () => {
  const project = plan(store, { requirement: '先做前端页面和交互，再补后端接口', type: 'ui' }, 'Admin')
  project.status = 'active'
  for (const item of project.workItems) if (!['implement', 'backend-impl'].includes(item.id)) item.status = 'done'
  // 设计工序已交完，人还没签：先过设计门，实现才允许起跑。
  const design = project.gates.find(gate => gate.id === 'design')!
  design.decision = 'passed'
  design.evidence = '已核对方案'
  design.approvals = [{ actor: 'Admin', evidence: '已核对方案', at: '2026-11-28T00:00:00Z' }]
  saveProject(store, project)
  expect(nextReadyItems(project)).toEqual([])
  const ordered = setProjectExecutionOrder(store, project.id, ['frontend', 'backend'], 'Admin')
  expect(nextReadyItems(ordered).map(item => item.role)).toEqual(['frontend'])
})

it('keeps a removed devops stage from making release ready before the implementation, review and QA it used to wait for', () => {
  const project = plan(store, { requirement: '加导出功能', type: 'feature', staffing: {
    source: 'model', roles: ['pm', 'tech-lead', 'implementer', 'reviewer', 'qa', 'release'] } }, 'Admin')
  const release = project.workItems.find(item => item.id === 'release')!
  expect(release.dependsOn).toEqual(expect.arrayContaining(['review', 'qa']))
  expect(release.dependsOn).not.toContain('deploy')
})

it('refuses a plan that keeps the release seat but omits the independent review seat', () => {
  expect(() => plan(store, { requirement: '给导出功能加一个开关', type: 'feature', staffing: {
    source: 'model', roles: ['pm', 'implementer', 'qa', 'release'] } }, 'Admin'))
    .toThrow('缺少独立检查岗位：代码审查员')
})

it('waives review and QA only when the user explicitly says they are not needed', () => {
  const project = plan(store, {
    requirement: '给导出功能加一个开关；用户明确说：不需要代码审查和QA上场',
    type: 'feature',
    staffing: { source: 'model', roles: ['pm', 'implementer', 'release'] },
  }, 'Admin')
  expect(project.assuranceWaivers).toEqual(['reviewer', 'qa'])
  expect(project.workItems.map(item => item.id)).not.toContain('review')
  expect(project.workItems.map(item => item.id)).not.toContain('qa')
  expect(project.gates.find(gate => gate.id === 'code-review')).toMatchObject({ status: 'waived', required: false })
  expect(project.gates.find(gate => gate.id === 'qa')).toMatchObject({ status: 'waived', required: false })
  expect(project.blockers).toHaveLength(0)
  expect(project.status).toBe('planned')
})

it('reads "no test seat" as a QA waiver without mistaking a test environment for a person', () => {
  expect(assuranceWaiversFrom('不需要测试，代码审查保留')).toEqual(['qa'])
  expect(assuranceWaiversFrom('不需要测试环境，QA 照常上场')).toEqual([])
})

it('does not let the model waive a check by omitting it without the user saying so', () => {
  expect(() => plan(store, { requirement: '给导出功能加一个开关', type: 'feature', staffing: {
    source: 'model', roles: ['pm', 'implementer', 'release'] } }, 'Admin'))
    .toThrow('缺少独立检查岗位：代码审查员、QA / 构建工程师')
})

it('lets an explicitly waived project reach release without inventing review or QA evidence', () => {
  const project = saveProject(store, plan(store, {
    requirement: '给导出功能加一个开关；不需要代码审查和QA上场',
    type: 'feature',
    staffing: { source: 'model', roles: ['pm', 'implementer', 'release'] },
  }, 'Admin'))
  for (const item of project.workItems) item.status = 'done'
  syncProjectGates(project)
  syncProjectStatus(project)
  expect(project.status).toBe('awaiting-review')
  saveProject(store, project)
  const approved = decideProjectGate(store, project.id, 'release', 'approved', 'Admin', '用户明确豁免审查和 QA')
  expect(approved.status).toBe('awaiting-release')
  expect(workflowGateBlockers(approved, 'release')).toEqual([])
})

it('refuses to approve a release while the independent review gate is not passed', () => {
  const project = saveProject(store, plan(store, { requirement: '给导出功能加一个开关', type: 'feature' }, 'Admin'))
  for (const item of project.workItems) item.status = 'done'
  // A review that came back blocked keeps its gate closed even though every other item reported done.
  project.workItems.find(item => item.id === 'review')!.status = 'blocked'
  syncProjectGates(project)
  syncProjectStatus(project)
  saveProject(store, project)
  expect(() => decideProjectGate(store, project.id, 'release', 'approved', 'Admin', '直接发布'))
    .toThrow(/独立代码评审尚未通过/)
})

it('takes a token ceiling from the user requirement, not from settings or a role default', () => {
  const unbudgeted = plan(store, { requirement: '给导出功能加一个开关', type: 'feature' }, 'Admin')
  expect(unbudgeted.tokenBudget).toBeUndefined()

  const budgeted = plan(store, {
    requirement: '给导出功能加一个开关。这个项目只能消耗 2000 万 token，超了就停。',
    type: 'feature',
  }, 'Admin')
  expect(budgeted.tokenBudget).toMatchObject({ maxTokens: 20_000_000, source: 'user' })
  expect(budgeted.tokenBudget?.statement).toContain('只能消耗 2000 万 token')
  expect(budgeted.events.some(event => event.detail.includes('20,000,000 tokens'))).toBe(true)
  expect(budgeted.rationale).toContain('20,000,000 tokens')
})

it('blocks the project once the user-set token ceiling is exhausted', () => {
  const project = plan(store, { requirement: '这个项目最多消耗 5 万 token，做完就停', type: 'feature' }, 'Admin')
  project.tokenBudget = { ...project.tokenBudget!, exhaustedAt: '2026-12-01T10:00:00Z', consumedTokens: 50_001 }
  syncProjectStatus(project)
  expect(project.status).toBe('blocked')
  expect(project.blockers.join('\n')).toContain('项目 token 预算已用尽')
  expect(project.blockers.join('\n')).toContain('50,000')
})

it('explains every gate that still waits for a human, and stays quiet on the gates the machine owns', () => {
  const team = [{ role: 'tech-lead' as const, roleName: '技术负责人' }, { role: 'ux' as const, roleName: 'UI/UX 设计师' },
    { role: 'security' as const, roleName: '安全工程师' }]
  // feature / ui / security designs are a person's judgement, so the panel has to say who signs and what they sign.
  const featureDesign = gateSignatureReason({ id: 'design', ownerRoles: ['tech-lead'] }, 'feature', 'medium', team)
  expect(featureDesign).toContain('设计门人签')
  expect(featureDesign).toContain('技术负责人')
  expect(gateSignatureReason({ id: 'design', ownerRoles: ['ux', 'tech-lead'] }, 'ui', 'low', team)).toContain('界面方案')
  expect(gateSignatureReason({ id: 'design', ownerRoles: ['security', 'tech-lead'] }, 'security', 'high', team)).toContain('安全方案与威胁模型')
  // A bugfix has no design artifact, and code review / QA judge themselves: no button, no explanation.
  expect(gateSignatureReason({ id: 'design', ownerRoles: ['tech-lead'] }, 'bugfix', 'low', team)).toBeNull()
  expect(gateSignatureReason({ id: 'code-review', ownerRoles: ['reviewer'] }, 'feature', 'low', team)).toBeNull()
  expect(gateSignatureReason({ id: 'qa', ownerRoles: ['qa'] }, 'feature', 'low', team)).toBeNull()
  // The security gate never becomes automatic, whatever the project type.
  for (const type of ['feature', 'bugfix', 'ui', 'architecture', 'security'] as const) {
    expect(gateSignatureReason({ id: 'security', ownerRoles: ['security'] }, type, 'high', team)).toContain('安全门一律人签')
  }
  expect(gateSignatureReason({ id: 'release', ownerRoles: ['release'] }, 'feature', 'low', team)).toContain('项目负责人给一条具名结论')
  expect(gateSignatureReason({ id: 'release', ownerRoles: ['release'] }, 'feature', 'high', team)).toContain('go/no-go')
})

it('shows what the earlier batons delivered before a person signs the release gate', () => {
  const item = (id: string, title: string, roleName: string, status: ProjectWorkItem['status'], text?: string, commit?: string): ProjectWorkItem => ({
    id, title, role: 'implementer', roleName, objective: title, acceptance: title, dependsOn: [], status,
    ...(text ? { detail: text } : {}),
    ...(commit ? { delivery: { summary: text ?? '', at: '2026-12-03T02:00:00.000Z', actor: roleName, commit, stat: '1 file changed', files: [{ path: 'src/invoice.mjs', status: 'M' }] } as ProjectDelivery } : {}),
  })
  const workItems = [
    item('triage', '复现与根因定位', '故障诊断工程师', 'done', '状态：诊断完成。\n根因在 src/invoice.mjs:3'),
    item('fix', '修复与自测', '实现工程师', 'done', '状态：ready（FIXED）。', 'abc1234'),
    item('review', '独立代码审查', '代码审查员', 'active'),
    item('deploy', '部署与监控检查', '运维工程师', 'pending'),
    item('release', '发布检查', '发布与文档工程师', 'pending'),
  ]
  // The release gate is the human's: everything delivered before it must be visible at the signature.
  const release = gateUpstreamDigest({ workItems }, { itemIds: ['release'] })
  expect(release.before.map(entry => entry.itemId)).toEqual(['triage', 'fix'])
  expect(release.before[0]?.title).toBe('复现与根因定位')
  expect(release.before[0]?.summary).toBe('状态：诊断完成。')
  expect(release.before[0]?.commit).toBeUndefined()
  expect(release.before[1]?.commit).toBe('abc1234')
  expect(release.before[1]?.files).toEqual(['src/invoice.mjs'])
  // Only delivered batons: the running review and the untouched deploy stay out of the list.
  expect(release.before.some(entry => entry.itemId === 'review' || entry.itemId === 'deploy')).toBe(false)
  expect(release.own).toEqual([])
  // Every human gate reads the same way, and a design gate only shows what came before the design baton.
  const design = gateUpstreamDigest({ workItems }, { itemIds: ['fix'] })
  expect(design.before.map(entry => entry.itemId)).toEqual(['triage'])
  expect(design.own.map(entry => entry.itemId)).toEqual(['fix'])
})

it('resolves a seat profile from the longer display title an employee is stored with', () => {
  // Employees keep the full title ("产品经理 / 产品负责人（PO）"); a plain equality test on the seat name missed it and left
  // the ticket with no role profile, which closed knowledge and memory for the whole turn.
  expect(roleProfileByName('产品经理 / 产品负责人（PO）')?.gateSkills).toEqual(ROLE_LIBRARY.pm.profile.gateSkills)
  expect(roleProfileByName('产品经理')?.gateSkills).toEqual(ROLE_LIBRARY.pm.profile.gateSkills)
  expect(roleProfileByName('交付经理 / 项目经理')?.gateSkills).toEqual(ROLE_LIBRARY.delivery.profile.gateSkills)
  expect(roleProfileByName('不存在的岗位')).toBeUndefined()
})

it('hands an upstream delivery to the next seat in its own dispatch text', () => {
  // A worker may read only its own ticket, so an upstream conclusion that lives only in that ticket's report is
  // unreachable: the receiving seat went looking for ticket/<upstream> and the host refused it.
  const project = plan(store, { requirement: '抽奖转盘配置台与抽奖端，纯前端，数据存本地', staffingStage: 'staffed' })
  const brief = project.workItems.find(item => item.id === 'pm-brief')!
  const next = project.workItems.find(item => item.id === 'delivery-plan') ?? project.workItems[1]!
  const upstreamId = 'ticket-upstream-0001'
  brief.ticketId = upstreamId
  brief.status = 'done'
  store.tickets.save({
    id: upstreamId, title: '产品简报', decisionId: 'd1', mandate: {} as never, channels: [], assignments: [{
      id: 'a1', state: 'done', at: '2026-12-05T01:00:00.000Z',
      report: { state: 'ready', at: '2026-12-05T01:00:00.000Z', summary: '口径定稿：相对权重，谢谢参与是普通席，库存 0 退出归一化。' },
    }] as never, inputs: [], undelivered: [], createdAt: '2026-12-05T01:00:00.000Z', updatedAt: '2026-12-05T01:00:00.000Z',
    origin: { triggerId: 't1', triggerIds: [] },
    execution: { name: 'product-brief', directory: '/w/brief', assignment: 'x' },
  } as never)
  next.dependsOn = [brief.id]
  const text = projectItemRequest(store, project, next)
  expect(text).toContain('口径定稿：相对权重，谢谢参与是普通席，库存 0 退出归一化。')
  expect(text).toContain('已交付')
  expect(text).toContain('不要再读别人的工单')
  // With nothing delivered yet the text says so instead of leaving the seat to hunt for a ticket it cannot open.
  brief.ticketId = 'ticket-with-no-report'
  expect(projectItemRequest(store, project, next)).toContain('上游尚无可读结论')
})