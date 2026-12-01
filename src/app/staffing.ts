/**
 * Model-led staffing proposal.
 *
 * The project manager model is the only staffing authority: it decides how many seats this project needs and which
 * named digital employee fills each seat. The server does not impose a type baseline, a core-seat list, a head-count
 * cap, a UI keyword rule or a deterministic fallback roster. It only checks facts that would make the answer unusable:
 * real role ids, real enabled employee ids, no duplicate seat or person, at least one person, and every person the
 * requirement explicitly pinned. If the model cannot answer, project creation fails instead of inventing a team.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import type { RoleModel } from '../policy.ts'
import type { Store } from './store.ts'
import { checkedStaffingRoles, classifyRequirement, classifyRisk,
  ROLE_LIBRARY, type ProjectRisk, type ProjectRoleId, type ProjectStaffing, type ProjectType } from './projects.ts'
import { listWakers, type Waker } from './wakers.ts'

export interface StaffingInput {
  requirement: string
  title?: string
  type?: ProjectType
  risk?: ProjectRisk
  pinnedWakerIds?: string[]
  /** An order the person already stated; it overrides the model's own judgment, so the model only has to honor it. */
  executionOrder?: ProjectRoleId[]
  executionOrderReason?: string
}

const TYPE_NAMES: Record<ProjectType, string> = {
  feature: '功能开发', bugfix: '缺陷修复', architecture: '架构改造', ui: '界面改造', release: '发布', security: '安全加固',
}

interface ProposalAssignment {
  role: ProjectRoleId
  wakerId: string
  reason: string
}

/**
 * Seats that produce an implementation item for each project type. This is the model's ordering scope, not a server
 * default: the model must choose and justify the sequence whenever more than one of these seats is staffed.
 */
const IMPLEMENTING_ROLES: Record<ProjectType, ProjectRoleId[]> = {
  feature: ['implementer', 'frontend', 'backend', 'mobile', 'data'],
  bugfix: ['implementer', 'frontend', 'backend', 'mobile', 'data'],
  architecture: ['implementer', 'frontend', 'backend', 'mobile', 'data'],
  security: ['implementer', 'frontend', 'backend', 'mobile', 'data'],
  ui: ['frontend', 'backend', 'mobile', 'data'],
  release: [],
}

interface Proposal {
  team: ProposalAssignment[]
  rationale: string
  /** Implementation seats in the order the requirement needs them; never inferred from a role name. */
  order: ProjectRoleId[]
  /** The model's own reason for putting one implementation seat before another. */
  orderReason: string
}

const roleCatalog = (): string => (Object.keys(ROLE_LIBRARY) as ProjectRoleId[])
  .map(id => {
    const role = ROLE_LIBRARY[id]
    return `- ${id}｜${role.name}：${role.charter}`
  }).join('\n')

const employeeCatalog = (roster: Waker[]): string => roster
  .map(waker => `- ${waker.id}｜${waker.name}｜岗位：${waker.role}｜简介：${waker.brief || '无'}`
    + `｜技能：${waker.skills.slice(0, 8).join('、') || '无'}`)
  .join('\n')

const preferredModels = (store: Store): RoleModel[] => {
  const settings = store.settings() as unknown as { executor?: RoleModel; eval?: RoleModel }
  return [settings.executor, settings.eval].filter((model): model is RoleModel => !!model)
}

interface ResolvedModel {
  provider: string
  model: string
  label: string
}

const resolveModel = async (ctx: Context, preferred?: RoleModel): Promise<ResolvedModel> => {
  const providers = ctx.llm.listProviders()
  if (!providers.length) throw new Error('没有可用的模型提供商')
  const provider = (preferred && providers.some(item => item.id === preferred.provider) ? preferred.provider : undefined)
    ?? providers.find(item => item.id === 'deepseek-official')?.id
    ?? providers[0]!.id
  let models: Awaited<ReturnType<typeof ctx.llm.listModels>> = []
  try {
    models = await ctx.llm.listModels(provider)
  } catch {
    // A provider may be configured but not expose a catalog; the preferred model is still routable.
  }
  const model = (preferred && preferred.provider === provider ? preferred.model : undefined)
    ?? models.find(item => /pro|max|plus/i.test(item.id))?.id
    ?? models.find(item => /flash|fast|mini/i.test(item.id))?.id
    ?? models[0]?.id
  if (!model) throw new Error(`模型提供商 ${provider} 没有可用模型`)
  return { provider, model, label: `${provider}/${model}` }
}

export const STAFFING_SYSTEM_PROMPT = [
  '你是这个项目的项目经理（项目负责人），也是唯一决定项目派谁上场的人。你自己判断这个项目需要几个岗位、具体点哪几个数字员工，不套用任何固定编组、固定人数或关键词规则。',
  '你负责回答“这个项目要哪几个岗位、每个岗位由谁做、为什么”，不写代码、不替岗位做方案、不替产品定需求、不替技术定架构。',
  '编组方法：先把需求还原成这次真正要交付的结果，再列出必须发生的工作（例如澄清范围、设计、实现、验证、审查、发布、运营）；判断每块工作是全程持续、阶段出现，还是可以合并到别的岗位；再看工作量、并行分支、依赖关系、风险高低和验收强度。最后由这些事实推导人数，而不是先套一个团队规模。',
  '人数判断：项目范围越大、交付物越多、可并行的独立工作越多、风险或验收要求越高，通常需要越多岗位；范围小、工作强依赖、一个人能连续完成时，就少点人甚至只点一个人。没有默认团队规模，没有必须包含的岗位，没有按项目类型规定的核心工序，也没有人数上限。不要为了看起来完整而凑岗位，也不要因为项目小就默认少点人。',
  '点名原则：每个岗位只能点一个人；同一个人不能同时占两个岗位；只能点员工名单里已启用的人；只能使用岗位库里的岗位 id；用户点名必须上场的人不能漏掉。这些是让点名结果能落地的基本完整性，不是固定编组。',
  '职责怎么切由你判断：你可以把实现、验证、审查合并进少数岗位，也可以拆成多个独立岗位；如果拆出独立审查或 QA，就让不同的人来做。高风险项目是否需要独立安全岗、是否需要独立发布岗，也由你根据风险判断。',
  '实现顺序由你负责判断，也必须由你给出一条理由：如果用户明确说先前端后后端，就按用户说的顺序；用户没有明确说时，你自己判断先做哪一个实现岗位，并明确说明为什么它必须在前。不要留空，不要套用“后端天然在前”，也不要因为岗位名称顺手排。',
  '需求没有写清的地方按最小范围假设，并在 rationale 标注；不要编造人数、工期、预算、员工或岗位。只输出 JSON，不要 Markdown 代码块。',
].join('\n')

const askModel = async (ctx: Context, resolved: ResolvedModel, prompt: string, maxTokens: number): Promise<string> => {
  let text = ''
  const chunks = ctx.llm.stream({
    provider: resolved.provider,
    model: resolved.model,
    system: STAFFING_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    maxTokens,
    temperature: 0.1,
    signal: AbortSignal.timeout(90_000),
  })
  for await (const chunk of chunks) {
    if (chunk.type === 'text-delta') text += chunk.text
    if (chunk.type === 'finish') {
      const reason = chunk.reason
      if (reason.kind === 'error' || reason.kind === 'aborted') throw new Error(`模型调用失败：${reason.failure.message}`)
      if (reason.kind === 'max-tokens') throw new Error('模型输出被 maxTokens 截断')
    }
  }
  return text.trim()
}

const extractJson = (text: string): unknown => {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型没有输出 JSON 对象')
  return JSON.parse(text.slice(start, end + 1))
}

const parseProposal = (text: string): Proposal => {
  const raw = extractJson(text) as { team?: unknown; assignments?: unknown; rationale?: unknown; order?: unknown; orderReason?: unknown; order_reason?: unknown }
  const entries = Array.isArray(raw.team) ? raw.team : Array.isArray(raw.assignments) ? raw.assignments : undefined
  if (!entries) throw new Error('JSON 缺少 team 数组（每个岗位必须包含 role 和 wakerId）')
  const team = entries.map((entry, index): ProposalAssignment => {
    if (!entry || typeof entry !== 'object') throw new Error(`team[${index}] 不是对象`)
    const record = entry as { role?: unknown; wakerId?: unknown; reason?: unknown }
    if (typeof record.role !== 'string' || !record.role.trim()) throw new Error(`team[${index}] 缺少 role`)
    if (typeof record.wakerId !== 'string' || !record.wakerId.trim()) throw new Error(`team[${index}] 缺少 wakerId`)
    return { role: record.role.trim() as ProjectRoleId, wakerId: record.wakerId.trim(),
      reason: typeof record.reason === 'string' ? record.reason.trim() : '' }
  })
  const order = Array.isArray(raw.order)
    ? raw.order.map((role, index) => {
      if (typeof role !== 'string' || !role.trim()) throw new Error(`order[${index}] 不是岗位 id`)
      return role.trim() as ProjectRoleId
    }) : []
  const orderReason = typeof raw.orderReason === 'string' ? raw.orderReason.trim()
    : typeof raw.order_reason === 'string' ? raw.order_reason.trim() : ''
  return { team, rationale: typeof raw.rationale === 'string' ? raw.rationale.trim() : '', order, orderReason }
}

const compactProposal = (proposal: Proposal): string => JSON.stringify({
  team: proposal.team.map(entry => ({ role: entry.role, wakerId: entry.wakerId })),
  ...(proposal.order.length ? { order: proposal.order } : {}),
  ...(proposal.orderReason ? { orderReason: proposal.orderReason } : {}),
  rationale: proposal.rationale,
})

const promptFor = (input: StaffingInput, type: ProjectType, risk: ProjectRisk, roster: Waker[], pinned: Waker[]): string => [
  `需求：${input.title ? `${input.title}\n` : ''}${input.requirement}`,
  '',
  `项目类型参考：${TYPE_NAMES[type]}；风险参考：${risk === 'high' ? '高' : risk === 'medium' ? '中' : '低'}。这两个只是背景，不限制你选哪些岗位、选几个人。`,
  '现在由你决定：这个项目要开几个岗位，每个岗位具体点哪一个已启用的数字员工。没有默认人数，也没有必须包含的岗位。',
  pinned.length
    ? `用户点名必须上场：${pinned.map(waker => `${waker.id}（${waker.name}）`).join('、')}。请把他们放进团队，并为他们各选一个合适岗位。`
    : '用户没有指定必须上场的员工。',
  input.executionOrder?.length
    ? `用户已经明确要求实现顺序：${input.executionOrder.map(role => `${ROLE_LIBRARY[role].name}（${role}）`).join(' → ')}。order 必须完全等于这个顺序，不要再按你的判断改；orderReason 照用户的话写${input.executionOrderReason ? `：${input.executionOrderReason}` : '，用户没给理由时写“用户指定”'}。`
    : '用户没有明确指定实现顺序；如果出现两个以上实现岗位，由你自己判断先后并给出 orderReason。',
  '',
  '可点名的员工名单（只能选这些 wakerId）：',
  employeeCatalog(roster),
  '',
  '可选岗位库（只能选这些 role id）：',
  roleCatalog(),
  '',
  '输出要求：',
  '1. 你可以只点 1 个人，也可以点多个；人数完全由你决定。',
  '2. 每个岗位点一个人；同一个人不能占两个岗位；不要重复岗位。',
  '3. 用户点名的人必须出现在 team 里。',
  '4. 如果团队里有两个以上会改代码/产出的实现岗位（例如 frontend、backend、mobile、implementer、data），你必须在 order 数组里给出先后顺序，并用 orderReason 说明为什么这样排；只有一个实现岗位时 order 为 []、orderReason 为空字符串。',
  '5. 用户明确说了先后时，order 必须照用户说的排；用户没有明确说时，由你自己判断，但 orderReason 必须写出真实依据（谁的产出是谁的输入、先打通哪条链路等），不能写“按惯例”或“岗位通常如此”。',
  '6. rationale 用一两句话说明人数和分工；实现顺序的理由放在 orderReason，不要只写在 rationale 里。',
  '',
  '只输出这个 JSON 结构：',
  '{"team":[{"role":"implementer","wakerId":"w-xxxx","reason":"这个人负责实现"}],"order":[],"orderReason":"","rationale":"一句话说明人数与分工"}',
].join('\n')

const checkedProposal = (proposal: Proposal, roster: Waker[], pinnedIds: string[], type: ProjectType,
  statedOrder: readonly ProjectRoleId[] = []):
  { roles: ProjectRoleId[]; assignments: { role: ProjectRoleId; wakerId: string }[]; order: ProjectRoleId[]; orderReason: string } => {
  if (!proposal.team.length) throw new Error('team 为空：项目经理模型没有点名任何员工')
  const roles = checkedStaffingRoles(proposal.team.map(entry => entry.role))
  const assignedRoles = new Set<ProjectRoleId>()
  const assignedIds = new Set<string>()
  const assignments: { role: ProjectRoleId; wakerId: string }[] = []
  for (const entry of proposal.team) {
    if (assignedRoles.has(entry.role)) throw new Error(`同一岗位被点名两次：${entry.role}`)
    const waker = roster.find(candidate => candidate.id === entry.wakerId)
    if (!waker) throw new Error(`点名的数字员工不存在或未启用：${entry.wakerId}`)
    if (assignedIds.has(waker.id)) throw new Error(`同一个数字员工被派进两个岗位：${waker.name}`)
    assignedRoles.add(entry.role)
    assignedIds.add(waker.id)
    assignments.push({ role: entry.role, wakerId: waker.id })
  }
  for (const id of pinnedIds) {
    if (!assignedIds.has(id)) throw new Error(`用户指定上场的员工没有被点名：${id}`)
  }
  const order = [...new Set(proposal.order)]
  if (!statedOrder.length) {
    if (order.length !== proposal.order.length) throw new Error('order 里有重复岗位')
    for (const role of order) if (!roles.includes(role)) throw new Error(`order 里有不在团队里的岗位：${role}`)
  }
  const implementing = roles.filter(role => IMPLEMENTING_ROLES[type].includes(role))
  const orderReason = proposal.orderReason.trim()
  const declared = statedOrder.length ? [...new Set(statedOrder)] : order
  if (statedOrder.length && declared.length !== statedOrder.length) throw new Error('执行顺序里有重复岗位')
  if (implementing.length > 1) {
    if (declared.length !== implementing.length || implementing.some(role => !declared.includes(role)))
      throw new Error(`团队有多个实现岗位（${implementing.map(role => ROLE_LIBRARY[role].name).join('、')}），`
        + `${statedOrder.length ? '用户的执行顺序' : 'order'} 必须恰好按先后顺序列出它们，不能留空或漏岗`)
    if (!statedOrder.length && !orderReason)
      throw new Error('团队有多个实现岗位，orderReason 必须说明为什么这样排先后')
  } else if (implementing.length === 1 && declared.length && (declared.length !== 1 || declared[0] !== implementing[0])) {
    throw new Error(`执行顺序必须只包含这个项目的实现岗位：${ROLE_LIBRARY[implementing[0]!].name}`)
  } else if (!implementing.length && declared.length) {
    throw new Error('这个项目类型没有实现岗位，执行顺序必须为空')
  }
  return { roles, assignments, order: declared, orderReason }
}

/**
 * Ask the project manager model to name the seats and the employees. One repair round is allowed for a malformed or
 * invalid answer. There is no rule roster fallback: if both answers fail, throw so project creation stops.
 */
export const proposeStaffing = async (ctx: Context, store: Store, input: StaffingInput): Promise<ProjectStaffing> => {
  const text = `${input.title ?? ''} ${input.requirement}`
  const type = input.type ?? classifyRequirement(text).type
  const risk = input.risk ?? classifyRisk(text).risk
  const all = listWakers(store)
  const roster = all.filter(waker => waker.enabled)
  if (!roster.length) throw new Error('没有已启用的数字员工，项目经理模型无人可点')
  const pinned: Waker[] = []
  for (const id of [...new Set(input.pinnedWakerIds ?? [])]) {
    const waker = all.find(candidate => candidate.id === id)
    if (!waker || !waker.enabled) throw new Error('指定的数字员工不存在或未启用')
    pinned.push(waker)
  }
  const prompt = promptFor(input, type, risk, roster, pinned)
  const preferred = preferredModels(store)[0]
  const resolved = await resolveModel(ctx, preferred)

  let proposal: Proposal | undefined
  let errorText = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const answer = await askModel(ctx, resolved, attempt === 0
        ? prompt
        : `${prompt}\n\n上一次输出：\n${proposal ? compactProposal(proposal) : ''}\n校验错误：${errorText}\n请只输出修正后的 JSON，不要解释。`, 8000)
      proposal = parseProposal(answer)
      const checked = checkedProposal(proposal, roster, pinned.map(waker => waker.id), type, input.executionOrder)
      const effectiveReason = input.executionOrder?.length
        ? (input.executionOrderReason?.trim() || '用户指定') : checked.orderReason
      return {
        source: 'model',
        model: resolved.label,
        rationale: proposal.rationale || `项目经理模型点名了 ${checked.roles.length} 个数字员工。`,
        roles: checked.roles,
        assignments: checked.assignments,
        ...(checked.order.length ? { executionOrder: checked.order } : {}),
        ...(effectiveReason ? { executionOrderReason: effectiveReason } : {}),
      }
    } catch (error) {
      errorText = error instanceof Error ? error.message : String(error)
      // A malformed answer still gets a second chance, but no deterministic roster is invented on failure.
      if (!proposal && attempt === 0) proposal = undefined
    }
  }
  throw new Error(`项目经理模型两次都没有给出可用的点名（${resolved.label}）：${errorText}`)
}

/** One-line human explanation for the intake screen. */
export const staffingSummary = (staffing: ProjectStaffing): string =>
  `项目经理模型点名 ${staffing.roles.length} 个岗位：${staffing.roles.map(id => ROLE_LIBRARY[id].name).join('、')}`
