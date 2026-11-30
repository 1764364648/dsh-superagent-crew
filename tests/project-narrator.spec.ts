import { describe, expect, it, vi } from 'vitest'
import { ProjectNarrator } from '../src/app/project-narrator.ts'
import type { Project, ProjectGate, ProjectWorkItem } from '../src/app/projects.ts'

function item(id: string, title: string, roleName: string, status: ProjectWorkItem['status'] = 'pending'): ProjectWorkItem {
  return { id, title, role: 'implementer', roleName, objective: `${title} 的可验收目标`, acceptance: '检查通过',
    dependsOn: [], status, flowNode: 'work', flowSkill: 'flow-execute' }
}

function gate(label: string): ProjectGate {
  return { id: 'design', label, status: 'pending', required: true, ownerRoles: ['pm'], itemIds: [], detail: '', ownerApproval: false }
}

function project(events: Project['events'] = []): Project {
  return {
    id: 'proj-1', title: '崩溃日志导出开关', requirement: '加一个导出开关', type: 'bugfix', risk: 'low', repository: '',
    status: 'planned', dri: '技术负责人',
    team: [{ role: 'pm', roleName: '项目经理', charter: '统筹', missing: false },
      { role: 'implementer', roleName: '实现工程师', charter: '实现', missing: false }],
    workItems: [item('fix', '修复导出开关', '实现工程师'), item('review', '代码审查', '代码审查员')],
    gates: [gate('设计 / 方案评审')], blockers: [], signals: [], rationale: 'fixture',
    createdAt: '2026-11-30T00:00:00Z', updatedAt: '2026-11-30T00:00:00Z', createdBy: 'Admin', events,
  }
}

describe('ProjectNarrator', () => {
  it('posts the assignment and current step on first sight, then does not repeat it', async () => {
    const sent: string[] = []
    let cursor: number | undefined
    const narrator = new ProjectNarrator({
      enabled: () => true, projects: () => [project()], cursor: () => cursor,
      saveCursor: (_id, value) => { cursor = value }, send: async (_id, _seq, text) => { sent.push(text) }, log: () => {},
    })
    await narrator.tick()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('项目经理已进场，接手「崩溃日志导出开关」并完成点将')
    expect(sent[0]).toContain('2 个岗位、2 道工序')
    expect(sent[0]).toContain('点名进场：')
    expect(sent[0]).toContain('下一棒：第 1/2 棒「修复导出开关」（实现工程师），work（实现） · 技能 flow-execute')
    expect(sent[0]).toContain('严格串行接力')
    expect(cursor).toBe(0)
    await narrator.tick()
    expect(sent).toHaveLength(1)
  })

  it('posts a start line and a finish line that names the next workflow', async () => {
    const events: Project['events'] = []
    const model = project(events)
    const sent: string[] = []
    let cursor: number | undefined
    const narrator = new ProjectNarrator({
      enabled: () => true, projects: () => [model], cursor: () => cursor,
      saveCursor: (_id, value) => { cursor = value }, send: async (_id, _seq, text) => { sent.push(text) }, log: () => {},
    })
    await narrator.tick()
    model.status = 'active'
    model.workItems[0]!.status = 'active'
    events.push({ at: '2026-11-30T00:01:00Z', actor: 'Admin', action: 'start-item', detail: '修复导出开关 → 实现工程师' })
    await narrator.tick()
    expect(sent[1]).toContain('▶ 第 1/2 棒「修复导出开关」交棒：实现工程师（实现工程师）接手 · work（实现） · 技能 flow-execute')
    model.workItems[0]!.status = 'done'
    events.push({ at: '2026-11-30T00:02:00Z', actor: 'Admin', action: 'finish-item', detail: '修复导出开关：已完成，测试通过' })
    await narrator.tick()
    expect(sent[2]).toContain('✅ 第 1/2 棒「修复导出开关」完成：已完成，测试通过')
    expect(sent[2]).toContain('🔁 下一棒交给：第 2/2 棒「代码审查」（代码审查员）')
    expect(cursor).toBe(2)
    await narrator.tick()
    expect(sent).toHaveLength(3)
  })

  it('keeps the cursor when delivery fails, so the same step is retried rather than lost', async () => {
    const events: Project['events'] = []
    const sent: string[] = []
    let cursor: number | undefined
    let fail = true
    const narrator = new ProjectNarrator({
      enabled: () => true, projects: () => [project(events)], cursor: () => cursor,
      saveCursor: (_id, value) => { cursor = value },
      send: async (_id, _seq, text) => { if (fail) throw new Error('no main Session'); sent.push(text) }, log: vi.fn(),
    })
    await narrator.tick()
    expect(cursor).toBeUndefined()
    expect(sent).toHaveLength(0)
    fail = false
    await narrator.tick()
    expect(sent).toHaveLength(1)
    expect(cursor).toBe(0)
  })
})
