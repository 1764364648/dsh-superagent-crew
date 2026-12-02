/** The Session title a project node gets: the relay position and the role, so the DSH session list is navigable. */
import { describe, expect, it } from 'vitest'
import type { Project } from '../src/app/projects.ts'
import type { Ticket } from '../src/core/index.ts'
import { workerTitle } from '../src/executor/dsh.ts'
import { KV } from '../src/kv.ts'

type Host = Parameters<typeof workerTitle>[0]

const items = [
  { id: 'i1', title: '分诊定位', roleName: '缺陷分诊' },
  { id: 'i2', title: '修复税额边界', roleName: '实现工程师' },
  { id: 'i3', title: '代码审查', roleName: '代码审查员' },
]
const project = { id: 'proj-1', title: '发票税额边界缺陷', workItems: items.map(item => ({
  ...item, role: 'qa', objective: '目标', acceptance: '验收', dependsOn: [], status: 'pending',
})) } as unknown as Project

const ticket = (title: string): Ticket => ({ id: 'tk-1', title, origin: { triggerId: 'trg-1' } }) as unknown as Ticket

function host(meta: unknown, stored?: Project): Host {
  return { store: {
    triggers: { get: () => ({ meta } as never) },
    get: (key: string) => key === KV.projects.project('proj-1') ? stored : undefined,
  } } as unknown as Host
}

describe('worker session title', () => {
  it('names the position in the relay and the role of a project node', () => {
    expect(workerTitle(host({ projectId: 'proj-1', projectItem: 'i2' }, project), ticket('修复税额边界')))
      .toBe('[2/3] 实现工程师 · 修复税额边界')
  })

  it('keeps the ticket title for a ticket outside a project', () => {
    expect(workerTitle(host(undefined, project), ticket('临时工单'))).toBe('临时工单')
    expect(workerTitle(host({ projectItem: 'i1' }, project), ticket('临时工单'))).toBe('临时工单')
  })

  it('keeps the ticket title when the project or the node is gone', () => {
    expect(workerTitle(host({ projectId: 'proj-1', projectItem: 'i2' }), ticket('旧工单'))).toBe('旧工单')
    expect(workerTitle(host({ projectId: 'proj-1', projectItem: 'i9' }, project), ticket('旧工单'))).toBe('旧工单')
  })
})
