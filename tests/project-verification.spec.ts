import { planWithModel } from './fixtures/model-staffing.ts'
/** Single-model project verification: policy defaults, deterministic evidence, bounded blind review, and gate blockers. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { acceptProjectRisk, decideProjectGate, planProject, PROJECT_ROLE_IDS, projectItemRequest, reopenProjectItem, ROLE_LIBRARY, saveProject, syncProjectGates, updateProjectVerification, type Project } from '../src/app/projects.ts'
import { buildReviewPacket, checkBlockers, chunkDiff, classifyCheckKind, computeReviewMetrics, dedupeFindings,
  effectiveVerificationMode, gateBlockers, globMatches, matchingIgnoreRule, multiModelBlockers, normalizeIgnoreRules,
  normalizeRules, normalizeVerificationPolicy, parseMutationScore, projectMergeBlockers, recordReview, reviewBlockers, triageReviewFinding,
  type VerificationCheck, type VerificationCheckKind } from '../src/app/verification.ts'
import { postGitHubReviewComments, reviewCommentBody } from '../src/app/review-comments.ts'

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orchestrator-project-verification-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
  const at = '2026-10-28T00:00:00Z'
  const waker = (id: string, name: string, role: string) => ({ id, name, role, brief: role, instruction: '', directory: '',
    skills: [], tools: [], memory: '', match: [role], enabled: true, createdAt: at, updatedAt: at })
  for (const [id, name, role] of [['w-pm', '产品经理', '产品经理'], ['w-tl', '技术负责人', '技术负责人'],
    ['w-dev', '实现工程师', '实现工程师'], ['w-review', '代码审查员', '代码审查员'], ['w-qa', '质量工程师', '质量工程师'],
    ['w-ui', 'UI 操作者', 'UI 操作者'],
    ['w-release', '发布工程师', '发布工程师'], ['w-security', '安全工程师', '安全工程师']] as const) {
    store.set(KV.workers.waker(id), waker(id, name, role))
  }
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

const projectWith = (risk: 'low' | 'medium' | 'high' = 'high', type: 'feature' | 'security' = 'feature'): Project => {
  const project = planWithModel(store, { requirement: '给导出功能加权限校验并补安全回归', risk, type,
    verification: { enforced: true, reviewPasses: risk === 'high' ? 2 : 1, required: ['typecheck', 'build', 'unit', 'sast',
      'secret', 'dependency', 'integration', 'mutation'], mutationThreshold: 60 } }, 'Admin')
  // These cases are about the review and evidence rules, so the 反例套件 stage is taken as already host-verified.
  project.falsify = { command: 'node --test limits.test.mjs', at: '2026-11-30T00:00:00Z', actor: 'QA',
    red: { exit: 1, output: 'not ok 1', directory: '/w/red' }, green: { exit: 0, output: 'ok 3', directory: '/w/green' } }
  return project
}

it('every project type and risk produces an executable DAG with no missing gate tickets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orchestrator-project-dag-'))
  const all = new Store(join(dir, 'orchestrator.sqlite'))
  const at = '2026-10-28T00:00:00Z'
  for (const role of PROJECT_ROLE_IDS) {
    const name = ROLE_LIBRARY[role].name
    all.set(KV.workers.waker(`w-${role}`), { id: `w-${role}`, name, role: name, brief: name, instruction: '',
      directory: '', skills: [], tools: [], memory: '', match: [name], enabled: true, createdAt: at, updatedAt: at })
  }
  const types = ['feature', 'bugfix', 'architecture', 'ui', 'release', 'security'] as const
  const risks = ['low', 'medium', 'high'] as const
  try {
    for (const type of types) for (const risk of risks) {
      const project = planWithModel(all, { requirement: '实现一个可验收的导出功能', type, risk,
        verification: { enforced: true, reviewPasses: risk === 'high' ? 2 : 1 } }, 'Admin')
      const byId = new Map(project.workItems.map(item => [item.id, item]))
      for (const item of project.workItems) for (const dep of item.dependsOn) {
        expect(byId.has(dep), `${type}/${risk}: ${item.id} depends on missing ${dep}`).toBe(true)
      }
      const visiting = new Set<string>(), visited = new Set<string>()
      const visit = (id: string): void => {
        if (visiting.has(id)) throw new Error(`cycle in ${type}/${risk} at ${id}`)
        if (visited.has(id)) return
        visiting.add(id)
        for (const dep of byId.get(id)?.dependsOn ?? []) visit(dep)
        visiting.delete(id)
        visited.add(id)
      }
      for (const id of byId.keys()) visit(id)
      for (const gate of project.gates.filter(candidate => candidate.required)) {
        expect(gate.itemIds.length, `${type}/${risk}: required gate ${gate.id} has no ticket`).toBeGreaterThan(0)
        for (const id of gate.itemIds) expect(byId.has(id), `${type}/${risk}: gate ${gate.id} points at missing ${id}`).toBe(true)
      }
      if (risk === 'high') {
        expect(byId.has('review-2'), `${type}/${risk}: second blind pass is missing`).toBe(true)
        expect(byId.get('deploy')?.dependsOn, `${type}/${risk}: deploy can run before the second blind pass`)
          .toContain('review-2')
      }
    }
  } finally {
    all.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

const check = (kind: VerificationCheckKind, ok: boolean, mutationScore?: number): VerificationCheck => ({ kind,
  command: `${kind} command`, ok, output: 'ok', at: '2026-11-28T10:00:00Z', ...(mutationScore !== undefined ? { mutationScore } : {}) })

it('defaults high-risk projects to two blind passes and deterministic mutation evidence', () => {
  const policy = normalizeVerificationPolicy(undefined, 'high', 'security')
  expect(policy.reviewPasses).toBe(2)
  expect(policy.minReviewerModels).toBe(1)
  expect(policy.mode).toBe('auto')
  expect(policy.required).toContain('mutation')
  expect(policy.required).toContain('integration')
  expect(policy.required).toContain('sast')
  expect(policy.maxDiffLines).toBe(200)
  expect(policy.maxReviewDiffLines).toBe(400)
  expect(policy.mutationThreshold).toBe(80)
  expect(policy.maxContextFiles).toBe(6)
  expect(policy.maxContextChars).toBe(48_000)
  expect(policy.maxReviewTokens).toBe(250_000)
  expect(policy.maxReviewMinutes).toBe(0)
  expect(policy.sastBaseline).toBe('.dsh/sast-baseline.json')
  expect(normalizeVerificationPolicy(undefined, 'medium', 'feature').required).toContain('integration')
})

it('classifies commands and parses mutation percent without inventing a score', () => {
  expect(classifyCheckKind('pnpm typecheck')).toBe('typecheck')
  expect(classifyCheckKind('npx stryker run')).toBe('mutation')
  expect(classifyCheckKind('semgrep --config auto .')).toBe('sast')
  expect(parseMutationScore('Mutation score: 72.5% (121/167)')).toBe(72.5)
  expect(parseMutationScore('no score here')).toBeUndefined()
})

it('bounds a huge diff into chunks and marks it truncated instead of silently reviewing all of it', () => {
  const packed = chunkDiff(Array.from({ length: 120 }, (_, index) => `+ line ${index}`).join('\n'), 10)
  expect(packed.chunks.length).toBe(4)
  expect(packed.lines).toBe(120)
  expect(packed.truncated).toBe(true)
  const capped = chunkDiff(Array.from({ length: 900 }, (_, index) => `+ line ${index}`).join('\n'), 200, 400)
  expect(capped.chunks.length).toBe(2)
  expect(capped.lines).toBe(900)
  expect(capped.truncated).toBe(true)
})

it('builds a packet from requirement, evidence and diff only, with no production history', () => {
  const project = projectWith()
  const built = buildReviewPacket({ project, itemTitle: '实现导出权限', acceptance: '越权读取返回 403',
    diff: 'diff --git a/src/export.ts b/src/export.ts\n+check(role)', checks: [check('unit', true)], pass: 2,
    checklist: 'spec', maxDiffLines: 200, base: 'main' })
  expect(built.text).toContain('越权读取返回 403')
  expect(built.text).toContain('diff --git')
  expect(built.text).toContain('严重度定义')
  expect(built.text).toContain('没有发现问题就返回空 findings，不要凑数')
  expect(built.text).not.toContain('工作树')
  expect(built.text).not.toContain('上游产物')
  expect(built.pending.digest).toHaveLength(32)
})

it('gives the reviewer only the packet and result path, not upstream worktrees', () => {
  const project = projectWith()
  const reviewer = project.workItems.find(item => item.id === 'review')!
  const request = projectItemRequest(store, project, reviewer, { packet: 'BLIND PACKET BODY', resultPath: 'C:/tmp/review.json' })
  expect(request).toContain('BLIND PACKET BODY')
  expect(request).toContain('C:/tmp/review.json')
  expect(request).not.toContain('上游产物')
  expect(request).not.toContain('项目集成分支')
  expect(request).toContain('orchestrator_review_submit')
  expect(request).toContain('不能替人批准门禁')
})

it('does not tell a role without shell to run git, and keeps UI verification inside its write scope', () => {
  const project = projectWith('low')
  project.workItems[0]!.status = 'done'
  project.integration = { directory: 'C:/integration', branch: 'codex/integration', base: 'main', repository: 'C:/repo' }
  project.workItems.push({ id: 'ux-check', title: '设计核对', role: 'ux', roleName: 'UI/UX 设计师', objective: '核对设计',
    acceptance: '有结论', dependsOn: ['pm-brief'], status: 'pending' })
  const request = projectItemRequest(store, project, project.workItems.find(item => item.id === 'ux-check')!)
  expect(request).not.toContain('git -C')
  expect(request).not.toContain('git merge')
  expect(request).toContain('没有 shell 权限')
  expect(request).toContain('read / grep / read_image')

  const uiProject = planWithModel(store, { requirement: '给网页登录页做界面验收', type: 'ui', risk: 'low' }, 'Admin')
  const ui = projectItemRequest(store, uiProject, uiProject.workItems.find(item => item.id === 'ui-e2e')!)
  expect(ui).toContain('tests/**')
  expect(ui).toContain('截图（保存在本工单工作树）')
})

it('never asks any no-shell role to run git in its ticket prompt', () => {
  const project = projectWith('low')
  project.workItems[0]!.status = 'done'
  project.integration = { directory: 'C:/integration', branch: 'codex/integration', base: 'main', repository: 'C:/repo' }
  for (const role of PROJECT_ROLE_IDS) {
    if (ROLE_LIBRARY[role].profile.permissions.shell) continue
    project.workItems.push({ id: `probe-${role}`, title: `${role} probe`, role, roleName: 'probe', objective: 'probe',
      acceptance: 'probe', dependsOn: ['pm-brief'], status: 'pending' })
    const request = projectItemRequest(store, project, project.workItems.find(item => item.id === `probe-${role}`)!)
    expect(request, role).not.toContain('git -C')
    expect(request, role).not.toContain('git merge')
    expect(request, role).toContain('没有 shell 权限')
  }
})

it('blocks the code-review gate until two independent checklists pass, then lets it go', () => {
  const project = projectWith()
  project.workItems.forEach(item => { item.status = 'done' })
  expect(gateBlockers(project, 'code-review')).toContain('缺少第 1 遍盲审')
  recordReview(project, { verdict: 'passed', summary: 'correctness ok', findings: [], tokens: 1200, durationMs: 45_000 }, 'Reviewer-1', 1)
  expect(reviewBlockers(project)).toContain('缺少第 2 遍盲审')
  recordReview(project, { verdict: 'passed', summary: 'spec ok', findings: [], tokens: 900, durationMs: 30_000 }, 'Reviewer-2', 2)
  expect(gateBlockers(project, 'code-review')).toEqual([])
})

it('a failed or partial review is not an approval, and unresolved major findings keep blocking', () => {
  const project = projectWith('low')
  recordReview(project, { verdict: 'failed', summary: 'found a leak', findings: [{ id: 'f1', severity: 'major',
    file: 'src/export.ts', issue: '未校验角色', evidence: '任意用户可导出' }] }, 'Reviewer-1', 1)
  expect(gateBlockers(project, 'code-review')).toEqual(expect.arrayContaining([expect.stringContaining('未通过'),
    expect.stringContaining('critical/major')]))
  recordReview(project, { verdict: 'passed', summary: 'fixed', coverage: 'partial', findings: [] }, 'Reviewer-1', 1)
  expect(reviewBlockers(project)).toContainEqual(expect.stringContaining('覆盖不完整'))
})

it('deterministic evidence must be present, green, and meet the mutation floor', () => {
  const project = projectWith()
  project.verification!.checks = [check('typecheck', true), check('build', true), check('unit', true), check('sast', true),
    check('secret', true), check('dependency', true), check('integration', true), check('mutation', true, 40)]
  expect(checkBlockers(project)).toContain('变异分数 40% 低于 60%')
  project.verification!.checks.push(check('mutation', true, 75))
  expect(checkBlockers(project)).toEqual([])
})

it('a denied gate blocks the project immediately instead of letting downstream work continue', () => {
  const project = projectWith('low')
  project.workItems.find(item => item.id === 'tech-design')!.status = 'done'
  syncProjectGates(project)
  saveProject(store, project)
  const denied = decideProjectGate(store, project.id, 'design', 'denied', 'Admin', '方案边界不清，先重做')
  expect(denied.gates.find(gate => gate.id === 'design')?.status).toBe('failed')
  expect(denied.status).toBe('blocked')
  expect(denied.workItems.find(item => item.id === 'tech-design')?.status).toBe('blocked')
  const reopened = reopenProjectItem(store, project.id, 'tech-design', '按拒绝理由重做方案', 'Admin')
  expect(reopened.workItems.find(item => item.id === 'tech-design')?.status).toBe('pending')
  expect(reopened.gates.find(gate => gate.id === 'design')?.decision).toBeUndefined()
  expect(reopened.status).toBe('active')
})

it('a high-risk release waits for the independent security gate', () => {
  const project = projectWith()
  const security = project.gates.find(gate => gate.id === 'security')!
  expect(security.status).toBe('pending')
  expect(gateBlockers(project, 'release')).toContain('高风险项目的安全门尚未通过')
  security.status = 'passed'
  expect(gateBlockers(project, 'release')).not.toContain('高风险项目的安全门尚未通过')
})

it('a high-risk release uses one signer and records one risk acceptance', () => {
  const project = projectWith()
  expect(project.requiredApprovals).toBe(1)
  expect(gateBlockers(project, 'release')).not.toContain('高风险发布需要两位不同的人签字')
  saveProject(store, project)
  const accepted = acceptProjectRisk(store, project.id, '只有一名值班人，发布后 30 分钟观察并保留回滚', 'Admin')
  expect(accepted.verification!.riskAcceptance?.approvals).toHaveLength(1)
  expect(accepted.gates.find(gate => gate.id === 'release')?.requiredApprovals).toBe(1)
  expect(gateBlockers(accepted, 'release')).not.toContain('高风险发布需要两位不同的人签字')
  expect(() => acceptProjectRisk(store, project.id, '再次接受同一风险并保留回滚', 'Owner-B')).toThrow('已经记录了风险接受')
})

it('auto mode turns multi-model only when the staffed team carries two different models', () => {
  const project = projectWith()
  expect(effectiveVerificationMode(project)).toBe('single-model')
  project.team.find(member => member.role === 'implementer')!.model = { provider: 'cheap', model: 'coder' }
  project.team.find(member => member.role === 'reviewer')!.model = { provider: 'other', model: 'reviewer' }
  project.team.find(member => member.role === 'reviewer')!.modelSource = 'inherited'
  expect(effectiveVerificationMode(project)).toBe('single-model')
  project.team.find(member => member.role === 'reviewer')!.modelSource = 'explicit'
  expect(effectiveVerificationMode(project)).toBe('multi-model')
  const request = localRequests(project)
  expect(request).toContain('多模型要求')
  expect(request).toContain('other/reviewer')
  expect(request).not.toContain('cheap/coder')
  expect(request).toContain('不靠你在结果里自报')
})

it('multi-model compares the reviewer against the UI frontend author, not the release seat', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orchestrator-project-author-'))
  const all = new Store(join(dir, 'orchestrator.sqlite'))
  const at = '2026-10-28T00:00:00Z'
  for (const role of PROJECT_ROLE_IDS) {
    const name = ROLE_LIBRARY[role].name
    all.set(KV.workers.waker(`w-${role}`), { id: `w-${role}`, name, role: name, brief: name, instruction: '',
      directory: '', skills: [], tools: [], memory: '', match: [name], enabled: true, createdAt: at, updatedAt: at })
  }
  try {
    const project = planWithModel(all, { requirement: '给看板加一个筛选交互', type: 'ui', risk: 'low' }, 'Admin')
    project.verification!.policy.enforced = true
    project.verification!.policy.mode = 'multi-model'
    project.verification!.policy.reviewPasses = 1
    project.verification!.policy.minReviewerModels = 1
    project.team.find(member => member.role === 'frontend')!.model = { provider: 'cheap', model: 'coder' }
    project.team.find(member => member.role === 'release')!.model = { provider: 'release', model: 'prod' }
    project.team.find(member => member.role === 'reviewer')!.model = { provider: 'other', model: 'reviewer' }
    project.team.find(member => member.role === 'reviewer')!.modelSource = 'explicit'
    recordReview(project, { verdict: 'passed', summary: 'self review', findings: [],
      model: { provider: 'cheap', model: 'coder' } }, 'Reviewer', 1)
    expect(multiModelBlockers(project)).toContain('第 1 遍盲审用的是实现模型 cheap/coder，不是独立模型')
  } finally {
    all.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('multi-model blocks the author model, a missing fingerprint, and too few distinct reviewers', () => {
  const project = projectWith()
  project.verification!.policy.mode = 'multi-model'
  project.verification!.policy.minReviewerModels = 1
  project.verification!.policy.reviewPasses = 1
  project.team.find(member => member.role === 'implementer')!.model = { provider: 'cheap', model: 'coder' }
  project.team.find(member => member.role === 'reviewer')!.model = { provider: 'other', model: 'reviewer' }
  project.team.find(member => member.role === 'reviewer')!.modelSource = 'explicit'
  recordReview(project, { verdict: 'passed', summary: 'no model', findings: [] }, 'Reviewer', 1)
  expect(multiModelBlockers(project)).toContain('第 1 遍盲审没有模型指纹；多模型模式不能把纯人工记录当跨模型审查')
  recordReview(project, { verdict: 'passed', summary: 'self review', findings: [],
    model: { provider: 'cheap', model: 'coder' } }, 'Reviewer', 1)
  expect(multiModelBlockers(project)).toContain('第 1 遍盲审用的是实现模型 cheap/coder，不是独立模型')
  recordReview(project, { verdict: 'passed', summary: 'different reviewer', findings: [],
    model: { provider: 'other', model: 'reviewer' } }, 'Reviewer', 1)
  expect(multiModelBlockers(project)).toEqual([])
  project.verification!.policy.minReviewerModels = 2
  expect(multiModelBlockers(project)).toContain('多模型验证要求至少 2 个不同的 reviewer 模型，当前只有 1 个')
})

it('records disagreement and rescue metrics without turning them into gate blockers', () => {
  const project = projectWith()
  project.verification!.policy.mode = 'single-model'
  project.verification!.policy.reviewPasses = 2
  project.team.find(member => member.role === 'implementer')!.model =
    { provider: 'deepseek', model: 'flash', family: 'deepseek', variant: 'flash' }
  project.team.find(member => member.role === 'reviewer')!.model =
    { provider: 'deepseek', model: 'pro', family: 'deepseek', variant: 'pro' }
  recordReview(project, { verdict: 'passed', summary: 'correctness ok', findings: [
    { id: 'a', severity: 'critical', file: 'src/a.ts', line: 10, issue: 'missing auth', evidence: 'role=guest', repro: 'curl -H role=guest /billing' },
  ], model: { provider: 'deepseek', model: 'flash', family: 'deepseek', variant: 'flash' } }, 'Reviewer-1', 1)
  recordReview(project, { verdict: 'passed', summary: 'spec ok', findings: [
    { id: 'b', severity: 'major', file: 'src/b.ts', line: 20, issue: 'missing boundary', evidence: 'empty input', repro: 'node repro.mjs --input=' },
  ], model: { provider: 'deepseek', model: 'pro', family: 'deepseek', variant: 'pro' } }, 'Reviewer-2', 2)
  const metrics = computeReviewMetrics(project)
  expect(metrics.completedPasses).toBe(2)
  expect(metrics.uniqueBlockingFindings).toBe(2)
  expect(metrics.sameFamilyPasses).toBe(2)
  expect(metrics.crossFamilyPasses).toBe(0)
  expect(metrics.disagreementRate).toBe(100)
  expect(metrics.rescueRate).toBe(0)
  recordReview(project, { verdict: 'passed', summary: 'fixed boundary', findings: [
    { id: 'b', severity: 'major', file: 'src/b.ts', line: 20, issue: 'missing boundary', evidence: 'empty input', repro: 'node repro.mjs --input=', resolved: true },
  ], model: { provider: 'deepseek', model: 'pro', family: 'deepseek', variant: 'pro' } }, 'Reviewer-2', 2)
  expect(computeReviewMetrics(project).rescueRate).toBe(50)
})

it('multi-model blocks a reviewer model inherited from the global default', () => {
  const project = projectWith()
  project.verification!.policy.mode = 'multi-model'
  project.team.find(member => member.role === 'implementer')!.model = { provider: 'cheap', model: 'coder' }
  project.team.find(member => member.role === 'reviewer')!.model = { provider: 'deepseek', model: 'pro' }
  project.team.find(member => member.role === 'reviewer')!.modelSource = 'inherited'
  expect(effectiveVerificationMode(project)).toBe('multi-model')
  expect(multiModelBlockers(project)).toContain('reviewer 岗位没有显式配置另一个模型；不能继承默认模型，更不能自动换成 Pro')
})

it('a multi-model policy cannot pass with an implementer model that was never recorded', () => {
  const project = projectWith()
  project.verification!.policy.mode = 'multi-model'
  project.verification!.policy.reviewPasses = 1
  recordReview(project, { verdict: 'passed', summary: 'reviewed', findings: [],
    model: { provider: 'other', model: 'reviewer' } }, 'Reviewer', 1)
  expect(multiModelBlockers(project)).toContain('多模型验证没有记录实现模型，无法证明 reviewer 是另一个模型')
})

it('normalizes reviewer rules and keeps an explicit zero meaning diff-only', () => {
  const policy = normalizeVerificationPolicy({ maxContextFiles: 0, maxReviewTokens: 0, maxReviewMinutes: 0,
    rules: [{ path: 'src/**/*.ts', text: '  fail closed  ' }, { path: '', text: '' },
      { text: 'no secrets in logs' }, { path: 'src/**/*.ts', text: 'fail closed' }],
    knownNonIssues: [{ path: 'src/generated/**', reason: ' generated ' }, { path: '' }, { path: 'src/generated/**' }] }, 'low', 'feature')
  expect(policy.maxContextFiles).toBe(0)
  expect(policy.maxReviewTokens).toBe(0)
  expect(policy.maxReviewMinutes).toBe(0)
  expect(policy.rules).toEqual([{ path: 'src/**/*.ts', text: 'fail closed' }, { text: 'no secrets in logs' }])
  expect(policy.knownNonIssues).toEqual([{ path: 'src/generated/**', reason: 'generated' }])
  expect(normalizeRules([{ text: 'x'.repeat(600) }])[0]?.text).toHaveLength(500)
})

it('updates an existing policy in place without losing recorded reviews', () => {
  const project = saveProject(store, projectWith('low'))
  recordReview(project, { verdict: 'passed', summary: 'reviewed', findings: [
    { id: 'f1', severity: 'major', file: 'src/generated/x.ts', issue: 'intentional', evidence: 'generated' },
  ] }, 'Reviewer', 1)
  saveProject(store, project)
  const updated = updateProjectVerification(store, project.id, { maxContextFiles: 0, maxReviewTokens: 10,
    rules: [{ text: 'fail closed' }], knownNonIssues: [{ path: 'src/generated/**', reason: '生成代码' }] }, 'Admin')
  expect(updated.verification!.policy).toMatchObject({ maxContextFiles: 0, maxReviewTokens: 10,
    rules: [{ text: 'fail closed' }], knownNonIssues: [{ path: 'src/generated/**', reason: '生成代码' }] })
  expect(updated.verification!.reviews).toHaveLength(1)
  expect(updated.verification!.reviews[0]!.findings[0]).toMatchObject({ ignored: true,
    ignoreReason: 'known non-issue: 生成代码' })
  expect(reviewBlockers(updated)).not.toContainEqual(expect.stringContaining('critical/major'))
  expect(updated.events.at(-1)).toMatchObject({ action: 'verification-policy', actor: 'Admin' })
  triageReviewFinding(updated, 1, 'f1', 'open', '这不是生成代码', 'Admin')
  saveProject(store, updated)
  const again = updateProjectVerification(store, project.id, { knownNonIssues: [{ path: 'src/generated/**', reason: '生成代码' }] }, 'Admin')
  expect(again.verification!.reviews[0]!.findings[0]).toMatchObject({ triage: 'open', ignored: false })
  expect(reviewBlockers(again)).toContainEqual(expect.stringContaining('critical/major'))
})

it('matches the documented glob subset and only applies rules to changed files', () => {
  expect(globMatches('src/**/*.ts', 'src/a/b.ts')).toBe(true)
  expect(globMatches('src/*.ts', 'src/a/b.ts')).toBe(false)
  expect(globMatches('*.generated.ts', 'src/a.generated.ts')).toBe(true)
  expect(globMatches('src/?.ts', 'src/a.ts')).toBe(true)
  expect(globMatches('../src/a.ts', 'src/a.ts')).toBe(false)
  const project = projectWith()
  const built = buildReviewPacket({ project, itemTitle: '权限', acceptance: '拒绝越权', diff:
    'diff --git a/src/export.ts b/src/export.ts\n+check(role)', checks: [check('unit', true)], pass: 1,
    checklist: 'correctness', maxDiffLines: 200, rules: [{ path: 'src/export.ts', text: '越权必须返回 403' },
      { path: 'docs/**', text: '这段规则不应出现' }], knownNonIssues: [{ path: 'src/generated/**', reason: '生成代码' }],
    context: [{ path: 'src/auth.ts', reason: 'direct import of src/export.ts', content: 'export const role = 1' }] })
  expect(built.text).toContain('越权必须返回 403')
  expect(built.text).not.toContain('这段规则不应出现')
  expect(built.text).toContain('src/auth.ts')
  expect(built.text).toContain('生成代码')
  expect(built.pending.contextFiles).toBe(1)
})

it('matches known non-issues by path plus issue text instead of silencing the whole path', () => {
  const rules = normalizeIgnoreRules([{ path: 'src/generated/**', issue: '自动生成', reason: '生成代码' },
    { path: 'src/generated/**', issue: '自动生成', reason: '重复条目' }])
  expect(rules).toHaveLength(1)
  expect(matchingIgnoreRule(rules, 'src/generated/api.ts', '这是自动生成文件')).toMatchObject({ reason: '生成代码' })
  expect(matchingIgnoreRule(rules, 'src/generated/api.ts', '硬编码密钥')).toBeUndefined()
  expect(matchingIgnoreRule([{ path: 'src/generated/**', reason: '只看路径' }], 'src/generated/api.ts', '硬编码密钥'))
    .toMatchObject({ reason: '只看路径' })
})

it('de-duplicates findings, filters known non-issues and low confidence without hiding evidence', () => {
  const project = projectWith('low')
  project.verification!.policy.knownNonIssues = [{ path: 'src/generated/**', reason: '生成代码' }]
  project.verification!.policy.confidenceThreshold = 70
  recordReview(project, { verdict: 'passed', summary: 'reviewed', findings: [
    { id: 'weak', severity: 'major', file: 'src/a.ts', line: 3, issue: 'missing guard', evidence: 'guest', confidence: 40 },
    { id: 'strong', severity: 'critical', file: 'src/a.ts', line: 3, issue: 'missing guard', evidence: 'guest', confidence: 92 },
    { id: 'generated', severity: 'critical', file: 'src/generated/x.ts', issue: 'intentional', evidence: 'generated' },
  ] }, 'Reviewer', 1)
  const run = project.verification!.reviews[0]!
  expect(run.findings).toHaveLength(2)
  expect(run.findings.find(finding => finding.file === 'src/a.ts')).toMatchObject({ severity: 'critical', confidence: 92 })
  expect(run.findings.find(finding => finding.file.startsWith('src/generated'))).toMatchObject({ ignored: true })
  expect(reviewBlockers(project)).toContainEqual(expect.stringContaining('1 个 critical/major'))
  expect(computeReviewMetrics(project)).toMatchObject({ ignoredFindings: 1, lowConfidenceFindings: 1 })
})

it('marks a low-confidence finding ignored without dropping it from the record', () => {
  const project = projectWith('low')
  project.verification!.policy.confidenceThreshold = 70
  recordReview(project, { verdict: 'passed', summary: 'reviewed', findings: [
    { id: 'weak', severity: 'major', file: 'src/a.ts', line: 3, issue: 'missing guard', evidence: 'guest', confidence: 40 },
  ] }, 'Reviewer', 1)
  expect(project.verification!.reviews[0]!.findings[0]).toMatchObject({ ignored: true,
    ignoreReason: 'confidence 40 below threshold 70' })
  expect(reviewBlockers(project)).not.toContainEqual(expect.stringContaining('critical/major'))
  expect(computeReviewMetrics(project)).toMatchObject({ ignoredFindings: 1, lowConfidenceFindings: 1 })
})

it('a human can triage a finding fixed, accepted, or reopened without editing code', () => {
  const project = projectWith('low')
  recordReview(project, { verdict: 'passed', summary: 'reviewed', findings: [
    { id: 'f1', severity: 'major', file: 'src/a.ts', line: 3, issue: 'missing guard', evidence: 'guest' },
  ] }, 'Reviewer', 1)
  expect(reviewBlockers(project)).toContainEqual(expect.stringContaining('critical/major'))
  triageReviewFinding(project, 1, 'f1', 'resolved', '补了 403', 'Admin')
  expect(reviewBlockers(project)).not.toContainEqual(expect.stringContaining('critical/major'))
  expect(computeReviewMetrics(project).resolvedBlockingFindings).toBe(1)
  triageReviewFinding(project, 1, 'f1', 'ignored', '这是期望行为', 'Admin')
  expect(project.verification!.reviews[0]!.findings[0]).toMatchObject({ ignored: true, resolved: false,
    ignoreReason: 'human triage: 这是期望行为' })
  triageReviewFinding(project, 1, 'f1', 'open', '', 'Admin')
  expect(reviewBlockers(project)).toContainEqual(expect.stringContaining('critical/major'))
  expect(() => triageReviewFinding(project, 1, 'missing', 'resolved', '', 'Admin')).toThrow('审查发现不存在')
})

it('a configured token or time ceiling blocks a pass with no recorded budget and an over-budget pass', () => {
  const project = projectWith('low')
  project.verification!.policy.maxReviewTokens = 100
  project.verification!.policy.maxReviewMinutes = 5
  recordReview(project, { verdict: 'passed', summary: 'no usage', findings: [] }, 'Reviewer', 1)
  expect(reviewBlockers(project)).toEqual(expect.arrayContaining([expect.stringContaining('没有记录 tokens'),
    expect.stringContaining('没有记录耗时')]))
  expect(computeReviewMetrics(project).budgetMissingPasses).toBe(1)
  recordReview(project, { verdict: 'passed', summary: 'expensive', findings: [], tokens: 150, durationMs: 6 * 60_000 }, 'Reviewer', 1)
  expect(reviewBlockers(project)).toEqual(expect.arrayContaining([expect.stringContaining('150 tokens'),
    expect.stringContaining('6 分钟')]))
  expect(computeReviewMetrics(project)).toMatchObject({ reviewTokens: 150, reviewMinutes: 6, overBudgetPasses: 2 })
  project.verification!.policy.maxReviewTokens = 0
  project.verification!.policy.maxReviewMinutes = 0
  recordReview(project, { verdict: 'passed', summary: 'unlimited', findings: [], tokens: 150, durationMs: 6 * 60_000 }, 'Reviewer', 1)
  expect(reviewBlockers(project)).toEqual([])
})

it('renders a deterministic PR comment with blocking and accepted findings', () => {
  const run = { pass: 1 as const, checklist: 'correctness' as const, coverage: 'complete' as const, at: '2026-11-28T00:00:00Z',
    actor: 'Reviewer', status: 'passed' as const, summary: 'reviewed', packetDigest: 'd', diffLines: 1, chunks: 1,
    findings: [{ id: 'f1', severity: 'major' as const, file: 'src/a.ts', line: 3, issue: 'missing guard', evidence: 'guest',
      confidence: 80 }, { id: 'f2', severity: 'critical' as const, file: 'src/b.ts', issue: 'intentional', evidence: 'generated',
      ignored: true, ignoreReason: 'known non-issue: generated' }] }
  const body = reviewCommentBody('导出权限', run)
  expect(body).toContain('DSH 盲审 · 第 1 遍')
  expect(body).toContain('阻塞发现（1）')
  expect(body).toContain('已确认的非问题（1，不阻塞）')
  expect(body).toContain('src/a.ts:3')
  expect(body).toContain('这是 AI 审查证据，不是门禁批准')
})

it('posts one inline comment per open blocking finding and still posts the summary when inline fails', async () => {
  const calls: string[][] = []
  const run = { pass: 2 as const, checklist: 'spec' as const, coverage: 'complete' as const, at: '2026-11-28T00:00:00Z',
    actor: 'Reviewer', status: 'failed' as const, summary: 'one leak', packetDigest: 'd', diffLines: 1, chunks: 1,
    findings: [{ id: 'f1', severity: 'major' as const, file: 'src/a.ts', line: 3, issue: 'missing guard', evidence: 'guest' },
      { id: 'f2', severity: 'critical' as const, file: 'src/b.ts', issue: 'intentional', evidence: 'generated',
        ignored: true }, { id: 'f3', severity: 'minor' as const, file: 'src/c.ts', line: 5, issue: 'style', evidence: 'n/a' }] }
  const posted = await postGitHubReviewComments({ repository: 'acme/repo', number: 7, headSha: 'abc', title: '导出权限', run,
    runGh: (async (argv: string[]) => {
      calls.push(argv)
      if (argv[0] === 'api') throw new Error('line not in diff')
    }) as never })
  expect(posted).toMatchObject({ summary: true, inline: 0 })
  expect(posted.errors[0]).toContain('line not in diff')
  expect(calls.filter(argv => argv[0] === 'api')).toHaveLength(1)
  expect(calls.find(argv => argv[0] === 'pr')?.join(' ')).toContain('导出权限')
})

/** Build the reviewer request without a real worktree; the packet is only a placeholder. */
const localRequests = (project: Project): string => projectItemRequest(store, project,
  project.workItems.find(item => item.id === 'review')!, { packet: 'BLIND PACKET', resultPath: 'C:/tmp/review.json' })

it('shuts the ticket merge gate when the owning project has red evidence or a denied gate', () => {
  const project = projectWith('high')
  project.verification!.checks = [check('typecheck', false)]
  expect(projectMergeBlockers(project).some(item => item.includes('typecheck'))).toBe(true)
  const gate = project.gates.find(item => item.id === 'code-review')!
  gate.status = 'failed'
  gate.decision = 'failed'
  gate.evidence = '盲审指出把鉴权逻辑删掉了'
  expect(projectMergeBlockers(project)).toContain(`${gate.label}已被否决：盲审指出把鉴权逻辑删掉了`)
  // A failed gate whose decision is not failed is blocked by unfinished tasks, not rejected by a person.
  gate.status = 'failed'
  gate.decision = undefined
  gate.evidence = '等待安全评审签字'
  expect(projectMergeBlockers(project).some(item => item.includes(`${gate.label}被阻塞`))).toBe(true)
  expect(projectMergeBlockers(project).some(item => item.includes('已被否决'))).toBe(false)
  gate.status = 'passed'
  gate.decision = 'passed'
  gate.evidence = '两遍盲审通过'
  project.verification!.checks = [check('typecheck', true)]
  expect(projectMergeBlockers(project).filter(item => item.includes(gate.label))).toEqual([])
})
it('high-risk work only lets critical/major findings block when they carry a runnable repro', () => {
  const project = projectWith('high')
  expect(project.verification!.policy.requireRepro).toBe(true)
  recordReview(project, { verdict: 'failed', summary: '疑点', findings: [
    { id: 'unproven', severity: 'critical', file: 'src/a.ts', line: 3, issue: 'missing auth', evidence: 'role=guest 能读账单' },
  ] }, 'Reviewer', 1)
  expect(project.verification!.reviews[0]!.findings[0]).toMatchObject({ ignored: true,
    ignoreReason: expect.stringContaining('未提供可复跑的 repro') })
  expect(reviewBlockers(project)).not.toContainEqual(expect.stringContaining('critical/major'))

  recordReview(project, { verdict: 'failed', summary: '已复现', findings: [
    { id: 'proven', severity: 'critical', file: 'src/a.ts', line: 3, issue: 'missing auth', evidence: 'role=guest 能读账单',
      repro: 'node repro.mjs --role=guest' },
  ] }, 'Reviewer', 1)
  expect(project.verification!.reviews[0]!.findings[0]).toMatchObject({ severity: 'critical', repro: 'node repro.mjs --role=guest' })
  expect(reviewBlockers(project)).toContainEqual(expect.stringContaining('1 个 critical/major'))
})

it('the blind review packet asks for a repro and keeps only high-signal findings', () => {
  const project = projectWith('low')
  const packet = buildReviewPacket({ project, itemTitle: '实现导出', acceptance: '导出不越权', diff: 'diff --git a/src/a.ts b/src/a.ts\n+const x = 1',
    checks: [], pass: 1, checklist: 'correctness', maxDiffLines: 200 }).text
  expect(packet).toContain('高信号门槛')
  expect(packet).toContain('"repro"')
  expect(packet).toContain('给不出 repro 就说明你并没有验证过')
})