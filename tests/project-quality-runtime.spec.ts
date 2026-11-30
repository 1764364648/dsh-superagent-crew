/** End-to-end: the real runtime quality runner, not a helper call, must rerun a defect's command before closing it. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { addProjectDefect, getProject, IMPLEMENT_ROLES, markDefectsFixed, planProject, saveProject, updateProjectVerification } from '../src/app/projects.ts'
import { KV } from '../src/kv.ts'
import { recordReview } from '../src/app/verification.ts'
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
  let project = planProject(h.runtime.store, { requirement: '修复发票金额边界并补单测', type: 'bugfix', risk: 'low',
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
  let project = planProject(h.runtime.store, { requirement: '修复发票金额边界并补集成用例', type: 'bugfix', risk: 'low',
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
  let project = planProject(h.runtime.store, { requirement: '修复发票金额边界并补单测', type: 'bugfix', risk: 'low',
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
  let project = planProject(h.runtime.store, { requirement: '修复发票金额边界', type: 'bugfix', risk: 'low',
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
