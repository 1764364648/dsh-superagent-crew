/** Project-manager staffing tests: full model naming, repair, and no rule fallback. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { proposeStaffing, STAFFING_SYSTEM_PROMPT } from '../src/app/staffing.ts'

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orchestrator-staffing-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
  const at = '2026-12-01T00:00:00Z'
  const waker = (id: string, name: string, role: string) => ({
    id, name, role, brief: role, instruction: '', directory: '', skills: [], tools: [], memory: '', match: [],
    enabled: true, createdAt: at, updatedAt: at })
  for (const [id, name, role] of [
    ['w-pm', '产品经理', '示例项目 产品经理 / 产品负责人'],
    ['w-tl', '技术负责人', '示例项目 技术负责人'],
    ['w-dev', '安卓实现工程师', '示例项目 安卓实现工程师'],
    ['w-fe', '前端工程师', '示例项目 前端工程师'],
    ['w-be', '后端工程师', '示例项目 后端工程师'],
    ['w-review', '代码审查员', '示例项目 代码审查员'],
    ['w-qa', '质量与构建工程师', '示例项目 质量与构建工程师'],
    ['w-devops', '运维工程师', '示例项目 运维 / 发布工程师'],
    ['w-release', '发布与文档工程师', '示例项目 发布与文档工程师'],
    ['w-security', '安全与合规工程师', '示例项目 安全与合规工程师'],
  ] as const) store.set(KV.workers.waker(id), waker(id, name, role))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

const contextWith = (answers: string[]): Context => {
  let call = 0
  return {
    llm: {
      listProviders: () => [{ id: 'deepseek-official', label: 'DeepSeek' }],
      listModels: async () => [{ id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' }],
      stream: () => (async function* () {
        const text = answers[Math.min(call, answers.length - 1)] ?? ''
        call += 1
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })(),
    },
  } as unknown as Context
}

const answer = (team: { role: string; wakerId: string }[], rationale = '按需求点名',
  order?: string[], orderReason = ''): string =>
  JSON.stringify({ team: team.map(entry => ({ ...entry, reason: '职责匹配' })), rationale,
    ...(order ? { order } : {}), ...(orderReason ? { orderReason } : {}) })

const validTeam = [
  { role: 'pm', wakerId: 'w-pm' },
  { role: 'tech-lead', wakerId: 'w-tl' },
  { role: 'implementer', wakerId: 'w-dev' },
  { role: 'reviewer', wakerId: 'w-review' },
  { role: 'qa', wakerId: 'w-qa' },
  { role: 'devops', wakerId: 'w-devops' },
  { role: 'release', wakerId: 'w-release' },
]
/** Add the two independent check seats every valid proposal now needs. */
const withAssurance = (team: { role: string; wakerId: string }[]) => [
  ...team,
  ...(team.some(entry => entry.role === 'reviewer') ? [] : [{ role: 'reviewer', wakerId: 'w-review' }]),
  ...(team.some(entry => entry.role === 'qa') ? [] : [{ role: 'qa', wakerId: 'w-qa' }]),
]

it('states that the project manager decides the team, except the independent review and QA checks', () => {
  expect(STAFFING_SYSTEM_PROMPT).toContain('你自己判断这个项目需要几个岗位')
  expect(STAFFING_SYSTEM_PROMPT).toContain('没有默认团队规模')
  expect(STAFFING_SYSTEM_PROMPT).not.toContain('没有必须包含的岗位')
  expect(STAFFING_SYSTEM_PROMPT).toContain('role=reviewer')
  expect(STAFFING_SYSTEM_PROMPT).toContain('role=qa')
  expect(STAFFING_SYSTEM_PROMPT).toContain('由这些事实推导人数')
  expect(STAFFING_SYSTEM_PROMPT).toContain('项目范围越大')
  expect(STAFFING_SYSTEM_PROMPT).not.toContain('7±2')
})

it('accepts a model answer that names every employee, and records the ids', async () => {
  const staffing = await proposeStaffing(contextWith([answer(validTeam, '单点导出开关，七个人各管一段')]), store,
    { requirement: '给导出功能加一个开关，别影响现有导出' })
  expect(staffing.source).toBe('model')
  expect(staffing.model).toBe('deepseek-official/deepseek-v4-pro')
  expect(staffing.roles).toEqual(['pm', 'tech-lead', 'implementer', 'reviewer', 'qa', 'devops', 'release'])
  expect(staffing.assignments).toEqual(validTeam)
  expect(staffing.rationale).toContain('七个人各管一段')
})

it('refuses a one-person team because review and QA cannot be omitted', async () => {
  await expect(proposeStaffing(contextWith([answer([{ role: 'implementer', wakerId: 'w-dev' }], '一个小改动，一个人做完'),
    answer([{ role: 'implementer', wakerId: 'w-dev' }], '还是一个人')]),
  store, { requirement: '给导出功能加一个开关' })).rejects.toThrow('缺少独立检查岗位')
})

it('accepts a team without reviewer and QA only when the user explicitly waived them', async () => {
  const staffing = await proposeStaffing(contextWith([
    answer([{ role: 'pm', wakerId: 'w-pm' }, { role: 'implementer', wakerId: 'w-dev' }], '用户明确说不用审查和 QA'),
  ]), store, { requirement: '给导出功能加一个开关；不需要代码审查和QA上场' })
  expect(staffing.roles).toEqual(['pm', 'implementer'])
})

it('sends a malformed answer back once for repair and accepts the corrected team', async () => {
  const staffing = await proposeStaffing(contextWith([
    JSON.stringify({ roles: ['pm', 'implementer'], rationale: '只列了岗位，没有点名' }),
    answer(withAssurance([{ role: 'pm', wakerId: 'w-pm' }, { role: 'implementer', wakerId: 'w-dev' }]), '修正后点名两个人'),
  ]), store, { requirement: '给导出功能加一个开关' })
  expect(staffing.roles).toEqual(['pm', 'implementer', 'reviewer', 'qa'])
  expect(staffing.assignments?.map(entry => entry.wakerId)).toEqual(['w-pm', 'w-dev', 'w-review', 'w-qa'])
})

it('has no rule roster fallback when both model answers fail', async () => {
  await expect(proposeStaffing(contextWith([answer([]), answer([])]), store,
    { requirement: '给导出功能加一个开关' })).rejects.toThrow('两次都没有给出可用的点名')
})

it('does not invent a rule roster when no model provider is registered', async () => {
  const ctx = { llm: { listProviders: () => [], listModels: async () => [], stream: () => (async function* () {})() } } as unknown as Context
  await expect(proposeStaffing(ctx, store, { requirement: '修复导出崩溃', type: 'bugfix', risk: 'low' }))
    .rejects.toThrow('没有可用的模型提供商')
})

it('rejects an answer that drops a user-pinned employee', async () => {
  await expect(proposeStaffing(contextWith([
    answer(withAssurance([{ role: 'pm', wakerId: 'w-pm' }]), '漏掉了指定的人'),
    answer(withAssurance([{ role: 'pm', wakerId: 'w-pm' }]), '还是没有'),
  ]), store, { requirement: '给导出功能加一个开关', pinnedWakerIds: ['w-dev'] }))
    .rejects.toThrow('用户指定上场的员工没有被点名')
})

it('rejects one employee being named into two seats', async () => {
  await expect(proposeStaffing(contextWith([
    answer(withAssurance([{ role: 'pm', wakerId: 'w-pm' }, { role: 'implementer', wakerId: 'w-pm' }])),
    answer(withAssurance([{ role: 'pm', wakerId: 'w-pm' }, { role: 'implementer', wakerId: 'w-pm' }])),
  ]), store, { requirement: '给导出功能加一个开关' })).rejects.toThrow('同一个数字员工被派进两个岗位')
})

it('records the model\'s own order and reason when a project needs two implementation seats', async () => {
  const staffing = await proposeStaffing(contextWith([
    answer(withAssurance([{ role: 'pm', wakerId: 'w-pm' }, { role: 'frontend', wakerId: 'w-fe' }, { role: 'backend', wakerId: 'w-be' }]),
      '前后端各一人', ['frontend', 'backend'], '先出可点击的页面验证交互，再接接口')
  ]), store, { requirement: '做一个任务看板', type: 'feature' })
  expect(staffing.roles).toEqual(['pm', 'frontend', 'backend', 'reviewer', 'qa'])
  expect(staffing.executionOrder).toEqual(['frontend', 'backend'])
  expect(staffing.executionOrderReason).toBe('先出可点击的页面验证交互，再接接口')
})

it('keeps the person\'s stated order and reason when the model would choose another order', async () => {
  const staffing = await proposeStaffing(contextWith([
    answer(withAssurance([{ role: 'pm', wakerId: 'w-pm' }, { role: 'frontend', wakerId: 'w-fe' }, { role: 'backend', wakerId: 'w-be' }]),
      '前后端各一人', ['frontend', 'backend'], '先做页面')
  ]), store, { requirement: '做一个任务看板', type: 'feature',
    executionOrder: ['backend', 'frontend'], executionOrderReason: '接口契约先定' })
  expect(staffing.executionOrder).toEqual(['backend', 'frontend'])
  expect(staffing.executionOrderReason).toBe('接口契约先定')
})

it('sends back a multi-seat order with no reason and refuses to invent one', async () => {
  const ctx = contextWith([
    answer(withAssurance([{ role: 'pm', wakerId: 'w-pm' }, { role: 'frontend', wakerId: 'w-fe' }, { role: 'backend', wakerId: 'w-be' }]),
      '前后端各一人', ['frontend', 'backend']),
    answer(withAssurance([{ role: 'pm', wakerId: 'w-pm' }, { role: 'frontend', wakerId: 'w-fe' }, { role: 'backend', wakerId: 'w-be' }]),
      '前后端各一人', ['frontend', 'backend']),
  ])
  await expect(proposeStaffing(ctx, store, { requirement: '做一个任务看板', type: 'feature' }))
    .rejects.toThrow('orderReason 必须说明为什么这样排先后')
})

it('rejects an order that leaves out one of the implementation seats', async () => {
  const ctx = contextWith([
    answer(withAssurance([{ role: 'pm', wakerId: 'w-pm' }, { role: 'frontend', wakerId: 'w-fe' }, { role: 'backend', wakerId: 'w-be' }]),
      '前后端各一人', ['backend'], '后端先定接口'),
    answer(withAssurance([{ role: 'pm', wakerId: 'w-pm' }, { role: 'frontend', wakerId: 'w-fe' }, { role: 'backend', wakerId: 'w-be' }]),
      '前后端各一人', ['backend'], '后端先定接口'),
  ])
  await expect(proposeStaffing(ctx, store, { requirement: '做一个任务看板', type: 'feature' }))
    .rejects.toThrow('order 必须恰好按先后顺序列出它们')
})
