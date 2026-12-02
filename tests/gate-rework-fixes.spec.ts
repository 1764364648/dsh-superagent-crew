import { modelStaffing, planWithModel } from './fixtures/model-staffing.ts'
/** 复审修复的现场证据：UI 项目返工能到前端岗、同一未关缺陷不升级、绿证只关跑过原命令的缺陷、
 *  未强制项目不被记录性缺陷卡合并、deferred 有唯一可达路径。 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { addProjectDefect, deferProjectDefect, ensureProjectWorkforce, finishProjectItem, getProject, listProjects, markDefectsFixed, openDefects,
  planProject, reopenProjectItem, requeueAfterFailedQuality, saveProject, settleDefectsAfterQuality } from '../src/app/projects.ts'
import type { Ticket, Trigger } from '../src/core/index.ts'
import { projectMergeBlockers, verificationBlockers } from '../src/app/verification.ts'
import { listWakers } from '../src/app/wakers.ts'
import { screenshotImageOk } from '../src/app/evidence.ts'
import { JPEG_1, JPEG_64, JPEG_SOLID_64, pngOf } from './fixtures/image.ts'

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'gate-rework-fixes-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
  const at = '2026-11-30T00:00:00Z'
  const waker = (id: string, name: string, role: string) => ({ id, name, role, brief: role, instruction: '', directory: '',
    skills: [], tools: [], memory: '', match: [role], enabled: true, createdAt: at, updatedAt: at })
  for (const [id, name, role] of [['w-pm', '产品经理', '产品经理'], ['w-ux', '交互设计师', '交互设计师'],
    ['w-fe', '前端工程师', '前端工程师'], ['w-review', '代码审查员', '代码审查员'], ['w-qa', '质量工程师', '质量工程师'],
    ['w-ui', 'UI 操作员', 'UI 操作员'], ['w-release', '发布工程师', '发布工程师']] as const) {
    store.set(KV.workers.waker(id), waker(id, name, role))
  }
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

it('UI 项目的实现岗是 frontend：质量失败会把前端任务打回返工，前端交接能推进缺陷', () => {
  const project = planWithModel(store, { requirement: '改造治理页的审批卡布局与窄屏表现', type: 'ui', risk: 'medium' }, 'Admin')
  saveProject(store, project)
  const implement = project.workItems.find(item => item.id === 'implement')!
  expect(implement.role).toBe('frontend')
  implement.status = 'done'
  saveProject(store, project)

  const next = requeueAfterFailedQuality(store, project.id, '界面验收不合格：审批卡在 382px 溢出', 'Admin', 3,
    [{ title: '界面验收未通过：382px 溢出', severity: 'major', evidence: '382px 截图横向滚动条' }])
  const reworked = next.workItems.find(item => item.id === 'implement')!
  expect(reworked.role).toBe('frontend')
  expect(reworked.status).not.toBe('done')
  expect(reworked.reworkRounds).toBe(1)
  const defect = (next.defects ?? [])[0]!
  expect(defect.status).toBe('in-progress')

  const fixed = markDefectsFixed(getProject(store, project.id)!, '前端工程师',
    `根因：审批卡的 diff 表没有最小宽度约束\n回归用例：vitest 断言 382px 下 scrollWidth <= clientWidth`)
  saveProject(store, fixed)
  expect((getProject(store, project.id)!.defects ?? [])[0]?.status).toBe('fixed')
})

it('返工会把已完成的代码审查和 QA 一并打回，旧 diff 的通过不能带到新 diff', () => {
  const project = planWithModel(store, { requirement: '修复审批卡的窄屏溢出', type: 'ui', risk: 'medium' }, 'Admin')
  saveProject(store, project)
  for (const id of ['implement', 'review', 'qa']) {
    const item = project.workItems.find(candidate => candidate.id === id)!
    item.status = 'done'
  }
  saveProject(store, project)

  const next = requeueAfterFailedQuality(store, project.id, '审查未通过：审批卡溢出，需要重做', 'Admin', 3,
    [{ title: '审查未通过：审批卡溢出', severity: 'major', evidence: '382px 横向滚动' }])
  expect(next.workItems.find(item => item.id === 'review')?.status).not.toBe('done')
  expect(next.workItems.find(item => item.id === 'qa')?.status).not.toBe('done')
  expect(next.workItems.find(item => item.id === 'implement')?.status).not.toBe('done')
  expect(next.gates.find(gate => gate.id === 'code-review')?.status).toBe('pending')
})

it('同一张缺陷还没关时再次同类失败：保持状态与严重度，不算复发', () => {
  const project = planWithModel(store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low' }, 'Admin')
  saveProject(store, project)
  const input = { title: '单元测试未通过：node invoice.test.mjs', severity: 'major' as const, command: 'node invoice.test.mjs',
    checkKind: 'unit' as const, evidence: 'FAIL 金额 100' }
  addProjectDefect(project, input)
  addProjectDefect(project, input)
  const defect = (project.defects ?? [])[0]!
  expect(defect.status).toBe('open')
  expect(defect.severity).toBe('major')
  expect(defect.recurring).toBeUndefined()
  expect(project.events.some(event => event.action === 'defect-repeat')).toBe(true)
})

it('绿证只关闭本次真的重跑了原失败命令的缺陷', () => {
  const project = planWithModel(store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low' }, 'Admin')
  saveProject(store, project)
  addProjectDefect(project, { title: '单元测试未通过：node invoice.test.mjs', severity: 'major', command: 'node invoice.test.mjs',
    checkKind: 'unit', evidence: 'FAIL' })
  markDefectsFixed(project, '实现工程师', '根因：边界用了 > 而不是 >=\n回归用例：node invoice.test.mjs 断言 100 走新价')
  saveProject(store, project)

  // 只跑了 lint，原失败测试没重跑：不许关单
  const lintOnly = settleDefectsAfterQuality(store, project.id, true, 'unit ✓ pnpm lint', '质量工程师',
    [{ command: 'pnpm lint', ok: true }])
  expect(lintOnly.closed).toEqual([])
  expect(lintOnly.refused.join()).toContain('未重跑 node invoice.test.mjs')
  expect((getProject(store, project.id)!.defects ?? [])[0]?.status).toBe('verification')

  // 原命令重跑且绿：关单
  const reran = settleDefectsAfterQuality(store, project.id, true, 'unit ✓ node invoice.test.mjs', '质量工程师',
    [{ command: 'node invoice.test.mjs', ok: true }])
  expect(reran.closed).toEqual(['D-1'])
})

it('未启用强验证的项目：记录性缺陷不再卡合并，卡片与门禁口径一致', () => {
  const project = planWithModel(store, { requirement: '修文档错字', type: 'bugfix', risk: 'low' }, 'Admin')
  project.verification = { ...(project.verification ?? {}), policy: { ...(project.verification?.policy ?? {}), enforced: false } } as never
  saveProject(store, project)
  addProjectDefect(project, { title: '审查发现：术语不一致', severity: 'minor', evidence: 'README 第 3 行' })
  saveProject(store, project)
  expect(verificationBlockers(getProject(store, project.id)!)).toEqual([])
  expect(projectMergeBlockers(getProject(store, project.id)!)).toEqual([])
})

it('启用强验证的项目：未关闭缺陷仍会卡项目合并', () => {
  const project = planWithModel(store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low' }, 'Admin')
  project.verification = { ...(project.verification ?? {}), policy: { ...(project.verification?.policy ?? {}), enforced: true } } as never
  saveProject(store, project)
  addProjectDefect(project, { title: '单元测试未通过：node invoice.test.mjs', severity: 'major', command: 'node invoice.test.mjs',
    checkKind: 'unit', evidence: 'FAIL 金额 100' })
  saveProject(store, project)
  expect(verificationBlockers(getProject(store, project.id)!).join(' ')).toContain('D-1')
  expect(projectMergeBlockers(getProject(store, project.id)!).join(' ')).toContain('D-1')
})

it('deferred 有唯一可达路径：必须写理由，写入后不再阻塞门禁', () => {
  const project = planWithModel(store, { requirement: '修文档错字', type: 'bugfix', risk: 'low' }, 'Admin')
  saveProject(store, project)
  addProjectDefect(project, { title: '审查发现：术语不一致', severity: 'minor', evidence: 'README 第 3 行' })
  saveProject(store, project)
  expect(() => deferProjectDefect(store, project.id, 'D-1', '先放了', 'Admin')).toThrow(/至少 10 个字/)
  const deferred = deferProjectDefect(store, project.id, 'D-1',
    '仅影响 README 示例，本期统一改版会整段替换；已确认无对外引用', 'Admin')
  const defect = (deferred.defects ?? [])[0]!
  expect(defect.status).toBe('deferred')
  expect(defect.verification).toContain('仅影响 README 示例')
  expect(openDefects(deferred)).toEqual([])
  expect(deferred.events.some(event => event.action === 'defect-deferred')).toBe(true)
})

it('返工封顶后接受风险真的放行：解除 blocked 实现任务，项目不再卡死', () => {
  let project = planWithModel(store, { requirement: '改造治理页审批卡布局与窄屏表现', type: 'ui', risk: 'medium' }, 'Admin')
  saveProject(store, project)
  const failure = { title: '界面验收未通过：382px 溢出', severity: 'major' as const, command: 'npx playwright test', evidence: '382px 横向滚动' }
  for (let round = 0; round < 4; round += 1) {
    project = getProject(store, project.id)!
    const item = project.workItems.find(work => work.id === 'implement')!
    item.status = 'done'
    saveProject(store, project)
    project = requeueAfterFailedQuality(store, project.id, '返工后仍未通过', 'Admin', 3, [failure])
  }
  const capped = project.workItems.find(work => work.id === 'implement')!
  expect(capped.status).toBe('blocked')
  expect(capped.detail).toContain('轮仍未通过')
  expect(getProject(store, project.id)!.status).toBe('blocked')

  const released = deferProjectDefect(store, project.id, 'D-1',
    '仅影响旧版发票示例，已确认不会走线上计价；本期不改该分支', 'Admin')
  expect(released.workItems.find(work => work.id === 'implement')!.status).toBe('done')
  expect(released.workItems.some(work => work.status === 'blocked')).toBe(false)
  expect(released.events.some(event => event.action === 'rework-unblocked-after-risk')).toBe(true)
  expect(released.gates.some(gate => gate.status === 'failed')).toBe(false)
})

it('点名缺陷但缺根因/回归用例，经 finishProjectItem 也计入轮次并封顶', () => {
  let project = planWithModel(store, { requirement: '修复发票金额边界并补测试', type: 'bugfix', risk: 'low' }, 'Admin')
  saveProject(store, project)
  addProjectDefect(project, { title: '单元测试未通过：node invoice.test.mjs', severity: 'major',
    command: 'node invoice.test.mjs', checkKind: 'unit', evidence: 'FAIL' })
  const item0 = project.workItems.find(work => work.role === 'implementer')!
  item0.ticketId = 'n3-direct-0'
  saveProject(store, project)
  // The hand-in names D-1 but omits both owed fields: it must stay in-progress and count as a missed round.
  const handIn = 'D-1\n已改金额边界，具体根因和回归用例这轮没写'
  for (const round of [1, 2, 3]) {
    project = getProject(store, project.id)!
    const item = project.workItems.find(work => work.role === 'implementer')!
    item.status = 'active'
    item.ticketId = `n3-direct-${round}`
    for (const defect of project.defects ?? []) defect.status = 'open'
    saveProject(store, project)
    const trigger = { id: `tr-n3-direct-${round}`, at: '2026-11-30T00:00:00Z', threads: [],
      meta: { projectId: project.id, projectItem: item.id } } as unknown as Trigger
    store.triggers.save(trigger)
    const ticket = { id: `n3-direct-${round}`, origin: { triggerId: trigger.id },
      ended: { outcome: 'completed', reason: handIn },
      assignments: [{ report: { state: 'ready', summary: 'done' } }] } as unknown as Ticket
    project = finishProjectItem(store, ticket)!
    const next = project.workItems.find(work => work.id === item.id)!
    expect(next.reworkRounds).toBe(round)
    expect((project.defects ?? [])[0]?.status).toBe('in-progress')
    if (round < 3) {
      expect(next.status).toBe('pending')
      expect(project.events.some(event => event.action === 'handin-incomplete')).toBe(true)
    } else {
      expect(next.status).toBe('blocked')
      expect(next.detail).toContain('交接连续 3 轮漏写')
    }
  }
})

it('证伪工序只有工单完成不算数，必须宿主复核出红→绿', () => {
  const plan = () => planWithModel(store, { requirement: '给导出加开关并补反例套件', type: 'feature', risk: 'low' }, 'Admin')
  const finish = (project: ReturnType<typeof plan>, ticketId: string): ReturnType<typeof finishProjectItem> => {
    saveProject(store, project)
    const trigger = { id: `tr-${ticketId}`, at: '2026-11-30T00:00:00Z', threads: [],
      meta: { projectId: project.id, projectItem: 'falsify' } } as unknown as Trigger
    store.triggers.save(trigger)
    const ticket = { id: ticketId, origin: { triggerId: trigger.id }, ended: { outcome: 'completed', reason: '套件已交付，跑出 3 条失败用例' },
      assignments: [{ report: { state: 'ready', summary: '套件已交付' } }] } as unknown as Ticket
    return finishProjectItem(store, ticket)
  }
  const withoutEvidence = plan()
  const item = withoutEvidence.workItems.find(work => work.id === 'falsify')!
  item.status = 'active'
  item.ticketId = 'falsify-no-run'
  const blocked = finish(withoutEvidence, 'falsify-no-run')!
  const stage = blocked.workItems.find(work => work.id === 'falsify')!
  expect(stage.status).toBe('blocked')
  expect(stage.detail).toContain('宿主复核')
  expect(blocked.events.some(event => event.action === 'falsify-unproven')).toBe(true)

  // A recorded red→green pair is what closes the stage, and a rework of the source throws it away again.
  const proven = plan()
  const provenItem = proven.workItems.find(work => work.id === 'falsify')!
  provenItem.status = 'active'
  provenItem.ticketId = 'falsify-proven'
  proven.falsify = { command: 'node --test limits.test.mjs', at: '2026-11-30T00:00:00Z', actor: 'QA',
    red: { exit: 1, output: 'not ok 1', directory: '/w/red' }, green: { exit: 0, output: 'ok 3', directory: '/w/green' } }
  const done = finish(proven, 'falsify-proven')!
  expect(done.workItems.find(work => work.id === 'falsify')?.status).toBe('done')
  // The stage keeps its own hand-in text on the item, so the panel can answer "改了什么" without opening the ticket.
  expect(done.workItems.find(work => work.id === 'falsify')?.delivery?.summary).toContain('套件已交付')
  expect(done.falsify?.command).toBe('node --test limits.test.mjs')
  // A source rework blocks the stage first; reopening it must drop the green measured on the old tree.
  const reworked = getProject(store, done.id)!
  const stale = reworked.workItems.find(work => work.id === 'falsify')!
  stale.status = 'blocked'
  stale.detail = '源码返工后必须重新跑一遍反例套件'
  saveProject(store, reworked)
  reopenProjectItem(store, done.id, 'falsify', '换一套覆盖并发边界的用例', 'Admin')
  expect(getProject(store, done.id)?.falsify).toBeUndefined()
})

it('不会让一张旧工单结束一个尚未接棒的 pending 环节', () => {

  const project = planWithModel(store, { requirement: '修复发票金额边界并补测试', type: 'bugfix', risk: 'low' }, 'Admin')
  saveProject(store, project)
  const item = project.workItems.find(work => work.role === 'implementer')!
  item.status = 'pending'
  item.ticketId = 'stale-ticket'
  saveProject(store, project)
  const trigger = { id: 'tr-stale', at: '2026-11-30T00:00:00Z', threads: [],
    meta: { projectId: project.id, projectItem: item.id } } as unknown as Trigger
  store.triggers.save(trigger)
  const ticket = { id: 'stale-ticket', origin: { triggerId: trigger.id },
    ended: { outcome: 'completed', reason: '旧环节迟到的完成通知' },
    assignments: [{ report: { state: 'ready', summary: 'done' } }] } as unknown as Ticket
  const after = finishProjectItem(store, ticket)!
  const still = after.workItems.find(work => work.id === item.id)!
  expect(still.status).toBe('pending')
  expect(after.events.some(event => event.action === 'finish-item' && event.detail.startsWith(still.title))).toBe(false)
})

it('多缺陷交接漏写会重开任务并计入轮次，连续三轮封顶', () => {
  let project = planWithModel(store, { requirement: '修复发票金额边界并补测试', type: 'bugfix', risk: 'low' }, 'Admin')
  saveProject(store, project)
  addProjectDefect(project, { title: '单元测试未通过：node invoice.test.mjs', severity: 'major', command: 'node invoice.test.mjs',
    checkKind: 'unit', evidence: 'FAIL' })
  addProjectDefect(project, { title: '盲审：负数金额未处理', severity: 'major', evidence: 'review f-2' })
  const item0 = project.workItems.find(work => work.role === 'implementer')!
  item0.ticketId = 'n3-0'
  saveProject(store, project)
  const handIn = 'D-1\n根因：边界用了 >\n回归用例：node invoice.test.mjs 断言 100 走新价'

  for (const round of [1, 2, 3]) {
    project = getProject(store, project.id)!
    const item = project.workItems.find(work => work.role === 'implementer')!
    item.status = 'active'
    item.ticketId = `n3-${round}`
    for (const defect of project.defects ?? []) defect.status = 'open'
    saveProject(store, project)
    const trigger = { id: `tr-n3-${round}`, at: '2026-11-30T00:00:00Z', threads: [],
      meta: { projectId: project.id, projectItem: item.id } } as unknown as Trigger
    store.triggers.save(trigger)
    const ticket = { id: `n3-${round}`, origin: { triggerId: trigger.id },
      ended: { outcome: 'completed', reason: handIn },
      assignments: [{ report: { state: 'ready', summary: 'done' } }] } as unknown as Ticket
    project = finishProjectItem(store, ticket)!
    const next = project.workItems.find(work => work.role === 'implementer')!
    expect(next.reworkRounds).toBe(round)
    if (round < 3) {
      expect(next.status).toBe('pending')
      expect(project.events.filter(event => event.action === 'handin-incomplete')).toHaveLength(round)
    } else {
      expect(next.status).toBe('blocked')
      expect(project.events.some(event => event.action === 'handin-escalated')).toBe(true)
    }
  }
  // The same risk-acceptance path must release a hand-in cap too, not only a quality cap.
  expect(getProject(store, project.id)!.status).toBe('blocked')
  const capped = getProject(store, project.id)!
  const qa = capped.workItems.find(work => work.role === 'qa')!
  qa.status = 'blocked'
  qa.detail = '验收未通过：金额边界回归还没复验'
  saveProject(store, capped)
  for (const defect of getProject(store, project.id)!.defects ?? []) {
    deferProjectDefect(store, project.id, defect.id, '已与需求方确认：本迭代只保金额边界，其余文案问题下期处理', 'Admin')
  }
  const released = getProject(store, project.id)!
  expect(released.workItems.some(work => work.status === 'blocked')).toBe(false)
  expect(released.workItems.find(work => work.role === 'qa')?.status).toBe('done')
  // The risk acceptance records why QA was blocked instead of overwriting it.
  expect(released.workItems.find(work => work.role === 'qa')?.detail).toContain('验收未通过：金额边界回归还没复验')
  expect(released.status).not.toBe('blocked')
  expect(released.gates.some(gate => gate.status === 'failed')).toBe(false)
})

it('风险接受只放行缺陷/QA 阻塞，不放行等待发布门禁的无关任务', () => {
  const project = planWithModel(store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low' }, 'Admin')
  saveProject(store, project)
  const blocked = getProject(store, project.id)!
  const deploy = blocked.workItems[0]!
  deploy.role = 'devops'
  deploy.status = 'blocked'
  deploy.detail = '等待发布门禁：安全门未通过'
  saveProject(store, blocked)
  addProjectDefect(blocked, { title: '单元测试未通过：node invoice.test.mjs', severity: 'major', command: 'node invoice.test.mjs',
    checkKind: 'unit', evidence: 'FAIL' })
  saveProject(store, blocked)
  deferProjectDefect(store, project.id, (blocked.defects ?? [])[0]!.id, '已与需求方确认：本次只修金额边界，接受其余风险', 'Admin')
  const after = getProject(store, project.id)!
  expect(after.workItems[0]!.status).toBe('blocked')
  expect(after.status).toBe('blocked')
})

it('风险接受不放行仅“等待安全验收”的 blocked 实现任务', () => {
  const project = planWithModel(store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low' }, 'Admin')
  saveProject(store, project)
  const implement = project.workItems.find(work => work.role === 'implementer')!
  implement.status = 'blocked'
  implement.detail = '等待安全验收：安全门尚未通过'
  saveProject(store, project)
  addProjectDefect(project, { title: '单元测试未通过：node invoice.test.mjs', severity: 'major',
    command: 'node invoice.test.mjs', checkKind: 'unit', evidence: 'FAIL' })
  saveProject(store, project)
  deferProjectDefect(store, project.id, (project.defects ?? [])[0]!.id, '已与需求方确认：本次只修金额边界，接受其余风险', 'Admin')
  const after = getProject(store, project.id)!
  expect(after.workItems.find(work => work.id === implement.id)!.status).toBe('blocked')
  expect(after.status).toBe('blocked')
})

it('planning writes no seats: the project manager model names existing employees only', () => {
  const staffing = modelStaffing(store)
  const beforeWakers = listWakers(store)
  const beforeProjects = listProjects(store).length
  const project = planProject(store, { requirement: '改造治理页的审批卡布局与窄屏表现', type: 'ui', risk: 'medium',
    staffing }, 'Admin')
  expect(project.team.every(member => !member.missing && !!member.profileId)).toBe(true)
  // The planner itself never creates or edits an employee record; only the model's named employees appear.
  expect(listWakers(store)).toEqual(beforeWakers)
  expect(listProjects(store)).toHaveLength(beforeProjects)
})

it('停用座位按岗位复用，不新建同名员工；同名不同岗在写入前就报错', () => {
  const at = '2026-11-30T00:00:00Z'
  store.set(KV.workers.waker('w-disabled'), { id: 'w-disabled', name: '故障诊断工程师', role: '故障诊断工程师', brief: '',
    instruction: '', directory: '', skills: [], tools: [], memory: '', match: ['故障诊断工程师'], enabled: false,
    createdAt: at, updatedAt: at })
  const created = ensureProjectWorkforce(store, ['debugger'])
  // Reuse is not creation: the return only lists new seats, so it stays empty and the disabled seat is switched on.
  expect(created).toEqual([])
  expect((store.get(KV.workers.waker('w-disabled')) as { enabled?: boolean } | undefined)?.enabled).toBe(true)

  // A same-name seat that occupies a different role must stop the fill before any new seat is written.
  store.set(KV.workers.waker('w-conflict'), { id: 'w-conflict', name: '后端工程师', role: '产品经理', brief: '',
    instruction: '', directory: '', skills: [], tools: [], memory: '', match: ['产品经理'], enabled: true,
    createdAt: at, updatedAt: at })
  const before = store.keys(KV.workers.waker).length
  expect(() => ensureProjectWorkforce(store, ['backend'])).toThrow(/同名员工但岗位不同/)
  expect(store.keys(KV.workers.waker).length).toBe(before)
})

it('单缺陷交接若写的是另一张缺陷的段落，不能拿来关 D-1', () => {
  const project = planWithModel(store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low' }, 'Admin')
  saveProject(store, project)
  addProjectDefect(project, { title: '单元测试未通过：node invoice.test.mjs', severity: 'major', command: 'node invoice.test.mjs',
    checkKind: 'unit', evidence: 'FAIL' })
  const wrongSection = markDefectsFixed(project, '实现工程师',
    'D-2\n根因：另一张已关闭缺陷的原因\n回归用例：node invoice.test.mjs 断言 D-2')
  saveProject(store, wrongSection)
  const only = (getProject(store, project.id)!.defects ?? [])[0]!
  expect(only.status).toBe('in-progress')
  expect(only.rootCause).toBeUndefined()
  expect(only.regressionCase).toBeUndefined()
  // English words that merely contain todo/n/a/unknown must not be mistaken for placeholder evidence.
  const realCause = markDefectsFixed(getProject(store, project.id)!, '实现工程师',
    '根因：navigation 状态未刷新\n回归用例：snapshot 断言 todos 列表')
  expect((realCause.defects ?? [])[0]?.status).toBe('fixed')
})

it('红证重开清掉旧根因/回归，下一轮交接的新证据才能写进去', () => {
  const project = planWithModel(store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low' }, 'Admin')
  saveProject(store, project)
  addProjectDefect(project, { title: '单元测试未通过：node invoice.test.mjs', severity: 'major', command: 'node invoice.test.mjs',
    checkKind: 'unit', evidence: 'FAIL' })
  markDefectsFixed(project, '实现工程师', '根因：旧边界用了 >\n回归用例：旧用例只测 0')
  saveProject(store, project)
  const red = settleDefectsAfterQuality(store, project.id, false, 'node invoice.test.mjs FAIL', '质量工程师',
    [{ command: 'node invoice.test.mjs', ok: false }])
  const reopened = (getProject(store, project.id)!.defects ?? [])[0]!
  expect(red.reopened).toEqual(['D-1'])
  expect(reopened.rootCause).toBeUndefined()
  expect(reopened.regressionCase).toBeUndefined()

  const greenHandIn = markDefectsFixed(getProject(store, project.id)!, '实现工程师',
    '根因：新边界应使用 >=\n回归用例：node invoice.test.mjs 断言 100 走新价')
  saveProject(store, greenHandIn)
  const reworked = (getProject(store, project.id)!.defects ?? [])[0]!
  expect(reworked.rootCause).toContain('新边界')
  expect(reworked.regressionCase).toContain('100 走新价')
})

/** Build a PNG chunk with a correct CRC, so tests exercise the decoder rather than a hand-waved header. */
function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(12 + data.length)
  chunk.writeUInt32BE(data.length, 0)
  chunk.write(type, 4)
  data.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])) >>> 0, 8 + data.length)
  return chunk
}

it('截图证据要能解出真实尺寸：零长度 IDAT、SOF-only JPEG 和文本改名都不算', () => {
  const onePixelPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const realPng = pngOf()
  const pad = (bytes: Buffer) => Buffer.concat([bytes, Buffer.alloc(Math.max(0, 9_000 - bytes.length))])
  expect(screenshotImageOk('shot.png', onePixelPng)).toContain('太小')
  expect(screenshotImageOk('shot.png', pad(onePixelPng))).toContain('太小')
  expect(screenshotImageOk('shot.jpg', pad(JPEG_1))).toContain('太小')
  expect(screenshotImageOk('shot.jpg', pad(JPEG_SOLID_64))).toContain('内容单一')
  expect(screenshotImageOk('shot.webp', pad(Buffer.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]))))
    .toContain('PNG/JPEG')
  expect(realPng.length).toBeGreaterThan(8_000)
  expect(screenshotImageOk('shot.png', realPng)).toBeUndefined()
  expect(screenshotImageOk('shot.png', Buffer.concat([Buffer.from('%PDF-1.4 text!!!'), Buffer.alloc(9000, 7)]))).toContain('PNG')
  // A PNG magic number followed by filler has no IHDR and must not pass.
  expect(screenshotImageOk('shot.png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(9000, 7)]))).toContain('IHDR')
  const header = realPng.subarray(0, 33)
  const emptyIdat = pngChunk('IDAT', Buffer.alloc(0))
  const iend = pngChunk('IEND', Buffer.alloc(0))
  // A header plus an empty IDAT and IEND still has no pixel data; it must not pass as a screenshot.
  expect(screenshotImageOk('shot.png', Buffer.concat([header, emptyIdat, iend, Buffer.alloc(9000)]))).toContain('IDAT')
  // A decompressed 64×64 RGBA image whose first row starts with an impossible filter (7) is not decodable.
  const badRows = Buffer.alloc(64 * (1 + 64 * 4))
  badRows[0] = 7
  const badFilter = pngChunk('IDAT', deflateSync(badRows))
  expect(screenshotImageOk('shot.png', Buffer.concat([header, badFilter, iend, Buffer.alloc(9000)]))).toContain('filter')
  // Color type 3 (palette) without PLTE is not a decodable image, even if its IDAT inflates to the declared length.
  const palette = Buffer.from(header)
  palette[25] = 3
  palette.writeUInt32BE(crc32(palette.subarray(12, 29)) >>> 0, 29)
  expect(screenshotImageOk('shot.png', Buffer.concat([palette, badFilter, iend, Buffer.alloc(9000)]))).toContain('PLTE')
  // A present PLTE is not enough: its length must be a non-zero multiple of 3 and hold at most 256 entries.
  const zeroPalette = pngChunk('PLTE', Buffer.alloc(0))
  expect(screenshotImageOk('shot.png', Buffer.concat([palette, zeroPalette, badFilter, iend, Buffer.alloc(9000)]))).toContain('PLTE')
  const tooMany = pngChunk('PLTE', Buffer.alloc(257 * 3))
  expect(screenshotImageOk('shot.png', Buffer.concat([palette, tooMany, badFilter, iend, Buffer.alloc(9000)]))).toContain('PLTE')
  // 1-bit palette images pack eight pixels per byte; an indexed palette must still reject an out-of-range index.
  const oneBit = Buffer.from(header)
  oneBit[24] = 1
  oneBit[25] = 3
  oneBit.writeUInt32BE(crc32(oneBit.subarray(12, 29)) >>> 0, 29)
  const oneEntry = pngChunk('PLTE', Buffer.from([0, 0, 0]))
  const packedRows = Buffer.alloc(64 * 9)
  for (let row = 0; row < 64; row += 1) packedRows.fill(0x80, row * 9 + 1, row * 9 + 9)
  const packedIdat = pngChunk('IDAT', deflateSync(packedRows))
  expect(screenshotImageOk('shot.png', Buffer.concat([oneBit, oneEntry, packedIdat, iend, Buffer.alloc(9000)])))
    .toContain('调色板索引')
  // A valid two-colour 1-bit UI is legitimate: packed bytes 0x55/0xAA are not "only two byte values" in a bad sense.
  const twoEntries = pngChunk('PLTE', Buffer.from([0, 0, 0, 255, 255, 255]))
  const twoRows = Buffer.alloc(64 * 9)
  for (let row = 0; row < 64; row += 1) {
    twoRows[row * 9] = 0
    twoRows.fill(row % 2 ? 0x55 : 0xaa, row * 9 + 1, row * 9 + 9)
  }
  const twoIdat = pngChunk('IDAT', deflateSync(twoRows))
  expect(screenshotImageOk('shot.png', Buffer.concat([oneBit, twoEntries, twoIdat, iend, Buffer.alloc(9000)])))
    .toBeUndefined()
  // A real PNG with a 70 KB ancillary chunk before IDAT is a normal large screenshot; it must not be called truncated.
  const textData = Buffer.from('k\0' + 'x'.repeat(69_990))
  const text = pngChunk('tEXt', textData)
  expect(screenshotImageOk('shot.png', Buffer.concat([header, text, realPng.subarray(33)]))).toBeUndefined()
  // A real JPEG carries a scan and EOI; a frame header alone is not a screenshot.
  const realJpeg = Buffer.concat([JPEG_64, Buffer.alloc(9_000 - JPEG_64.length)])
  expect(screenshotImageOk('shot.jpg', realJpeg)).toBeUndefined()
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00,
    0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x40, 0x00, 0x40, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01])
  expect(screenshotImageOk('shot.jpg', pad(fakeJpeg))).toContain('SOS')
  expect(screenshotImageOk('shot.jpg', pad(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])))).toContain('SOF')
  // A truncated SOF segment length must be rejected as a clean理由, not blow up the range check.
  expect(screenshotImageOk('shot.jpg', pad(Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00])))).toContain('SOF')
  // SOF+SOS+one filler byte+EOI is not a decodable scan; it must not pass just because the markers line up.
  const fakeScanJpeg = Buffer.concat([fakeJpeg, Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f,
    0x00, 0x00, 0xff, 0xd9]), Buffer.alloc(9000)])
  expect(screenshotImageOk('shot.jpg', fakeScanJpeg)).toContain('JPEG')
  // A corrupted chunk CRC is not a valid screenshot, even if the chunk layout and sizes look plausible.
  const badCrc = pngChunk('IDAT', realPng.subarray(41, 41 + realPng.readUInt32BE(33)))
  badCrc[badCrc.length - 1] = (badCrc[badCrc.length - 1]! ^ 0xff)
  expect(screenshotImageOk('shot.png', pad(Buffer.concat([header, badCrc, iend])))).toContain('CRC')
})
