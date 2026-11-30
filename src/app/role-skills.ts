/**
 * Role-skill supply chain metadata. A skill is not certified by its install count alone: each package gets a source,
 * license, content hash, version, scan result and required companions before a role may rely on it.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface SkillScan {
  status: 'clean' | 'review' | 'blocked'
  findings: string[]
}
export interface SkillManifest {
  name: string
  found: boolean
  version: string
  source: string
  license: string
  sha256: string
  bytes: number
  scan: SkillScan
  requires: string[]
  path: string
}
export interface RoleSkillHealth {
  ready: boolean
  missing: string[]
  blocked: string[]
  review: string[]
  manifests: SkillManifest[]
}

/** Public provenance for packages used by the 21-role pool. Unknown/local packs are labelled, never silently trusted. */
const SKILL_SOURCES: Record<string, { source: string; license: string }> = {
  'create-prd': { source: 'phuryn/pm-skills', license: 'MIT' },
  'user-stories': { source: 'phuryn/pm-skills', license: 'MIT' },
  'pre-mortem': { source: 'phuryn/pm-skills', license: 'MIT' },
  'sprint-plan': { source: 'phuryn/pm-skills', license: 'MIT' },
  'release-notes': { source: 'phuryn/pm-skills', license: 'MIT' },
  'sql-queries': { source: 'phuryn/pm-skills', license: 'MIT' },
  'writing-plans': { source: 'obra/superpowers', license: 'MIT' },
  'executing-plans': { source: 'obra/superpowers', license: 'MIT' },
  'verification-before-completion': { source: 'obra/superpowers', license: 'MIT' },
  'systematic-debugging': { source: 'obra/superpowers', license: 'MIT' },
  'test-driven-development': { source: 'obra/superpowers', license: 'MIT' },
  'webapp-testing': { source: 'anthropics/skills', license: 'Apache-2.0' },
  research: { source: 'mattpocock/skills', license: 'MIT' },
  implement: { source: 'mattpocock/skills', license: 'MIT' },
  tdd: { source: 'mattpocock/skills', license: 'MIT' },
  'code-review': { source: 'awesome-copilot', license: 'MIT' },
  'security-review': { source: 'awesome-copilot', license: 'MIT' },
  'postgresql-code-review': { source: 'awesome-copilot', license: 'MIT' },
  'devops-rollout-plan': { source: 'awesome-copilot', license: 'MIT' },
  'gdpr-compliant': { source: 'awesome-copilot', license: 'MIT' },
  'frontend-design': { source: 'anthropics/skills', license: 'Apache-2.0' },
  'web-design-guidelines': { source: 'vercel-labs/agent-skills', license: 'MIT' },
  'react-best-practices': { source: 'vercel-labs/agent-skills', license: 'MIT' },
  'vercel-optimize': { source: 'vercel-labs/agent-skills', license: 'MIT' },
  'deploy-to-vercel': { source: 'vercel-labs/agent-skills', license: 'MIT' },
  'ui-styling': { source: 'anthropics/skills', license: 'Apache-2.0' },
  design: { source: 'anthropics/skills', license: 'Apache-2.0' },
  'ui-ux-pro-max': { source: 'nextlevelbuilder/ui-ux-pro-max-skill', license: 'MIT' },
  'nodejs-backend': { source: 'local/role-pack', license: 'MIT' },
  'nodejs-backend-patterns': { source: 'local/role-pack', license: 'MIT' },
  'performance-optimization': { source: 'local/role-pack', license: 'MIT' },
  'repomix-explorer': { source: 'local/role-pack', license: 'MIT' },
  postgres: { source: 'planetscale/database-skills', license: 'MIT' },
  'role-privacy-compliance': { source: 'dsh-superagent/self', license: 'MIT' },
  'role-technical-writing': { source: 'dsh-superagent/self', license: 'MIT' },
  'role-planning-evidence': { source: 'dsh-superagent/self', license: 'MIT' },
  'role-engineering-evidence': { source: 'dsh-superagent/self', license: 'MIT' },
  'role-assurance-evidence': { source: 'dsh-superagent/self', license: 'MIT' },
  'flow-intake': { source: 'mattpocock/skills (triage), adapted', license: 'MIT' },
  'flow-staffing': { source: 'obra/superpowers (writing-plans + subagent-driven-development), adapted', license: 'MIT' },
  'flow-execute': { source: 'obra/superpowers (executing-plans), adapted', license: 'MIT' },
  'flow-review': { source: 'mattpocock/skills (code-review), adapted', license: 'MIT' },
  'flow-quality': { source: 'obra/superpowers (verification-before-completion), adapted', license: 'MIT' },
  'flow-debug': { source: 'obra/superpowers (systematic-debugging), adapted', license: 'MIT' },
  'flow-security': { source: 'Anthropic security guidance, adapted (reference only, no text copied)', license: 'Reference-only' },
  'flow-closeout': { source: 'obra/superpowers (finishing-a-development-branch), adapted', license: 'MIT' },
  'baseline-ui': { source: 'community/declared', license: 'unknown' },
  'frontend-ui-engineering': { source: 'community/declared', license: 'unknown' },
  'kpi-dashboard-design': { source: 'community/declared', license: 'unknown' },
  'loglens-ux': { source: 'dsh-superagent/self', license: 'MIT' },
  'loglens-tech-lead': { source: 'dsh-superagent/self', license: 'MIT' },
  'loglens-android-dev': { source: 'dsh-superagent/self', license: 'MIT' },
  'loglens-build-verify': { source: 'dsh-superagent/self', license: 'MIT' },
  'loglens-code-review': { source: 'dsh-superagent/self', license: 'MIT' },
  'loglens-product': { source: 'dsh-superagent/self', license: 'MIT' },
  'loglens-release': { source: 'dsh-superagent/self', license: 'MIT' },
  'loglens-delivery-lead': { source: 'dsh-superagent/self', license: 'MIT' },
  'defect-loop-standard': { source: 'dsh-superagent/self (industry standards digest)', license: 'MIT' },
  'module-regression': { source: 'affaan-m/everything-claude-code (ECC), adapted', license: 'MIT' },
  'verification-loop': { source: 'affaan-m/everything-claude-code (ECC), adapted', license: 'MIT' },
  'orch-fix-defect': { source: 'affaan-m/everything-claude-code (ECC), adapted', license: 'MIT' },
  'requesting-code-review': { source: 'obra/superpowers, adapted', license: 'MIT' },
  'receiving-code-review': { source: 'obra/superpowers, adapted', license: 'MIT' },
}
const META = (name: string): { source: string; license: string } => SKILL_SOURCES[name] ?? { source: 'local/unverified', license: 'unknown' }
/** Patterns that make a pack need human review even when it has no scripts. */
const RISKY = [
  { pattern: /ignore\s+(?:all\s+)?previous\s+instructions/i, finding: 'instruction override' },
  { pattern: /(?:curl|wget)[^\n|]*\|\s*(?:ba)?sh/i, finding: 'remote shell pipe' },
  { pattern: /Invoke-WebRequest|Start-Process|child_process|subprocess\.run/i, finding: 'process or download invocation' },
  { pattern: /\beval\s*\(/i, finding: 'dynamic code evaluation' },
]
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/
const versionOf = (frontmatter: string): string => frontmatter.match(/^version:\s*["']?([^"'\r\n]+)/m)?.[1]?.trim() || '1.0.0'
const requiresOf = (frontmatter: string): string[] => frontmatter.match(/^requires:\s*\[(.*)\]/m)?.[1]
  ?.split(',').map(item => item.trim().replace(/^["']|["']$/g, '')).filter(Boolean).slice(0, 12) ?? []
const skillHome = (): string => process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')

/** Read one skill package's manifest without trusting its install count. */
export function skillManifest(name: string, home = skillHome()): SkillManifest {
  const path = join(home, 'skills', name)
  const file = join(path, 'SKILL.md')
  if (!existsSync(file)) return { name, found: false, version: '0.0.0', ...META(name), sha256: '', bytes: 0,
    scan: { status: 'blocked', findings: ['SKILL.md missing'] }, requires: [], path }
  const text = readFileSync(file, 'utf8')
  const match = text.match(FRONTMATTER)
  const frontmatter = match?.[1] ?? ''
  const findings: string[] = []
  if (!match) findings.push('missing frontmatter')
  else if (!/^name:\s*\S+/m.test(frontmatter)) findings.push('missing name')
  if (!/^description:\s*\S+/m.test(frontmatter)) findings.push('missing description')
  for (const rule of RISKY) if (rule.pattern.test(text)) findings.push(rule.finding)
  const scripts = existsSync(join(path, 'scripts')) ? readdirSync(join(path, 'scripts')).slice(0, 12) : []
  if (scripts.length) findings.push(`scripts present: ${scripts.join(', ')}`)
  const status: SkillScan['status'] = !match || !/^name:\s*\S+/m.test(frontmatter) || !/^description:\s*\S+/m.test(frontmatter)
    ? 'blocked' : findings.length ? 'review' : 'clean'
  return { name, found: true, version: versionOf(frontmatter), ...META(name),
    sha256: createHash('sha256').update(text).digest('hex'), bytes: statSync(file).size,
    scan: { status, findings }, requires: requiresOf(frontmatter), path }
}

/** Certify the skills a role names. A blocked skill makes the role unfit; a review skill is surfaced but not hidden. */
export function roleSkillHealth(skills: string[], home = skillHome()): RoleSkillHealth {
  const manifests = [...new Set(skills)].map(name => skillManifest(name, home))
  const missing = manifests.filter(item => !item.found).map(item => item.name)
  const blocked = manifests.filter(item => item.scan.status === 'blocked').map(item => item.name)
  const review = manifests.filter(item => item.scan.status === 'review').map(item => item.name)
  return { ready: missing.length === 0 && blocked.length === 0, missing, blocked, review, manifests }
}
