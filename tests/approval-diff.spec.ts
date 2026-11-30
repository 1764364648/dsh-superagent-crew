/** An approver must see the actual change: files touched and the lines added or removed, not only a file count. */
import { afterEach, expect, it } from 'vitest'
import { KV } from '../src/kv.ts'
import { feishu, startRuntime, type Host } from './fixtures/host.ts'

let h: Host | undefined
afterEach(async () => { await h?.stop(); h = undefined })

it('backfills the ticket review into a merge checkpoint raised with only a file count', async () => {
  h = await startRuntime()
  const trigger = feishu('1', '@bot 改发票税额')
  h.runtime.receive(trigger)
  await h.runtime.idle()
  const result = await h.route({ kind: 'accept', trigger_id: trigger.id, title: '改发票税额', worktree_name: 'invoice-tax',
    acknowledgement: '收到，改发票税额。' })
  await h.runtime.idle()
  const ticketId = (result.ticket as { ticket_id: string }).ticket_id
  const patch = ['diff --git a/src/tax.js b/src/tax.js', '--- a/src/tax.js', '+++ b/src/tax.js', '@@ -1 +1 @@',
    '-const rate = 0.13', '+const rate = 0.06'].join('\n')
  h.runtime.store.set(KV.chat.review(ticketId), { at: '2026-11-30T00:00:00Z', stat: ' src/tax.js | 2 +-', patch,
    files: [{ path: 'src/tax.js', additions: 1, deletions: 1 }], truncated: false })
  h.runtime.governance.requestCheckpoint({ ticket: ticketId, subject: 'merge', detail: 'merge into the repository' })
  Object.assign(h.controller, { modelCatalog: async () => ({ default: { provider: 'p', model: 'm1' },
    routableProviders: ['p'], groups: [], failures: [] }) })
  const page = await h.runtime.governancePage()
  const card = page.approvals.find(item => item.ticket === ticketId)!
  expect(card.diff).toContain('-const rate = 0.13')
  expect(card.paths).toEqual(['src/tax.js'])
})
