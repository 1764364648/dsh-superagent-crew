/** Project stage lease: only the item that holds the baton may use its ticket's tools or be resumed. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { assertProjectStageOpen, projectStageOpen, projectStartGate, takeProjectItem, type Project } from '../src/app/projects.ts'
import type { Ticket, Trigger } from '../src/core/index.ts'

let directory: string
let store: Store
const at = '2026-12-01T00:00:00.000Z'

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orchestrator-stage-gate-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

const project = (status: Project['status'], itemStatus: 'pending' | 'active' | 'done' | 'blocked', ticketId = 't1'): Project => ({
  id: 'p1', title: '阶段门', type: 'feature', risk: 'low', status,
  team: [{ role: 'implementer', roleName: '实现', profileKind: 'waker', profileId: 'w-dev', profileName: '开发',
    missing: false, charter: '实现' }],
  workItems: [{ id: 'implement', title: '实现导出', role: 'implementer', roleName: '实现', objective: '', acceptance: '',
    dependsOn: [], status: itemStatus, ticketId, owner: { role: 'implementer', roleName: '实现', profileKind: 'waker', profileId: 'w-dev',
      profileName: '开发' } }],
  gates: [], blockers: [], signals: [], events: [], createdAt: at, updatedAt: at, createdBy: 'Admin',
} as unknown as Project)

const boundTrigger = (projectId = 'p1', itemId = 'implement'): Trigger => ({
  id: 'tr1', source: 'chat', threads: [{ source: 'chat', id: 'chat-1' }], actor: { source: 'chat', id: 'chat' },
  human: true, at, text: '开工', meta: { projectId, item: itemId, projectItem: itemId },
})

const boundTicket = (ended = false): Ticket => ({
  id: 't1', title: '实现导出', origin: { triggerId: 'tr1' }, assignments: [], createdAt: at, updatedAt: at,
  ...(ended ? { ended: { at, by: 'system' as const, outcome: 'completed' as const } } : {}),
} as unknown as Ticket)

const bind = (projectValue: Project, ticket: Ticket): void => {
  store.set(KV.projects.project(projectValue.id), projectValue)
  store.triggers.save(boundTrigger())
  store.tickets.save(ticket)
}

it('allows tools only while the project item holds the baton', () => {
  bind(project('active', 'active'), boundTicket())
  expect(projectStageOpen(store, 't1')).toBe(true)
  expect(() => assertProjectStageOpen(store, 't1')).not.toThrow()

  const done = project('active', 'done')
  store.set(KV.projects.project(done.id), done)
  expect(projectStageOpen(store, 't1')).toBe(false)
  expect(() => assertProjectStageOpen(store, 't1')).toThrow('已结束或不是当前工单')
})

it('refuses a project ticket that ended before the item was settled', () => {
  bind(project('active', 'active'), boundTicket(true))
  expect(projectStageOpen(store, 't1')).toBe(false)
  expect(() => assertProjectStageOpen(store, 't1')).toThrow('已结束')
})

it('refuses an item whose current ticket was re-dispatched, even while the item is active', () => {
  bind(project('active', 'active', 't-old'), boundTicket())
  expect(projectStageOpen(store, 't1')).toBe(false)
  expect(() => assertProjectStageOpen(store, 't1')).toThrow('不是当前工单')

  const current = project('active', 'active', 't1')
  store.set(KV.projects.project(current.id), current)
  expect(projectStageOpen(store, 't1')).toBe(true)
})

it('does not restrict a ticket outside any project', () => {
  store.tickets.save({ id: 'plain', title: '单任务', origin: { triggerId: 'tr-plain' }, assignments: [], createdAt: at, updatedAt: at } as unknown as Ticket)
  expect(projectStageOpen(store, 'plain')).toBe(true)
  expect(() => assertProjectStageOpen(store, 'plain')).not.toThrow()
})

it('refuses to start a new item while the project is blocked', () => {
  // 阻塞必须是真原因：状态由工序和门现算，一个"自称 blocked"却没有失败门的项目不算数。
  const blocked = project('blocked', 'done')
  blocked.gates = [{ id: 'design', name: '设计门', required: true, itemIds: ['implement'], status: 'failed',
    decision: 'failed', evidence: '方案缺数据迁移', decidedBy: 'Admin', decidedAt: at, blockers: [] }] as unknown as Project['gates']
  store.set(KV.projects.project('p-blocked'), blocked)
  expect(() => takeProjectItem(store, 'p-blocked')).toThrow('项目已被阻塞或在等待发布')
})

it('starts a chat project only in its own chat and only after a newer human message', () => {
  const planned = { createdBy: 'chat-1', createdAt: '2026-12-01T10:00:00.000Z' }
  expect(projectStartGate(planned, 'chat-1', '2026-12-01T10:00:01.000Z')).toBeUndefined()
  // Same-turn plan+start: no newer human message exists, so the model's own call is not consent.
  expect(projectStartGate(planned, 'chat-1', '2026-12-01T10:00:00.000Z')).toContain('还没有收到你的确认')
  expect(projectStartGate(planned, 'chat-1', undefined)).toContain('还没有收到你的确认')
  expect(projectStartGate(planned, 'chat-2', '2026-12-01T10:00:01.000Z')).toContain('另一个会话')
})
