/**
 * Role baseline evals. Each role has three representative tasks and a deterministic rubric over its versioned profile,
 * installed skill bodies and allowed tools. This is the first gate before a role may work a real ticket: it exposes
 * missing skills and over-broad permissions without spending model tokens on every run.
 */
import type { ProjectRoleId, RoleDefinition } from './projects.ts'

export interface RoleEvalCheck {
  id: 'profile' | 'skills' | 'evidence' | 'tools'
  label: string
  weight: number
  ok: boolean
  detail: string
}
export interface RoleEvalResult {
  id: string
  role: ProjectRoleId
  title: string
  prompt: string
  score: number
  threshold: number
  passed: boolean
  checks: RoleEvalCheck[]
  failureModes: string[]
}
export interface RoleBaseline {
  role: ProjectRoleId
  name: string
  version: string
  score: number
  passed: boolean
  tasks: RoleEvalResult[]
  gaps: string[]
}

interface TaskSeed {
  title: string
  prompt: string
  skills: string[]
  tools: string[]
  /** Every entry is one required observation; alternatives within an entry are separated by `|`. */
  evidence: string[]
}
const seed = (title: string, prompt: string, skills: string[], tools: string[], evidence: string[]): TaskSeed =>
  ({ title, prompt, skills, tools, evidence })

const ROLE_TASKS: Record<ProjectRoleId, TaskSeed[]> = {
  pm: [
    seed('导出功能 PRD', '把崩溃日志导出需求写成 PRD，含目标、非目标、用户场景和验收标准。', ['create-prd', 'user-stories'],
      ['read', 'write', 'web_search'], ['non-goal|非目标', 'acceptance criteria|验收标准', 'user story|用户故事']),
    seed('高风险发布前预演', '为高风险发布做 pre-mortem，列出失败模式、触发条件和缓解措施。', ['pre-mortem', 'writing-plans'],
      ['read', 'write'], ['failure mode|失败模式', 'mitigation|缓解', 'trigger|触发']),
    seed('需求拆解', '把需求拆成可执行计划，标明里程碑、依赖和负责人。', ['writing-plans', 'user-stories'],
      ['read', 'write'], ['milestone|里程碑', 'dependency|依赖', 'owner|负责人']),
  ],
  delivery: [
    seed('双周迭代排期', '排出双周迭代计划，含容量、依赖和交付承诺。', ['sprint-plan', 'writing-plans'],
      ['read', 'write'], ['sprint|迭代', 'capacity|容量', 'commitment|承诺']),
    seed('跨团队阻塞', '识别跨团队依赖与阻塞，给出升级路径。', ['sprint-plan', 'writing-plans'],
      ['read', 'write', 'send_message'], ['dependency|依赖', 'blocker|阻塞', 'escalation|升级']),
    seed('干系人周报', '给干系人写周报，说明状态、风险和下一步。', ['writing-plans', 'role-technical-writing'],
      ['read', 'write'], ['status|状态', 'risk|风险', 'next step|下一步']),
  ],
  research: [
    seed('认证方案调研', '调研两种认证方案，给出来源、权衡和推荐结论。', ['research', 'repomix-explorer'],
      ['read', 'web_search', 'web_fetch'], ['source|来源', 'trade-off|权衡', 'recommendation|推荐']),
    seed('登录链路定位', '定位登录请求的入口、调用链和关键文件。', ['repomix-explorer', 'research'],
      ['read', 'grep', 'glob'], ['entry point|入口', 'call chain|调用链', 'file|文件']),
    seed('依赖影响面', '梳理这次升级的依赖关系和影响面。', ['research', 'repomix-explorer'],
      ['read', 'grep', 'glob'], ['dependency|依赖', 'impact|影响', 'risk|风险']),
  ],
  'tech-lead': [
    seed('接口与数据流设计', '写接口契约和数据流设计，说明兼容与错误路径。', ['writing-plans', 'devops-rollout-plan'],
      ['read', 'write'], ['interface|接口', 'data flow|数据流', 'compatibility|兼容']),
    seed('任务拆解与 DRI', '把技术方案拆成任务并指定 DRI。', ['writing-plans', 'executing-plans'],
      ['read', 'write', 'send_message'], ['task|任务', 'owner|负责人', 'dri|dri']),
    seed('兼容与回滚', '评估架构变更的兼容性和回滚方案。', ['devops-rollout-plan', 'executing-plans'],
      ['read', 'write'], ['rollback|回滚', 'risk|风险', 'migration|迁移']),
  ],
  dba: [
    seed('订单表索引', '为订单查询设计索引并给出执行计划。', ['postgres', 'postgresql-code-review'],
      ['read', 'bash', 'pwsh'], ['index|索引', 'query plan|执行计划', 'scan|扫描']),
    seed('可回滚迁移', '写一个可回滚的迁移，含数据校验。', ['postgres', 'postgresql-code-review'],
      ['read', 'write', 'bash', 'pwsh'], ['migration|迁移', 'rollback|回滚', 'validation|校验']),
    seed('一致性检查', '检查订单与支付表的数据一致性。', ['postgres', 'sql-queries'],
      ['read', 'bash', 'pwsh'], ['constraint|约束', 'validation|校验', 'reconcile|对账']),
  ],
  frontend: [
    seed('响应式设置页', '实现响应式设置页，含空态、错误态和无障碍。', ['frontend-design', 'web-design-guidelines', 'ui-styling'],
      ['read', 'write', 'edit'], ['responsive|响应式', 'empty|空态', 'accessib|无障碍']),
    seed('列表渲染性能', '修列表重渲染问题并给出前后对比。', ['react-best-practices', 'frontend-design'],
      ['read', 'write', 'edit', 'bash', 'pwsh'], ['render|渲染', 'memo|memo', 'before|before']),
    seed('组件测试', '给组件补测试，先红后绿。', ['tdd', 'react-best-practices'],
      ['read', 'write', 'edit', 'bash', 'pwsh'], ['test|测试', 'fail|失败', 'pass|通过']),
  ],
  backend: [
    seed('幂等退款接口', '实现幂等退款接口，含错误处理和重试。', ['nodejs-backend', 'nodejs-backend-patterns'],
      ['read', 'write', 'edit', 'bash', 'pwsh'], ['idempot|幂等', 'error|错误', 'retry|重试']),
    seed('慢查询排查', '排查接口慢查询，给出索引或缓存方案。', ['performance-optimization', 'nodejs-backend'],
      ['read', 'bash', 'pwsh'], ['index|索引', 'latency|延迟', 'cache|缓存']),
    seed('接口契约测试', '补接口契约测试并给出证据。', ['tdd', 'nodejs-backend'],
      ['read', 'write', 'edit', 'bash', 'pwsh'], ['contract|契约', 'test|测试', 'evidence|证据']),
  ],
  mobile: [
    seed('Android 权限流程', '实现 Android 权限申请流程，覆盖拒绝和永久拒绝。', ['expo-overview', 'implement'],
      ['read', 'write', 'edit'], ['permission|权限', 'lifecycle|生命周期', 'denied|拒绝|denial']),
    seed('ANR 定位', '复现并定位一个 ANR，给出根因和修复。', ['diagnosing-bugs', 'systematic-debugging', 'expo-overview'],
      ['read', 'bash', 'pwsh'], ['anr|anr', 'trace|trace', 'root cause|根因']),
    seed('离线与重试', '实现离线状态和重试，覆盖恢复后同步。', ['expo-data-fetching', 'tdd'],
      ['read', 'write', 'edit'], ['offline|离线', 'retry|重试', 'sync|同步']),
  ],
  data: [
    seed('留存口径', '定义留存指标口径并说明边界。', ['sql-queries'],
      ['read', 'write'], ['metric|指标', 'definition|口径', 'window|窗口']),
    seed('可复算 SQL', '写可复算的留存 SQL，含 join 和去重。', ['sql-queries'],
      ['read', 'bash', 'pwsh'], ['sql|sql', 'join|join', 'dedup|去重']),
    seed('异常波动解释', '解释日活异常波动，给基线和分群。', ['sql-queries'],
      ['read', 'bash', 'pwsh'], ['baseline|基线', 'segment|分群', 'variance|波动']),
  ],
  performance: [
    seed('启动性能基线', '建立启动性能基线，含 profile 和阈值。', ['performance-optimization', 'vercel-optimize'],
      ['read', 'bash', 'pwsh'], ['baseline|基线', 'profile|profile', 'threshold|阈值']),
    seed('渲染卡顿', '定位渲染卡顿，给出帧时间和优化点。', ['performance-optimization', 'react-best-practices'],
      ['read', 'bash', 'pwsh'], ['frame|帧', 'render|渲染', 'bottleneck|瓶颈']),
    seed('优化复测', '复测优化收益，给前后数据和结论。', ['performance-optimization', 'vercel-optimize'],
      ['read', 'bash', 'pwsh'], ['before|before', 'after|after', 'improvement|提升']),
  ],
  compliance: [
    seed('个人信息清单', '做个人信息清单，说明目的、字段和保留期。', ['role-privacy-compliance', 'gdpr-compliant'],
      ['read', 'write'], ['personal data|个人信息', 'purpose|目的', 'retention|保留']),
    seed('跨境传输评估', '评估跨境传输的合法性基础和保障措施。', ['role-privacy-compliance', 'gdpr-compliant'],
      ['read', 'write', 'web_search'], ['cross-border|跨境', 'safeguard|保障', 'legal basis|合法性基础']),
    seed('泄露响应', '写数据泄露响应流程，含通知时限。', ['role-privacy-compliance', 'gdpr-compliant'],
      ['read', 'write'], ['breach|泄露', 'notification|通知', 'timeline|时限']),
  ],
  implementer: [
    seed('按方案实现', '按已评审方案实现功能并自测。', ['tdd', 'implement', 'verification-before-completion'],
      ['read', 'write', 'edit', 'bash', 'pwsh'], ['implement|实现', 'test|测试', 'verify|验证']),
    seed('可审查 diff', '产出小而可审查的 diff，说明改动边界。', ['implement', 'verification-before-completion'],
      ['read', 'write', 'edit', 'bash', 'pwsh'], ['diff|diff', 'commit|commit', 'scope|范围']),
    seed('交付前验证', '交付前跑验证并留下证据。', ['verification-before-completion', 'tdd'],
      ['read', 'bash', 'pwsh'], ['verify|验证', 'evidence|证据', 'check|检查']),
  ],
  debugger: [
    seed('随机崩溃复现', '复现随机崩溃，收集日志和触发条件。', ['diagnosing-bugs', 'systematic-debugging', 'defect-loop-standard'],
      ['read', 'bash', 'pwsh'], ['reproduce|复现', 'log|日志', 'condition|条件']),
    seed('根因定位', '用假设和实验定位根因。', ['diagnosing-bugs', 'systematic-debugging', 'orch-fix-defect'],
      ['read', 'bash', 'pwsh'], ['root cause|根因', 'hypothesis|假设', 'experiment|实验']),
    seed('修复回归验证', '验证修复没有引入回归。', ['diagnosing-bugs', 'systematic-debugging', 'module-regression'],
      ['read', 'bash', 'pwsh'], ['regression|回归', 'verify|验证', 'test|测试']),
  ],
  reviewer: [
    seed('diff 正确性审查', '审查 diff 的正确性和边界条件。', ['code-review', 'verification-before-completion'],
      ['read', 'grep'], ['diff|diff', 'correct|正确', 'edge case|边界']),
    seed('安全审查', '检查注入、越权和密钥泄露。', ['ecc-security-review', 'security-review', 'code-review'],
      ['read', 'grep', 'bash', 'pwsh'], ['injection|注入', 'permission|越权', 'secret|密钥']),
    seed('审查结论', '给 block 或 approve 的审查结论和证据。', ['code-review', 'verification-before-completion'],
      ['read', 'grep'], ['block|block', 'approve|approve', 'evidence|证据']),
  ],
  qa: [
    seed('验收用例', '按验收标准写测试用例和测试策略。', ['test-qa', 'ui-e2e-playwright'],
      ['read', 'write', 'edit'], ['acceptance|验收', 'case|用例', 'expected|预期']),
    seed('回归证据', '跑回归并留下可复现证据。', ['test-qa', 'verification-before-completion'],
      ['read', 'bash', 'pwsh'], ['regression|回归', 'evidence|证据', 'reproduce|复现']),
    seed('构建门判定', '判定构建是否通过并说明失败项。', ['test-qa', 'ui-e2e-playwright'],
      ['read', 'bash', 'pwsh'], ['pass|pass', 'fail|fail', 'block|block']),
  ],
  'ui-operator': [
    seed('浏览器走查登录', '用浏览器走查登录流程并截图。', ['ui-e2e-playwright', 'playwright-cli'],
      ['read', 'bash', 'write', 'read_image'], ['browser|浏览器', 'screenshot|截图', 'login|登录']),
    seed('视觉错位复现', '复现不同视口下的视觉错位并做基线对比。', ['ui-e2e-playwright', 'test-visual-regression'],
      ['read', 'bash', 'write', 'read_image'], ['viewport|视口', 'layout|布局', 'reproduce|复现']),
    seed('无障碍与探索式走查', '做键盘、对比度和异常路径的无障碍走查，并留下缺陷清单。', ['accessibility', 'test-exploratory'],
      ['read', 'bash', 'write', 'read_image'], ['accessib|无障碍', 'keyboard|键盘', 'defect|缺陷']),
  ],
  devops: [
    seed('灰度发布计划', '写灰度发布计划，含回滚和观测。', ['devops-rollout-plan', 'verification-before-completion'],
      ['read', 'write', 'bash', 'pwsh'], ['rollout|灰度', 'rollback|回滚', 'observe|观测']),
    seed('CI 流水线', '配置 CI 流水线，含缓存和失败门。', ['devops-rollout-plan', 'deploy-to-vercel'],
      ['read', 'write', 'bash', 'pwsh'], ['ci|ci', 'pipeline|流水线', 'cache|缓存']),
    seed('监控与回滚演练', '做监控告警和回滚演练。', ['devops-rollout-plan', 'verification-before-completion'],
      ['read', 'bash', 'pwsh'], ['monitor|监控', 'alert|告警', 'drill|演练']),
  ],
  docs: [
    seed('README 快速开始', '写 README 快速开始，含可执行示例。', ['role-technical-writing'],
      ['read', 'write', 'edit'], ['quickstart|快速开始', 'example|示例', 'run|运行']),
    seed('API 参考', '写 API 参考，含参数、返回和错误码。', ['role-technical-writing'],
      ['read', 'write', 'edit'], ['api|api', 'parameter|参数', 'error code|错误码']),
    seed('迁移指南', '写迁移指南，说明破坏性变更。', ['role-technical-writing'],
      ['read', 'write', 'edit'], ['migration|迁移', 'breaking|破坏性', 'rollback|回滚']),
  ],
  release: [
    seed('发布说明', '写发布说明，含破坏性变更和升级步骤。', ['release-notes', 'role-technical-writing'],
      ['read', 'write'], ['release notes|发布说明', 'breaking|破坏性', 'upgrade|升级']),
    seed('Go/no-go', '做 go/no-go 检查并列出证据。', ['release-notes', 'verification-before-completion'],
      ['read', 'write', 'bash', 'pwsh'], ['go/no-go|go/no-go', 'checklist|清单', 'evidence|证据']),
    seed('回滚准备', '准备回滚版本和验证步骤。', ['devops-rollout-plan', 'release-notes'],
      ['read', 'write', 'bash', 'pwsh'], ['rollback|回滚', 'version|版本', 'verify|验证']),
  ],
  ux: [
    seed('交互状态设计', '设计交互状态，覆盖空态、加载和错误。', ['ui-ux-pro-max', 'ui-ux-designer'],
      ['read', 'write'], ['state|状态', 'empty|空态', 'error|错误']),
    seed('无障碍检查', '做无障碍检查，含对比度和键盘。', ['ui-ux-designer', 'accessibility'],
      ['read', 'write'], ['accessib|无障碍', 'contrast|对比度', 'keyboard|键盘']),
    seed('设计系统维护', '维护设计 token 和组件规范。', ['design-system', 'ui-ux-pro-max'],
      ['read', 'write'], ['token', 'component|组件', 'consistent|一致']),
  ],
  security: [
    seed('威胁建模', '做威胁建模，画出信任边界和攻击面。', ['ecc-security-review', 'security-review', 'role-privacy-compliance'],
      ['read', 'write'], ['threat|威胁', 'trust boundary|信任边界', 'attack|攻击']),
    seed('权限与密钥', '检查权限模型和密钥管理。', ['ecc-security-review', 'security-review', 'role-privacy-compliance'],
      ['read', 'grep', 'bash', 'pwsh'], ['permission|权限', 'secret|密钥', 'least privilege|最小权限']),
    seed('供应链风险', '检查依赖供应链风险。', ['ecc-security-review', 'security-review'],
      ['read', 'bash', 'pwsh', 'web_search'], ['dependency|依赖', 'supply chain|供应链', 'risk|风险']),
  ],
}

const WEIGHT = { skills: 35, evidence: 30, tools: 20, profile: 15 } as const

/** Evaluate one role against its three baseline tasks. Pure and deterministic: no model call, no ticket, no token spend. */
export function evaluateRole(role: ProjectRoleId, definition: RoleDefinition, skillTexts: Record<string, string>): RoleBaseline {
  const missingProfile: string[] = []
  if (!definition.profile.version) missingProfile.push('version')
  if (definition.profile.instructions.trim().length < 40) missingProfile.push('instructions')
  if (!definition.profile.tools.length) missingProfile.push('tools')
  if (!definition.profile.knowledge.length) missingProfile.push('knowledge')
  if (!Object.keys(definition.profile.knowledgeSources ?? {}).length) missingProfile.push('knowledgeSources')
  if (!definition.profile.memory.trim()) missingProfile.push('memory')
  if (!definition.profile.memoryScopes?.working || !definition.profile.memoryScopes?.episodic
    || !definition.profile.memoryScopes?.semantic) missingProfile.push('memoryScopes')
  if (!definition.profile.budget?.maxTokens) missingProfile.push('budget')
  if (!definition.profile.permissions) missingProfile.push('permissions')
  if (!definition.profile.gateSkills.length) missingProfile.push('gateSkills')
  if (!definition.profile.evals.length) missingProfile.push('evals')
  const tasks = ROLE_TASKS[role].map((task, index): RoleEvalResult => {
    const id = `${role}-${index + 1}`
    const bodies = definition.skills.map(name => skillTexts[name] ?? '').filter(Boolean)
    const allBodies = bodies.join('\n').toLocaleLowerCase()
    const missingSkills = task.skills.filter(name => !skillTexts[name])
    const missingEvidence = task.evidence.filter(pattern => !pattern.split('|').some(part => allBodies.includes(part.toLocaleLowerCase())))
    const deniedTools = task.tools.filter(name => !definition.profile.tools.includes(name))
    const profileOk = missingProfile.length === 0 && definition.profile.evals.includes(id)
    const checks: RoleEvalCheck[] = [
      { id: 'profile', label: 'RoleProfile 完整', weight: WEIGHT.profile, ok: profileOk,
        detail: profileOk ? `v${definition.profile.version}` : `缺 ${missingProfile.join(', ') || 'eval id'}` },
      { id: 'skills', label: '技能已安装且覆盖任务', weight: WEIGHT.skills, ok: missingSkills.length === 0,
        detail: missingSkills.length ? `缺 ${missingSkills.join(', ')}` : task.skills.join(', ') },
      { id: 'evidence', label: '技能含可验证证据', weight: WEIGHT.evidence, ok: missingEvidence.length === 0,
        detail: missingEvidence.length ? `缺证据词 ${missingEvidence.join(', ')}` : `${task.evidence.length} 项命中` },
      { id: 'tools', label: '工具权限覆盖任务', weight: WEIGHT.tools, ok: deniedTools.length === 0,
        detail: deniedTools.length ? `未授权 ${deniedTools.join(', ')}` : task.tools.join(', ') },
    ]
    const score = Math.round(checks.reduce((sum, check) => sum + (check.ok ? check.weight : 0), 0))
    const failures = checks.filter(check => !check.ok).map(check => `${check.label}: ${check.detail}`)
    return { id, role, title: task.title, prompt: task.prompt, score, threshold: 80, passed: checks.every(check => check.ok), checks, failureModes: failures }
  })
  const score = Math.round(tasks.reduce((sum, task) => sum + task.score, 0) / tasks.length)
  const gaps = [...new Set(tasks.flatMap(task => task.failureModes))]
  return { role, name: definition.name, version: definition.profile.version, score, passed: tasks.every(task => task.passed), tasks, gaps }
}

/** Run all 21 roles; returns both the aggregate and every failing task so the caller can write a baseline artifact. */
export function evaluateAllRoles(library: Record<ProjectRoleId, RoleDefinition>, skillTexts: Record<string, string>): RoleBaseline[] {
  return (Object.keys(library) as ProjectRoleId[]).map(role => evaluateRole(role, library[role], skillTexts))
}
