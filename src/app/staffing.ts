/**
 * Model-led staffing proposal.
 *
 * The project manager is the only place where a model chooses people. It may choose only registered roles, must include
 * the core workflow seats for the project type, and its answer is validated before a project is created. If the model
 * cannot produce a valid roster, the deterministic rule roster is used and the fallback is recorded, so a model outage
 * never blocks intake and never turns into a silently different team.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import type { RoleModel } from '../policy.ts'
import type { Store } from './store.ts'
import { bestRoleFor, checkedStaffingRoles, classifyRequirement, classifyRisk, requiredRolesFor, ROLE_BY_TYPE,
  ROLE_LIBRARY, ruleStaffedRoles, type ProjectRisk, type ProjectRoleId, type ProjectStaffing, type ProjectType } from './projects.ts'
import { listWakers } from './wakers.ts'

export interface StaffingInput {
  requirement: string
  title?: string
  type?: ProjectType
  risk?: ProjectRisk
  pinnedWakerIds?: string[]
}

const TYPE_NAMES: Record<ProjectType, string> = {
  feature: '功能开发', bugfix: '缺陷修复', architecture: '架构改造', ui: '界面改造', release: '发布', security: '安全加固',
}

interface ProposalRole {
  id: ProjectRoleId
  reason: string
}

interface Proposal {
  roles: ProposalRole[]
  rationale: string
}

const roleCatalog = (): string => (Object.keys(ROLE_LIBRARY) as ProjectRoleId[])
  .map(id => {
    const role = ROLE_LIBRARY[id]
    return `- ${id}｜${role.name}：${role.charter}`
  }).join('\n')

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

const askModel = async (ctx: Context, resolved: ResolvedModel, prompt: string, maxTokens: number): Promise<string> => {
  let text = ''
  const chunks = ctx.llm.stream({
    provider: resolved.provider,
    model: resolved.model,
    system: '你是软件公司的项目经理。你只负责这次项目要哪些岗位、为什么，不写代码，不替岗位做方案。'
      + '你只能从给定的岗位库里选人，不能发明岗位，也不能把同一个岗位安排给两个人。只输出 JSON，不要 Markdown 代码块。',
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
  const raw = extractJson(text) as { roles?: unknown; rationale?: unknown }
  if (!Array.isArray(raw.roles)) throw new Error('JSON 缺少 roles 数组')
  const roles = raw.roles.map((entry, index): ProposalRole => {
    if (typeof entry === 'string') return { id: entry.trim() as ProjectRoleId, reason: '' }
    if (!entry || typeof entry !== 'object') throw new Error(`roles[${index}] 不是对象`)
    const record = entry as { id?: unknown; reason?: unknown }
    if (typeof record.id !== 'string') throw new Error(`roles[${index}] 缺少 id`)
    return { id: record.id.trim() as ProjectRoleId, reason: typeof record.reason === 'string' ? record.reason.trim() : '' }
  })
  return { roles, rationale: typeof raw.rationale === 'string' ? raw.rationale.trim() : '' }
}

const compactProposal = (proposal: Proposal): string => JSON.stringify({
  roles: proposal.roles.map(role => role.id),
  rationale: proposal.rationale,
})

const promptFor = (input: StaffingInput, type: ProjectType, risk: ProjectRisk, pinnedText: string): string => {
  const core = requiredRolesFor(type, risk)
  return [
    `需求：${input.title ? `${input.title}\n` : ''}${input.requirement}`,
    '',
    `项目类型：${TYPE_NAMES[type]}；风险：${risk === 'high' ? '高' : risk === 'medium' ? '中' : '低'}。`,
    `这次必须有的核心工序：${core.map(id => `${id}（${ROLE_LIBRARY[id].name}）`).join('、')}。`,
    `类型基础编组（可增可减，但核心工序不能少）：${ROLE_BY_TYPE[type].map(id => `${id}（${ROLE_LIBRARY[id].name}）`).join('、')}。`,
    pinnedText || '用户没有指定必须上场的员工。',
    '',
    '可选岗位库（只能选这些 id）：',
    roleCatalog(),
    '',
    '选岗规则：',
    '1. 只选这次需求真的需要有人负责的岗位；不要为了齐全把 21 个岗位全选。',
    '2. 需求里明确出现的前端、后端、移动端、数据、性能、文档、合规等信号，才加对应专家。',
    '3. 高风险必须包含 security，且 security 不能由实现者兼任。',
    '4. 用户指定的员工必须对应其岗位一起上场。',
    '5. rationale 要引用需求里的具体词或约束，说明为什么这样编组；不需要给每个岗位单独写理由。',
    '',
    '只输出这个 JSON 结构：',
    '{"roles":["pm","tech-lead","implementer","reviewer","qa","devops","release"],"rationale":"一句话说明这次为什么这样编组"}',
  ].join('\n')
}

/** Rule roster with pinned seats, used when no model is available or the proposal cannot be repaired. */
const fallbackRoster = (input: StaffingInput, type: ProjectType, risk: ProjectRisk, reason: string, pinned: ProjectRoleId[]): ProjectStaffing => {
  const roles = ruleStaffedRoles(type, risk, `${input.title ?? ''} ${input.requirement}`)
  for (const role of pinned) if (!roles.includes(role)) roles.push(role)
  return { source: 'rules', rationale: reason, roles }
}

const pinnedRoles = (store: Store, ids: string[] | undefined): ProjectRoleId[] => {
  if (!ids?.length) return []
  const wakers = listWakers(store)
  return [...new Set(ids.map(id => wakers.find(waker => waker.id === id))
    .filter((waker): waker is NonNullable<typeof waker> => !!waker)
    .map(waker => bestRoleFor(waker))
    .filter((role): role is ProjectRoleId => !!role))]
}

/**
 * Ask the project manager model for a roster. Validation is server-side: unknown ids, duplicates and missing core
 * seats are rejected; one repair round is allowed, then the rule roster takes over with an explicit provenance.
 */
export const proposeStaffing = async (ctx: Context, store: Store, input: StaffingInput): Promise<ProjectStaffing> => {
  const text = `${input.title ?? ''} ${input.requirement}`
  const type = input.type ?? classifyRequirement(text).type
  const risk = input.risk ?? classifyRisk(text).risk
  const pinned = pinnedRoles(store, input.pinnedWakerIds)
  const prompt = promptFor(input, type, risk, pinned.length
    ? `用户指定必须上场：${pinned.map(id => `${id}（${ROLE_LIBRARY[id].name}）`).join('、')}。`
    : '')
  const preferred = preferredModels(store)[0]
  let resolved: ResolvedModel
  try {
    resolved = await resolveModel(ctx, preferred)
  } catch (error) {
    return fallbackRoster(input, type, risk, `模型不可用，回退规则名册：${error instanceof Error ? error.message : String(error)}`, pinned)
  }

  let proposal: Proposal | undefined
  let errorText = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const answer = await askModel(ctx, resolved, attempt === 0
        ? prompt
        : `${prompt}\n\n上一次输出：\n${proposal ? compactProposal(proposal) : ''}\n校验错误：${errorText}\n请只输出修正后的 JSON，不要解释。`, 6000)
      proposal = parseProposal(answer)
      checkedStaffingRoles(proposal.roles.map(role => role.id), type, risk)
      const roles = proposal.roles.filter(role => ROLE_LIBRARY[role.id])
      return {
        source: 'model',
        model: resolved.label,
        rationale: proposal.rationale || `项目经理模型按需求选了 ${roles.length} 个岗位。`,
        roles: roles.map(role => role.id),
      }
    } catch (error) {
      errorText = error instanceof Error ? error.message : String(error)
      // The first repair round only makes sense when we have a parsed shape to send back; otherwise re-ask with the
      // original prompt and the validation error, which is the useful signal for a malformed answer.
      if (!proposal && attempt === 0) proposal = undefined
    }
  }
  return fallbackRoster(input, type, risk, `模型选岗未通过校验，回退规则名册（${resolved.label}）：${errorText}`, pinned)
}

/** One-line human explanation for the intake screen. */
export const staffingSummary = (staffing: ProjectStaffing): string => staffing.source === 'model'
  ? `项目经理模型选岗：${staffing.roles.map(id => ROLE_LIBRARY[id].name).join('、')}`
  : `规则兜底：${staffing.rationale ?? ''}`
