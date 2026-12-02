/**
 * Knowledge grounding registry.
 *
 * Every knowledge label a role may consult maps to a real, readable artifact in this repository.
 * The prompt shows the path; a role that cannot open it must stop and report instead of improvising.
 */
export interface KnowledgeSource {
  /** Repository-relative file, or an absolute URL for an external authoritative source. */
  path: string
  /** Heading inside the file that contains the relevant section. */
  section: string
  /** Who must keep this source current. */
  owner: 'docs' | 'security' | 'repo' | 'release'
  /** How many days the source may go without review before it is stale. */
  freshnessDays: number
}

export const KNOWLEDGE_REGISTRY = {
  'project-brief': { path: 'docs/001-domain.md', section: '流转', owner: 'docs', freshnessDays: 90 },
  'acceptance-criteria': { path: 'docs/009-single-model-verification.md', section: '什么会卡住门禁', owner: 'docs', freshnessDays: 60 },
  'repo-conventions': { path: 'CONTRIBUTING.md', section: 'PR 必须包含什么', owner: 'repo', freshnessDays: 90 },
  'delivery-plan': { path: 'docs/003-execution.md', section: '工单阶段', owner: 'docs', freshnessDays: 60 },
  'risk-register': { path: 'docs/003-execution.md', section: '失败与恢复', owner: 'docs', freshnessDays: 60 },
  'source-register': { path: 'docs/001-domain.md', section: '概念', owner: 'docs', freshnessDays: 60 },
  'decision-log': { path: 'docs/000-philosophy.md', section: '对 agent 意味着什么', owner: 'docs', freshnessDays: 180 },
  architecture: { path: 'docs/007-architecture.md', section: 'Modules', owner: 'docs', freshnessDays: 60 },
  'interface-contracts': { path: 'docs/001-domain.md', section: '概念', owner: 'docs', freshnessDays: 60 },
  'quality-gates': { path: 'docs/009-single-model-verification.md', section: '什么会卡住门禁', owner: 'docs', freshnessDays: 60 },
  schema: { path: 'docs/001-domain.md', section: '概念', owner: 'docs', freshnessDays: 90 },
  'migration-policy': { path: 'docs/006-deployment.md', section: '升级', owner: 'docs', freshnessDays: 60 },
  'backup-restore': { path: 'docs/006-deployment.md', section: '升级', owner: 'docs', freshnessDays: 60 },
  'design-system': { path: 'docs/005-panel.md', section: '原则', owner: 'docs', freshnessDays: 90 },
  'component-api': { path: 'docs/005-panel.md', section: '标签页', owner: 'docs', freshnessDays: 90 },
  'api-contracts': { path: 'docs/007-architecture.md', section: 'Model-facing interfaces', owner: 'docs', freshnessDays: 60 },
  'data-model': { path: 'docs/001-domain.md', section: '概念', owner: 'docs', freshnessDays: 90 },
  'android-lifecycle': { path: 'docs/003-execution.md', section: '工单阶段', owner: 'docs', freshnessDays: 90 },
  'permission-model': { path: 'docs/002-authorization.md', section: '策略版本', owner: 'docs', freshnessDays: 60 },
  'metric-catalog': { path: 'docs/005-panel.md', section: '标签页', owner: 'docs', freshnessDays: 60 },
  'performance-baseline': { path: 'docs/009-single-model-verification.md', section: '评审指标', owner: 'docs', freshnessDays: 60 },
  profiling: { path: 'docs/009-single-model-verification.md', section: '评审指标', owner: 'docs', freshnessDays: 60 },
  'data-inventory': { path: 'SECURITY.md', section: '威胁模型', owner: 'security', freshnessDays: 90 },
  'privacy-policy': { path: 'SECURITY.md', section: '部署建议', owner: 'security', freshnessDays: 90 },
  'retention-policy': { path: 'SECURITY.md', section: '部署建议', owner: 'security', freshnessDays: 90 },
  'reproduction-log': { path: 'docs/003-execution.md', section: '失败与恢复', owner: 'docs', freshnessDays: 60 },
  'call-chain': { path: 'docs/007-architecture.md', section: 'Core classes and glue', owner: 'docs', freshnessDays: 60 },
  diff: { path: 'CONTRIBUTING.md', section: '提交与评审', owner: 'repo', freshnessDays: 90 },
  'review-checklist': { path: 'CONTRIBUTING.md', section: '提交与评审', owner: 'repo', freshnessDays: 90 },
  'test-plan': { path: 'docs/008-cookbook.md', section: '新增一个来源', owner: 'docs', freshnessDays: 90 },
  'ui-flows': { path: 'docs/005-panel.md', section: '标签页', owner: 'docs', freshnessDays: 90 },
  'viewport-matrix': { path: 'docs/005-panel.md', section: '标签页', owner: 'docs', freshnessDays: 90 },
  'deployment-topology': { path: 'docs/006-deployment.md', section: '运行着什么', owner: 'docs', freshnessDays: 60 },
  observability: { path: 'docs/006-deployment.md', section: '排错', owner: 'docs', freshnessDays: 60 },
  'rollback-runbook': { path: 'docs/006-deployment.md', section: '升级', owner: 'docs', freshnessDays: 60 },
  'docs-style': { path: 'CONTRIBUTING.md', section: 'PR 必须包含什么', owner: 'repo', freshnessDays: 90 },
  'public-api': { path: 'docs/007-architecture.md', section: 'Model-facing interfaces', owner: 'docs', freshnessDays: 60 },
  'release-notes': { path: 'CHANGELOG.md', section: '0.2.0 — 2026-11-29', owner: 'release', freshnessDays: 30 },
  'release-checklist': { path: 'docs/open-source.md', section: '第一次公开推送之前', owner: 'release', freshnessDays: 30 },
  'go-no-go': { path: 'docs/009-single-model-verification.md', section: '什么会卡住门禁', owner: 'docs', freshnessDays: 60 },
  accessibility: { path: 'docs/005-panel.md', section: '原则', owner: 'docs', freshnessDays: 90 },
  'interaction-states': { path: 'docs/005-panel.md', section: '原则', owner: 'docs', freshnessDays: 90 },
  'threat-model': { path: 'SECURITY.md', section: '威胁模型', owner: 'security', freshnessDays: 60 },
  'secret-policy': { path: 'SECURITY.md', section: '本仓库的安全控制', owner: 'security', freshnessDays: 60 },
  'supply-chain': { path: 'SECURITY.md', section: '供应链策略', owner: 'security', freshnessDays: 60 },
} satisfies Record<string, KnowledgeSource>

export function knowledgeSourceOf(label: string): KnowledgeSource | undefined {
  return (KNOWLEDGE_REGISTRY as Record<string, KnowledgeSource>)[label]
}
