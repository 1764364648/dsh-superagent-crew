/** Governance records: usage totals, configuration snapshots and restore, command approvals, audit, knowledge, attempts, and evals. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { Governance, knowledgePrompt, withKnowledge, type AuditEvent, type AttemptEvidence } from '../src/app/governance.ts'
import { listWakers, saveWaker } from '../src/app/wakers.ts'
import { KV } from '../src/kv.ts'

let directory: string
let store: Store
let governance: Governance
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orchestrator-governance-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
  governance = new Governance(store)
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

it('adds token usage to the ticket and the month without recomputing either', () => {
  governance.recordUsage('t1', { inputTokens: 10, outputTokens: 5, totalTokens: 15 })
  governance.recordUsage('t1', { inputTokens: 2, outputTokens: 3, totalTokens: 5 })
  expect(governance.usage('t1')).toMatchObject({ inputTokens: 12, outputTokens: 8, totalTokens: 20 })
  expect(governance.monthUsage()).toMatchObject({ inputTokens: 12, outputTokens: 8, totalTokens: 20 })
})

it('restores a workforce snapshot and records the restore before it changes anything', () => {
  expect(governance.snapshot('test', 'baseline').revision).toBe(1)
  saveWaker(store, { name: 'Lead', role: 'PM', brief: 'b', instruction: 'i', directory: '', skills: [], tools: [],
    memory: '', match: [], enabled: true })
  expect(listWakers(store)).toHaveLength(1)
  governance.restore(1, 'test')
  expect(listWakers(store)).toHaveLength(0)
  expect(governance.snapshots(2)[0]).toMatchObject({ revision: 2, action: 'restore 1' })
  expect(governance.auditLog(1)[0]).toMatchObject({ kind: 'config', action: 'restore' })
})

it('holds a sensitive command for one approval, then consumes it so a second run asks again', () => {
  const refusal = governance.commandGate('t1', 'bash', { command: 'git tag v1.0' })
  expect(refusal).toContain('approval gate')
  const pending = governance.approvals().find(item => item.state === 'pending')!
  expect(pending).toMatchObject({ ticket: 't1', category: 'tag' })
  // A signature carries the one-time code shown on the card, and the same card cannot be signed twice.
  expect(() => governance.decideApproval(pending.id, 'approved', 'test', undefined, 'ZZZZZZZZZZ')).toThrow('挑战码不对')
  expect(governance.alerts().some(event => event.action === 'challenge-mismatch')).toBe(true)
  governance.decideApproval(pending.id, 'approved', 'test', undefined, pending.challenge!)
  expect(governance.commandGate('t1', 'bash', { command: 'git tag v1.0' })).toBeUndefined()
  expect(governance.approvals().find(item => item.id === pending.id)?.usedAt).toBeTruthy()
  expect(governance.commandGate('t1', 'bash', { command: 'git tag v1.0' })).toContain('approval gate')
})

it('searches knowledge by title, body, and tag, and refuses to overwrite a missing id', () => {
  const first = governance.saveKnowledge({ title: 'RAW lines', body: 'Do not filter stack continuations', tags: ['sample'] })
  const second = governance.saveKnowledge({ title: 'Release', body: 'Freeze before tagging', tags: ['release'] })
  expect(governance.searchKnowledge('continuations').map(item => item.id)).toEqual([first.id])
  expect(governance.searchKnowledge('sample').map(item => item.id)).toEqual([first.id])
  expect(governance.searchKnowledge('').map(item => item.id).sort()).toEqual([first.id, second.id].sort())
  expect(() => governance.saveKnowledge({ id: 'missing', title: 'x', body: 'y' })).toThrow('not found')
})

it('counts one assignment separately, keeps attempt evidence, and never mixes attempts', () => {
  governance.recordUsage('t1', { inputTokens: 10, outputTokens: 5, totalTokens: 15 }, 'a1')
  governance.recordUsage('t1', { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, 'a2')
  expect(governance.usage('t1')).toMatchObject({ totalTokens: 17 })
  expect(governance.attemptUsage('t1', 'a1')).toMatchObject({ totalTokens: 15 })
  expect(governance.attemptUsage('t1', 'a2')).toMatchObject({ totalTokens: 2 })
  const first: AttemptEvidence = { ticket: 't1', assignmentId: 'a1', index: 1, at: '2026-01-01T00:00:00Z',
    base: 'abc1234', head: 'def5678', dirtyAtStart: false, untracked: [], stat: '1 file changed', patch: '+x',
    files: [{ path: 'a.ts', additions: 1, deletions: 0 }], truncated: false, reportState: 'failed', reportSummary: 'missing test' }
  const second: AttemptEvidence = { ...first, assignmentId: 'a2', index: 2, base: 'def5678', head: 'fed8765',
    files: [{ path: 'b.ts', additions: 1, deletions: 0 }], patch: '+y', reportState: 'ready', reportSummary: 'fixed test' }
  governance.saveAttempt(first); governance.saveAttempt(second)
  expect(governance.attempts('t1').map(item => item.assignmentId)).toEqual(['a1', 'a2'])
  expect(governance.attempt('t1', 'a2')).toMatchObject({ base: 'def5678', files: [{ path: 'b.ts' }] })
})

it('chains audit rows so an edited row is detected, and re-seals legacy rows', () => {
  governance.audit({ kind: 'system', actor: 'tester', action: 'first', detail: 'one' })
  governance.audit({ kind: 'system', actor: 'tester', action: 'second', detail: 'two' })
  expect(governance.verifyAudit()).toMatchObject({ ok: true, checked: 2 })
  const exported = governance.auditExport(2)
  expect(exported).toMatchObject({ schema: 'dsh.audit.v1', verification: { ok: true, checked: 2 } })
  expect(exported.events.map(event => event.seq)).toEqual([1, 2])
  const second = store.get(KV.governance.audit(2)) as AuditEvent
  store.set(KV.governance.audit(2), { ...second, detail: 'tampered' })
  expect(governance.verifyAudit()).toMatchObject({ ok: false, brokenAt: 2 })
  expect(governance.resealAudit('tester').sealed).toBe(2)
  expect(governance.verifyAudit()).toMatchObject({ ok: true, checked: 3 })
})

it('injects only confirmed knowledge, with an id the worker can cite', () => {
  const candidate = governance.saveKnowledge({ title: 'Unverified note', body: 'Never do this', status: 'candidate' })
  expect(knowledgePrompt(store, 'unverified')).toBe('')
  governance.confirmKnowledge(candidate.id, 'tester')
  const prompt = knowledgePrompt(store, 'unverified')
  expect(prompt).toContain(`[${candidate.id}] Unverified note`)
  expect(prompt).toContain('Project knowledge (confirmed)')
  const assignment = withKnowledge('Fix the log parser', store, 'unverified')
  expect(assignment).toContain('Fix the log parser')
  expect(governance.knowledge().find(item => item.id === candidate.id)?.uses).toBe(1)
})
