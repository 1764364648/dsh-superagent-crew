/** A merge hold must carry something a person can read: no line-level diff means no approval card, and the gate stays shut. */
import { afterEach, expect, it } from 'vitest'
import { KV } from '../src/kv.ts'
import { feishu, startRuntime, type Host } from './fixtures/host.ts'

let h: Host | undefined
afterEach(async () => { await h?.stop(); h = undefined })

async function accepted(host: Host) {
  const trigger = feishu('1', '@bot 修发票税额边界')
  host.runtime.receive(trigger)
  await host.runtime.idle()
  const result = await host.route({ kind: 'accept', trigger_id: trigger.id, title: '修发票税额边界', worktree_name: 'invoice-boundary',
    acknowledgement: '收到，修发票税额边界。' })
  await host.runtime.idle()
  return host.runtime.store.tickets.get((result.ticket as { ticket_id: string }).ticket_id)!
}

const PATCH = ['diff --git a/src/invoice.mjs b/src/invoice.mjs', '--- a/src/invoice.mjs', '+++ b/src/invoice.mjs',
  '@@ -1,2 +1,2 @@', '-  if (amount > 100) return 1', '+  if (amount >= 100) return 1'].join('\n')

it('refuses the merge and raises no approval card when there is no line-level diff to read', async () => {
  h = await startRuntime()
  const ticket = await accepted(h)
  const check = h.runtime.mergeCheck(ticket.id)
  const evidence = check.checks.find(item => item.key === 'evidence')!
  expect(evidence.ok).toBe(false)
  expect(evidence.detail).toContain('没有逐行改动')
  expect(check.allowed).toBe(false)
  // Nothing to sign means nothing in the queue: a card reading "0 个文件" is exactly what a person cannot judge.
  expect(h.runtime.governance.approvals().filter(item => item.ticket === ticket.id && item.subject === 'merge')).toHaveLength(0)
  expect(check.checks.find(item => item.key === 'checkpoint')!.detail).toContain('未发起人审')
})

it('raises the card once a diff exists and reports the diff size on the gate', async () => {
  h = await startRuntime()
  const ticket = await accepted(h)
  h.runtime.store.set(KV.chat.review(ticket.id), { at: '2026-11-30T00:00:00Z', stat: ' src/invoice.mjs | 2 +-', patch: PATCH,
    files: [{ path: 'src/invoice.mjs', additions: 1, deletions: 1 }], truncated: false })
  const check = h.runtime.mergeCheck(ticket.id)
  expect(check.checks.find(item => item.key === 'evidence')!.ok).toBe(true)
  const card = h.runtime.governance.approvals().find(item => item.ticket === ticket.id && item.subject === 'merge' && item.state === 'pending')
  expect(card).toBeDefined()
  expect(card!.diff).toContain('+  if (amount >= 100) return 1')
})

it('withdraws an empty merge hold left in the queue, with the reason recorded and no rework dispatched', async () => {
  h = await startRuntime()
  const ticket = await accepted(h)
  const empty = h.runtime.governance.requestCheckpoint({ ticket: ticket.id, subject: 'merge', detail: 'merge into the repository',
    evidence: '仓库：D:/repo\n提交：a..a\n改动：0 个文件' })
  h.runtime.mergeCheck(ticket.id)
  const withdrawn = h.runtime.governance.approvals().find(item => item.id === empty.id)!
  expect(withdrawn.state).toBe('denied')
  expect(withdrawn.decidedBy).toBe('system')
  expect(withdrawn.note).toContain('没有逐行改动')
  expect(h.runtime.governance.auditLog().some(event => event.action === 'withdrawn' && event.detail.includes('checkpoint:merge'))).toBe(true)
})
