/** The chat chief-of-staff: settings presets, brief trimming, session matching, and the three tools. */
import { describe, expect, it, vi } from 'vitest'
import { allowedChatTools, briefOf, ChatRouterSettingsSchema, DEFAULT_WORKER_PRESET, openChatTickets, roleOfMeta, rosterOf, teamRole,
  workerPresetOfMeta } from '../src/chat-router/config.ts'
import { chatThreadKey, isChatRouterSession } from '../src/chat-router/match.ts'
import { chatRouterTools } from '../src/chat-router/tools.ts'
import { CUSTOM_TOOL_GROUPS, MAX_TEAM_ROLES } from '../src/chat-router/tool-groups.ts'
import type { Project } from '../src/app/projects.ts'

const settings = ChatRouterSettingsSchema.parse({})
const agent = (id: string, parent?: string) => ({ id, session: { header: parent === undefined ? {} : { parentSession: parent } } })
const projectFixture = (status: Project['status'] = 'planned'): Project => ({
  id: 'p1', title: '桌面端导出', status, repository: 'acme/app', rationale: 'project rationale',
  team: [
    { role: 'tech-lead', roleName: '技术负责人', profileName: '阿岚', profileKind: 'waker', missing: false, charter: '拆解与交付' },
    { role: 'qa', roleName: '测试', profileName: '小测', profileKind: 'waker', missing: false, charter: '验收' },
  ],
  staffing: { source: 'model', model: 'deepseek', rationale: '两个人覆盖实现与验收' },
  blockers: [], workItems: [
    { id: 'tech-design', title: '技术方案', role: 'tech-lead', status: 'planned', acceptance: [], dependsOn: [] },
    { id: 'implement', title: '实现前端', role: 'frontend', status: 'planned', acceptance: [], dependsOn: ['tech-design'] },
    { id: 'backend-impl', title: '实现后端', role: 'backend', status: 'planned', acceptance: [], dependsOn: ['tech-design'] },
  ],
} as unknown as Project)
const projectHost = () => ({ planProject: async () => projectFixture(), startProject: async () => projectFixture('active'),
  orderProject: async () => projectFixture() })

describe('chat router settings', () => {
  it('is off by default, so no existing chat loses a tool until someone opts in', () => {
    expect(settings).toMatchObject({ enabled: false, scope: 'allNewChats', forceDispatch: true, reply: { mode: 'brief', onProgress: false },
      worker: { preset: 'dsh-superagent-worker', maxParallel: 3 } })
  })
  it('bounds the per-chat limit and accepts only the two worker presets known to keep the work tools', () => {
    for (const maxParallel of [1, 8]) expect(ChatRouterSettingsSchema.parse({ worker: { maxParallel } }).worker.maxParallel).toBe(maxParallel)
    for (const maxParallel of [0, 9, 2.5]) expect(() => ChatRouterSettingsSchema.parse({ worker: { maxParallel } })).toThrow()
    expect(ChatRouterSettingsSchema.parse({ worker: { preset: 'standard' } }).worker.preset).toBe('standard')
    expect(() => ChatRouterSettingsSchema.parse({ worker: { preset: 'dsh-superagent-router' } })).toThrow()
  })
  it('resolves a worker preset from Trigger meta and falls back to the bundle preset for old or foreign triggers', () => {
    expect(DEFAULT_WORKER_PRESET).toBe('dsh-superagent-worker')
    expect(workerPresetOfMeta({ workerPreset: 'standard' })).toBe('standard')
    expect(workerPresetOfMeta({ workerPreset: 'dsh-superagent-worker' })).toBe('dsh-superagent-worker')
    expect(workerPresetOfMeta(undefined)).toBe(DEFAULT_WORKER_PRESET)
    expect(workerPresetOfMeta({ workerPreset: 'dsh-superagent-router' })).toBe(DEFAULT_WORKER_PRESET)
    expect(workerPresetOfMeta({ workerPreset: 42 })).toBe(DEFAULT_WORKER_PRESET)
  })
  it('counts only a chat\'s own open tickets against its parallel limit', () => {
    const map = new Map([['a', 'chat-1'], ['b', 'chat-1'], ['c', 'chat-2'], ['d', 'chat-1']])
    const tickets: Record<string, { ended?: unknown }> = { a: {}, b: { ended: {} }, c: {}, d: {} }
    expect(openChatTickets(map, id => tickets[id], 'chat-1')).toEqual(['a', 'd'])
    expect(openChatTickets(map, id => tickets[id], 'chat-2')).toEqual(['c'])
    expect(openChatTickets(map, () => undefined, 'chat-1')).toEqual([])
    expect(openChatTickets(map, id => tickets[id], 'chat-3')).toEqual([])
  })
  it('keeps only dispatch in strict, adds read-only tools in standard, and exactly what is listed in custom', () => {
    expect(allowedChatTools({ ...settings, tools: { preset: 'strict', allow: [] } })).toEqual(['chat_dispatch', 'chat_project', 'chat_status',
      'chat_answer', 'chat_followup'])
    expect(allowedChatTools({ ...settings, tools: { preset: 'standard', allow: [] } }))
      .toEqual(['chat_dispatch', 'chat_project', 'chat_status', 'chat_answer', 'chat_followup', 'read', 'read_image', 'glob', 'grep', 'skill'])
    expect(allowedChatTools({ ...settings, tools: { preset: 'custom', allow: ['grep', 'chat_dispatch'] } }))
      .toEqual(['chat_dispatch', 'chat_project', 'chat_status', 'chat_answer', 'chat_followup', 'grep'])
  })
  it('trims a brief to whole characters and marks the cut', () => {
    expect(briefOf('a\n\nb  \nc')).toBe('a\nb\nc')
    expect(briefOf('x'.repeat(500))).toContain('(truncated; the full report stays in the worker session)')
    // A cut between surrogate halves never leaves a lone half behind.
    const emoji = '😀'.repeat(300), cut = briefOf(emoji, 5)
    expect(cut.slice(0, 2)).toBe('😀')
  })
  it('leaves the roster inert until a role is configured, then names the role ids', () => {
    expect(settings.team).toEqual({ roles: [] })
    expect(rosterOf(settings)).toBe('')
    const withRoles = { ...settings, team: { roles: [
      { id: 'reviewer', name: '审查员', instruction: '逐行审查，按严重程度报告。', model: null },
      { id: 'docs', name: '文档员', instruction: 'x'.repeat(200), model: null },
    ] } }
    const roster = rosterOf(withRoles)
    expect(roster).toContain('- reviewer (审查员): 逐行审查')
    // The brief is cut at 120 characters; the full instruction still travels with the task.
    expect(roster).toContain(`${'x'.repeat(120)}…`)
    expect(roster).not.toContain('x'.repeat(121))
    expect(roster).toContain('Pass `role` with the id')
  })
  it('resolves a role by its id and ignores an id the roster does not have', () => {
    const withRoles = { ...settings, team: { roles: [{ id: 'reviewer', name: '审查员', instruction: '看代码', model: null }] } }
    expect(teamRole(withRoles, 'reviewer')?.name).toBe('审查员')
    expect(teamRole(withRoles, undefined)).toBeUndefined()
    expect(teamRole(withRoles, 'unknown')).toBeUndefined()
    expect(roleOfMeta(withRoles, { role: 'reviewer' })?.id).toBe('reviewer')
    // A removed role stops resolving; a non-string `role` is not trusted.
    expect(roleOfMeta(settings, { role: 'reviewer' })).toBeUndefined()
    expect(roleOfMeta(withRoles, { role: 42 })).toBeUndefined()
    expect(roleOfMeta(withRoles, undefined)).toBeUndefined()
  })
  it('rejects a bad or duplicated role id and keeps the roster within its bound', () => {
    expect(() => ChatRouterSettingsSchema.parse({ team: { roles: [{ id: 'Reviewer', name: 'x', instruction: 'y' }] } })).toThrow()
    expect(() => ChatRouterSettingsSchema.parse({ team: { roles: [
      { id: 'a', name: 'x', instruction: 'y' }, { id: 'a', name: 'x', instruction: 'z' },
    ] } })).toThrow(/Duplicate/)
    const many = Array.from({ length: MAX_TEAM_ROLES + 1 }, (_, at) => ({ id: `r${at}`, name: 'x', instruction: 'y' }))
    expect(() => ChatRouterSettingsSchema.parse({ team: { roles: many } })).toThrow()
    expect(MAX_TEAM_ROLES).toBe(8)
  })
  it('offers the same groups the panel shows, and each group is a list of real tool names', () => {
    expect(CUSTOM_TOOL_GROUPS.map(group => group.id)).toEqual(['read', 'command', 'write', 'web', 'delegation', 'misc'])
    for (const group of CUSTOM_TOOL_GROUPS) {
      expect(group.tools.length).toBeGreaterThan(0)
      expect(group.label.zh).not.toBe('')
    }
  })
})

describe('chat session matching', () => {
  it('takes every new ordinary main chat, and no Session the plugin owns or a subagent', () => {
    expect(isChatRouterSession(agent('chat-abc'), { routerIds: ['master'], settings: { ...settings, enabled: true } })).toBe(true)
    expect(isChatRouterSession(agent('chat-abc'), { routerIds: ['master'], settings })).toBe(false)
    for (const id of ['master', 'master-shard-1', 'orchestrator-x', 'worker-x'])
      expect(isChatRouterSession(agent(id), { routerIds: ['master', 'master-shard-1'], settings: { ...settings, enabled: true } })).toBe(false)
    expect(isChatRouterSession(agent('sub', 'parent'), { routerIds: ['master'], settings: { ...settings, enabled: true } })).toBe(false)
  })
  it('binds a dispatched task to its own chat thread', () => {
    expect(chatThreadKey('chat-abc')).toBe('chat:chat-abc')
  })
})

describe('chat tools', () => {
  it('reports what the Engine did with each task, and never claims a ticket it did not get', async () => {
    const submit = vi.fn(async (title: string) => title === 'dup'
      ? { ticketId: undefined, triggerId: 't2', result: 'duplicate' as const }
      : { ticketId: 't1', triggerId: 't1', result: 'stored' as const })
    const answer = vi.fn(async () => ({ ticket_id: 't1', attached: true }))
    const followUp = vi.fn(async () => ({ ticket_id: 't1', attached: true, resumed: false }))
    const tools = chatRouterTools({ submit, status: async () => ({ tickets: [] }), answer, followUp, ...projectHost() })
    const dispatch = tools.find(tool => tool.name === 'chat_dispatch')!
    const result = await dispatch.execute({ tasks: [{ title: 'one', request: 'do it' }, { title: 'dup', request: 'again' }] }, {} as never)
    expect(result).toEqual({ results: [
      { title: 'one', ticket_id: 't1', status: 'created' },
      { title: 'dup', status: 'duplicate', reason: 'This exact task was already dispatched; look it up with chat_status.' },
    ] })
    expect(submit).toHaveBeenCalledTimes(2)
    const status = tools.find(tool => tool.name === 'chat_status')!
    expect(await status.execute({}, {} as never)).toEqual({ tickets: [] })
    expect(answer).not.toHaveBeenCalled()
  })
  it('passes a named role through and reports it, so an unknown role fails instead of silently dispatching', async () => {
    const submit = vi.fn(async (title: string, _request: string, _context?: string, _name?: string, role?: string) => {
      if (role === 'unknown') throw new Error('Unknown team role "unknown"')
      return { ticketId: 't9', triggerId: 't9', result: 'stored' as const }
    })
    const tools = chatRouterTools({ submit, status: async () => ({ tickets: [] }), answer: async () => ({}),
      followUp: async () => ({}), ...projectHost() })
    const dispatch = tools.find(tool => tool.name === 'chat_dispatch')!
    const result = await dispatch.execute({ tasks: [
      { title: '审查', request: '看这个 PR', role: 'reviewer' },
      { title: '错角色', request: '看这个 PR', role: 'unknown' },
    ] }, {} as never) as { results: Array<Record<string, unknown> & { title: string; status: string; error?: string }> }
    expect(result.results[0]).toEqual({ title: '审查', ticket_id: 't9', status: 'created', role: 'reviewer' })
    expect(result.results[1]).toMatchObject({ title: '错角色', status: 'failed' })
    expect((result.results[1] as { error: string }).error).toContain('Unknown team role')
  })
  it('forwards a review reason and the instruction to the same worker instead of dispatching a duplicate', async () => {
    const followUp = vi.fn(async () => ({ ticket_id: 't3', attached: true, resumed: true }))
    const tools = chatRouterTools({ submit: async () => ({ triggerId: 't', result: 'filtered' }), status: async () => ({ tickets: [] }),
      answer: async () => ({}), followUp, ...projectHost() })
    const tool = tools.find(item => item.name === 'chat_followup')!
    expect(await tool.execute({ ticket_id: 't3', text: '补上空值判断', reason: '第 3 行' }, {} as never))
      .toEqual({ ticket_id: 't3', attached: true, resumed: true })
    expect(followUp).toHaveBeenCalledWith('t3', '第 3 行\n\n补上空值判断')
  })
  it('plans through the project-manager model and starts only in a separate confirmed call', async () => {
    const planProject = vi.fn(async () => projectFixture())
    const startProject = vi.fn(async () => projectFixture('active'))
    const orderProject = vi.fn(async () => projectFixture())
    const tools = chatRouterTools({ submit: async () => ({ triggerId: 't', result: 'filtered' }), status: async () => ({ tickets: [] }),
      answer: async () => ({}), followUp: async () => ({}), planProject, startProject, orderProject })
    const tool = tools.find(item => item.name === 'chat_project')!
    const planned = await tool.execute({ action: 'plan', requirement: '做桌面端导出', title: '桌面端导出', risk: 'high' }, {} as never) as {
      action: string; project_id: string; status: string; team_count: number; team: Record<string, unknown>[]; next: string }
    expect(planProject).toHaveBeenCalledWith({ requirement: '做桌面端导出', title: '桌面端导出', risk: 'high' })
    expect(planned).toMatchObject({ action: 'planned', project_id: 'p1', status: 'planned', team_count: 2 })
    expect(planned.team[0]).toMatchObject({ role: 'tech-lead', role_name: '技术负责人', employee: '阿岚' })
    expect(planned.next).toContain('action="start"')
    expect(startProject).not.toHaveBeenCalled()
    const started = await tool.execute({ action: 'start', project_id: 'p1' }, {} as never) as { action: string; status: string }
    expect(startProject).toHaveBeenCalledWith('p1')
    expect(started).toMatchObject({ action: 'started', status: 'active' })
  })
  it('records an explicit implementation order instead of letting a role name decide', async () => {
    const planProject = vi.fn(async () => projectFixture())
    const orderProject = vi.fn(async () => projectFixture())
    const tools = chatRouterTools({ submit: async () => ({ triggerId: 't', result: 'filtered' }), status: async () => ({ tickets: [] }),
      answer: async () => ({}), followUp: async () => ({}), planProject, startProject: async () => projectFixture('active'), orderProject })
    const tool = tools.find(item => item.name === 'chat_project')!
    const planned = await tool.execute({ action: 'plan', requirement: '先做前端，再补后端',
      execution_order: ['frontend', 'backend'], execution_order_reason: '先出页面确认交互' }, {} as never) as Record<string, unknown>
    expect(planProject).toHaveBeenCalledWith(expect.objectContaining({ executionOrder: ['frontend', 'backend'],
      executionOrderReason: '先出页面确认交互' }))
    expect(planned).toMatchObject({ requires_execution_order: true, execution_order: [] })
    const ordered = await tool.execute({ action: 'order', project_id: 'p1', execution_order: ['frontend', 'backend'],
      execution_order_reason: '先出页面确认交互' }, {} as never) as Record<string, unknown>
    expect(orderProject).toHaveBeenCalledWith('p1', ['frontend', 'backend'], '先出页面确认交互')
    expect(ordered).toMatchObject({ action: 'ordered' })
    await expect(tool.execute({ action: 'order', project_id: 'p1' }, {} as never)).rejects.toThrow('requires execution_order')
    await expect(tool.execute({ action: 'order' }, {} as never)).rejects.toThrow('requires project_id')
  })
  it('refuses a project plan without a requirement and a start without a project id', async () => {
    const tools = chatRouterTools({ submit: async () => ({ triggerId: 't', result: 'filtered' }), status: async () => ({ tickets: [] }),
      answer: async () => ({}), followUp: async () => ({}), ...projectHost() })
    const tool = tools.find(item => item.name === 'chat_project')!
    await expect(tool.execute({ action: 'plan' }, {} as never)).rejects.toThrow('requires requirement')
    await expect(tool.execute({ action: 'start' }, {} as never)).rejects.toThrow('requires project_id')
  })
})
