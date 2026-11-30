import { modelStaffing, planWithModel } from './fixtures/model-staffing.ts'
/** The board is a mirror of the real gate: it must show every runtime check, including the project evidence, and neither
 *  a page refresh may open a hold nor a hold may be reported open while the merge action would refuse. */
import { afterEach, expect, it } from 'vitest'
import { KV } from '../src/kv.ts'
import { planProject, saveProject, updateProjectVerification, listProjects } from '../src/app/projects.ts'
import { listWakers } from '../src/app/wakers.ts'
import { feishu, startRuntime, type Host } from './fixtures/host.ts'

let h: Host | undefined
afterEach(async () => { await h?.stop(); h = undefined })

it('shows the runtime merge gate, project check included, and raises nothing on read', async () => {
  h = await startRuntime()
  const trigger = feishu('1', '@bot 改发票税额')
  h.runtime.receive(trigger)
  await h.runtime.idle()
  const result = await h.route({ kind: 'accept', trigger_id: trigger.id, title: '改发票税额', worktree_name: 'invoice-tax',
    acknowledgement: '收到，改发票税额。' })
  await h.runtime.idle()
  const ticketId = (result.ticket as { ticket_id: string }).ticket_id
  const patch = ['diff --git a/src/tax.js b/src/tax.js', '--- a/src/tax.js', '+++ b/src/tax.js', '@@ -1 +1 @@',
    '-const rate = 0.13', '+const rate = 0.06'].join('\n')
  h.runtime.store.set(KV.chat.review(ticketId), { at: '2026-11-30T00:00:00Z', stat: ' src/tax.js | 2 +-', patch,
    files: [{ path: 'src/tax.js', additions: 1, deletions: 1 }], truncated: false })
  Object.assign(h.controller, { modelCatalog: async () => ({ default: { provider: 'p', model: 'm1' },
    routableProviders: ['p'], groups: [], failures: [] }) })
  const page = await h.runtime.governancePage()
  const row = page.attempts.find(item => item.ticketId === ticketId)
  expect(row).toBeTruthy()
  const keys = row!.merge.checks.map(check => check.key)
  expect(keys).toContain('project')
  expect(keys).toContain('checkpoint')
  expect(keys).toContain('evidence')
  const runtimeCheck = h.runtime.mergeCheck(ticketId, { raise: false })
  expect(row!.merge.allowed).toBe(runtimeCheck.allowed)
  // The card is the runtime gate, not a lookalike: same checks in the same order with the same labels.
  expect(row!.merge.checks.map(check => `${check.key}:${check.label}`))
    .toEqual(runtimeCheck.checks.map(check => `${check.key}:${check.label}`))
  expect(runtimeCheck.checks).toHaveLength(13)
  const projectCheck = row!.merge.checks.find(check => check.key === 'project')!
  // A ticket outside any project has no project evidence to re-check, so this one may read open; what the page must
  // never do is disagree with the gate it mirrors, which the equality above already pins down.
  expect(typeof projectCheck.ok).toBe('boolean')
  // Reading the board is not a hold: the approval queue stays empty, and only the real gate raises the checkpoint.
  expect(page.approvals.filter(item => item.ticket === ticketId)).toHaveLength(0)
  expect(h.runtime.mergeCheck(ticketId).record).toBeUndefined()
  expect(h.runtime.governance.approvals().filter(item => item.ticket === ticketId)).toHaveLength(1)
  // Reading the board after a diff changed must not deny the old approved card or dispatch rework; it only stops counting
  // that card as valid. The real merge action is the only caller allowed to revoke it.
  const checkpoint = h.runtime.governance.approvals().find(item => item.ticket === ticketId)!
  h.runtime.governance.decideApproval(checkpoint.id, 'approved', 'Admin')
  const changedPatch = patch.replace('0.06', '0.09')
  h.runtime.store.set(KV.chat.review(ticketId), { at: '2026-11-30T00:00:00Z', stat: ' src/tax.js | 2 +-',
    patch: changedPatch, files: [{ path: 'src/tax.js', additions: 1, deletions: 1 }], truncated: false })
  const readOnly = h.runtime.mergeCheck(ticketId, { raise: false })
  expect(readOnly.allowed).toBe(false)
  expect(h.runtime.governance.approvals().find(item => item.id === checkpoint.id)?.state).toBe('approved')
  expect(h.runtime.governance.approvals().filter(item => item.ticket === ticketId)).toHaveLength(1)
  // The panel's "re-check gate" endpoint is also read-only: it must not deny an approved card or dispatch rework.
  const apiCheck = await h.api('POST', `governance/merge/${ticketId}/check`)
  expect(apiCheck.status).toBe(200)
  expect(h.runtime.governance.approvals().find(item => item.id === checkpoint.id)?.state).toBe('approved')
  expect(h.runtime.governance.approvals().filter(item => item.ticket === ticketId)).toHaveLength(1)

  // An enforced project with a red typecheck must turn the same project check red on the page, not just be a boolean.
  const projectModel = planWithModel(h.runtime.store, { requirement: '修复发票税额边界并补类型检查', type: 'bugfix', risk: 'low' }, 'Admin')
  saveProject(h.runtime.store, projectModel)
  const withVerification = updateProjectVerification(h.runtime.store, projectModel.id, { enforced: true, required: ['typecheck'] }, 'Admin')
  withVerification.workItems[0]!.ticketId = ticketId
  withVerification.verification!.checks.push({ kind: 'typecheck', command: 'npx tsc --noEmit', ok: false, output: 'error TS2322', at: '2026-11-30T00:00:00Z' })
  saveProject(h.runtime.store, withVerification)
  const afterProject = await h.runtime.governancePage()
  const afterRow = afterProject.attempts.find(item => item.ticketId === ticketId)!
  const redProject = afterRow.merge.checks.find(check => check.key === 'project')!
  expect(redProject.ok).toBe(false)
  expect(redProject.detail).toContain('类型检查未通过')
  expect(redProject.detail).toContain('tsc')
  const runtimeAfterProject = h.runtime.mergeCheck(ticketId, { raise: false })
  expect(redProject.ok).toBe(runtimeAfterProject.checks.find(check => check.key === 'project')!.ok)
  // Projects are created only from the model's named team; preflight still keeps a restore point.
  const snapshots = h.runtime.governance.snapshots().length
  h.runtime.createProject({ requirement: '新增审计导出功能', type: 'feature',
    staffing: modelStaffing(h.runtime.store) }, 'Admin')
  expect(h.runtime.governance.snapshots().length).toBe(snapshots + 1)
})

it('a failed project save leaves the preflight snapshot but no half-built seats or project', async () => {
  h = await startRuntime()
  const staffing = modelStaffing(h.runtime.store)
  const beforeWakers = listWakers(h.runtime.store)
  const beforeProjects = listProjects(h.runtime.store).length
  const beforeSnapshots = h.runtime.governance.snapshots().length
  const original = h.runtime.store.set.bind(h.runtime.store)
  ;(h.runtime.store as unknown as { set: typeof h.runtime.store.set }).set = (key, value) => {
    if (key.startsWith(KV.projects.project.prefix)) throw new Error('项目保存失败')
    return original(key, value)
  }
  try {
    expect(() => h!.runtime.createProject({ requirement: '新增审计导出功能', type: 'feature', staffing }, 'Admin'))
      .toThrow('项目保存失败')
  } finally {
    ;(h.runtime.store as unknown as { set: typeof h.runtime.store.set }).set = original
  }
  expect(listWakers(h.runtime.store)).toEqual(beforeWakers)
  expect(listProjects(h.runtime.store)).toHaveLength(beforeProjects)
  // The preflight snapshot is a restore point and stays even when the transaction rolls back.
  expect(h.runtime.governance.snapshots().length).toBe(beforeSnapshots + 1)
})


