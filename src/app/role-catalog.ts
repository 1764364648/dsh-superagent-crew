/**
 * Role catalog: the role-to-skill bindings, the charters, the per-role handoff contract, and the command/path policy
 * tables. Kept out of projects.ts (which owns intake, planning and gates) so a roster edit and a DAG edit stop
 * colliding in the same file; projects.ts re-exports the names it used to own.
 */
import type { ProjectRoleId, RoleDefinition } from './projects.ts'

/**
 * Role-to-skill bindings. Names must match a directory under the active `<DSH_HOME>/skills`; the workforce view and the
 * worker prompt expose the same list, and `ensureProjectWorkforce` writes it into the employee profile instead of
 * leaving it empty.
 * The selection favors packages with public install/star evidence (TDD, frontend-design, React best practices, web design
 * guidelines) and official reference packs (security-review, gdpr-compliant, postgres, sql-queries, devops-rollout-plan).
 */
export const ROLE_SKILLS: Record<ProjectRoleId, string[]> = {
  pm: ['create-prd', 'user-stories', 'pre-mortem', 'writing-plans', 'role-planning-evidence'],
  delivery: ['sprint-plan', 'writing-plans', 'role-technical-writing', 'role-planning-evidence'],
  research: ['research', 'repomix-explorer', 'role-planning-evidence'],
  'tech-lead': ['writing-plans', 'executing-plans', 'devops-rollout-plan', 'pre-mortem', 'role-planning-evidence'],
  dba: ['postgres', 'postgresql-code-review', 'performance-optimization', 'devops-rollout-plan', 'role-engineering-evidence'],
  frontend: ['frontend-task-router', 'frontend-design', 'design-taste-frontend', 'web-design-guidelines',
    'frontend-ui-engineering', 'ui-styling', 'react-best-practices', 'shadcn', 'design-system', 'dashboard-design',
    'interface-design', 'ui-craft-dense-dashboard', 'kpi-dashboard-design', 'build-dashboard',
    'improve-ui', 'redesign-existing-projects', 'ui-craft', 'emil-design-eng',
    'impeccable', 'baseline-ui', 'vercel-react-best-practices', 'vercel-composition-patterns', 'tdd', 'verification-before-completion',
    'ant-design', 'antd', 'design-critique',
    'fixing-accessibility', 'fixing-metadata', 'fixing-motion-performance', 'performance-optimization', 'react-patterns',
    'react-view-transitions', 'redesign-skill', 'shadcn-ui', 'tailwind-theme-builder', 'ui-ux-pro-max',
    'vercel-optimize', 'web-artifacts-builder'],
  backend: ['nodejs-backend', 'nodejs-backend-patterns', 'performance-optimization', 'devops-rollout-plan', 'tdd', 'verification-before-completion', 'role-engineering-evidence'],
  mobile: ['expo-overview', 'expo-router', 'expo-project-structure', 'expo-web-to-native', 'expo-dom',
    'animation-designer', 'diagnosing-bugs', 'systematic-debugging', 'code-review',
    'expo-ui', 'expo-animation',
    'android-adaptive-ui', 'tdd', 'implement', 'verification-before-completion', 'role-engineering-evidence',
    'expo-app-clip', 'expo-brownfield', 'expo-data-fetching', 'expo-dev-client', 'expo-examples', 'expo-module', 'expo-upgrade',
    'eas-app-stores', 'eas-hosting', 'eas-observe', 'eas-simulator', 'eas-update', 'eas-update-insights', 'eas-workflows',
    'adaptive', 'android-for-cars-parked-apps', 'display-glasses-with-jetpack-compose-glimmer', 'edge-to-edge',
    'glance-appwidget-updates-and-memory', 'glance-canonical-layouts', 'ink-app-builder', 'ink-custom-brush-builder',
    'jetpack-compose-performance', 'leanback-to-compose-tv-migration', 'migrate-xml-views-to-jetpack-compose',
    'navigation-3', 'navigation-event', 'wear-compose-m3', 'wear-widgets'],
  data: ['sql-queries', 'postgres', 'kpi-dashboard-design', 'performance-optimization', 'role-engineering-evidence'],
  performance: ['performance-optimization', 'vercel-optimize', 'react-best-practices', 'core-web-vitals', 'baseline-ui', 'role-engineering-evidence'],
  compliance: ['role-privacy-compliance', 'gdpr-compliant', 'role-assurance-evidence'],
  implementer: ['tdd', 'implement', 'verification-before-completion', 'defect-loop-standard', 'module-regression', 'requesting-code-review', 'role-engineering-evidence'],
  debugger: ['diagnosing-bugs', 'systematic-debugging', 'tdd', 'defect-loop-standard', 'orch-fix-defect', 'module-regression', 'role-engineering-evidence'],
  reviewer: ['code-review', 'ecc-security-review', 'security-review', 'pre-mortem', 'verification-before-completion', 'defect-loop-standard', 'receiving-code-review', 'verification-loop', 'role-assurance-evidence'],
  qa: ['adversarial-verify', 'ui-e2e-playwright', 'playwright-cli', 'test-qa', 'test-exploratory', 'test-visual-regression', 'accessibility',
    'verification-before-completion', 'defect-loop-standard', 'verification-loop', 'module-regression', 'role-assurance-evidence'],
  'ui-operator': ['ui-e2e-playwright', 'playwright-cli', 'desktop-app-verification', 'test-visual-regression',
    'test-exploratory', 'accessibility', 'verification-before-completion', 'role-assurance-evidence'],
  devops: ['devops-rollout-plan', 'deploy-to-vercel', 'verification-before-completion', 'role-assurance-evidence'],
  docs: ['role-technical-writing'],
  release: ['release-notes', 'devops-rollout-plan', 'verification-before-completion', 'role-technical-writing'],
  ux: ['ui-ux-pro-max', 'ui-ux-designer', 'design-system', 'dashboard-design', 'interface-design',
    'design-critique', 'mobile-ux-optimizer', 'design-mobile-first', 'motion-design', 'animation-designer',
    'banner-design', 'brand', 'brand-guidelines', 'canvas-design', 'theme-factory', 'accessibility'],
  security: ['ecc-security-review', 'security-review', 'role-privacy-compliance', 'pre-mortem', 'role-assurance-evidence'],
}

/**
 * Skills that older profile versions bound to a role but that no longer belong to that job. Backfill removes these from
 * non-customised employees so a role correction actually reaches existing seats instead of only new hires.
 */
export const RETIRED_ROLE_SKILLS: Partial<Record<ProjectRoleId, string[]>> = {
  'ui-operator': ['webapp-testing', 'frontend-design', 'ui-ux-pro-max', 'frontend-task-router', 'impeccable',
    'baseline-ui', 'ui-craft', 'emil-design-eng', 'fixing-accessibility', 'design-critique'],
  qa: ['webapp-testing', 'tdd', 'test-driven-development', 'user-stories'],
  frontend: ['mobile-ux-optimizer', 'design-mobile-first', 'expo-native-ui', 'expo-design-system', 'android-adaptive-ui',
    'motion-design', 'animation-designer', 'vercel-react-view-transitions', 'banner-design', 'brand', 'brand-guidelines',
    'canvas-design', 'design', 'theme-factory'],
  mobile: ['frontend-task-router', 'frontend-ui-engineering', 'mobile-ux-optimizer', 'design-mobile-first',
    'expo-native-ui', 'expo-design-system', 'ui-ux-designer', 'ui-ux-pro-max'],
  ux: ['frontend-task-router', 'ui-craft', 'emil-design-eng', 'impeccable', 'baseline-ui', 'design',
    'frontend-design', 'fixing-accessibility'],
  'tech-lead': [],
  research: [],
  devops: ['kpi-dashboard-design'],
  performance: ['kpi-dashboard-design'],
}

/** One process-node skill per role, so every seat owns the stage playbook it acts in. */
export const ROLE_FLOW_SKILLS: Record<ProjectRoleId, string[]> = {
  pm: ['flow-intake'],
  delivery: ['flow-staffing'],
  research: ['flow-intake'],
  'tech-lead': ['flow-staffing'],
  dba: ['flow-execute'],
  frontend: ['flow-execute'],
  backend: ['flow-execute'],
  mobile: ['flow-execute'],
  data: ['flow-execute'],
  performance: ['flow-execute'],
  compliance: ['flow-review'],
  implementer: ['flow-execute'],
  debugger: ['flow-debug'],
  reviewer: ['flow-review'],
  qa: ['flow-quality'],
  'ui-operator': ['flow-quality'],
  devops: ['flow-closeout'],
  docs: ['flow-closeout'],
  release: ['flow-closeout'],
  ux: ['flow-intake'],
  security: ['flow-security'],
}

/**
 * The role library is synthesized from publicly documented digital-worker and subagent rosters: Qoder Experts,
 * Tencent CodeBuddy Agent Teams, ByteDance TRAE SOLO, GitHub Copilot subagents, Anthropic Claude Code subagents,
 * Cognition Devin bots and Salesforce Agentforce digital workers. The common shape is a coordinator plus
 * specialists pulled from a pool, so this library is a pool, not a fixed org chart.
 */
export const ROLE_DEFINITIONS: Record<ProjectRoleId, Omit<RoleDefinition, 'skills' | 'profile'>> = {
  pm: {
    name: '产品经理',
    charter: '把原始需求变成目标、非目标、用户场景和可验收标准；不承担项目排期、资源协调和交付承诺，也不替技术负责人做技术方案、不写实现代码。',
    terms: ['产品经理', '产品负责人', 'product manager', 'po', '需求分析'],
    avoid: ['代码审查', '发布工程师', '质量与构建', '技术负责人', '安卓实现', 'ui/ux', '交付经理'],
  },
  delivery: {
    name: '交付经理 / 项目经理',
    charter: '作为项目交付 DRI，把项目变成里程碑、依赖、风险和同步节奏，盯住阻塞与交付承诺；不替产品定需求，也不替技术定架构。',
    terms: ['交付经理', '项目经理', '项目负责人', 'delivery manager', 'chief of staff', '交付', '里程碑', '项目协调', 'stakeholder', 'project lead', 'project manager'],
    avoid: ['产品经理', '技术负责人', '代码审查', '质量与构建', '发布工程师', '安卓实现', 'ui/ux'],
  },
  research: {
    name: '调研员',
    charter: '先查清现状：技术选型、代码位置、依赖关系、影响面和外部资料，产出可执行的调研结论；不写实现代码。',
    terms: ['调研员', 'research', '调研', '技术选型', '竞品', '依赖梳理', '影响面'],
    avoid: ['产品经理', '技术负责人', '代码审查', '质量与构建', '发布工程师', '安卓实现', '交付经理'],
  },
  'tech-lead': {
    name: '技术负责人 / 架构师',
    charter: '定架构、接口、数据流、兼容与风险，拆任务并作为 DRI 对技术质量负责；返工封顶时必须给出处置决定（换人重做 / 拆小需求 / 留档接受风险），不许沉默放行；不替实现工程师写业务代码。',
    terms: ['技术负责人', 'tech lead', 'architect', '架构师', '架构', '技术方案'],
    avoid: ['产品经理', '发布工程师', '质量与构建', '代码审查', 'ui/ux', '安卓实现', '交付经理'],
  },
  dba: {
    name: '数据库工程师',
    charter: '负责库表设计、索引、迁移、数据校验和回滚方案，保证数据读写正确且可恢复；不替业务代码做架构决策。',
    terms: ['数据库工程师', 'dba', '数据库', 'sql', '索引', '表结构', '数据迁移'],
    avoid: ['产品经理', '技术负责人', '代码审查', '质量与构建', '发布工程师', '安卓实现', '交付经理'],
  },
  frontend: {
    name: '前端工程师',
    charter: '负责页面、组件、交互状态、可访问性与前端性能；按设计和技术方案实现，不改后端契约，不自行发布。',
    terms: ['前端工程师', 'frontend', '前端', 'react', 'vue', '组件', '页面', '网页', '样式'],
    avoid: ['后端工程师', '数据库工程师', '安卓实现', '移动端工程师', 'ui/ux 设计师'],
  },
  backend: {
    name: '后端工程师',
    charter: '负责接口、服务端逻辑、数据访问、错误处理和幂等性；按契约实现，不擅自改库表，不自行发布。',
    terms: ['后端工程师', 'backend', '后端', '服务端', '接口', 'api', '微服务', '网关'],
    avoid: ['前端工程师', '数据库工程师', '安卓实现', '移动端工程师', 'ui/ux 设计师'],
  },
  mobile: {
    name: '移动端工程师',
    charter: '负责 Android/iOS 客户端实现、生命周期、权限、兼容与离线状态；不改后端契约，不自行上架。',
    terms: ['移动端工程师', '客户端工程师', 'android engineer', 'ios engineer', 'android', '移动端', '客户端', 'ios'],
    avoid: ['前端工程师', '后端工程师', '数据库工程师', 'ui/ux 设计师'],
  },
  data: {
    name: '数据分析师',
    charter: '负责指标口径、数据校验、查询与可视化，给出可复算的数据结论；不替业务改代码，不伪造数据。',
    terms: ['数据分析师', 'data analyst', 'data scientist', '数据分析', '数据工程', '指标', '报表', '埋点', '统计'],
    avoid: ['数据库工程师', '前端工程师', '后端工程师', '移动端工程师', 'ui/ux 设计师'],
  },
  performance: {
    name: '性能工程师',
    charter: '建立性能基线，定位启动、渲染、接口或查询瓶颈，给出优化与复测证据；不拿无基线的数字下结论。',
    terms: ['性能工程师', 'performance', 'profiler', '性能', '延迟', '耗时', '卡顿', '压测', '帧率'],
    avoid: ['前端工程师', '后端工程师', '移动端工程师', '数据库工程师', 'ui/ux 设计师'],
  },
  compliance: {
    name: '合规与隐私工程师',
    charter: '检查个人信息、数据边界、留存、脱敏和授权依据，给出合规风险与整改项；不替安全工程师做威胁建模。',
    terms: ['合规与隐私工程师', 'compliance', 'privacy', '隐私', '合规', '脱敏', 'gdpr', '等保', '数据保护'],
    avoid: ['安全工程师', '前端工程师', '后端工程师', '移动端工程师', 'ui/ux 设计师'],
  },
  implementer: {
    name: '实现工程师',
    charter: '按已评审方案实现并自测，产出可审查的 diff；返工时每张缺陷都要交根因与回归用例，缺陷由 QA 复验关闭，自己不关单；不自行合并受保护分支，不自行发布。',
    terms: ['实现工程师', '开发工程师', '软件工程师', 'implementer', 'developer', '编程', '全栈'],
    avoid: ['产品经理', '技术负责人', '代码审查', '质量与构建', '发布工程师', 'ui/ux', '交付经理'],
  },
  debugger: {
    name: '故障诊断工程师',
    charter: '复现故障、读日志和调用链、定位根因，给出可验证的修复建议；根因要写成一行可被缺陷单收录的结论；接手修复前不直接改业务代码。',
    terms: ['故障诊断', 'debug', 'debugger', '复现', '根因', '调用链', '日志定位'],
    avoid: ['产品经理', '技术负责人', '代码审查', '质量与构建', '发布与文档', 'ui/ux', '安卓实现'],
  },
  reviewer: {
    name: '代码审查员',
    charter: '独立审查 diff，作者不能自审；检查正确性、回归、性能、安全与测试覆盖；已知缺陷按编号引用、不重复开单；只给审查结论，不直接改代码。',
    terms: ['代码审查员', 'code reviewer', 'committer', '代码审查', '审查', 'review'],
    avoid: ['安卓实现', '技术负责人', '产品经理', '发布与文档', '质量与构建', 'ui/ux'],
  },
  qa: {
    name: 'QA / 构建工程师',
    charter: '独立制定测试策略、测试计划和回归集，执行功能、接口、端到端、探索式与无障碍验收；按验收标准给通过或不通过，缺陷要有复现、根因和回归证据；不替开发者补证据，不替开发者修业务代码，构建门只签测试结论。',
    terms: ['质量与构建工程师', 'qa', 'qa engineer', 'sdet', 'test automation', 'build', 'quality', '测试工程师', '测试策略', '质量', '构建'],
    avoid: ['安卓实现', '技术负责人', '产品经理', '代码审查', '发布与文档', 'ui/ux'],
  },
  'ui-operator': {
    name: 'UI 操作者',
    charter: '按用户路径和视口矩阵执行 UI 端到端、视觉回归、无障碍与探索式验证，复现视觉和交互问题并留下截图、录屏与可复跑脚本；不改实现代码，也不替 QA 签构建门。',
    terms: ['ui 操作者', 'ui operator', 'ui test engineer', 'visual qa', 'sdet', '浏览器验证', '端到端', 'e2e', '视觉回归', '可视化复现'],
    avoid: ['ui/ux 设计师', '前端工程师', '产品经理', '技术负责人', '代码审查', '质量与构建', '发布与文档', '安卓实现'],
  },
  devops: {
    name: '运维工程师',
    charter: '负责环境、CI/CD 流水线、部署、容器、监控和回滚演练，保证改动可上线、可观察、可回退。',
    terms: ['运维工程师', 'devops', 'ci/cd', '流水线', '部署', '容器', 'docker', 'k8s', '监控'],
    avoid: ['发布工程师', '产品经理', '技术负责人', '代码审查', '质量与构建', 'ui/ux'],
  },
  docs: {
    name: '文档工程师',
    charter: '维护 README、使用说明、接口文档和变更记录，保证文档与实现一致；不只复制代码注释，不改业务代码。',
    terms: ['文档工程师', 'technical writer', '文档', 'readme', '使用说明', '接口文档', 'changelog'],
    avoid: ['发布工程师', '产品经理', '技术负责人', '代码审查', '质量与构建', 'ui/ux'],
  },
  release: {
    name: '发布工程师',
    charter: '负责版本、发布说明、go/no-go、发布窗口和上线检查；普通项目内部过发布门，高风险发布交负责人确认。',
    terms: ['发布与文档工程师', 'release manager', '发布工程师', '发布', '发版', 'sre'],
    avoid: ['安卓实现', '技术负责人', '产品经理', '代码审查', '质量与构建', 'ui/ux', '运维工程师'],
  },
  ux: {
    name: 'UI/UX 设计师',
    charter: '负责交互、视觉、状态、无障碍和设计系统一致性；不替实现工程师写业务代码。',
    terms: ['ui/ux 设计师', 'ui/ux', 'ui', 'ux', '交互', '视觉', '设计系统'],
    avoid: ['安卓实现', '技术负责人', '产品经理', '代码审查', '质量与构建', '发布与文档'],
  },
  security: {
    name: '安全工程师',
    charter: '做威胁建模，检查权限、密钥、数据边界和供应链风险；高风险项目必须过安全门。',
    terms: ['安全工程师', 'security', '安全', '合规'],
    avoid: ['ui/ux', '发布工程师', '合规与隐私工程师', '文档工程师'],
  },
}

/**
 * Role-specific operating envelope. The matrix is deliberately conservative: a role that only reads code cannot write it,
 * and only release/devops can carry deployment authority. `gateSkills` is the minimum skill a worker must actually load
 * before a mutating or command tool is released.
 */
/**
 * Per-role operating contract: what must be handed off, what counts as done, and what this seat must remember.
 * Kept beside the permission matrix so the worker prompt is generated from one role definition, not hand-written prose.
 */
export const ROLE_CONTRACTS: Record<ProjectRoleId, { handoff: string; done: string; memory: string; stop?: string }> = {
  pm: {
    handoff: 'PRD、验收标准和未决问题交给技术负责人与交付经理',
    done: '目标、非目标、用户场景、验收标准齐全，且不含技术方案或实现代码',
    memory: '先读项目简报、历史决策和验收标准；记录范围变更、待确认问题和审批结论。',
  },
  delivery: {
    handoff: '里程碑、依赖、风险和阻塞清单交给全体执行岗位',
    done: '计划有 owner、依赖、风险、同步节奏和可检查的完成标准',
    memory: '先读项目简报、历史承诺和风险登记；记录排期变化、阻塞原因和升级结论。',
  },
  research: {
    handoff: '来源清单、现状结论和影响面交给产品经理与技术负责人',
    done: '关键结论都有来源或代码位置，事实与推测分开，且能直接支撑决策',
    memory: '先读既有调研、决策日志和代码结构；记录来源、反证和被推翻的假设。',
  },
  'tech-lead': {
    handoff: '架构、接口契约、任务拆分和风险交给实现、审查与 QA',
    done: '架构与接口可执行，兼容和回滚有方案，任务边界与验收标准清楚',
    memory: '先读架构、接口契约和质量门；记录关键技术取舍、未决风险和评审结论。',
  },
  dba: {
    handoff: '库表变更、迁移脚本、校验与回滚方案交给后端、数据和发布',
    done: '迁移可重放、可校验、可回滚，且已在小规模数据上演练',
    memory: '先读 schema、迁移策略和备份恢复手册；记录数据影响面、锁表风险和回滚点。',
    stop: '破坏性迁移、删表删库、无备份变更一律停止并上报负责人。',
  },
  frontend: {
    handoff: 'diff、组件说明和截图交给审查、QA 与 UI 验证',
    done: '交互状态、可访问性、响应式和前端性能都有实测证据',
    memory: '先读设计系统、组件契约和质量门；记录视觉偏差、兼容问题和未覆盖状态。',
  },
  backend: {
    handoff: 'diff、接口契约和错误码交给审查与 QA',
    done: '接口契约、错误处理、幂等和回归测试都有证据',
    memory: '先读 API 契约、数据模型和质量门；记录契约变化、兼容风险和未覆盖边界。',
  },
  mobile: {
    handoff: 'diff、构建产物和设备验证结果交给审查与 QA',
    done: '生命周期、权限、离线状态和目标设备回归都有证据',
    memory: '先读 Android 生命周期、权限模型和质量门；记录机型差异、权限拒绝和离线分支。',
  },
  data: {
    handoff: '指标口径、查询和可复算结论交给产品经理与技术负责人',
    done: '口径有定义、数字可复算、样本与偏差已说明',
    memory: '先读指标目录、数据模型和质量门；记录口径变化、数据缺口和异常样本。',
  },
  performance: {
    handoff: '基线、瓶颈定位和优化前后对比交给技术负责人',
    done: '有基线、有瓶颈证据、有优化前后同口径复测',
    memory: '先读性能基线、剖析记录和质量门；记录环境差异、噪声和未达标的指标。',
  },
  compliance: {
    handoff: '数据清单、合规风险和整改项交给产品经理与安全',
    done: '处理目的、授权依据、留存和脱敏都有结论，高风险项有整改 owner',
    memory: '先读数据清单、隐私政策和留存策略；记录授权缺口、跨境与第三方风险。',
  },
  implementer: {
    handoff: 'diff、自测记录和未覆盖项交给审查与 QA',
    done: '按已评审方案实现，测试通过，diff 可审查且无越界改动',
    memory: '先读项目简报、方案和质量门；记录实现取舍、失败测试和未覆盖场景。',
  },
  debugger: {
    handoff: '根因、复现步骤和修复建议交给实现与审查',
    done: '故障可复现、根因有证据、修复建议可验证',
    memory: '先读复现日志、调用链和质量门；记录假设、反证和排除路径。',
    stop: '需要改业务代码或生产数据时停下，交实现岗位执行。',
  },
  reviewer: {
    handoff: '按严重级别排序的审查结论交回作者与 QA',
    done: '正确性、回归、性能、安全和测试覆盖都有明确结论',
    memory: '先读 diff、审查清单和质量门；记录阻断项、建议项和未验证假设。',
    stop: '只读审查；发现问题不直接改代码，交回作者。',
  },
  qa: {
    handoff: '通过/不通过结论和证据交给发布与交付',
    done: '按验收标准逐项执行，失败有复现，通过有证据',
    memory: '先读验收标准、测试计划和质量门；记录环境、数据、失败用例和重试结果。',
    stop: '不接受开发者自证；构建不通过时不签过。',
  },
  'ui-operator': {
    handoff: '截图、录屏和视觉/交互问题清单交给前端、UX 与 QA；桌面程序的窗口、控件和截图证据交实现与 QA',
    done: '关键视口和交互路径都实际走过，问题有本工单工作树里的截图和复现步骤；桌面程序每条验收标准都有操作前截图、操作、操作后 wait_for 命中与截图',
    memory: '先读 UI 流程、视口矩阵和质量门；记录浏览器差异、视觉偏差和未覆盖路径。桌面验收还要记录被测 exe 路径、PID、窗口标题、控件查询词和截图文件名。',
    stop: '只验证不改实现；测试脚本和截图只能写 tests/**、.tmp/**、shots/**，需要改业务代码时交前端或 UX；管理员权限窗口不碰、不绕过，记下来上报。',
  },
  devops: {
    handoff: '部署计划、监控项和回滚演练结果交给发布',
    done: '环境、流水线、监控和回滚都可执行，且有演练证据',
    memory: '先读部署拓扑、可观测性和回滚手册；记录环境差异、失败注入和恢复时间。',
    stop: '生产变更必须有 go/no-go 和回滚方案；无观察窗不发布。',
  },
  docs: {
    handoff: '文档、示例和变更记录交给发布与产品经理',
    done: '文档与实现一致，示例带可执行命令和预期输出（由实现或 QA 提供运行证据），变更记录可追溯',
    memory: '先读文档风格、公开 API 和发布说明；记录过期内容、缺口和待确认行为。',
  },
  release: {
    handoff: '发布说明、go/no-go 结论和回滚方案交给产品经理与交付经理',
    done: '版本、窗口、检查项、回滚和负责人齐全，高风险发布已确认',
    memory: '先读发布清单、go/no-go 和回滚手册；记录阻塞项、豁免和上线观察结果。',
    stop: '高风险发布、无回滚方案或关键检查未过时停止，交负责人确认。',
  },
  ux: {
    handoff: '交互规格、视觉标注和状态矩阵交给前端与 UI 验证',
    done: '关键流程、状态、无障碍和设计系统一致性都有规格',
    memory: '先读设计系统、无障碍要求和交互状态；记录用户路径缺口和设计取舍。',
  },
  security: {
    handoff: '威胁模型、风险等级和修复建议交给技术负责人与产品经理',
    done: '权限、密钥、数据边界和供应链风险都有结论，高风险有 owner',
    memory: '先读威胁模型、密钥策略和供应链清单；记录攻击面、复现证据和未修复项。',
    stop: '高风险发现立即升级负责人；不在报告外传播利用细节。',
  },
}

/** Shared command sets for roles that get a shell. Anything not listed here is refused before it runs. */
const READ_COMMANDS = ['ls', 'dir', 'cat', 'type', 'grep', 'find', 'head', 'tail', 'wc', 'sort', 'uniq', 'mkdir', 'cp', 'mv', 'touch', 'pwd', 'echo', 'cd',
  // Windows workers run PowerShell, where the Unix names above are aliases that `programOf` reads as a different cmdlet,
  // and any pipeline is split into segments that each need a whitelisted program. Without these, a Windows ticket cannot
  // even list a directory or pipe it into a formatter.
  'get-childitem', 'get-content', 'get-item', 'get-location', 'resolve-path', 'test-path', 'select-string', 'select-object',
  'where-object', 'foreach-object', 'sort-object', 'measure-object', 'format-table', 'format-list', 'write-host', 'write-output',
  'format-wide', 'format-custom', 'out-string', 'out-host', 'group-object', 'compare-object', 'get-member', 'get-unique',
  'convertto-csv', 'convertfrom-csv', 'add-member', 'get-process', 'get-service', 'get-command',
  'convertto-json', 'convertfrom-json', 'split-path', 'join-path', 'get-date', 'rg']
const DEV_COMMANDS = ['git', 'node', 'pnpm', 'npm', 'npx', 'vitest', 'tsc', 'python', 'python3', 'pytest', 'gradle', 'gradlew', 'adb', 'java', 'kotlinc', ...READ_COMMANDS]
const QA_COMMANDS = [...DEV_COMMANDS, 'playwright']
const DEVOPS_COMMANDS = [...DEV_COMMANDS, 'docker', 'kubectl', 'helm', 'terraform']
const RELEASE_COMMANDS = [...DEV_COMMANDS, 'gh']
const SECURITY_COMMANDS = [...DEV_COMMANDS, 'semgrep', 'gh']
/** Official documentation hosts; research and security may widen to `*`. */
const DEV_DOMAINS = ['docs.github.com', 'github.com', 'raw.githubusercontent.com', 'npmjs.com', 'nodejs.org',
  'developer.android.com', 'postgresql.org', 'owasp.org', 'developer.mozilla.org', 'learn.microsoft.com',
  'anthropic.com', 'qoder.com', 'salesforce.com', 'copilot.tencent.com']
const CODE_PATHS = ['src/**', 'app/**', 'tests/**', 'docs/**', 'scripts/**', 'skills/**', '.tmp/**',
  'package.json', 'pnpm-lock.yaml', 'build.gradle*', 'settings.gradle*']
const DOC_PATHS = ['docs/**', '.tmp/**']

/**
 * Per-role path/command/domain whitelists. The booleans above decide which tools exist; these arrays decide what a
 * granted tool may actually touch. An empty array is a deliberate deny, not a missing value.
 */
export const ROLE_POLICY: Record<ProjectRoleId, { allowPaths: string[]; allowCommands: string[]; allowDomains: string[] }> = {
  pm: { allowPaths: DOC_PATHS, allowCommands: [], allowDomains: DEV_DOMAINS },
  delivery: { allowPaths: DOC_PATHS, allowCommands: [], allowDomains: DEV_DOMAINS },
  research: { allowPaths: DOC_PATHS, allowCommands: [], allowDomains: ['*'] },
  'tech-lead': { allowPaths: CODE_PATHS, allowCommands: DEV_COMMANDS, allowDomains: DEV_DOMAINS },
  dba: { allowPaths: ['src/**', 'scripts/**', 'docs/**', '.tmp/**'], allowCommands: DEV_COMMANDS, allowDomains: DEV_DOMAINS },
  frontend: { allowPaths: CODE_PATHS, allowCommands: DEV_COMMANDS, allowDomains: DEV_DOMAINS },
  backend: { allowPaths: CODE_PATHS, allowCommands: DEV_COMMANDS, allowDomains: DEV_DOMAINS },
  mobile: { allowPaths: ['app/**', 'src/**', 'tests/**', 'docs/**', 'build.gradle*', 'settings.gradle*', '.tmp/**'],
    allowCommands: DEV_COMMANDS, allowDomains: DEV_DOMAINS },
  data: { allowPaths: ['src/**', 'scripts/**', 'docs/**', '.tmp/**'], allowCommands: DEV_COMMANDS, allowDomains: DEV_DOMAINS },
  performance: { allowPaths: CODE_PATHS, allowCommands: DEV_COMMANDS, allowDomains: DEV_DOMAINS },
  compliance: { allowPaths: DOC_PATHS, allowCommands: [], allowDomains: ['*'] },
  implementer: { allowPaths: ['src/**', 'tests/**', 'docs/**', '.tmp/**'], allowCommands: DEV_COMMANDS, allowDomains: DEV_DOMAINS },
  debugger: { allowPaths: ['src/**', 'tests/**', 'docs/**', '.tmp/**'], allowCommands: DEV_COMMANDS, allowDomains: DEV_DOMAINS },
  reviewer: { allowPaths: [], allowCommands: DEV_COMMANDS, allowDomains: DEV_DOMAINS },
  qa: { allowPaths: ['tests/**', 'docs/**', '.tmp/**', 'shots/**'], allowCommands: QA_COMMANDS, allowDomains: DEV_DOMAINS },
  'ui-operator': { allowPaths: ['tests/**', '.tmp/**', 'shots/**'], allowCommands: QA_COMMANDS, allowDomains: ['*'] },
  devops: { allowPaths: ['scripts/**', 'docs/**', '.github/**', 'Dockerfile*', 'docker-compose*', '.tmp/**'],
    allowCommands: DEVOPS_COMMANDS, allowDomains: DEV_DOMAINS },
  docs: { allowPaths: ['docs/**', 'README*', 'CHANGELOG*', '.tmp/**'], allowCommands: [], allowDomains: DEV_DOMAINS },
  release: { allowPaths: ['docs/**', 'scripts/**', '.github/**', '.tmp/**'], allowCommands: RELEASE_COMMANDS, allowDomains: DEV_DOMAINS },
  ux: { allowPaths: DOC_PATHS, allowCommands: [], allowDomains: DEV_DOMAINS },
  security: { allowPaths: ['docs/**', 'SECURITY*', '.tmp/**'], allowCommands: SECURITY_COMMANDS, allowDomains: ['*'] },
}
