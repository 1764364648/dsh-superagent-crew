/** A denied checkpoint is a rework request: the reason must reach the same worker and resume the ticket. */
import { afterEach, expect, it, vi } from 'vitest'
import { feishu, startRuntime, type Host } from './fixtures/host.ts'
import type { Approval } from '../src/app/governance.ts'

/** A ready report needs a typed handoff before anything else is judged. */
const READY = { to: 'person', artifacts: ['src/app/worker-observation.ts'], evidence: ['vitest run passed'], open: [], risks: [] }
let h: Host | undefined
afterEach(async () => { await h?.stop(); h = undefined })

it('calls the rework hook only for a denied checkpoint', async () => {
  h = await startRuntime()
  const { ticket } = await h.acceptedTicket(feishu('1', '@bot 修一下回归'))
  const approval = h.runtime.governance.requestCheckpoint({ ticket: ticket.id, subject: 'merge',
    detail: 'Merge the fix', minutes: 60 })
  const rework = vi.spyOn(h.runtime, 'reworkFromApproval').mockResolvedValue({ ticket_id: ticket.id,
    trigger_id: 'test', resumed: true })
  h.runtime.governance.decideApproval(approval.id, 'denied', 'qq:test', '按钮位置不对，改成右上角', approval.challenge)
  expect(rework).toHaveBeenCalledWith(expect.objectContaining({ id: approval.id, state: 'denied',
    kind: 'checkpoint', note: '按钮位置不对，改成右上角' }))
  rework.mockRestore()
})

it('resumes the ticket with the denial reason in the worker follow-up', async () => {
  h = await startRuntime()
  const { ticket, sessionId } = await h.acceptedTicket(feishu('1', '@bot 修一下回归'))
  await h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'Done', handoff: READY })
  expect(h.runtime.store.tickets.get(ticket.id)!.ended).toBeDefined()
  const approval = h.runtime.governance.requestCheckpoint({ ticket: ticket.id, subject: 'merge',
    detail: 'Merge the fix', minutes: 60 })
  const denied: Approval = { ...approval, state: 'denied', decidedAt: new Date().toISOString(),
    decidedBy: 'qq:test', note: '按钮位置不对，改成右上角' }
  h.deliveries.mockClear()
  const result = await h.runtime.reworkFromApproval(denied)
  await h.runtime.idle()
  expect(result).toMatchObject({ ticket_id: ticket.id, resumed: true })
  expect(h.runtime.store.tickets.get(ticket.id)!.ended).toBeUndefined()
  const delivered = h.deliveries.mock.calls.map(([call]) => call).filter(call => call.sessionId === sessionId)
  expect(delivered.some(call => call.text.includes('按钮位置不对，改成右上角'))).toBe(true)
  const text = delivered.find(call => call.text.includes('按钮位置不对，改成右上角'))!.text
  expect(text).toContain('不要先改代码')
  expect(text).toContain('orchestrator_report')
  expect(text).toContain('human_action')
})

it('lets the worker ask the approver instead of guessing when the reason is vague', async () => {
  h = await startRuntime()
  const { ticket, sessionId } = await h.acceptedTicket(feishu('1', '@bot 修一下回归'))
  await h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'Done', handoff: READY })
  const approval = h.runtime.governance.requestCheckpoint({ ticket: ticket.id, subject: 'merge',
    detail: 'Merge the fix', minutes: 60 })
  const denied: Approval = { ...approval, state: 'denied', decidedAt: new Date().toISOString(),
    decidedBy: 'qq:test', note: '再改一下，感觉不对' }
  await h.runtime.reworkFromApproval(denied)
  await h.runtime.idle()
  await h.runTool(sessionId, 'orchestrator_report', { state: 'progress', summary: '需要审批人澄清',
    human_action: '“感觉不对”是指哪一页、哪个按钮、希望改成什么样？' })
  const current = h.runtime.store.tickets.get(ticket.id)!
  expect(current.ended).toBeUndefined()
  expect(current.attention?.question).toContain('哪一页')

  h.deliveries.mockClear()
  h.agents.get(sessionId)!.status = 'idle'
  h.runtime.receive(feishu('2', '@bot 是设置页右上角，移到标题右边', { root_id: 'om_1' }))
  await h.runtime.idle()
  const delivered = h.deliveries.mock.calls.map(([call]) => call).filter(call => call.sessionId === sessionId)
  expect(delivered.some(call => call.text.includes('设置页右上角，移到标题右边'))).toBe(true)
})
