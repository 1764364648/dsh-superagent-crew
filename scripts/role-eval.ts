/**
 * Run the 21-role baseline and write a reproducible artifact.
 *
 *   node --experimental-transform-types scripts/role-eval.ts
 *
 * This is a deterministic static coverage baseline, not a live model eval. It proves that a role's profile, installed
 * skills, evidence vocabulary and tool envelope cover its three representative tasks; it does not measure output quality.
 * Set DSH_HOME to the deployment whose installed skills should be preferred; a missing skill falls back to the copy this
 * checkout ships under skills/, so a bare clone reproduces the same baseline instead of scoring every role as blocked.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PROJECT_ROLE_IDS, ROLE_LIBRARY } from '../src/app/projects.ts'
import { evaluateAllRoles } from '../src/app/role-evals.ts'
import { roleSkillHealth, skillDirectory } from '../src/app/role-skills.ts'

const home = process.env.DSH_HOME?.trim() || join(process.cwd(), '.dsh')
// The baseline has to reproduce from a bare clone. A deployment keeps its skills under `$DSH_HOME/skills`, while this
// checkout ships the ones it vendors under `skills/`; reading only the deployment home scored a clean clone 0/21.
const shipped = join(process.cwd(), 'skills')
const outDir = process.env.ROLE_EVAL_OUT?.trim() || join(process.cwd(), 'docs')
const uniqueSkills = [...new Set(PROJECT_ROLE_IDS.flatMap(role => ROLE_LIBRARY[role].skills))].sort()
const skillTexts: Record<string, string> = {}
const skillSources = { deployment: 0, repository: 0, missing: 0 }
for (const name of uniqueSkills) {
  const path = skillDirectory(name, home, shipped)
  const file = join(path, 'SKILL.md')
  if (!existsSync(file)) { skillSources.missing += 1; continue }
  skillSources[path === join(home, 'skills', name) ? 'deployment' : 'repository'] += 1
  skillTexts[name] = readFileSync(file, 'utf8')
}
const baselines = evaluateAllRoles(ROLE_LIBRARY, skillTexts)
const manifests = Object.fromEntries(uniqueSkills.map(name => [name, roleSkillHealth([name], home, shipped).manifests[0]]))
const failed = baselines.filter(role => !role.passed)
const scanCounts = { clean: 0, review: 0, blocked: 0 }
for (const item of Object.values(manifests)) scanCounts[item.scan.status] += 1
const summary = {
  generatedAt: new Date().toISOString(),
  mode: 'static-coverage' as const,
  liveEval: false,
  dshHome: home,
  skillCount: uniqueSkills.length,
  skillSources,
  scanCounts,
  roleCount: baselines.length,
  passedRoles: baselines.length - failed.length,
  failedRoles: failed.map(role => role.role),
  averageScore: Math.round(baselines.reduce((sum, role) => sum + role.score, 0) / baselines.length),
  roles: baselines,
  manifests,
}
const jsonPath = join(outDir, 'role-baseline.json')
writeFileSync(jsonPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8')

const line = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`
const md = [
  '# Role baseline',
  '',
  `Generated: ${summary.generatedAt}`,
  '',
  `- DSH_HOME: \`${home}\``,
  `- Mode: static coverage baseline (live model eval: no)`,
  `- Skills: ${summary.skillCount}, scan clean: ${scanCounts.clean}, review: ${scanCounts.review}, blocked: ${scanCounts.blocked}`,
  `- Skill files: deployment ${skillSources.deployment}, repository ${skillSources.repository}, missing ${skillSources.missing}`,
  `- Roles: ${summary.roleCount}, passed: ${summary.passedRoles}, failed: ${summary.failedRoles.length}`,
  `- Average score: ${summary.averageScore}/100`,
  '',
  '> This baseline checks whether a role profile is complete, its named skills are installed, the skills contain the',
  '> evidence vocabulary its tasks require, and the task tools fit the permission envelope. It does not run the model,',
  '> does not score a produced artifact, and cannot prove that a model will follow the skill at runtime. A passing row',
  '> means "equipped", not "observed working". Live task replay remains a separate acceptance step.',
  '',
  '| Role | Score | Pass | Gaps |',
  '|---|---:|---|---|',
  ...baselines.map(role => line([`${role.name} (${role.role})`, role.score, role.passed ? 'yes' : 'no',
    role.gaps.length ? role.gaps.join('<br>') : '-'])),
  '',
  '## Failing task detail',
  '',
  ...failed.flatMap(role => role.tasks.filter(task => !task.passed).map(task =>
    `- **${role.name} / ${task.title}** (${task.score}/100): ${task.failureModes.join('; ')}`)),
  '',
  '## Skill manifests',
  '',
  '| Skill | Found | Version | Source | License | Scan | Sha256 |',
  '|---|---|---|---|---|---|---|',
  ...uniqueSkills.map(name => {
    const item = manifests[name]
    return line([name, item.found ? 'yes' : 'no', item.version, item.source, item.license, item.scan.status,
      item.sha256 ? item.sha256.slice(0, 12) : '-'])
  }),
  '',
].join('\n')
const mdPath = join(outDir, 'role-baseline.md')
writeFileSync(mdPath, md, 'utf8')
console.log(JSON.stringify({ jsonPath, mdPath, passedRoles: summary.passedRoles, failedRoles: summary.failedRoles,
  averageScore: summary.averageScore }, null, 2))
