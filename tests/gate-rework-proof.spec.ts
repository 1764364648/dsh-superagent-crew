import { planWithModel } from './fixtures/model-staffing.ts'
/** 现场证据：门禁判不合格时拦死不批、把不合格项写清，并把任务打回待派发（返工）。 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { blockProjectItem, decideProjectGate, defectStats, getProject, implementationStages, markDefectsFixed, openDefects, planProject,
  projectItemRequest, recordDefectPrevention, reopenProjectItem, requeueAfterFailedQuality, ROLE_SKILLS, saveProject,
  setProjectExecutionOrder, settleDefectsAfterQuality, takeProjectItem } from '../src/app/projects.ts'
import { gateBlockers, recordReview, type VerificationCheck, type VerificationCheckKind } from '../src/app/verification.ts'
import { profilePrompt, type Profile } from '../src/app/wakers.ts'
import type { FlowStage } from '../src/app/flow-skills.ts'
import { DEFECT_LOOP_SKILL_NAMES } from '../src/app/flow-skills.ts'

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'gate-rework-proof-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
  const at = '2026-11-29T00:00:00Z'
  const waker = (id: string, name: string, role: string) => ({ id, name, role, brief: role, instruction: '', directory: '',
    skills: [], tools: [], memory: '', match: [role], enabled: true, createdAt: at, updatedAt: at })
  for (const [id, name, role] of [['w-pm', '产品经理', '产品经理'], ['w-tl', '技术负责人', '技术负责人'],
    ['w-dev', '实现工程师', '实现工程师'], ['w-review', '代码审查员', '代码审查员'], ['w-qa', '质量工程师', '质量工程师'],
    ['w-release', '发布工程师', '发布工程师'], ['w-security', '安全工程师', '安全工程师']] as const) {
    store.set(KV.workers.waker(id), waker(id, name, role))
  }
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

const check = (kind: VerificationCheckKind, ok: boolean, command = `${kind} command`): VerificationCheck =>
  ({ kind, command, ok, output: ok ? 'ok' : 'FAIL', at: '2026-11-29T10:00:00Z' })
const signGate = (project: ReturnType<typeof planProject>, gateId: 'design' | 'security' | 'code-review' | 'qa' | 'release',
  evidence = '已核对产物') => {
  const gate = project.gates.find(candidate => candidate.id === gateId)!
  gate.decision = 'passed'
  gate.evidence = evidence
  // 一道真签过的门要留签字人：只有 decision 没有 approvals，多签校验会把它重新算回待判定。
  gate.approvals = [{ actor: 'Admin', evidence, at: '2026-11-29T10:00:00Z' }]
}

it('齿轮钟：两道真缺陷被判不合格后，门禁拦死，返工把任务打回待派发', () => {
  const project = planWithModel(store, { requirement: '单文件齿轮机械钟：14 轮、可见啮合、秒/分/时指针、1×–3600×',
    risk: 'high', type: 'feature',
    verification: { enforced: true, reviewPasses: 2, required: ['typecheck', 'build', 'unit', 'sast', 'secret',
      'dependency', 'integration', 'mutation'], mutationThreshold: 60 } }, 'Admin')
  saveProject(store, project)
  // This fixture intentionally staffs every implementation seat; declare the sequence once, as a real project must.
  const ordered = setProjectExecutionOrder(store, project.id, implementationStages(project), 'Admin')
  Object.assign(project, ordered)
  // 1) 确定性证据：独立 CDP 判分脚本判 integration 不通过
  project.verification!.checks = (['typecheck', 'build', 'unit', 'sast', 'secret', 'dependency'] as VerificationCheckKind[])
    .map(kind => check(kind, true))
  project.verification!.checks.push(check('integration', false, 'node judge2.cjs — 14 轮/7 啮合通过，但 2 项不合格'))
  project.verification!.checks.push({ ...check('mutation', true, 'npx stryker run'), mutationScore: 72 })
  // 2) 盲审：两个 major 发现，正是那两道缺陷
  recordReview(project, { verdict: 'failed', summary: '布局与变速两处不合格', findings: [
    { id: 'f1', severity: 'major', file: 'index.html', issue: 'reduction3Wheel(50T) 与 hourReductionWheel(48T)/reduction1Wheel(36T) 轮缘相交',
      evidence: '中心距 185.31 vs 193.24（-4.1%）、174.77 vs 169.58（+3.1%）；4× 截图见齿牙插入邻轮轮缘',
      repro: 'node judge2.cjs --case=mesh' },
    { id: 'f2', severity: 'major', file: 'index.html', issue: '3600×→1× 切换首帧仍按旧速率结算',
      evidence: '三次复现 +71/+119/+122 秒；反向 1×→3600× 少 60 秒',
      repro: 'node judge2.cjs --case=speed-switch' } ] }, 'Reviewer-1', 1)

  const blockers = gateBlockers(project, 'qa')
  expect(blockers.some(item => item.includes('集成 / E2E未通过'))).toBe(true)
  const review = gateBlockers(project, 'code-review')
  expect(review.some(item => item.includes('未通过'))).toBe(true)
  expect(review.some(item => item.includes('critical/major'))).toBe(true)

  // 3) 想批也批不了：门禁进入待判定后，批准接口直接抛错并列出不合格项
  project.gates.find(gate => gate.id === 'qa')!.status = 'awaiting-review'
  saveProject(store, project)
  expect(() => decideProjectGate(store, project.id, 'qa', 'approved', '面板点批准', 'Admin'))
    .toThrow(/验证未完成/)

  // 4) 返工：不合格项打回，任务回待派发，下一轮调度会重新派给同一岗位
  const implementer = project.workItems.find(item => item.role === 'implementer')!
  for (const other of project.workItems) if (other.id !== implementer.id) other.status = 'done'
  // 设计门和它的工序都已交完；返工要重新派发，得先让这道门有人签字，否则排队等签的门会拦住派发。
  signGate(project, 'design')
  signGate(project, 'security')
  saveProject(store, project)
  const blocked = blockProjectItem(store, project.id, implementer.id, blockers.join('；'), 'Admin')
  const item = blocked.workItems.find(candidate => candidate.role === 'implementer')!
  expect(item.status).toBe('blocked')
  const reopened = reopenProjectItem(store, blocked.id, item.id, '按两条不合格项返工')
  const again = reopened.workItems.find(candidate => candidate.id === item.id)!
  expect(again.status).toBe('pending')
  expect(again.ticketId).toBeUndefined()
  expect(takeProjectItem(store, reopened.id, again.id, 'Admin').item.status).toBe('active')
})

it('质量不合格自动返工：缺陷建单、修复待验证、绿证关闭，红证打回，3 轮封顶升级', () => {
  const project = planWithModel(store, { requirement: '给导出功能加权限校验并补安全回归', risk: 'high', type: 'feature',
    verification: { enforced: true, reviewPasses: 1, required: ['typecheck', 'build', 'unit'], mutationThreshold: 60 } }, 'Admin')
  const implementer = project.workItems.find(item => item.role === 'implementer')!
  const qa = project.workItems.find(item => item.id === 'qa')!
  implementer.status = 'done'
  qa.status = 'done'
  saveProject(store, project)

  // 1) 两条失败各建一张缺陷单，不再是"一条 detail 文本"
  let next = requeueAfterFailedQuality(store, project.id, '质量检查不合格：集成 / E2E未通过', 'Admin', 3, [
    { title: '集成 / E2E未通过：node judge2.cjs', checkKind: 'integration', command: 'node judge2.cjs', evidence: 'FAIL 齿轮中心距 185.31 vs 193.24' },
    { title: '盲审：3600×→1× 切换首帧仍按旧速率结算', severity: 'critical', evidence: '3/3 复现 +71/+119/+122 秒' }])
  expect(next.defects?.length).toBe(2)
  expect(next.defects?.map(defect => defect.status)).toEqual(['in-progress', 'in-progress'])
  expect(openDefects(next).length).toBe(2)
  const work1 = next.workItems.find(item => item.id === implementer.id)!
  expect(work1.status).toBe('pending')
  expect(work1.reworkRounds).toBe(1)
  expect(next.workItems.find(item => item.id === 'qa')!.status).toBe('pending')
  // 工单正文必须把缺陷与两行要求写给执行者，否则规则只活在模型里
  const implBrief = projectItemRequest(store, next, work1)
  expect(implBrief).toContain('D-1')
  expect(implBrief).toContain('根因：')
  expect(implBrief).toContain('回归用例：')
  expect(implBrief).toContain('不能关单')
  // 失败命令与输出尾部必须真的回到实现者手里，返工才能照着证据改，而不是只收到"质量不合格"
  expect(implBrief).toContain('node judge2.cjs')
  expect(implBrief).toContain('FAIL 齿轮中心距 185.31 vs 193.24')
  expect(implBrief).toContain('3/3 复现 +71/+119/+122 秒')
  const qaBrief = projectItemRequest(store, next, next.workItems.find(item => item.id === 'qa')!)
  expect(qaBrief).toContain('复验规则')

  // 2) 缺陷没关，QA 门禁就是过不去——点批准直接抛错并点名缺陷
  next.gates.find(gate => gate.id === 'qa')!.status = 'awaiting-review'
  saveProject(store, next)
  expect(() => decideProjectGate(store, project.id, 'qa', 'approved', '面板点批准', 'Admin'))
    .toThrow(/缺陷 D-1/)

  // 3) 实现岗干完 = 缺陷转"待验证"，不是直接关闭；每张缺陷按编号各解析自己那一段
  const fixed = markDefectsFixed(getProject(store, project.id)!, '实现工程师',
    'D-1\n根因：变速换算未按当前倍速重算\n回归用例：node repeat.cjs 断言 3600×→1× 首帧 ±1 秒\n\n'
    + 'D-2\n根因：切换倍速时未重算上一帧时间戳',
    'D-1\n根因：变速换算未按当前倍速重算\n回归用例：node repeat.cjs 断言 3600×→1× 首帧 ±1 秒\n\n'
    + 'D-2\n根因：切换倍速时未重算上一帧时间戳')
  saveProject(store, fixed)
  const afterFix = getProject(store, project.id)!
  const afterFixDefects = afterFix.defects ?? []
  // D-1 has both fields; D-2 names its cause but omits the regression case, so it stays owed instead of `fixed`.
  expect(afterFixDefects[0]?.status).toBe('fixed')
  expect(afterFixDefects[1]?.status).toBe('in-progress')
  expect(afterFixDefects[0]?.rootCause).toContain('变速换算')
  expect(afterFixDefects[0]?.regressionCase).toContain('repeat.cjs')
  expect(afterFixDefects[1]?.rootCause).toContain('上一帧时间戳')
  expect(afterFixDefects[1]?.regressionCase).toBeUndefined()

  // 4) 只有 D-1 能被绿证关闭；D-2 仍欠回归用例，门禁不能过
  const partial = getProject(store, project.id)!
  saveProject(store, partial)
  const firstSettle = settleDefectsAfterQuality(store, project.id, true, 'unit ✓ pnpm test', '质量工程师',
    [{ command: 'node judge2.cjs', ok: true }])
  expect(firstSettle.closed).toEqual(['D-1'])
  const stillOpen = getProject(store, project.id)!
  expect((stillOpen.defects ?? [])[1]?.status).toBe('in-progress')
  stillOpen.gates.find(gate => gate.id === 'qa')!.status = 'awaiting-review'
  saveProject(store, stillOpen)
  expect(() => decideProjectGate(store, project.id, 'qa', 'approved', '面板点批准', 'Admin'))
    .toThrow(/D-2|缺陷/)
  const fixedD2 = markDefectsFixed(getProject(store, project.id)!, '实现工程师',
    'D-2\n根因：切换倍速时未重算上一帧时间戳\n回归用例：node repeat.cjs 断言反向 1×→3600× 差 ≤1 秒')
  saveProject(store, fixedD2)

  // 5) 补录根因与回归用例后才关闭，并沉淀一条可复查的防复发规则
  recordDefectPrevention(store, project.id, 'D-2', { rootCause: '切换倍速时未重算上一帧时间戳', regressionCase: 'node repeat.cjs 断言反向 1×→3600× 差 ≤1 秒' }, '质量工程师')
  const closed = settleDefectsAfterQuality(store, project.id, true, 'integration ✓ node judge2.cjs；unit ✓ pnpm test', '质量工程师',
    [{ command: 'node judge2.cjs', ok: true }, { command: 'pnpm test', ok: true }])
  expect(closed.closed).toContain('D-2')
  const closedDefects = closed.project.defects ?? []
  expect(closedDefects.every(defect => defect.status === 'closed')).toBe(true)
  expect(closedDefects[0]?.verifiedBy).toBe('质量工程师')
  expect(closed.project.preventionRules?.map(rule => rule.id)).toEqual(['P-1', 'P-2'])
  expect(defectStats(closed.project)).toMatchObject({ total: 2, open: 0, closed: 2, rules: 2, recurring: 0 })

  // 6) 复发：已关闭的同一问题再现 → 重开原单、升一级、清空根因与回归用例，防复发规则记一次复发
  const again = requeueAfterFailedQuality(store, project.id, '第 2 轮：复验仍不合格', 'Admin', 3,
    [{ title: '集成 / E2E未通过：node judge2.cjs', checkKind: 'integration', command: 'node judge2.cjs' }])
  const recurred = (again.defects ?? [])[0]!
  expect(recurred.id).toBe('D-1')
  expect(recurred.recurring).toBe(1)
  expect(recurred.severity).toBe('critical')
  expect(recurred.rootCause).toBeUndefined()
  expect(recurred.regressionCase).toBeUndefined()
  expect(again.preventionRules?.find(rule => rule.defectId === 'D-1')?.recurred).toBe(1)
  const reopenedId = recurred.id
  saveProject(store, markDefectsFixed(again, '实现工程师',
    'D-1\n根因：变速换算未按当前倍速重算\n回归用例：node repeat.cjs 断言 3600×→1× 首帧 ±1 秒'))
  const reopened = settleDefectsAfterQuality(store, project.id, false, 'integration ✗ 中心距仍 185.31', '质量工程师')
  const reopenedDefects = reopened.project.defects ?? []
  expect(reopened.reopened).toContain(reopenedId)
  expect(reopenedDefects[0]?.status).toBe('reopened')
  expect(reopenedDefects[0]?.rounds).toBe(1)

  // 6) 第 4 次封顶：不再静默停手，写升级事件并列出三种处置
  let capped = reopened.project
  const handIn = 'D-1\n根因：边界换算仍按旧倍速\n回归用例：node repeat.cjs 断言 3600×→1× 首帧 ±1 秒'
  for (const round of [2, 3]) {
    capped.workItems.find(item => item.id === implementer.id)!.status = 'done'
    capped = saveProject(store, markDefectsFixed(capped, '实现工程师', handIn))
    capped = requeueAfterFailedQuality(store, project.id, `第 ${round} 轮：仍未通过`, 'Admin', 3,
      [{ title: '集成 / E2E未通过：node judge2.cjs', checkKind: 'integration' }])
  }
  capped.workItems.find(item => item.id === implementer.id)!.status = 'done'
  capped = saveProject(store, markDefectsFixed(capped, '实现工程师', handIn))
  const escalated = requeueAfterFailedQuality(store, project.id, '第 4 轮：仍未通过', 'Admin', 3,
    [{ title: '集成 / E2E未通过：node judge2.cjs', checkKind: 'integration' }])
  const cappedItem = escalated.workItems.find(item => item.id === implementer.id)!
  expect(cappedItem.status).toBe('blocked')
  expect(escalated.events.some(event => event.action === 'rework-escalated')).toBe(true)
  const escalation = escalated.events.find(event => event.action === 'rework-escalated')!
  expect(escalation.detail).toContain('换实现人')
  expect(escalation.detail).toContain('记录风险接受')
  expect(escalated.defects?.some(defect => defect.status === 'reopened')).toBe(true)
})

it('binds the upstream defect-loop packages to the roles that must enforce them', () => {
  expect(ROLE_SKILLS.debugger).toEqual(expect.arrayContaining(['orch-fix-defect', 'module-regression']))
  expect(ROLE_SKILLS.implementer).toEqual(expect.arrayContaining(['module-regression', 'requesting-code-review']))
  expect(ROLE_SKILLS.qa).toEqual(expect.arrayContaining(['verification-loop', 'module-regression']))
  expect(ROLE_SKILLS.reviewer).toEqual(expect.arrayContaining(['verification-loop', 'receiving-code-review']))
})

it('binds the industry standard package to every rework seat and certifies it in the defect loop', () => {
  for (const role of ['implementer', 'debugger', 'reviewer', 'qa'] as const) {
    expect(ROLE_SKILLS[role]).toContain('defect-loop-standard')
  }
  expect(DEFECT_LOOP_SKILL_NAMES).toContain('defect-loop-standard')
  expect(DEFECT_LOOP_SKILL_NAMES).toHaveLength(6)
})

it('puts the defect-loop packages into the assignment the worker actually reads', () => {
  const profile = { name: 'fixer', role: 'debugger', kind: 'waker', brief: '', instruction: '', skills: ROLE_SKILLS.debugger,
    tools: [], memory: '', match: [] } as unknown as Profile
  const stage: FlowStage = { node: 'work', reason: '缺陷复验未通过', skills: ['flow-debug'] }
  const prompt = profilePrompt(profile, stage)
  expect(prompt).toContain('orch-fix-defect')
  expect(prompt).toContain('module-regression')
  expect(prompt).toContain('flow-debug')
})
