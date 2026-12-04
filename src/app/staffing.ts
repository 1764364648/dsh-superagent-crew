/**
 * Model-led staffing proposal.
 *
 * The project manager model is the only staffing authority: it decides how many seats this project needs and which
 * named digital employee fills each seat. The server does not impose a type baseline, a core-seat list, a head-count
 * cap, a UI keyword rule or a deterministic fallback roster. It only checks facts that would make the answer unusable:
 * real role ids, real enabled employee ids, no duplicate seat or person, at least one person, every person the
 * requirement explicitly pinned, every seat backed by a work block it alone delivers, and the independent review/QA
 * seats that are the quality checks themselves. If the model cannot answer, project creation fails instead of
 * inventing a team.
 */
import type { Context } from '@deepseek-ai/cordis'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { RoleModel } from '../policy.ts'
import { KV } from '../kv.ts'
import type { Store } from './store.ts'
import type { TokenUsage } from './governance.ts'
import { assuranceWaiversFrom, checkedStaffingRoles, classifyRequirement, classifyRisk, requiredAssuranceRoles,
  ROLE_LIBRARY, type ProjectRisk, type ProjectRoleId, type ProjectStaffing, type ProjectType } from './projects.ts'
import { listWakers, type Waker } from './wakers.ts'

export interface StaffingInput {
  requirement: string
  title?: string
  type?: ProjectType
  risk?: ProjectRisk
  pinnedWakerIds?: string[]
  /**
   * True when the product brief is already written and attached to `requirement`. The product seat then already exists
   * on the project: the manager is staffing the work after the brief, not deciding whether the brief happens, so it
   * does not have to name pm again and the pm requirement is not re-imposed here.
   */
  briefed?: boolean
  /** An order the person already stated; it overrides the model's own judgment, so the model only has to honor it. */
  executionOrder?: ProjectRoleId[]
  executionOrderReason?: string
}

const TYPE_NAMES: Record<ProjectType, string> = {
  feature: '功能开发', bugfix: '缺陷修复', architecture: '架构改造', ui: '界面改造', release: '发布', security: '安全加固',
}

/**
 * Project types where the requirement alone does not settle what to build. The product seat writes that down first
 * (goal, non-goals, user scenarios, acceptance, product shape), and every later seat reads it as an input. A bugfix or a
 * release already carries its acceptance criteria, so it does not need this seat.
 */
const PRODUCT_DEFINING_TYPES: readonly ProjectType[] = ['feature', 'ui', 'architecture', 'security']

/**
 * There is no deadline on the manager's thinking. A big project deserves a long think, and the provider does not
 * impose a limit either. The only thing worth guarding is a dead stream: if no chunk of any kind arrives for this
 * long, the connection is gone rather than the model being busy, so the call is dropped and reported as a drop.
 */
const PROPOSAL_STREAM_BUDGET = { idleMs: 300_000, totalMs: 0 } as const
/** The subtraction pass reads an already compact team, so it uses the same silence guard. */
const AUDIT_STREAM_BUDGET = { idleMs: 300_000, totalMs: 0 } as const

/**
 * Output room is not our business. DeepSeek's own docs put `max_tokens` at 1–384K, and when the field is left out the
 * provider applies its own default — 8K in non-thinking mode, 64K in thinking mode, 128K at `reasoning_effort=max`. So
 * the call below passes only what the user configured for this model (via `resolveCallConfig`); with nothing
 * configured the parameter is omitted and the provider's default stands. No number is invented here.
 */

interface ProposalAssignment {
  role: ProjectRoleId
  wakerId: string
  reason: string
}

/** One thing this project must deliver, and the single seat that owns it; seats are derived from these, not the reverse. */
interface ProposalWork {
  id: string
  deliverable: string
  role: ProjectRoleId
}

interface ProposalRemoved {
  role: ProjectRoleId
  why: string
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
  /** Deliverables first: every seat must own at least one, which is why the team is this size and not another. */
  work: ProposalWork[]
  team: ProposalAssignment[]
  /** Seats the model considered and folded away, with the reason; shown so a reader can see the subtraction happened. */
  removed: ProposalRemoved[]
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

// Employees are referenced by number, not by internal id: a model that copies a `w-…` id tends to truncate it, and an
// id that does not exist would otherwise send a valid team back for repair or fail it outright.
const employeeCatalog = (roster: Waker[]): string => roster
  .map((waker, index) => `- #${index + 1}｜${waker.name}｜岗位：${waker.role}｜简介：${waker.brief || '无'}`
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
  /** What the user's own model config resolved for this call; absent means "send nothing, use the provider default". */
  maxTokens?: number
  reasoningEffort?: ReturnType<typeof ReasoningEffortId>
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
  // The user's own model config is the authority. With nothing configured the default is the cheap line
  // (DeepSeek-V4.1-Flash), and Pro only ever runs when the user pinned it themselves: name-based "pro/max/plus"
  // ranking used to quietly route every proposal to the most expensive entry.
  const model = (preferred && preferred.provider === provider ? preferred.model : undefined)
    ?? models.find(item => /flash/i.test(item.id))?.id
    ?? models[0]?.id
  if (!model) throw new Error(`模型提供商 ${provider} 没有可用模型`)
  let call: { maxTokens?: number; reasoningEffort?: ReturnType<typeof ReasoningEffortId> } = {}
  try {
    // The user's model config is the authority for output length and thinking effort; we only forward it.
    const resolved = await ctx.llm.resolveCallConfig({ provider, model })
    if (typeof resolved.maxTokens === 'number' && resolved.maxTokens > 0) call.maxTokens = resolved.maxTokens
    if (resolved.reasoningEffort) call.reasoningEffort = ReasoningEffortId(resolved.reasoningEffort)
  } catch {
    // A provider that cannot resolve a call config still runs on its own defaults; nothing is substituted here.
  }
  return { provider, model, label: `${provider}/${model}`, ...call }
}

export const STAFFING_SYSTEM_PROMPT = [
  '你是这个项目的项目经理（项目负责人），也是唯一决定项目派谁上场的人。你自己判断这个项目需要几个岗位、具体点哪几个数字员工，不套用任何固定编组、固定人数或关键词规则。',
  '你负责回答“这个项目要哪几个岗位、每个岗位由谁做、为什么”，不写代码、不替岗位做方案、不替产品定需求、不替技术定架构。',
  '编组方法：先把需求还原成这次真正要交付的结果，列出必须发生的交付物（例如澄清范围、方案、实现、验证、审查、发布材料）；每个交付物只能由一个岗位负责，然后由这些交付物推导人数，而不是先套一个团队规模。',
  '每个岗位必须独自负责至少一项交付物。写不出“去掉这个岗位，哪项交付会没人做”的岗位就不该开：同一个人能连续完成、或者本来就要读同一份上下文的相邻工作，合并成一个岗位，不拆成两个。',
  '按上下文边界切，不按岗位标签切：设计、实现和它自己的测试共用同一份上下文，能由一个人连续做完就不拆开；只有需要独立视角的验证才单开一席。拆得越碎，交接越多，上下文在交接里丢得越多。岗位是责任边界，不是人格设定，不要靠“资深/专家”的身份发言。',
  '不要凑“标准研发团队”：tech-lead、delivery、devops、release、docs 这些岗位只有在需求里确实存在对应的、无法由已选岗位兼做的独立工作时才设。没有上线或发布动作就不设 release；不改流水线、部署配置、监控就不设 devops；没有跨岗位任务拆解就不设 tech-lead；没有跨岗位排期或对外协调就不设 delivery；没有独立的文档交付物就不设 docs。',
  '产品定义岗是例外：功能（feature）、界面（ui）、架构（architecture）、安全（security）这类需求，光看一句话说不清“做成什么样”，必须先有产品经理 role=pm 定出规格——用户场景、目标、非目标、验收标准和产品形态；这份规格是调研、技术方案和实现的输入，所以 pm 排在它们前面、由它的规格推出人数。只有缺陷修复（bugfix）和发布（release）这类验收标准已经写死的需求，才可以不设 pm。技术实现路径归 tech-lead 和实现岗，pm 不替他们定技术方案。',
  '门禁按岗位动态生成：没有开某个岗位，对应的那张门自动豁免，不会因此卡住项目。所以不要为了“流程看起来完整”而补岗位。',
  '人数判断：项目范围越大、交付物越多、可并行的独立工作越多、风险或验收要求越高，通常需要越多岗位；范围小、工作强依赖、一个人能连续完成时，就少点人，最后由这些事实推导人数。没有默认团队规模，没有按项目类型规定的核心工序，也没有人数上限。但除非用户明确说不需要，独立代码审查 role=reviewer 和 QA role=qa 是质量门本身，必须各有一个岗位，不能合并、不能省略。',
  '点名原则：每个岗位只能点一个人；同一个人不能同时占两个岗位；只能点员工名单里已启用的人；只能使用岗位库里的岗位 id；用户点名必须上场的人不能漏掉。这些是让点名结果能落地的基本完整性，不是固定编组。',
  '职责怎么切由你判断：实现工作可以合并、可以拆分；但除非用户明确说不需要，独立代码审查和 QA 必须由不同的人承担，不能由实现者自审或自证。安全岗不按项目风险硬塞：需求里确实有独立的安全交付（威胁建模、加固方案、渗透验证、审计与密钥治理等）才设，没有就让实现者按安全规范做；发布岗是否需要同样由你根据发布范围判断。',
  '实现顺序由你负责判断，也必须由你给出一条理由：如果用户明确说先前端后后端，就按用户说的顺序；用户没有明确说时，你自己判断先做哪一个实现岗位，并明确说明为什么它必须在前。不要留空，不要套用“后端天然在前”，也不要因为岗位名称顺手排。',
  '最后做一次减法：对着每个岗位问“去掉它，哪项交付会缺位”；能由别人连续做完的，就合并到那个人并把理由写进 removed。',
  '需求没有写清的地方按最小范围假设，并在 rationale 标注；不要编造人数、工期、预算、员工或岗位。只输出 JSON，不要 Markdown 代码块。',
  '答案写短：rationale 一句话说完（不超过 100 字），orderReason 不超过 60 字，removed 每条不超过 30 字，不要复述需求原文、不要写前言后记。思考可以长，答案要短。',
].join('\n')

const reasonText = (reason: { failure: { message: string } }): string => reason.failure.message

interface CallResult {
  text: string
  usage: Partial<TokenUsage>
}

const askModel = async (ctx: Context, resolved: ResolvedModel, prompt: string,
  budget: { idleMs: number; totalMs: number }): Promise<CallResult> => {
  let text = ''
  let reasoning = ''
  let usage: Partial<TokenUsage> | undefined
  let reason = 'stream-ended'
  let stopped = ''
  const controller = new AbortController()
  let idle: NodeJS.Timeout | undefined
  const arm = (): void => {
    if (idle) clearTimeout(idle)
    idle = setTimeout(() => { stopped = 'idle'; controller.abort() }, budget.idleMs)
  }
  // No total deadline: thinking time is the model's working time. A configured ceiling of 0 means "never".
  const total = budget.totalMs > 0
    ? setTimeout(() => { stopped = 'total'; controller.abort() }, budget.totalMs)
    : undefined
  const started = Date.now()
  let firstChunkAt = 0
  let firstTextAt = 0
  arm()
  try {
    const chunks = ctx.llm.stream({
      provider: resolved.provider,
      model: resolved.model,
      system: STAFFING_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      // Only what the user configured. Omitted when they configured nothing, so the provider applies its own default.
      ...(resolved.maxTokens ? { maxTokens: resolved.maxTokens } : {}),
      ...(resolved.reasoningEffort ? { reasoningEffort: resolved.reasoningEffort } : {}),
      temperature: 0.1,
      signal: controller.signal,
    })
    for await (const chunk of chunks) {
      if (!firstChunkAt) firstChunkAt = Date.now() - started
      arm()
      if (chunk.type === 'usage') usage = chunk.usage
      if (chunk.type === 'text-delta') { text += chunk.text; if (!firstTextAt) firstTextAt = Date.now() - started }
      if (chunk.type === 'reasoning-delta') reasoning += chunk.text
      if (chunk.type === 'finish') {
        reason = chunk.reason.kind
        if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
          // Surface the drop as a drop: the provider's own "request aborted" text reads like a model fault and hides
          // that the stream went silent, which is the detail needed to tell a dead connection from a slow answer.
          throw new Error(stopped
            ? `项目经理模型连续 ${Math.round(budget.idleMs / 1000)} 秒没有任何输出，判定连接已断：`
              + `${reasonText(chunk.reason)}（已收到 ${text.length} 字答案、${reasoning.length} 字思考）`
            : `模型调用失败：${reasonText(chunk.reason)}`)
        }
        if (chunk.reason.kind === 'max-tokens') throw new Error(`模型输出在 ${text.length} 字答案、`
          + `${reasoning.length} 字思考后被输出上限截断`
          + `${resolved.maxTokens ? `（你给这个模型设的 maxTokens=${resolved.maxTokens}）` : '（模型厂商自己的默认上限）'}`)
      }
    }
  } finally {
    if (idle) clearTimeout(idle)
    if (total) clearTimeout(total)
    // Logging is observability only; a context without a logger must not turn into a staffing failure.
    try {
      ctx.logger?.info('staffing model call: %s maxTokens=%s ttft=%sms firstText=%sms reasoning=%s chars text=%s chars in=%s out=%s total=%sms reason=%s',
        resolved.label, resolved.maxTokens ?? 'provider-default', firstChunkAt, firstTextAt, reasoning.length,
        text.length, usage?.inputTokens ?? '?', usage?.outputTokens ?? '?', Date.now() - started, reason)
    } catch { /* ignore */ }
  }
  return { text: text.trim(), usage: usage ?? {} }
}

/**
 * One call, no wrapper and no invented ceiling. Output length and thinking effort come from the user's model config
 * (forwarded verbatim by {@link resolveModel}); when the user configured nothing, the field is not sent at all.
 */

const extractJson = (text: string): unknown => {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型没有输出 JSON 对象')
  return JSON.parse(text.slice(start, end + 1))
}

const parseProposal = (text: string): Proposal => {
  const raw = extractJson(text) as {
    work?: unknown; deliverables?: unknown; team?: unknown; assignments?: unknown; removed?: unknown; merged?: unknown
    rationale?: unknown; order?: unknown; orderReason?: unknown; order_reason?: unknown
  }
  const entries = Array.isArray(raw.team) ? raw.team : Array.isArray(raw.assignments) ? raw.assignments : undefined
  if (!entries) throw new Error('JSON 缺少 team 数组（每个岗位必须包含 role 和 wakerId）')
  const workRaw = Array.isArray(raw.work) ? raw.work : Array.isArray(raw.deliverables) ? raw.deliverables : undefined
  if (!workRaw) throw new Error('JSON 缺少 work 数组（先列出这次要交付的工作块，再据此定岗）')
  const work = workRaw.map((entry, index): ProposalWork => {
    if (!entry || typeof entry !== 'object') throw new Error(`work[${index}] 不是对象`)
    const record = entry as { id?: unknown; deliverable?: unknown; role?: unknown }
    if (typeof record.deliverable !== 'string' || !record.deliverable.trim())
      throw new Error(`work[${index}] 缺少 deliverable：每个工作块必须写清要交付什么`)
    if (typeof record.role !== 'string' || !record.role.trim())
      throw new Error(`work[${index}] 缺少 role：每个工作块必须写明由哪个岗位负责`)
    return { id: typeof record.id === 'string' && record.id.trim() ? record.id.trim() : `w${index + 1}`,
      deliverable: record.deliverable.trim(), role: record.role.trim() as ProjectRoleId }
  })
  const team = entries.map((entry, index): ProposalAssignment => {
    if (!entry || typeof entry !== 'object') throw new Error(`team[${index}] 不是对象`)
    const record = entry as { role?: unknown; wakerId?: unknown; reason?: unknown }
    if (typeof record.role !== 'string' || !record.role.trim()) throw new Error(`team[${index}] 缺少 role`)
    if (typeof record.wakerId !== 'string' || !record.wakerId.trim()) throw new Error(`team[${index}] 缺少 wakerId`)
    return { role: record.role.trim() as ProjectRoleId, wakerId: record.wakerId.trim(),
      reason: typeof record.reason === 'string' ? record.reason.trim() : '' }
  })
  const removedRaw = Array.isArray(raw.removed) ? raw.removed : Array.isArray(raw.merged) ? raw.merged : []
  const removed = removedRaw.map((entry, index): ProposalRemoved => {
    if (!entry || typeof entry !== 'object') throw new Error(`removed[${index}] 不是对象`)
    const record = entry as { role?: unknown; why?: unknown; reason?: unknown }
    if (typeof record.role !== 'string' || !record.role.trim()) throw new Error(`removed[${index}] 缺少 role`)
    const why = typeof record.why === 'string' ? record.why.trim()
      : typeof record.reason === 'string' ? record.reason.trim() : ''
    if (!why) throw new Error(`removed[${index}] 缺少 why：合并掉的岗位要写清并到了哪个岗位`)
    return { role: record.role.trim() as ProjectRoleId, why }
  })
  const order = Array.isArray(raw.order)
    ? raw.order.map((role, index) => {
      if (typeof role !== 'string' || !role.trim()) throw new Error(`order[${index}] 不是岗位 id`)
      return role.trim() as ProjectRoleId
    }) : []
  const orderReason = typeof raw.orderReason === 'string' ? raw.orderReason.trim()
    : typeof raw.order_reason === 'string' ? raw.order_reason.trim() : ''
  return { work, team, removed, rationale: typeof raw.rationale === 'string' ? raw.rationale.trim() : '', order, orderReason }
}

const compactProposal = (proposal: Proposal): string => JSON.stringify({
  work: proposal.work.map(entry => ({ deliverable: entry.deliverable, role: entry.role })),
  team: proposal.team.map(entry => ({ role: entry.role, wakerId: entry.wakerId, reason: entry.reason })),
  ...(proposal.removed.length ? { removed: proposal.removed } : {}),
  ...(proposal.order.length ? { order: proposal.order } : {}),
  ...(proposal.orderReason ? { orderReason: proposal.orderReason } : {}),
  rationale: proposal.rationale,
})

const promptFor = (input: StaffingInput, type: ProjectType, risk: ProjectRisk, roster: Waker[], pinned: Waker[]): string => [
  `需求：${input.title ? `${input.title}\n` : ''}${input.requirement}`,
  '',
  `项目类型参考：${TYPE_NAMES[type]}；风险参考：${risk === 'high' ? '高' : risk === 'medium' ? '中' : '低'}。这两个只是背景，不限制你选哪些岗位、选几个人。`,
  '现在由你决定：这个项目要开几个岗位，每个岗位具体点哪一个已启用的数字员工。人数和其余岗位由你决定，没有默认人数。',
  '先列工作块，再定岗位：把这次真正要交付的东西逐条列出来（每条写清交付物和负责岗位），岗位必须能从这些工作块推出来；一个岗位负责不了任何独立交付物的，就不要开这个岗位。',
  '切分按上下文边界，不按岗位标签：同一个功能的设计、实现和它自己的测试共用一份上下文，一个人能连续做完就不要拆给第二个席位，交接越多上下文丢得越多；只有需要独立视角的验证（审查、QA）才单独开一席。反过来，领域或工具不同、互相不需要对方上下文的（前端后端契约已定、iOS 与 Android、数据迁移与页面改造），才拆成两个席位并行。',
  '不要凑标准团队：没有上线/发布动作就不设 release；没有改流水线、部署配置、监控就不设 devops；没有跨岗位任务拆解就不设 tech-lead；没有独立文档交付物就不设 docs。门禁按岗位动态生成，缺岗不会卡住项目，不要为了“流程完整”补岗。交付经理（delivery）例外，见下条。',
  input.briefed
    ? '这是第二阶段：产品经理已经交付了方案（见需求里的方案要点），它已经在队里并会留任，pm 岗位由系统保留，你不要再点 pm、也不用为它编工作块。现在只按方案把后续工作编组：谁排期、谁设计、谁实现、谁独立审查、谁做 QA。'
    : '产品定义岗是例外：功能、界面、架构、安全这类要先想清楚“做成什么样”的需求，必须有产品经理（pm）先出规格——用户场景、目标、非目标、验收标准和产品形态；这份规格是调研、技术方案和实现的输入，所以 pm 排在它们前面。只有缺陷修复、发布这类验收标准已经写死的需求，才可以不设 pm。技术实现路径归 tech-lead 和实现岗，pm 不替他们定技术方案。',
  input.briefed
    ? '第二阶段必须有一个交付经理（delivery）岗，不能省略、不能并给 tech-lead：产品方案只说明做成了什么，谁来排里程碑、依赖、先后顺序和每个门的负责人还没人管。它必须独领一个工作块（交付计划：里程碑、依赖、风险、升级路径、各门负责人），排在技术方案之前，是后面所有座位的计划来源；它不替 pm 定需求，也不替 tech-lead 定技术方案。'
    : '',
  '检查岗规则：默认独立代码审查（reviewer）和 QA 必须各有一个岗位；高风险或安全项目默认还必须有 security。只有用户明确说不需要某个检查岗时，才允许不安排该岗位；模型不能自行省略。这不是固定编组，你仍然决定由谁担任。',
  ...(assuranceWaiversFrom(input.requirement).length
    ? [`用户已明确说明这些检查岗不需要上场：${assuranceWaiversFrom(input.requirement).map(role => ROLE_LIBRARY[role].name).join('、')}。这些岗位可以不安排，其余岗位仍由你判断。`]
    : []),
  pinned.length
    ? `用户点名必须上场：${pinned.map(waker => waker.name).join('、')}。请把他们放进团队，并为他们各选一个合适岗位。`
    : '用户没有指定必须上场的员工。',
  input.executionOrder?.length
    ? `用户已经明确要求实现顺序：${input.executionOrder.map(role => `${ROLE_LIBRARY[role].name}（${role}）`).join(' → ')}。order 必须完全等于这个顺序，不要再按你的判断改；orderReason 照用户的话写${input.executionOrderReason ? `：${input.executionOrderReason}` : '，用户没给理由时写“用户指定”'}。`
    : '用户没有明确指定实现顺序；如果出现两个以上实现岗位，由你自己判断先后并给出 orderReason。',
  '',
  '可点名的员工名单（wakerId 就填行首的编号数字，例如 #7 填 "7"；不要自己拼 id）：',
  employeeCatalog(roster),
  '',
  '可选岗位库（只能选这些 role id）：',
  roleCatalog(),
  '',
  '输出要求：',
  '1. work 里的每个工作块都要有 deliverable（交付什么）和 role（哪个岗位负责）；每个岗位至少要认领一个工作块，认领不到就不要开这个岗位。',
  '2. 默认 reviewer 和 qa 必须各占一个岗位，缺一个都会被退回；用户已明确豁免的检查岗除外。第二阶段还必须有一个 delivery 岗，同样不能缺。',
  '3. 每个岗位点一个人；同一个人不能占两个岗位；不要重复岗位。',
  '4. 用户点名的人必须出现在 team 里。',
  '5. 如果团队里有两个以上会改代码/产出的实现岗位（例如 frontend、backend、mobile、implementer、data），你必须在 order 数组里给出先后顺序，并用 orderReason 说明为什么这样排；只有一个实现岗位时 order 为 []、orderReason 为空字符串。',
  '6. 用户明确说了先后时，order 必须照用户说的排；用户没有明确说时，由你自己判断，但 orderReason 必须写出真实依据（谁的产出是谁的输入、先打通哪条链路等），不能写“按惯例”或“岗位通常如此”。',
  '7. removed 写你考虑过又合并掉的岗位和并入对象；没有就输出 []。',
  '8. rationale 用一两句话说明人数和分工；实现顺序的理由放在 orderReason，不要只写在 rationale 里。',
  '',
  '只输出这个 JSON 结构：',
  '{"work":[{"deliverable":"可导出的审计报告","role":"implementer"}],"team":[{"role":"implementer","wakerId":"7","reason":"这个人独自负责报告导出"}],"removed":[],"order":[],"orderReason":"","rationale":"一句话说明人数与分工"}',
].join('\n')

const auditPrompt = (proposal: Proposal, input: StaffingInput): string => [
  '下面是项目经理刚才的编组。现在只做减法，不要再加岗位。',
  '',
  `需求：${input.title ? `${input.title}\n` : ''}${input.requirement}`,
  '',
  `当前工作块：\n${proposal.work.map(entry => `- ${entry.role}：${entry.deliverable}`).join('\n')}`,
  `当前岗位：\n${proposal.team.map(entry => `- ${entry.role}（${entry.wakerId}）：${entry.reason || '未说明'}`).join('\n')}`,
  '',
  '逐岗检查：如果去掉这个岗位，哪一条交付物会没人做？',
  '- 如果答案是“另一名岗位可以连续做完”，就把它合并过去，不要为了岗位数量或流程完整保留它。',
  '- 如果某岗位的工作块其实可以由同一人一次性完成，也合并。',
  '- reviewer 和 qa 是质量门，除非用户明确豁免，不能删除；高风险或安全项目的 security 同理。',
  ...(input.briefed ? ['- delivery 是第二阶段的计划来源，不能删除、不能并给 tech-lead；它必须继续独领交付计划那一块。'] : []),
  '- 合并后团队人数必须等于剩下的岗位数，每个岗位仍要认领至少一个工作块。',
  '',
  '输出同样结构的 JSON（work / team / removed / order / orderReason / rationale）：work 只保留合并后仍然存在的交付物；removed 里逐条写被合并掉的岗位并到了谁、为什么。order 和 orderReason 若实现岗位顺序不变可以照抄。只输出 JSON。',
].join('\n')

/**
 * The roster is referenced by number, so a valid answer never depends on the model reproducing an internal id. A
 * literal `w-…` id or an exact name is still accepted so older answers and pinned employees resolve the same way.
 */
const resolveEmployee = (roster: Waker[], reference: string): Waker | undefined => {
  const ref = reference.trim()
  const numbered = /^#?(\d{1,3})$/.exec(ref)
  if (numbered) return roster[Number(numbered[1]) - 1]
  return roster.find(candidate => candidate.id === ref || candidate.name === ref)
}

const checkedProposal = (proposal: Proposal, roster: Waker[], pinnedIds: string[], type: ProjectType, risk: ProjectRisk,
  statedOrder: readonly ProjectRoleId[] = [], waivers: readonly ProjectRoleId[] = [], briefed = false):
  { roles: ProjectRoleId[]; assignments: { role: ProjectRoleId; wakerId: string }[]; work: ProposalWork[]
    removed: ProposalRemoved[]; order: ProjectRoleId[]; orderReason: string } => {
  if (!proposal.team.length) throw new Error('team 为空：项目经理模型没有点名任何员工')
  const roles = checkedStaffingRoles(proposal.team.map(entry => entry.role))
  const missingAssurance = requiredAssuranceRoles(risk, type, waivers).filter(role => !roles.includes(role))
  if (missingAssurance.length) {
    throw new Error(`缺少独立检查岗位：${missingAssurance.map(role => ROLE_LIBRARY[role].name).join('、')}；`
      + '默认必须保留独立审查和 QA。只有用户明确说不需要某个检查岗时才能豁免')
  }
  // The product seat cannot be skipped on work whose "what to build" is still open: without it the head-count is
  // guessed from a raw requirement, and every downstream seat reads a spec that was never written. Once the brief is
  // already attached, that seat has done its job — the product manager stays on the project, but the model is not asked
  // to name it again.
  if (!briefed && PRODUCT_DEFINING_TYPES.includes(type) && !roles.includes('pm')) {
    throw new Error(`${TYPE_NAMES[type]}需求缺产品经理（pm）：先由产品经理定用户场景、目标、非目标、验收标准和产品形态，`
      + '再按这份规格推人数、定实现顺序；只有缺陷修复和发布这类验收标准已写死的需求可以不设产品经理')
  }
  // The plan the brief feeds is the delivery manager's own deliverable. Leaving it out makes the project-manager
  // model's answer a bare head-count and hands the schedule to whoever designs the code, so the second stage requires
  // the seat instead of trusting a subtraction pass to keep it.
  if (briefed && !roles.includes('delivery')) {
    throw new Error('第二阶段缺交付经理（delivery）：产品方案之后必须有人把里程碑、依赖、先后顺序和各门负责人排出来，'
      + '这个岗位不能省略、不能并给技术负责人；请为它写一个交付计划的工作块并点名一位员工')
  }
  const work = proposal.work.map(entry => ({ ...entry, role: checkedStaffingRoles([entry.role])[0]! }))
  if (!work.length) throw new Error('work 为空：没有交付物就不能推人数，先列工作块再定岗')
  for (const entry of work) {
    if (entry.deliverable.length < 4) throw new Error(`工作块「${entry.deliverable}」写得太笼统：要写清交付什么`)
    if (!roles.includes(entry.role))
      throw new Error(`工作块的负责岗位 ${entry.role} 不在团队里：每个工作块都必须由团队内岗位认领`)
  }
  // A seat with no deliverable of its own is head-count padding. This is the one structural check that keeps the team
  // derived from work instead of a pasted roster; it does not cap the number of seats.
  for (const role of roles) {
    if (!work.some(entry => entry.role === role))
      throw new Error(`岗位「${ROLE_LIBRARY[role].name}」没有对应工作块：写不出它独自交付什么，就不要开这个岗位，`
        + '把工作合并给能连续完成的现有岗位')
  }
  const assignedRoles = new Set<ProjectRoleId>()
  const assignedIds = new Set<string>()
  const assignments: { role: ProjectRoleId; wakerId: string }[] = []
  for (const entry of proposal.team) {
    if (assignedRoles.has(entry.role)) throw new Error(`同一岗位被点名两次：${entry.role}`)
    const waker = resolveEmployee(roster, entry.wakerId)
    if (!waker) throw new Error(`点名的员工不在名单里：${entry.wakerId}（请填员工名单行首的编号）`)
    if (assignedIds.has(waker.id)) throw new Error(`同一个数字员工被派进两个岗位：${waker.name}`)
    assignedRoles.add(entry.role)
    assignedIds.add(waker.id)
    assignments.push({ role: entry.role, wakerId: waker.id })
  }
  for (const id of pinnedIds) {
    if (!assignedIds.has(id)) throw new Error(`用户指定上场的员工没有被点名：${id}`)
  }
  const removed = proposal.removed.filter(entry => !roles.includes(entry.role))
    .map(entry => ({ role: entry.role, why: entry.why }))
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
  return { roles, assignments, work, removed, order: declared, orderReason }
}

/**
 * Ask the project manager model to name the seats and the employees, then make it subtract once more: any seat whose
 * deliverable another seat can complete is folded away before the team is accepted. One repair round is allowed for a
 * malformed or invalid answer, and the first valid answer is kept if the subtraction pass itself comes back invalid.
 * There is no rule roster fallback: if both answers fail, throw so project creation stops.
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
  const waivers = assuranceWaiversFrom(input.requirement)
  const toStaffing = (checked: ReturnType<typeof checkedProposal>, rationale: string): ProjectStaffing => {
    const effectiveReason = input.executionOrder?.length
      ? (input.executionOrderReason?.trim() || '用户指定') : checked.orderReason
    return {
      source: 'model',
      model: resolved.label,
      rationale,
      roles: checked.roles,
      assignments: checked.assignments,
      ...(checked.work.length ? { work: checked.work.map(entry => ({ deliverable: entry.deliverable, role: entry.role })) } : {}),
      ...(checked.removed.length ? { removed: checked.removed } : {}),
      ...(checked.order.length ? { executionOrder: checked.order } : {}),
      ...(effectiveReason ? { executionOrderReason: effectiveReason } : {}),
    }
  }

  let proposal: Proposal | undefined
  let errorText = ''
  const spend: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0,
    updatedAt: '' }
  const meter = (usage: Partial<TokenUsage>): void => {
    spend.inputTokens += usage.inputTokens ?? 0
    spend.outputTokens += usage.outputTokens ?? 0
    spend.cacheReadTokens += usage.cacheReadTokens ?? 0
    spend.cacheWriteTokens += usage.cacheWriteTokens ?? 0
    spend.totalTokens += usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)
  }
  try {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const answer = await askModel(ctx, resolved, attempt === 0
        ? prompt
        : `${prompt}\n\n上一次输出：\n${proposal ? compactProposal(proposal) : ''}\n校验错误：${errorText}\n请只输出修正后的 JSON，不要解释。`, PROPOSAL_STREAM_BUDGET)
      meter(answer.usage)
      proposal = parseProposal(answer.text)
      const checked = checkedProposal(proposal, roster, pinned.map(waker => waker.id), type, risk, input.executionOrder,
        waivers, input.briefed)
      const baseRationale = proposal.rationale || `按 ${checked.work.length} 项交付工作编组 ${checked.roles.length} 个岗位。`
      let finalChecked = checked
      let finalProposal = proposal
      let rationale = baseRationale
      try {
        const auditCall = await askModel(ctx, resolved, auditPrompt(proposal, input), AUDIT_STREAM_BUDGET)
        meter(auditCall.usage)
        const audit = parseProposal(auditCall.text)
        const audited = checkedProposal(audit, roster, pinned.map(waker => waker.id), type, risk, input.executionOrder,
          waivers, input.briefed)
        finalChecked = audited
        finalProposal = audit
        rationale = audit.rationale || baseRationale
      } catch {
        // The subtraction pass is a second opinion, not the authority: a malformed audit keeps the valid first answer.
      }
      return toStaffing(finalChecked, `${rationale}${finalProposal.removed.length
        ? `（合并掉 ${finalProposal.removed.map(entry => ROLE_LIBRARY[entry.role].name).join('、')}）` : ''}`)
    } catch (error) {
      errorText = error instanceof Error ? error.message : String(error)
      // A malformed answer still gets a second chance, but no deterministic roster is invented on failure.
      if (!proposal && attempt === 0) proposal = undefined
    }
  }
  throw new Error(`项目经理模型两次都没有给出可用的点名（${resolved.label}）：${errorText}`)
  } finally {
    // Every token this screen spends has to be visible somewhere, including the runs that failed.
    if (spend.totalTokens) {
      spend.updatedAt = new Date().toISOString()
      bumpUsage(store, spend)
    }
  }
}

/**
 * Staffing runs outside any ticket, so nothing recorded it before: the cost page showed zero while the provider bill
 * moved. Two buckets, the same shape the governance page already reads.
 */
const bumpUsage = (store: Store, delta: TokenUsage): void => {
  const add = (base: TokenUsage | undefined): TokenUsage => ({
    inputTokens: (base?.inputTokens ?? 0) + delta.inputTokens,
    outputTokens: (base?.outputTokens ?? 0) + delta.outputTokens,
    cacheReadTokens: (base?.cacheReadTokens ?? 0) + delta.cacheReadTokens,
    cacheWriteTokens: (base?.cacheWriteTokens ?? 0) + delta.cacheWriteTokens,
    totalTokens: (base?.totalTokens ?? 0) + delta.totalTokens,
    updatedAt: delta.updatedAt,
  })
  store.set(KV.governance.staffing, add(store.get(KV.governance.staffing)))
  store.set(KV.governance.month, add(store.get(KV.governance.month)))
}

/** One-line human explanation for the intake screen. */
export const staffingSummary = (staffing: ProjectStaffing): string =>
  `项目经理模型点名 ${staffing.roles.length} 个岗位：${staffing.roles.map(id => ROLE_LIBRARY[id].name).join('、')}`
