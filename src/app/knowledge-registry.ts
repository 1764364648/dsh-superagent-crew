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
  'project-brief': { path: 'docs/001-domain.md', section: 'Flow', owner: 'docs', freshnessDays: 90 },
  'acceptance-criteria': { path: 'docs/009-single-model-verification.md', section: 'What blocks a gate', owner: 'docs', freshnessDays: 60 },
  'repo-conventions': { path: 'CONTRIBUTING.md', section: 'What a pull request must contain', owner: 'repo', freshnessDays: 90 },
  'delivery-plan': { path: 'docs/003-execution.md', section: 'Ticket stages', owner: 'docs', freshnessDays: 60 },
  'risk-register': { path: 'docs/003-execution.md', section: 'Failure and recovery', owner: 'docs', freshnessDays: 60 },
  'source-register': { path: 'docs/001-domain.md', section: 'Concepts', owner: 'docs', freshnessDays: 60 },
  'decision-log': { path: 'docs/000-philosophy.md', section: 'What follows for the agent', owner: 'docs', freshnessDays: 180 },
  architecture: { path: 'docs/007-architecture.md', section: 'Modules', owner: 'docs', freshnessDays: 60 },
  'interface-contracts': { path: 'docs/001-domain.md', section: 'Concepts', owner: 'docs', freshnessDays: 60 },
  'quality-gates': { path: 'docs/009-single-model-verification.md', section: 'What blocks a gate', owner: 'docs', freshnessDays: 60 },
  schema: { path: 'docs/001-domain.md', section: 'Concepts', owner: 'docs', freshnessDays: 90 },
  'migration-policy': { path: 'docs/006-deployment.md', section: 'Upgrade', owner: 'docs', freshnessDays: 60 },
  'backup-restore': { path: 'docs/006-deployment.md', section: 'Upgrade', owner: 'docs', freshnessDays: 60 },
  'design-system': { path: 'docs/005-panel.md', section: 'Principles', owner: 'docs', freshnessDays: 90 },
  'component-api': { path: 'docs/005-panel.md', section: 'Tabs', owner: 'docs', freshnessDays: 90 },
  'api-contracts': { path: 'docs/007-architecture.md', section: 'Model-facing interfaces', owner: 'docs', freshnessDays: 60 },
  'data-model': { path: 'docs/001-domain.md', section: 'Concepts', owner: 'docs', freshnessDays: 90 },
  'android-lifecycle': { path: 'docs/003-execution.md', section: 'Ticket stages', owner: 'docs', freshnessDays: 90 },
  'permission-model': { path: 'docs/002-authorization.md', section: 'Policy version', owner: 'docs', freshnessDays: 60 },
  'metric-catalog': { path: 'docs/005-panel.md', section: 'Tabs', owner: 'docs', freshnessDays: 60 },
  'performance-baseline': { path: 'docs/009-single-model-verification.md', section: 'Review metrics', owner: 'docs', freshnessDays: 60 },
  profiling: { path: 'docs/009-single-model-verification.md', section: 'Review metrics', owner: 'docs', freshnessDays: 60 },
  'data-inventory': { path: 'SECURITY.md', section: 'Threat model', owner: 'security', freshnessDays: 90 },
  'privacy-policy': { path: 'SECURITY.md', section: 'Deployment guidance', owner: 'security', freshnessDays: 90 },
  'retention-policy': { path: 'SECURITY.md', section: 'Deployment guidance', owner: 'security', freshnessDays: 90 },
  'reproduction-log': { path: 'docs/003-execution.md', section: 'Failure and recovery', owner: 'docs', freshnessDays: 60 },
  'call-chain': { path: 'docs/007-architecture.md', section: 'Core classes and glue', owner: 'docs', freshnessDays: 60 },
  diff: { path: 'CONTRIBUTING.md', section: 'Commit and review', owner: 'repo', freshnessDays: 90 },
  'review-checklist': { path: 'CONTRIBUTING.md', section: 'Commit and review', owner: 'repo', freshnessDays: 90 },
  'test-plan': { path: 'docs/008-cookbook.md', section: 'Add a Source', owner: 'docs', freshnessDays: 90 },
  'ui-flows': { path: 'docs/005-panel.md', section: 'Tabs', owner: 'docs', freshnessDays: 90 },
  'viewport-matrix': { path: 'docs/005-panel.md', section: 'Tabs', owner: 'docs', freshnessDays: 90 },
  'deployment-topology': { path: 'docs/006-deployment.md', section: 'What runs', owner: 'docs', freshnessDays: 60 },
  observability: { path: 'docs/006-deployment.md', section: 'Troubleshooting', owner: 'docs', freshnessDays: 60 },
  'rollback-runbook': { path: 'docs/006-deployment.md', section: 'Upgrade', owner: 'docs', freshnessDays: 60 },
  'docs-style': { path: 'CONTRIBUTING.md', section: 'What a pull request must contain', owner: 'repo', freshnessDays: 90 },
  'public-api': { path: 'docs/007-architecture.md', section: 'Model-facing interfaces', owner: 'docs', freshnessDays: 60 },
  'release-notes': { path: 'CHANGELOG.md', section: '0.2.0 — 2026-11-29', owner: 'release', freshnessDays: 30 },
  'release-checklist': { path: 'docs/open-source.md', section: 'Before the first public push', owner: 'release', freshnessDays: 30 },
  'go-no-go': { path: 'docs/009-single-model-verification.md', section: 'What blocks a gate', owner: 'docs', freshnessDays: 60 },
  accessibility: { path: 'docs/005-panel.md', section: 'Principles', owner: 'docs', freshnessDays: 90 },
  'interaction-states': { path: 'docs/005-panel.md', section: 'Principles', owner: 'docs', freshnessDays: 90 },
  'threat-model': { path: 'SECURITY.md', section: 'Threat model', owner: 'security', freshnessDays: 60 },
  'secret-policy': { path: 'SECURITY.md', section: 'Security controls in this repository', owner: 'security', freshnessDays: 60 },
  'supply-chain': { path: 'SECURITY.md', section: 'Supply-chain policy', owner: 'security', freshnessDays: 60 },
} satisfies Record<string, KnowledgeSource>

export function knowledgeSourceOf(label: string): KnowledgeSource | undefined {
  return (KNOWLEDGE_REGISTRY as Record<string, KnowledgeSource>)[label]
}
