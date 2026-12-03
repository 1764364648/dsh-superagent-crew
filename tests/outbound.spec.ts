/** Outbound 收口: the private-range judge, the shell target scan, and the browser attempt that the gate records. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import type { Ticket } from '../src/core/index.ts'
import { Governance } from '../src/app/governance.ts'
import { domainRefusal, outboundRefusal, privateHostReason, segmentHosts, segmentRefusal } from '../src/infra/outbound.ts'

it('refuses every loopback, private, link-local, benchmark and metadata literal', () => {
  for (const host of ['localhost', 'api.localhost', 'localdomain', '127.0.0.1', '127.9.8.7', '0.0.0.0', '::1', '[::1]',
    '::ffff:127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.1', '100.64.0.1', '169.254.169.254',
    '198.18.0.1', '239.1.1.1', 'fc00::1', 'fd12:3456::1', 'fe80::1'])
    expect(privateHostReason(host), host).toBeTruthy()
  for (const host of ['8.8.8.8', '1.2.3.4', 'example.com', 'raw.githubusercontent.com', '2606:4700::1111', '172.32.0.1'])
    expect(privateHostReason(host), host).toBeUndefined()
})

it('keeps a whitelist from carrying a worker into the machine', () => {
  expect(outboundRefusal('http://127.0.0.1:3082/orchestrator/api/state', ['*'])).toContain('loopback')
  expect(outboundRefusal('http://169.254.169.254/latest/meta-data', ['*'])).toContain('link-local')
  expect(outboundRefusal('https://api.github.com/repos', ['*'])).toBeUndefined()
  expect(outboundRefusal('https://api.github.com/repos', ['*.github.com'])).toBeUndefined()
  expect(outboundRefusal('https://api.github.com/repos', ['*.example.com'])).toContain('not in')
  expect(outboundRefusal('https://api.github.com/repos', [])).toContain('no network domain')
  expect(outboundRefusal('not-a-url', ['*'])).toContain('valid absolute URL')
})

it('reads the network target of a shell segment and refuses a private one under a wildcard', () => {
  expect(segmentHosts('curl -sS -o out.json https://api.github.com/rate_limit')).toEqual(['api.github.com'])
  expect(segmentHosts('pnpm test')).toEqual([])
  expect(segmentRefusal('curl -s http://127.0.0.1:3082/orchestrator/api/state', ['*'])).toContain('loopback')
  expect(segmentRefusal('wget -qO- http://169.254.169.254/latest/meta-data', ['*'])).toContain('link-local')
  expect(segmentRefusal('ssh git@10.0.0.9', ['*'])).toContain('private')
  expect(segmentRefusal('curl https://api.github.com/rate_limit', ['*'])).toBeUndefined()
  expect(segmentRefusal('curl https://api.github.com/rate_limit', ['*.example.com'])).toContain('not in')
})

let directory: string
let store: Store
let governance: Governance
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orchestrator-outbound-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
  governance = new Governance(store)
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

const ticket = (id: string, role: string): Ticket => ({
  id, title: `ticket ${id}`, decisionId: `d-${id}`,
  mandate: { strength: 'explicit', policyVersion: 'mandate-v3', basis: { via: 'listed' },
    actor: { source: 'chat', id: 'Admin' }, scope: '' },
  channels: [], assignments: [], inputs: [], undelivered: [], createdAt: '2026-12-03T00:00:00Z',
  updatedAt: '2026-12-03T00:00:00Z', origin: { triggerId: `tr-${id}`, triggerIds: [`tr-${id}`] },
  execution: { name: `worker-${id}`, directory: 'D:\\work', assignment: 'do work',
    waker: { kind: 'waker', id: `w-${id}`, name: role, role } },
})

it('gives a browser only to the UI operator, and journals the start it allows', () => {
  store.tickets.save(ticket('ui', 'UI 操作者'))
  expect(governance.commandGate('ui', 'bash', { command: 'npx playwright test' })).toBeUndefined()
  expect(governance.auditLog(5).some(event => event.action === 'browser-allowed')).toBe(true)
  // A start the operator's seat is allowed to make is traced at `warn`, not raised as a high alert.
  expect(governance.alerts()).toEqual([])
  // The same command from a seat that is not the operator is refused and raised.
  store.tickets.save(ticket('fe', '前端工程师'))
  expect(governance.commandGate('fe', 'bash', { command: 'npx playwright test' })).toContain('only the UI operator')
  expect(governance.alerts()).toEqual([expect.objectContaining({ action: 'browser-attempt', severity: 'high' })])
  // A designer's title is not the operator's.
  store.tickets.save(ticket('ux', 'UI/UX 设计师'))
  expect(governance.commandGate('ux', 'bash', { command: 'npx playwright test' })).toContain('only the UI operator')
})

it('refuses a browser start at the tool gate and keeps the attempt in the alert list', () => {
  const refusal = governance.commandGate('t1', 'bash', { command: 'npx playwright screenshot https://example.com a.png' })
  expect(refusal).toContain('only the UI operator')
  expect(governance.auditLog(5).some(event => event.action === 'browser-attempt')).toBe(true)
  expect(governance.alerts()).toEqual([expect.objectContaining({ action: 'browser-attempt', severity: 'high' })])
  // The comment in an ordinary command is not an attempt.
  expect(governance.commandGate('t1', 'bash', { command: 'pnpm test' })).toBeUndefined()
  expect(governance.alerts()).toHaveLength(1)
})

it('refuses a fetch to a private host at the policy gate, wildcard or not', () => {
  const gate = governance.commandGate('t1', 'web_fetch', { url: 'http://127.0.0.1:3082/orchestrator/api/state' })
  expect(gate).toContain('loopback')
  expect(governance.alerts().some(event => event.kind === 'policy')).toBe(true)
})
