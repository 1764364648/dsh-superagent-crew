/** Per-role approval thresholds: one approver for every role, with a tier-specific deadline. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { Governance } from '../src/app/governance.ts'
import type { Ticket } from '../src/core/index.ts'
import { KV } from '../src/kv.ts'

let directory: string
let store: Store
let governance: Governance
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'role-approval-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
  governance = new Governance(store)
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

const ticket = (id: string, role: string): Ticket => ({
  id, title: `ticket ${id}`, decisionId: `d-${id}`,
  mandate: { strength: 'explicit', policyVersion: 'mandate-v3', basis: { via: 'listed' },
    actor: { source: 'chat', id: 'Admin' }, scope: '' },
  channels: [], assignments: [], inputs: [], undelivered: [], createdAt: '2026-11-29T00:00:00Z',
  updatedAt: '2026-11-29T00:00:00Z', origin: { triggerId: `tr-${id}`, triggerIds: [`tr-${id}`] },
  execution: { name: `worker-${id}`, directory: 'D:\\work', assignment: 'do work',
    waker: { kind: 'waker', id: `w-${id}`, name: role, role } },
})

describe('role approval thresholds', () => {
  it('lets one approver release a critical role without a second signature', () => {
    store.tickets.save(ticket('rel', '发布工程师'))
    const refusal = governance.commandGate('rel', 'pwsh', { command: 'git tag v1.0' })
    expect(refusal).toContain('1 approver(s)')
    const pending = governance.approvals().find(item => item.ticket === 'rel' && item.state === 'pending')!
    expect(pending).toMatchObject({ category: 'tag', requiredApprovals: 1 })
    expect(pending.expiresAt).toBeTruthy()
    const minutes = (Date.parse(pending.expiresAt!) - Date.now()) / 60_000
    expect(minutes).toBeGreaterThan(25)
    expect(minutes).toBeLessThan(35)
    governance.decideApproval(pending.id, 'approved', 'alice')
    expect(governance.commandGate('rel', 'pwsh', { command: 'git tag v1.0' })).toBeUndefined()
  })

  it('lets a standard role tag with one signer and a two-hour window', () => {
    store.tickets.save(ticket('doc', '文档工程师'))
    governance.commandGate('doc', 'pwsh', { command: 'git tag v1.0' })
    const pending = governance.approvals().find(item => item.ticket === 'doc' && item.state === 'pending')!
    expect(pending.requiredApprovals).toBe(1)
    const minutes = (Date.parse(pending.expiresAt!) - Date.now()) / 60_000
    expect(minutes).toBeGreaterThan(115)
    governance.decideApproval(pending.id, 'approved', 'alice')
    expect(governance.commandGate('doc', 'pwsh', { command: 'git tag v1.0' })).toBeUndefined()
  })

  it('requires one approver for a destructive command under an elevated role', () => {
    store.tickets.save(ticket('be', '后端工程师'))
    governance.commandGate('be', 'pwsh', { command: 'rm -rf build' })
    const pending = governance.approvals().find(item => item.ticket === 'be')!
    expect(pending.requiredApprovals).toBe(1)
    const minutes = (Date.parse(pending.expiresAt!) - Date.now()) / 60_000
    expect(minutes).toBeGreaterThan(55)
    expect(minutes).toBeLessThan(65)
  })

  it('treats an unknown role on a real ticket as critical and keeps the short window', () => {
    store.tickets.save(ticket('unknown', '临时工'))
    governance.commandGate('unknown', 'pwsh', { command: 'git tag v1.0' })
    const pending = governance.approvals().find(item => item.ticket === 'unknown')!
    expect(pending).toMatchObject({ requiredApprovals: 1 })
    const minutes = (Date.parse(pending.expiresAt!) - Date.now()) / 60_000
    expect(minutes).toBeGreaterThan(25)
    expect(minutes).toBeLessThan(35)
  })

  it('still refuses a duplicate signer when a checkpoint genuinely asks for two', () => {
    const checkpoint = governance.requestCheckpoint({ ticket: 'dup', subject: 'merge', detail: 'two-person merge gate',
      requiredApprovals: 2, minutes: 30 })
    governance.decideApproval(checkpoint.id, 'approved', 'alice')
    expect(() => governance.decideApproval(checkpoint.id, 'approved', 'ALICE')).toThrow(/distinct approvers/)
    expect(governance.approvedCheckpoint('dup', 'merge')).toBeUndefined()
  })

  it('applies the one-approver rule and the critical window to a policy-held publish', () => {
    store.tickets.save(ticket('pub', '发布工程师'))
    const refusal = governance.commandGate('pub', 'pwsh', { command: 'npm publish' })
    expect(refusal).toContain('1 approver(s)')
    const pending = governance.approvals().find(item => item.ticket === 'pub')!
    expect(pending).toMatchObject({ category: 'publish', requiredApprovals: 1 })
    const minutes = (Date.parse(pending.expiresAt!) - Date.now()) / 60_000
    expect(minutes).toBeGreaterThan(25)
    expect(minutes).toBeLessThan(35)
  })

  it('expires a legacy command hold that was stored without a deadline', () => {
    store.tickets.save(ticket('legacy', '文档工程师'))
    governance.commandGate('legacy', 'pwsh', { command: 'git tag v1.0' })
    const pending = governance.approvals().find(item => item.ticket === 'legacy')!
    const { expiresAt: _expiresAt, kind: _kind, ...legacy } = pending
    store.set(KV.governance.approval(pending.id), { ...legacy, at: '2026-11-28T00:00:00Z' })
    expect(governance.expireApprovals()).toBeGreaterThan(0)
    expect(store.get(KV.governance.approval(pending.id))).toMatchObject({
      state: 'denied', expired: true, decidedBy: 'system', expiresAt: expect.any(String),
    })
  })

  it('refuses a signature after the role deadline', () => {
    store.tickets.save(ticket('late', '运维工程师'))
    governance.commandGate('late', 'pwsh', { command: 'git tag v1.0' })
    const pending = governance.approvals().find(item => item.ticket === 'late')!
    store.set(KV.governance.approval(pending.id), { ...pending, expiresAt: new Date(Date.now() - 60_000).toISOString() })
    expect(() => governance.decideApproval(pending.id, 'approved', 'alice')).toThrow(/expired/)
  })
})
