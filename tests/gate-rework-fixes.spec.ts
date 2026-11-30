/** 复审修复的现场证据：UI 项目返工能到前端岗、同一未关缺陷不升级、绿证只关跑过原命令的缺陷、
 *  未强制项目不被记录性缺陷卡合并、deferred 有唯一可达路径。 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { addProjectDefect, deferProjectDefect, getProject, markDefectsFixed, openDefects, planProject, requeueAfterFailedQuality,
  saveProject, settleDefectsAfterQuality } from '../src/app/projects.ts'
import { projectMergeBlockers, verificationBlockers } from '../src/app/verification.ts'
import { screenshotImageOk } from '../src/app/evidence.ts'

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
  const project = planProject(store, { requirement: '改造治理页的审批卡布局与窄屏表现', type: 'ui', risk: 'medium' }, 'Admin')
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

it('同一张缺陷还没关时再次同类失败：保持状态与严重度，不算复发', () => {
  const project = planProject(store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low' }, 'Admin')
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
  const project = planProject(store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low' }, 'Admin')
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
  const project = planProject(store, { requirement: '修文档错字', type: 'bugfix', risk: 'low' }, 'Admin')
  project.verification = { ...(project.verification ?? {}), policy: { ...(project.verification?.policy ?? {}), enforced: false } } as never
  saveProject(store, project)
  addProjectDefect(project, { title: '审查发现：术语不一致', severity: 'minor', evidence: 'README 第 3 行' })
  saveProject(store, project)
  expect(verificationBlockers(getProject(store, project.id)!)).toEqual([])
  expect(projectMergeBlockers(getProject(store, project.id)!)).toEqual([])
})

it('启用强验证的项目：未关闭缺陷仍会卡项目合并', () => {
  const project = planProject(store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low' }, 'Admin')
  project.verification = { ...(project.verification ?? {}), policy: { ...(project.verification?.policy ?? {}), enforced: true } } as never
  saveProject(store, project)
  addProjectDefect(project, { title: '单元测试未通过：node invoice.test.mjs', severity: 'major', command: 'node invoice.test.mjs',
    checkKind: 'unit', evidence: 'FAIL 金额 100' })
  saveProject(store, project)
  expect(verificationBlockers(getProject(store, project.id)!).join(' ')).toContain('D-1')
  expect(projectMergeBlockers(getProject(store, project.id)!).join(' ')).toContain('D-1')
})

it('deferred 有唯一可达路径：必须写理由，写入后不再阻塞门禁', () => {
  const project = planProject(store, { requirement: '修文档错字', type: 'bugfix', risk: 'low' }, 'Admin')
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
  let project = planProject(store, { requirement: '改造治理页审批卡布局与窄屏表现', type: 'ui', risk: 'medium' }, 'Admin')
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
})

it('红证重开清掉旧根因/回归，下一轮交接的新证据才能写进去', () => {
  const project = planProject(store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low' }, 'Admin')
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

it('截图证据要能解出真实尺寸：只有文件头或文本改名都不算', () => {
  const onePixelPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  expect(screenshotImageOk('shot.png', onePixelPng)).toBeUndefined()
  expect(screenshotImageOk('shot.png', Buffer.from('%PDF-1.4 text!!!'))).toContain('PNG')
  // A PNG magic number followed by filler has no IHDR and must not pass.
  expect(screenshotImageOk('shot.png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(9000, 7)]))).toContain('IHDR')
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01])
  expect(screenshotImageOk('shot.jpg', jpeg)).toBeUndefined()
  expect(screenshotImageOk('shot.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toContain('SOF')
})
