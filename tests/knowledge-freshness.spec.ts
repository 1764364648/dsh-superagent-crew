import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { KnowledgeIndex, lastVerifiedOf } from '../src/app/knowledge.ts'
import type { RoleProfile } from '../src/app/projects.ts'

const root = mkdtempSync(join(tmpdir(), 'dsh-knowledge-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

const profile = (path: string, freshnessDays = 30, section = 'Runbook'): RoleProfile =>
  ({ knowledgeSources: { runbook: { path, section, owner: 'delivery', freshnessDays } } } as unknown as RoleProfile)

describe('a stated verification day', () => {
  it('reads the day from front matter, a bullet, or a heading line', () => {
    expect(lastVerifiedOf('---\nlastVerified: 2026-11-20\n---\nBody')).toBe('2026-11-20')
    expect(lastVerifiedOf('- last_verified: 2026-02-01\n')).toBe('2026-02-01')
    expect(lastVerifiedOf('# Runbook\n\n> lastVerified = 2026-10-01\n')).toBe('2026-10-01')
    expect(lastVerifiedOf('# Runbook\n\nnothing here')).toBeUndefined()
    expect(lastVerifiedOf('lastVerified: 2026-02-30')).toBeUndefined()
  })

  it('clocks freshness from that day, so an old file confirmed yesterday is fresh', () => {
    const file = join(root, 'old-but-confirmed.md')
    writeFileSync(file, ['---', 'lastVerified: 2026-11-30', '---', '# Runbook', '', 'Deploy with the release gate.'].join('\n'))
    const index = new KnowledgeIndex(root)
    const status = index.status(profile(file), new Date('2026-12-02T09:00:00Z'))[0]!
    expect(status.freshness).toBe('fresh')
    expect(status.lastVerifiedAt).toBe('2026-11-30')
    expect(status.ageDays).toBe(2)
    expect(status.warning).toBeUndefined()
  })

  it('still falls back to mtime for a document that states no day, and keeps the stale warning honest', () => {
    const file = join(root, 'no-day.md')
    writeFileSync(file, '# Runbook\n\nDeploy with the release gate.\n')
    const longAgo = new Date('2026-10-18T00:00:00Z')
    utimesSync(file, longAgo, longAgo)
    const index = new KnowledgeIndex(root)
    const status = index.status(profile(file, 30), new Date('2026-12-02T09:00:00Z'))[0]!
    expect(status.lastVerifiedAt).toBeUndefined()
    expect(status.freshness).toBe('stale')
    expect(status.warning).toContain('file mtime')
  })

  it('carries the stated day into a hit so the worker can cite when it was verified', () => {
    const file = join(root, 'cited.md')
    writeFileSync(file, ['lastVerified: 2026-11-25', '# Runbook', '', 'The release gate needs two checks.'].join('\n'))
    const hits = new KnowledgeIndex(root).search(profile(file), 'release gate', 3, new Date('2026-12-02T09:00:00Z'))
    expect(hits[0]).toMatchObject({ label: 'runbook', freshness: 'fresh', lastVerifiedAt: '2026-11-25' })
  })
})
