/** Layered memory enforcement and knowledge freshness: TTL, source-backed semantic writes, and expired-source exclusion. */
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { MemoryService } from '../src/app/memory.ts'
import { KnowledgeIndex } from '../src/app/knowledge.ts'
import { ROLE_LIBRARY } from '../src/app/projects.ts'

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'memory-knowledge-'))
  store = new Store(join(directory, 'db.sqlite'))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

const frontend = {...ROLE_LIBRARY.frontend.profile }
const role = '前端工程师'
const ticket = 'ticket-1'
const DAY = 24 * 60 * 60 * 1000

describe('layered memory', () => {
  it('writes and reads working memory inside the ticket', () => {
    const memory = new MemoryService(store)
    const written = memory.write({ role, ticket, profile: frontend, scope: 'working', text: '登录页改为两列布局' })
    expect(written.expiresAt).toBeTruthy()
    const hits = memory.read({ role, ticket, profile: frontend, scope: 'working', query: '登录页' })
    expect(hits).toHaveLength(1)
    expect(hits[0]!.text).toContain('两列')
  })

  it('expires a working entry after its 24-hour TTL', () => {
    const memory = new MemoryService(store)
    memory.write({ role, ticket, profile: frontend, scope: 'working', text: '临时状态', now: new Date(Date.now() - 2 * DAY) })
    expect(memory.read({ role, ticket, profile: frontend, scope: 'working' })).toHaveLength(0)
    expect(memory.prune()).toBeGreaterThanOrEqual(0)
  })

  it('refuses semantic writes without a source this role owns', () => {
    const memory = new MemoryService(store)
    const label = frontend.knowledge[0]!
    expect(() => memory.write({ role, ticket, profile: frontend, scope: 'semantic', text: '按钮必须有焦点态' }))
      .toThrow(/needs a knowledge source/)
    expect(() => memory.write({ role, ticket, profile: frontend, scope: 'semantic', text: '按钮必须有焦点态', source: 'made-up-label' }))
      .toThrow(/not one of this role's knowledge labels/)
    const written = memory.write({ role, ticket, profile: frontend, scope: 'semantic', text: '按钮必须有焦点态', source: label })
    expect(written.source).toBe(label)
  })

  it('refuses writes when the profile closes the layer', () => {
    const memory = new MemoryService(store)
    const closed = { ...frontend, memoryScopes: { ...frontend.memoryScopes, working: { ...frontend.memoryScopes.working, write: false } } }
    expect(() => memory.write({ role, ticket, profile: closed, scope: 'working', text: '不应写入' })).toThrow(/no write access/)
  })

  it('refuses a ticket whose role has no versioned profile', () => {
    const memory = new MemoryService(store)
    expect(() => memory.write({ role: 'unknown', ticket, scope: 'working', text: '无档案' })).toThrow(/no versioned profile/)
  })

  it('refuses secret-shaped text and reports layer status', () => {
    const memory = new MemoryService(store)
    const secretShaped = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_')
    expect(() => memory.write({ role, ticket, profile: frontend, scope: 'episodic', text: `token=${secretShaped}` }))
      .toThrow(/secret material/)
    memory.write({ role, ticket, profile: frontend, scope: 'episodic', text: '一次回归失败' })
    const status = memory.status({ role, ticket, profile: frontend })
    expect(status.layers.episodic).toMatchObject({ readable: true, writable: true, ttl: '30d' })
    expect(status.layers.semantic.records).toBe(0)
  })
})

describe('knowledge freshness', () => {
  const build = (ageDays: number, shelfLife: number) => {
    const path = join(directory, 'guide.md')
    writeFileSync(path, '# Rollback\n\nDeploy rollback steps and observation window.\n', 'utf8')
    const old = new Date(Date.now() - ageDays * DAY)
    utimesSync(path, old, old)
    const profile = { ...frontend, knowledgeSources: { 'rollback-runbook': { path: 'guide.md', section: 'Rollback',
      owner: 'docs' as const, freshnessDays: shelfLife } } }
    return { profile, index: new KnowledgeIndex(directory) }
  }

  it('treats a file inside its shelf life as fresh', () => {
    const { profile, index } = build(1, 30)
    const status = index.status(profile)
    expect(status[0]).toMatchObject({ freshness: 'fresh', ageDays: 1 })
  })

  it('marks one to two shelf lives as stale with a warning and a score penalty', () => {
    const { profile, index } = build(40, 30)
    const hit = index.search(profile, 'rollback')[0]
    expect(hit).toMatchObject({ freshness: 'stale' })
    expect(hit!.warning).toMatch(/shelf life/)
  })

  it('excludes a source older than twice its shelf life', () => {
    const { profile, index } = build(90, 30)
    expect(index.status(profile)[0]!.freshness).toBe('expired')
    expect(index.search(profile, 'rollback')).toEqual([])
  })

  it('returns the exact path and section for a fresh hit', () => {
    const { profile, index } = build(2, 30)
    const hit = index.search(profile, 'rollback')[0]!
    expect(hit.path).toBe('guide.md')
    expect(hit.section).toBe('Rollback')
    expect(hit.snippet).toContain('rollback')
  })
})
