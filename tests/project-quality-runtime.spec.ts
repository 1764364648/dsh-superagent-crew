/** End-to-end: the real runtime quality runner, not a helper call, must rerun a defect's command before closing it. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { addProjectDefect, getProject, markDefectsFixed, planProject, saveProject, updateProjectVerification } from '../src/app/projects.ts'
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
