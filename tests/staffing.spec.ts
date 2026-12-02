/** Project-manager staffing tests: full model naming, repair, and no rule fallback. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { proposeStaffing, STAFFING_SYSTEM_PROMPT } from '../src/app/staffing.ts'
import { requiredAssuranceRoles } from '../src/app/projects.ts'
import { listWakers } from '../src/app/wakers.ts'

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

const contextWith = (answers: string[], usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number;
  cacheWriteTokens?: number; totalTokens?: number; updatedAt?: string }): Context => {
  let call = 0
  return {
    llm: {
      listProviders: () => [{ id: 'deepseek-official', label: 'DeepSeek' }],
      listModels: async () => [{ id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' }],
      stream: () => (async function* () {
        const text = answers[Math.min(call, answers.length - 1)] ?? ''
        call += 1
        yield { type: 'text-delta', index: 0, text }
        if (usage) yield { type: 'usage', usage }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })(),
    },
  } as unknown as Context
}

const answer = (team: { role: string; wakerId: string }[], rationale = '按需求点名',
  order?: string[], orderReason = '', removed: { role: string; why: string }[] = []): string =>
  JSON.stringify({ work: team.map((entry, index) => ({ deliverable: `${entry.role} 负责的交付物 ${index + 1}`,
    role: entry.role })), team: team.map(entry => ({ ...entry, reason: '职责匹配' })), removed, rationale,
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
  // The prompt must actively push back on a pasted standard roster and explain that a missing seat waives its gate.
  expect(STAFFING_SYSTEM_PROMPT).toContain('不要凑')
  expect(STAFFING_SYSTEM_PROMPT).toContain('门禁按岗位动态生成')
  expect(STAFFING_SYSTEM_PROMPT).toContain('每个岗位必须独自负责至少一项交付物')
  expect(STAFFING_SYSTEM_PROMPT).toContain('最后做一次减法')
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

it('resolves employees referenced by roster number instead of an internal id', async () => {
  const numbered = [
    { role: 'pm', wakerId: '1' },
    { role: 'tech-lead', wakerId: '2' },
    { role: 'implementer', wakerId: '#3' },
    { role: 'reviewer', wakerId: '6' },
    { role: 'qa', wakerId: '7' },
    { role: 'devops', wakerId: '8' },
    { role: 'release', wakerId: '9' },
  ]
  const staffing = await proposeStaffing(contextWith([answer(numbered, '按名单编号点名七个人')]), store,
    { requirement: '给导出功能加一个开关，别影响现有导出' })
  // Numbers are resolved against the roster order the prompt itself was built from, so the expectation is derived
  // from that same list instead of a hard-coded order.
  const roster = listWakers(store).filter(waker => waker.enabled)
  expect(staffing.assignments).toEqual(numbered.map((entry, index) => ({
    role: entry.role, wakerId: roster[Number(entry.wakerId.replace('#', '')) - 1]!.id })))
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

it('refuses a seat that owns no deliverable instead of accepting head-count padding', async () => {
  const padded = JSON.stringify({
    work: [{ deliverable: '导出开关实现', role: 'implementer' }, { deliverable: '独立审查导出 diff', role: 'reviewer' },
      { deliverable: '导出回归与构建', role: 'qa' }],
    team: [{ role: 'implementer', wakerId: 'w-dev', reason: '实现' }, { role: 'pm', wakerId: 'w-pm', reason: '盯进度' },
      { role: 'reviewer', wakerId: 'w-review', reason: '审查' }, { role: 'qa', wakerId: 'w-qa', reason: '测试' }],
    rationale: '四个人',
  })
  await expect(proposeStaffing(contextWith([padded, padded]), store,
    { requirement: '给导出功能加一个开关' })).rejects.toThrow('没有对应工作块')
})

it('subtracts a mergeable seat during the audit pass and keeps the smaller team', async () => {
  const first = answer(validTeam, '七个人各管一段')
  const audited = answer([{ role: 'pm', wakerId: 'w-pm' },
    { role: 'implementer', wakerId: 'w-dev' }, { role: 'reviewer', wakerId: 'w-review' },
    { role: 'qa', wakerId: 'w-qa' }], '审计后只留产品、实现、审查和 QA',
  undefined, '', [
    { role: 'tech-lead', why: '并进 implementer，没有架构方案要出' },
    { role: 'devops', why: '没有部署动作，不需要' },
    { role: 'release', why: '这次不上线，不需要' },
  ])
  const staffing = await proposeStaffing(contextWith([first, audited]), store,
    { requirement: '给导出功能加一个开关，别影响现有导出' })
  expect(staffing.roles).toEqual(['pm', 'implementer', 'reviewer', 'qa'])
  expect(staffing.rationale).toContain('合并掉')
  expect(staffing.removed?.map(entry => entry.role)).toEqual(['tech-lead', 'devops', 'release'])
  expect(staffing.work?.map(entry => entry.role)).toEqual(['pm', 'implementer', 'reviewer', 'qa'])
})

it('keeps the first valid answer when the audit pass comes back malformed', async () => {
  const staffing = await proposeStaffing(contextWith([answer(validTeam, '七个人各管一段'), '这次不是 JSON']), store,
    { requirement: '给导出功能加一个开关' })
  expect(staffing.roles).toEqual(['pm', 'tech-lead', 'implementer', 'reviewer', 'qa', 'devops', 'release'])
})

it('does not force a security seat onto a high-risk requirement', async () => {
  const staffing = await proposeStaffing(contextWith([answer([
    { role: 'pm', wakerId: 'w-pm' },
    { role: 'implementer', wakerId: 'w-be' },
    { role: 'reviewer', wakerId: 'w-review' },
    { role: 'qa', wakerId: 'w-qa' },
  ], '安全规范由实现者执行，没有独立安全交付')]), store,
  { requirement: '线上数据库迁移，数据不能丢，必须带回滚预案', risk: 'high' })
  expect(staffing.roles).not.toContain('security')
  expect(staffing.roles).toEqual(['pm', 'implementer', 'reviewer', 'qa'])
  expect(requiredAssuranceRoles('high', 'security')).toEqual(['reviewer', 'qa'])
})

const contextSpying = (maxTokens?: number): { context: Context; seen: Record<string, unknown>[] } => {
  const seen: Record<string, unknown>[] = []
  return {
    seen,
    context: {
      llm: {
        listProviders: () => [{ id: 'deepseek-official', label: 'DeepSeek' }],
        listModels: async () => [{ id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' }],
        resolveCallConfig: async ({ provider, model }: { provider: string; model: string }) =>
          ({ provider, model, ...(maxTokens ? { maxTokens } : {}) }),
        stream: (options: Record<string, unknown>) => (async function* () {
          seen.push(options)
          yield { type: 'text-delta', index: 0, text: answer(validTeam) }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })(),
      },
    } as unknown as Context,
  }
}

it('forwards the output ceiling the user configured on the model', async () => {
  const { context, seen } = contextSpying(12_000)
  await proposeStaffing(context, store, { requirement: '给导出功能加一个开关' })
  expect(seen.length).toBeGreaterThan(0)
  expect(seen.every(entry => entry.maxTokens === 12_000)).toBe(true)
})

it('sends no output ceiling at all when the user configured none', async () => {
  const { context, seen } = contextSpying()
  await proposeStaffing(context, store, { requirement: '给导出功能加一个开关' })
  expect(seen.every(entry => !('maxTokens' in entry))).toBe(true)
})

it('records what the two calls actually cost, month and staffing buckets alike', () => {
  const usage = { inputTokens: 401, outputTokens: 11894, cacheReadTokens: 4992, cacheWriteTokens: 0,
    totalTokens: 17287, updatedAt: '2026-12-02T15:23:56.000Z' }
  const context = contextWith([answer(validTeam), answer(validTeam)], usage)
  return proposeStaffing(context, store, { requirement: '给导出功能加一个开关' }).then(() => {
    // Two calls per proposal (the seat plan and the subtraction pass), so the bucket holds both.
    expect(store.get(KV.governance.staffing)?.outputTokens).toBe(11894 * 2)
    expect(store.get(KV.governance.staffing)?.totalTokens).toBe(17287 * 2)
    expect(store.get(KV.governance.month)?.outputTokens).toBe(11894 * 2)
  })
})

const contextWithCatalog = (ids: string[]): { context: Context; seen: Record<string, unknown>[] } => {
  const seen: Record<string, unknown>[] = []
  return {
    seen,
    context: {
      llm: {
        listProviders: () => [{ id: 'deepseek-official', label: 'DeepSeek' }],
        listModels: async () => ids.map(id => ({ id, label: id })),
        resolveCallConfig: async ({ provider, model }: { provider: string; model: string }) => ({ provider, model }),
        stream: (options: Record<string, unknown>) => (async function* () {
          seen.push(options)
          yield { type: 'text-delta', index: 0, text: answer(validTeam) }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })(),
      },
    } as unknown as Context,
  }
}

it('runs the cheap flash line by default, pro only when the catalogue has no flash at all', async () => {
  const { context, seen } = contextWithCatalog(['deepseek-flash', 'deepseek-v4-pro'])
  await proposeStaffing(context, store, { requirement: '给导出功能加一个开关' })
  expect(seen.length).toBeGreaterThan(0)
  expect(seen.every(entry => entry.model === 'deepseek-flash')).toBe(true)
})

it('does not pick pro just because it is listed first', async () => {
  const { context, seen } = contextWithCatalog(['deepseek-v4-pro', 'deepseek-flash'])
  await proposeStaffing(context, store, { requirement: '给导出功能加一个开关' })
  expect(seen.every(entry => entry.model === 'deepseek-flash')).toBe(true)
})

it('states that the product seat defines the spec before head-count on product work', () => {
  expect(STAFFING_SYSTEM_PROMPT).toContain('产品定义岗')
  expect(STAFFING_SYSTEM_PROMPT).toContain('pm 排在它们前面')
  expect(STAFFING_SYSTEM_PROMPT).toContain('技术实现路径归 tech-lead')
  // Anthropic's multi-agent guidance: split by context boundary, not by job label, or the handoffs cost more than work.
  expect(STAFFING_SYSTEM_PROMPT).toContain('按上下文边界切，不按岗位标签切')
  expect(STAFFING_SYSTEM_PROMPT).toContain('不是人格设定')
  expect(STAFFING_SYSTEM_PROMPT).toContain('交接越多')
})

it('refuses a feature team with no product seat, because the spec would never be written', async () => {
  const team = withAssurance([{ role: 'implementer', wakerId: 'w-dev' }])
  await expect(proposeStaffing(contextWith([answer(team, '一个人实现'), answer(team, '还是一个人')]), store,
    { requirement: '做一个任务看板', type: 'feature' })).rejects.toThrow('缺产品经理')
})

it('leaves a bugfix free of the product seat when the acceptance is already fixed', async () => {
  const team = withAssurance([{ role: 'implementer', wakerId: 'w-dev' }])
  const staffing = await proposeStaffing(contextWith([answer(team, '先定位再修，验收是崩溃不再复现')]), store,
    { requirement: '修复导出崩溃，崩溃不再复现即可', type: 'bugfix', risk: 'low' })
  expect(staffing.roles).not.toContain('pm')
})
