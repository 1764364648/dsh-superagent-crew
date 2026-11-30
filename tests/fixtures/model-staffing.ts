/**
 * Test-only helper that stands in for the project-manager model.
 *
 * Production project planning never invents a roster: it only accepts the model's named seats and employees. Tests that
 * exercise downstream gates still need a planned project, so this helper maps the employees already present in the
 * store to their best-fitting role. It is a fixture, not production staffing logic.
 */
import { bestRoleFor, ensureProjectWorkforce, planProject, PROJECT_ROLE_IDS,
  type ProjectPlanInput, type ProjectRoleId, type ProjectStaffing } from '../../src/app/projects.ts'
import type { Store } from '../../src/app/store.ts'
import { listWakers } from '../../src/app/wakers.ts'

export const modelStaffing = (store: Store, pinnedWakerIds: string[] = []): ProjectStaffing => {
  // A downstream gate test needs every seat the DAG may touch. Explicitly instantiate the fixture workforce first; this
  // is test setup, not the production planner, which never creates a seat the model did not name.
  ensureProjectWorkforce(store, PROJECT_ROLE_IDS)
  const roster = listWakers(store).filter(waker => waker.enabled)
  const usedRoles = new Set<ProjectRoleId>()
  const usedIds = new Set<string>()
  const assignments: { role: ProjectRoleId; wakerId: string }[] = []
  const take = (wakerId: string) => {
    if (usedIds.has(wakerId)) return
    const waker = roster.find(candidate => candidate.id === wakerId)
    if (!waker) return
    const role = bestRoleFor(waker)
    if (!role || usedRoles.has(role)) return
    usedRoles.add(role)
    usedIds.add(waker.id)
    assignments.push({ role, wakerId: waker.id })
  }
  for (const id of pinnedWakerIds) take(id)
  for (const waker of roster) take(waker.id)
  if (!assignments.length) throw new Error('test fixture has no enabled employee that fits a project seat')
  return {
    source: 'model',
    model: 'test/project-manager',
    rationale: '测试替身：按现有员工名册模拟项目经理模型点名',
    roles: assignments.map(entry => entry.role),
    assignments,
  }
}

export const planWithModel = (store: Store, input: ProjectPlanInput, actor = 'Admin') =>
  planProject(store, { ...input, staffing: input.staffing ?? modelStaffing(store, input.pinnedWakerIds) }, actor)
