/** The operator's memory panel: an inventory that spans roles, honest deletions, and a per-layer count. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { MemoryService } from '../src/app/memory.ts'
import { ROLE_LIBRARY } from '../src/app/projects.ts'
import { memoryPanelView } from '../src/app/views/governance.ts'

let directory: string
let store: Store
let memory: MemoryService
let audited: { action: string; detail: string; actor: string }[]
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'memory-panel-'))
  store = new Store(join(directory, 'db.sqlite'))
  audited = []
  memory = new MemoryService(store, event => audited.push({ action: event.action, detail: event.detail, actor: event.actor ?? 'executor' }))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

const frontend = { ...ROLE_LIBRARY.frontend.profile }
const DAY = 24 * 60 * 60 * 1000

describe('memory panel', () => {
  it('lists rows of every role and counts them per layer', () => {
    memory.write({ role: '前端工程师', ticket: 't-1', profile: frontend, scope: 'working', text: '登录页改两列' })
    const view = memoryPanelView(memory.inventory())
    expect(view.entries).toHaveLength(1)
    expect(view.entries[0]).toMatchObject({ scope: 'working', role: '前端工程师', ticket: 't-1' })
    expect(view.layers).toEqual({ working: 1, episodic: 0, semantic: 0 })
  })

  it('narrows by role, layer and text without widening any role\'s own access', () => {
    const label = frontend.knowledge[0]!
    memory.write({ role: '前端工程师', ticket: 't-1', profile: frontend, scope: 'working', text: '按钮要有焦点态' })
    memory.write({ role: '前端工程师', ticket: 't-1', profile: frontend, scope: 'semantic', text: '焦点态是验收项', source: label })
    expect(memory.inventory({ scope: 'semantic' }).map(item => item.scope)).toEqual(['semantic'])
    expect(memory.inventory({ query: '焦点态' })).toHaveLength(2)
    expect(memory.inventory({ role: '没人' })).toHaveLength(0)
  })

  it('removes one row by id, audits who deleted it, and reports a missing row honestly', () => {
    const written = memory.write({ role: '前端工程师', ticket: 't-1', profile: frontend, scope: 'working', text: '临时状态' })
    expect(memory.remove(written.id, 'Admin')).toBe(true)
    expect(memory.inventory()).toHaveLength(0)
    expect(memory.remove(written.id, 'Admin')).toBe(false)
    expect(audited.at(-1)!.detail).toContain(written.id)
    expect(audited.at(-1)!.actor).toBe('Admin')
  })

  it('keeps an expired row out of the panel even before a prune runs', () => {
    memory.write({ role: '前端工程师', ticket: 't-1', profile: frontend, scope: 'working', text: '昨天的状态',
      now: new Date(Date.now() - 2 * DAY) })
    expect(memory.inventory()).toHaveLength(0)
  })
})
