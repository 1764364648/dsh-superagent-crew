import { planWithModel } from './fixtures/model-staffing.ts'
/** End-to-end: the real runtime quality runner, not a helper call, must rerun a defect's command before closing it. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { addProjectDefect, attachProjectTicket, getProject, IMPLEMENT_ROLES, markDefectsFixed, planProject, saveProject, updateProjectVerification } from '../src/app/projects.ts'
import { KV } from '../src/kv.ts'
import { gateBlockers, recordReview, reviewFilePath } from '../src/app/verification.ts'
import { executorTools, type ExecutorToolsHost } from '../src/app/tools/executor.ts'
import { startRuntime, type Host } from './fixtures/host.ts'

let h: Host | undefined
let directory: string | undefined
afterEach(async () => {
  await h?.stop(); h = undefined
  if (directory) { rmSync(directory, { recursive: true, force: true }); directory = undefined }
})

it('runProjectQuality closes a fixed defect only after the same command passes in the real quality run', async () => {
  h = await startRuntime()
  directory = mkdtempSync(join(tmpdir(), 'project-quality-runtime-'))
  let project = planWithModel(h.runtime.store, { requirement: '修复发票金额边界并补单测', type: 'bugfix', risk: 'low',
    repository: directory }, 'Admin')
  saveProject(h.runtime.store, project)
  project = updateProjectVerification(h.runtime.store, project.id, { enforced: true, reviewPasses: 1, required: ['unit'] }, 'Admin')
  // The project gate also needs its blind review; give it a passing first pass so this test is about the quality runner.
  recordReview(project, { verdict: 'passed', summary: '边界与测试已覆盖', findings: [] }, '审查员', 1)
  addProjectDefect(project, { title: '单元测试未通过：node --version', severity: 'major', command: 'node --version',
    checkKind: 'unit', evidence: 'FAIL' })
  markDefectsFixed(project, '实现工程师', '根因：边界用了 >\n回归用例：node --version 能跑通')
  saveProject(h.runtime.store, project)
  expect((getProject(h.runtime.store, project.id)!.defects ?? [])[0]?.status).toBe('fixed')

  const after = await h.runtime.runProjectQuality(project.id, { checks: [{ kind: 'unit', command: 'node --version' }] }, 'Admin')
  expect(after.qualityRun?.status).toBe('passed')
  const defect = (getProject(h.runtime.store, project.id)!.defects ?? [])[0]!
  expect(defect.status).toBe('closed')
  expect(defect.verifiedBy).toBe('Admin')
})

it('honours the explicit check kind instead of reclassifying the command and mismatching the defect', async () => {
  h = await startRuntime()
  directory = mkdtempSync(join(tmpdir(), 'project-quality-kind-'))
  let project = planWithModel(h.runtime.store, { requirement: '修复发票金额边界并补集成用例', type: 'bugfix', risk: 'low',
    repository: directory }, 'Admin')
  saveProject(h.runtime.store, project)
  project = updateProjectVerification(h.runtime.store, project.id, { enforced: true, reviewPasses: 1, required: ['integration'] }, 'Admin')
  recordReview(project, { verdict: 'passed', summary: '已复核', findings: [] }, '审查员', 1)
  addProjectDefect(project, { title: '集成用例未通过：node --version', severity: 'major', command: 'node --version',
    checkKind: 'integration', evidence: 'FAIL' })
  markDefectsFixed(project, '实现工程师', '根因：集成入口未走新路径\n回归用例：node --version 作为集成入口')
  saveProject(h.runtime.store, project)
  const after = await h.runtime.runProjectQuality(project.id, { checks: [{ kind: 'integration', command: 'node --version' }] }, 'Admin')
  expect(after.qualityRun?.status).toBe('passed')
  expect((getProject(h.runtime.store, project.id)!.defects ?? [])[0]?.status).toBe('closed')
})

it('a red run clears recovery evidence even when no implementation item is done', async () => {
  h = await startRuntime()
  directory = mkdtempSync(join(tmpdir(), 'project-quality-red-empty-'))
  let project = planWithModel(h.runtime.store, { requirement: '修复发票金额边界并补单测', type: 'bugfix', risk: 'low',
    repository: directory }, 'Admin')
  saveProject(h.runtime.store, project)
  project = updateProjectVerification(h.runtime.store, project.id, { enforced: true, reviewPasses: 1, required: ['unit'] }, 'Admin')
  recordReview(project, { verdict: 'passed', summary: '已复核', findings: [] }, '审查员', 1)
  addProjectDefect(project, { title: '旧单元测试未通过：node -e "process.exit(1)"', severity: 'major',
    command: 'node -e "process.exit(1)"', checkKind: 'unit', evidence: 'OLD FAIL' })
  markDefectsFixed(project, '实现工程师', '根因：旧实现\n回归用例：node -e "process.exit(1)" 修复后应通过')
  saveProject(h.runtime.store, project)
  const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: false }) })
  h.subprocess.spawn.mockImplementation(spec => {
    const argv = [...spec.argv]
    const failing = argv.join(' ').includes('process.exit(1)')
    return { done: Promise.resolve({ exitCode: failing ? 1 : 0, signal: null }),
      collected: { stdout: reader(failing ? 'boom' : ''), stderr: reader('') } }
  })
  await h.runtime.runProjectQuality(project.id, { checks: [{ kind: 'unit', command: 'node -e "process.exit(1)"' }] }, 'Admin')
  const old = (getProject(h.runtime.store, project.id)!.defects ?? [])[0]!
  // The rebase runs before requeue decides there is no done item to reopen; the stale recovery must not survive.
  expect(old.status).toBe('reopened')
  expect(old.rootCause).toBeUndefined()
  expect(old.regressionCase).toBeUndefined()
})

it('a red quality run requeues the item and opens a fresh in-progress defect, not only a green run', async () => {
  h = await startRuntime()
  directory = mkdtempSync(join(tmpdir(), 'project-quality-red-'))
  let project = planWithModel(h.runtime.store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low',
    repository: directory }, 'Admin')
  saveProject(h.runtime.store, project)
  project = updateProjectVerification(h.runtime.store, project.id, { enforced: true, reviewPasses: 1, required: ['unit'] }, 'Admin')
  recordReview(project, { verdict: 'passed', summary: '已复核', findings: [] }, '审查员', 1)
  // A real red run can only requeue a finished implementation item; mark one done without touching the hand-in gate.
  project.workItems = project.workItems.map(item => IMPLEMENT_ROLES.includes(item.role) ? { ...item, status: 'done' as const } : item)
  // A defect already claiming its fix must be reopened and lose its old cause/regression on the red run.
  addProjectDefect(project, { title: '旧单元测试未通过：node -e "process.exit(1)"', severity: 'major',
    command: 'node -e "process.exit(1)"', checkKind: 'unit', evidence: 'OLD FAIL' })
  markDefectsFixed(project, '实现工程师', '根因：旧实现\n回归用例：node -e "process.exit(1)" 修复后应通过')
  const ticketId = 'q-red'
  project.workItems = project.workItems.map(item => IMPLEMENT_ROLES.includes(item.role) && !item.ticketId ? { ...item, ticketId } : item)
  h.runtime.store.set(KV.governance.screenshots(ticketId), { ticket: ticketId, at: '2026-11-30T00:00:00Z',
    assignmentId: 'a-old', binding: 'old', images: [{ path: 'old.png', caption: '旧图', bytes: 100 }] })
  saveProject(h.runtime.store, project)
  // The host fixture runs subprocesses with exit 0; make this one red so the failure path is the runtime's own.
  const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: false }) })
  h.subprocess.spawn.mockImplementation((spec: { argv: readonly string[] }) => {
    const argv = [...spec.argv]
    const failing = argv.join(' ').includes('process.exit(1)')
    return { done: Promise.resolve({ exitCode: failing ? 1 : 0, signal: null }),
      collected: { stdout: reader(failing ? 'boom' : ''), stderr: reader('') } }
  })

  const failed = await h.runtime.runProjectQuality(project.id, { checks: [{ kind: 'unit', command: 'node -e "process.exit(1)"' }] }, 'Admin')
  expect(failed.qualityRun?.status).toBe('failed')
  const after = getProject(h.runtime.store, project.id)!
  const defect = (after.defects ?? []).find(item => item.title.startsWith('单元测试未通过'))!
  expect(defect.status).toBe('in-progress')
  expect(defect.command).toBe('node -e "process.exit(1)"')
  expect(defect.rootCause).toBeUndefined()
  expect(after.workItems.some(item => IMPLEMENT_ROLES.includes(item.role) && (item.reworkRounds ?? 0) > 0)).toBe(true)
  // The red run also reopens the defect that claimed a fix and clears its stale prevention evidence.
  const old = (after.defects ?? []).find(item => item.title.startsWith('旧单元测试'))!
  expect(old.status).toBe('reopened')
  expect(old.rootCause).toBeUndefined()
  expect(old.regressionCase).toBeUndefined()
  // A red run invalidates the screenshots of the project's tickets, not just the project record.
  expect(h.runtime.store.get(KV.governance.screenshots(ticketId))).toBeUndefined()
})

it('lets a reviewer with write=false submit its blind result through the host, and rejects a mismatched checklist', async () => {
  h = await startRuntime()
  directory = mkdtempSync(join(tmpdir(), 'project-review-submit-'))
  let project = planWithModel(h.runtime.store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low',
    repository: directory }, 'Admin')
  saveProject(h.runtime.store, project)
  project = updateProjectVerification(h.runtime.store, project.id, { enforced: true, reviewPasses: 1, required: ['unit'] }, 'Admin')
  const reviewer = project.workItems.find(item => item.id === 'review')!
  reviewer.status = 'active'
  project.verification!.pendingReview = { at: '2026-11-30T00:00:00Z', digest: 'abc123', diffLines: 4, chunks: 1,
    files: ['src/invoice.mjs'], truncated: false }
  saveProject(h.runtime.store, project)
  const ticketId = 'review-submit-ticket'
  h.runtime.store.tickets.save({ id: ticketId, execution: { waker: { name: '代码审查员' } } } as never)
  project = attachProjectTicket(h.runtime.store, project.id, reviewer.id, ticketId)
  expect(() => h!.runtime.submitProjectReview(ticketId, { checklist: 'spec', verdict: 'passed', summary: 'wrong pass' }))
    .toThrow(/correctness/)
  const saved = h.runtime.submitProjectReview(ticketId, { verdict: 'passed', summary: '边界与测试已覆盖', findings: [] })
  expect(saved).toMatchObject({ saved: true, pass: 1, checklist: 'correctness' })
  expect(saved.path).toBe(reviewFilePath(project.id, reviewer.id))
  expect(existsSync(saved.path)).toBe(true)
  expect(JSON.parse(readFileSync(saved.path, 'utf8'))).toMatchObject({ verdict: 'passed', checklist: 'correctness' })
  expect(getProject(h.runtime.store, project.id)?.verification?.pendingReview?.digest).toBe('abc123')
})

it('sends the work back when a review ticket ends without a structured result', async () => {
  h = await startRuntime()
  directory = mkdtempSync(join(tmpdir(), 'project-review-missing-'))
  let project = planWithModel(h.runtime.store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low',
    repository: directory }, 'Admin')
  saveProject(h.runtime.store, project)
  project = updateProjectVerification(h.runtime.store, project.id, { enforced: true, reviewPasses: 1, required: ['unit'] }, 'Admin')
  // The fix already landed; only the blind review is left, and it will end without writing its result.
  project.workItems = project.workItems.map(item => IMPLEMENT_ROLES.includes(item.role)
    ? { ...item, status: 'done' as const, ticketId: `impl-${item.id}` } : item)
  project.workItems = project.workItems.map(item => item.id === 'review' ? { ...item, status: 'active' as const } : item)
  saveProject(h.runtime.store, project)
  const at = '2026-11-30T10:00:00.000Z'
  const ticketId = 'review-without-result'
  h.runtime.store.tickets.save({ id: ticketId, title: '独立代码审查', createdAt: at, updatedAt: at,
    origin: { triggerId: 'trigger-review', triggerIds: ['trigger-review'] }, channels: [], inputs: [], undelivered: [],
    assignments: [{ id: 'a1', state: 'ended', createdAt: at, endedAt: at, report: { state: 'ready', summary: '评审完成', at } }],
    ended: { at, by: 'executor', outcome: 'completed' }, execution: { waker: { name: '代码审查员' } } } as never)
  project = attachProjectTicket(h.runtime.store, project.id, 'review', ticketId)
  expect(project.workItems.find(item => item.id === 'review')?.ticketId).toBe(ticketId)
  await (h.runtime as unknown as { onProjectTicketEnded(ticket: unknown): Promise<void> })
    .onProjectTicketEnded(h.runtime.store.tickets.get(ticketId))
  const after = getProject(h.runtime.store, project.id)!
  // No usable result is a rework request: QA must not run against a diff nobody reviewed.
  const defect = (after.defects ?? []).find(item => item.title.includes('没有产出可用结论'))!
  expect(defect.status).toBe('in-progress')
  expect(after.workItems.find(item => item.id === 'review')?.status).toBe('pending')
  expect(after.workItems.filter(item => IMPLEMENT_ROLES.includes(item.role)).some(item => item.status === 'pending')).toBe(true)
  // The failed pass stays on record as evidence, but it does not hold the relay: the work goes back instead.
  expect(after.verification?.reviews.map(run => run.status)).toEqual(['failed'])
})

it('settles a project stage whose worker reported blocked and then went quiet', async () => {
  h = await startRuntime()
  directory = mkdtempSync(join(tmpdir(), 'project-stage-stalled-'))
  let project = planWithModel(h.runtime.store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low',
    repository: directory }, 'Admin')
  saveProject(h.runtime.store, project)
  project = updateProjectVerification(h.runtime.store, project.id, { enforced: true, reviewPasses: 1, required: ['unit'] }, 'Admin')
  const reportedAt = new Date(Date.now() - 30 * 60_000).toISOString()
  project.workItems = project.workItems.map(item => item.id === 'review' ? { ...item, status: 'active' as const } : item)
  project.status = 'active'
  project.startedAt = reportedAt
  saveProject(h.runtime.store, project)
  const ticketId = 'review-stalled'
  h.runtime.store.tickets.save({ id: ticketId, title: '独立代码审查', createdAt: reportedAt, updatedAt: reportedAt,
    origin: { triggerId: 'trigger-stalled', triggerIds: ['trigger-stalled'] }, mandate: { strength: 'normal' },
    channels: [], inputs: [], undelivered: [],
    assignments: [{ id: 'a1', state: 'running', createdAt: reportedAt, startedAt: reportedAt, deliveredAt: reportedAt,
      report: { state: 'blocked', summary: '评审岗位 write=no，无法落盘结果', at: reportedAt } }],
    execution: { waker: { name: '代码审查员' } } } as never)
  project = attachProjectTicket(h.runtime.store, project.id, 'review', ticketId)
  const runtime = h.runtime as unknown as { settleStalledProjectTickets(at: number): void;
    onProjectTicketEnded(ticket: unknown): Promise<void> }
  runtime.settleStalledProjectTickets(Date.now())
  const ended = h.runtime.store.tickets.get(ticketId)
  expect(ended?.ended?.outcome).toBe('stopped')
  expect(ended?.ended?.reason).toContain('30 分钟无进展')
  await runtime.onProjectTicketEnded(ended)
  const after = getProject(h.runtime.store, project.id)!
  expect(after.workItems.find(item => item.id === 'review')?.status).toBe('blocked')
  expect(after.status).toBe('blocked')
  expect(after.workItems.find(item => item.id === 'review')?.detail).toContain('岗位报告blocked')
})

it('keeps the integration branch local until the independent review gate passes', async () => {
  h = await startRuntime()
  directory = mkdtempSync(join(tmpdir(), 'project-push-gate-'))
  let project = planWithModel(h.runtime.store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low',
    repository: directory }, 'Admin')
  saveProject(h.runtime.store, project)
  project = getProject(h.runtime.store, project.id)!
  const item = project.workItems.find(candidate => candidate.id === 'fix')!
  project.workItems = project.workItems.map(candidate => candidate.id === item.id
    ? { ...candidate, status: 'done' as const, ticketId: undefined } : candidate)
  project.integration = { directory, branch: 'dsh/project-test', base: 'main', repository: 'acme/widgets',
    remote: 'git@github.com:acme/widgets.git', commit: 'abc1234', mergedItems: [item.id] }
  saveProject(h.runtime.store, project)

  // The host fixture's subprocess is a stub, so the assertions read what the runtime actually asked git to do.
  const pushes = () => h!.subprocess.spawn.mock.calls
    .map(call => (call[0] as { argv: string[] }).argv)
    .filter(argv => argv.includes('push'))
  const runtime = h.runtime as unknown as { publishProjectItem(project: unknown, itemId: string, actor: string): Promise<void> }
  // The review gate has not passed, so finishing the implementation item must not reach the remote.
  await runtime.publishProjectItem(getProject(h.runtime.store, project.id), item.id, 'System')
  expect(pushes()).toEqual([])
  expect(getProject(h.runtime.store, project.id)?.integration?.pushedAt).toBeUndefined()
  expect(getProject(h.runtime.store, project.id)?.events.some(event => event.action === 'project-push')).toBe(false)

  // Once the gate passes, the same branch is pushed with the reviewed commit.
  const signed = getProject(h.runtime.store, project.id)!
  signed.gates = signed.gates.map(gate => gate.id === 'code-review'
    ? { ...gate, status: 'passed' as const, decidedBy: 'auto' as const, evidence: '盲审两遍通过' } : gate)
  saveProject(h.runtime.store, signed)
  await runtime.publishProjectItem(getProject(h.runtime.store, project.id), item.id, 'System')
  expect(pushes()).toHaveLength(1)
  expect(pushes()[0]).toEqual(['git', 'push', '-u', 'origin', 'HEAD'])
  expect(getProject(h.runtime.store, project.id)?.integration?.pushedAt).toBeTruthy()
}, 20_000)


it('records a falsify suite only when the host itself sees it red and then green', async () => {
  h = await startRuntime()
  directory = mkdtempSync(join(tmpdir(), 'project-falsify-'))
  const redDirectory = join(directory, 'red'), greenDirectory = join(directory, 'green')
  mkdirSync(redDirectory); mkdirSync(greenDirectory)
  writeFileSync(join(redDirectory, 'limits.test.mjs'), 'export const case1 = 1\n')
  let project = planWithModel(h.runtime.store, { requirement: '给导出加开关并补反例套件', type: 'feature', risk: 'low',
    repository: directory }, 'Admin')
  saveProject(h.runtime.store, project)
  project = getProject(h.runtime.store, project.id)!
  project.integration = { directory: greenDirectory, branch: 'dsh/project-test', base: 'main',
    repository: 'acme/widgets', commit: 'abc1234' }
  project.workItems = project.workItems.map(item => item.id === 'falsify'
    ? { ...item, status: 'active' as const, ticketId: 't-falsify' } : item)
  saveProject(h.runtime.store, project)
  h.runtime.store.triggers.save({ id: 'trig-falsify', source: 'github', at: new Date().toISOString(), threads: [],
    meta: { projectId: project.id, projectItem: 'falsify' } } as never)
  h.runtime.store.tickets.save({ id: 't-falsify', title: '反例测试（证伪）', createdAt: '', updatedAt: '',
    origin: { triggerId: 'trig-falsify', triggerIds: ['trig-falsify'] }, mandate: { strength: 'normal' },
    channels: [], inputs: [], undelivered: [],
    assignments: [{ id: 'a1', state: 'running' }], execution: { directory: redDirectory, waker: { name: 'QA-验证' } } } as never)

  const runtime = h.runtime as unknown as { runFalsifyCheck(id: string, command: string): Promise<{ ok: boolean; reason?: string }>;
    git(directory: string, args: string[]): Promise<string> }
  runtime.git = async (_directory: string, args: string[]) => args[0] === 'diff' ? 'limits.test.mjs\n' : ''

  // The suite must fail on the unrepaired worktree and pass once the fix is in.
  h.hooks.exitCode = spec => spec.cwd === redDirectory ? 1 : 0
  const passed = await runtime.runFalsifyCheck('t-falsify', 'node --test limits.test.mjs')
  expect(passed.ok).toBe(true)
  const recorded = getProject(h.runtime.store, project.id)!
  expect(recorded.falsify).toMatchObject({ command: 'node --test limits.test.mjs',
    red: { exit: 1, directory: redDirectory }, green: { exit: 0, directory: greenDirectory } })
  expect(recorded.events.some(event => event.action === 'falsify-verified')).toBe(true)
  // The suite is only borrowed into the integrated tree for the green run, never left there.
  expect(existsSync(join(greenDirectory, 'limits.test.mjs'))).toBe(false)
  expect(gateBlockers(recorded, 'code-review')).toEqual([])

  // A suite that also passes before the fix proves nothing, and the review gate keeps saying so.
  h.hooks.exitCode = () => 0
  const fake = await runtime.runFalsifyCheck('t-falsify', 'node --test limits.test.mjs')
  expect(fake.ok).toBe(false)
  expect(fake.reason).toContain('证明不了缺陷')
  const rejected = getProject(h.runtime.store, project.id)!
  expect(rejected.events.some(event => event.action === 'falsify-rejected')).toBe(true)
  expect(gateBlockers(rejected, 'code-review').join()).toContain('证明不了缺陷')
})

it('records what a finished stage changed, so the panel can show it without opening the ticket', async () => {
  h = await startRuntime()
  directory = mkdtempSync(join(tmpdir(), 'project-delivery-'))
  let project = planWithModel(h.runtime.store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low',
    repository: directory }, 'Admin')
  saveProject(h.runtime.store, project)
  project = getProject(h.runtime.store, project.id)!
  const item = project.workItems.find(work => IMPLEMENT_ROLES.includes(work.role))!
  item.status = 'done'
  item.ticketId = 't-fix'
  item.detail = '把边界从 > 改成 >=，并补了金额上下限单测'
  item.delivery = { summary: item.detail, at: '2026-11-30T01:00:00Z', actor: '实现工程师' }
  saveProject(h.runtime.store, project)
  h.runtime.store.tickets.save({ id: 't-fix', title: '修复', createdAt: '', updatedAt: '',
    origin: { triggerId: 'trig-fix', triggerIds: ['trig-fix'] }, mandate: { strength: 'normal' },
    channels: [], inputs: [], undelivered: [], assignments: [{ id: 'a1', state: 'ended' }],
    execution: { directory, waker: { name: '实现工程师' } } } as never)

  // The host fixture does not run git, so the assertions read the commands the runtime asked for and the record it kept.
  const runtime = h.runtime as unknown as { publishProjectItem(project: unknown, itemId: string, actor: string): Promise<void>;
    git(directory: string, args: string[]): Promise<string> }
  runtime.git = async (_directory: string, args: string[]) => {
    if (args[0] === 'status') return ''
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return 'dsh/project-test'
    if (args[0] === 'rev-parse') return 'abc1234def5678'
    if (args[0] === 'remote') return 'git@github.com:acme/widgets.git'
    if (args[0] === 'show' && args.includes('--name-status')) return 'M\tsrc/invoice.mjs\nA\tsrc/invoice.test.mjs\n'
    if (args[0] === 'show' && args.includes('--shortstat')) return ' 2 files changed, 8 insertions(+), 2 deletions(-)'
    return ''
  }
  await runtime.publishProjectItem(getProject(h.runtime.store, project.id), item.id, 'System')
  const recorded = getProject(h.runtime.store, project.id)!.workItems.find(work => work.id === item.id)!
  expect(recorded.delivery?.summary).toContain('把边界从 > 改成 >=')
  expect(recorded.delivery?.commit).toBe('abc1234d')
  expect(recorded.delivery?.files).toEqual([{ status: 'M', path: 'src/invoice.mjs' },
    { status: 'A', path: 'src/invoice.test.mjs' }])
  expect(recorded.delivery?.stat).toContain('2 files changed')
})

it('registers the review submit tool only on a review ticket', () => {
  const ticket = { id: 't-review' } as never
  const names = (review: boolean) => executorTools({ isReviewTicket: () => review,
    github: { deployment: { github: { login: 'bot' } } },
    review: { submit: () => ({ saved: true as const, path: '', pass: 1 as const, checklist: 'correctness' as const }) } } as unknown as ExecutorToolsHost,
  ticket).map(tool => tool.name)
  expect(names(true)).toContain('orchestrator_review_submit')
  expect(names(false)).not.toContain('orchestrator_review_submit')
})
