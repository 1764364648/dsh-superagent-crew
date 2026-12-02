/** Approval cards: the message the runtime queues, what each channel sends for it, and the way a chat decides it. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { approvalChannel, approvalMessage, approvalTitle } from '../src/app/approval-card.ts'
import type { Approval } from '../src/app/governance.ts'
import type { ChannelRef, Ticket } from '../src/core/index.ts'
import { SettingsSchema } from '../src/policy.ts'
import { cardMarkdown, parseApprovalButton, parseApprovalCommand, runApprovalCommand } from '../src/sources/approval.ts'
import { dingtalkBody } from '../src/sources/dingtalk.ts'
import { feishuCard } from '../src/sources/feishu-channel.ts'
import { qqBody } from '../src/sources/qq.ts'
import { telegramParams } from '../src/sources/telegram.ts'
import { wecomBody, wecomCard } from '../src/sources/wecom.ts'
import { feishu, startRuntime, type Host } from './fixtures/host.ts'

const ticket = (channels: ChannelRef[] = []): Ticket => ({ id: 't-margin', title: '修好页边距', decisionId: 'd-1',
  mandate: { strength: 'explicit', policyVersion: '', basis: { via: 'listed' }, actor: { source: 'qq', id: 'peer-1' }, scope: '' },
  channels, assignments: [], inputs: [], undelivered: [], createdAt: '', updatedAt: '', origin: { triggerId: 'q-1', triggerIds: [] } })

const approval: Approval = { id: 'ap-1a2b3c4d', at: '2026-12-01T02:00:00.000Z', ticket: 't-margin',
  command: 'merge: 把 feature/margin 合并到 main', category: 'checkpoint:merge', state: 'pending', kind: 'checkpoint',
  subject: 'merge', detail: '把 feature/margin 合并到 main，构建和测试都过了', evidence: 'pnpm check 1437 项通过',
  paths: ['src/client/client.css'], requiredApprovals: 1, approvals: [] }

const qqChannel: ChannelRef = { source: 'qq', thread: 'peer-1', address: { peer: 'peer-1', scope: 'c2c', msgId: 'm-1' } }

it('builds one message whose text still works and whose card carries both decisions', () => {
  const message = approvalMessage(approval, ticket([qqChannel]), qqChannel)
  expect(message.id).toBe(`approval-card:${approval.id}`)
  expect(message.kind).toBe('notice')
  expect(message.ticketId).toBe('t-margin')
  expect(message.card?.title).toBe('需要你确认 · 合并代码 · 修好页边距')
  expect(message.card?.actions?.map(action => action.data)).toEqual([`approve:${approval.id}`, `deny:${approval.id}`])
  // The plain text keeps the commands, so a channel without buttons still has a way to decide.
  expect(message.text).toContain(`/批准 ${approval.id}`)
  expect(message.text).toContain(`/拒绝 ${approval.id}`)
  expect(approvalChannel(ticket([qqChannel]))).toEqual(qqChannel)
  expect(approvalChannel(undefined)).toBeUndefined()
})

it('draws the same card in every channel, with the buttons QQ and Telegram can send back', () => {
  const message = approvalMessage(approval, ticket([qqChannel]), qqChannel)
  const card = message.card!
  const markdown = cardMarkdown(card)
  expect(markdown).toContain('### 需要你确认 · 合并代码 · 修好页边距')
  expect(markdown).toContain('ap-1a2b3c4d')
  expect(markdown).toContain('src/client/client.css')

  // QQ: markdown with the same three buttons the other channels draw: approve, deny, and the whole change.
  const qq = qqBody(message) as { msg_type: number; markdown: { content: string }; keyboard: { content: { rows: { buttons: Record<string, unknown>[] }[] } } }
  expect(qq.msg_type).toBe(2)
  expect(qq.markdown.content).toContain('需要你确认')
  expect(qq.keyboard.content.rows.flatMap(row => row.buttons).map(button => (button.action as { data: string }).data))
    .toEqual([`approve:${approval.id}`, `deny:${approval.id}`, `detail:${approval.id}`])
  expect(qq.keyboard.content.rows.flatMap(row => row.buttons).map(button => (button.render_data as { label: string }).label))
    .toEqual(['✅ 批准', '❌ 拒绝', '📄 完整改动'])
  expect(approvalTitle(approval, ticket())).toContain('合并代码')

  // Telegram: the same three decisions as callback data, laid out in one row under the card.
  const tg = telegramParams(message) as { text: string; reply_markup: { inline_keyboard: { text: string; callback_data: string }[][] } }
  expect(tg.text).toContain('需要你确认')
  expect(tg.reply_markup.inline_keyboard[0]?.map(button => button.callback_data))
    .toEqual([`approve:${approval.id}`, `deny:${approval.id}`, `detail:${approval.id}`])
  expect(tg.reply_markup.inline_keyboard[0]?.map(button => button.text))
    .toEqual(['✅ 批准', '❌ 拒绝', '📄 完整改动'])
  // The short card asked again after the change picture keeps only the two answers.
  const again = telegramParams({ ...message, card: { ...card, hideDetail: true } }) as { reply_markup: { inline_keyboard: { callback_data: string }[][] } }
  expect(again.reply_markup.inline_keyboard[0]?.map(button => button.callback_data))
    .toEqual([`approve:${approval.id}`, `deny:${approval.id}`])

  // Feishu: one interactive card with a header, the body, both buttons and the change-picture button.
  const feishuJson = JSON.parse(feishuCard(card)) as { header: { title: { content: string } }; elements: { tag: string; actions?: { value: { action: string } }[] }[] }
  expect(feishuJson.header.title.content).toContain('需要你确认')
  expect(feishuJson.elements.find(element => element.tag === 'action')?.actions?.map(action => action.value.action))
    .toEqual([`approve:${approval.id}`, `deny:${approval.id}`, `detail:${approval.id}`])

  // WeCom: the same three decisions as button keys on its own button card.
  expect(wecomCard(card, 'dsh1').button_list?.map(button => button.key))
    .toEqual([`approve:${approval.id}`, `deny:${approval.id}`, `detail:${approval.id}`])

  // DingTalk sends an ActionCard whose buttons type the same three actions back as chat commands.
  const ding = dingtalkBody(message) as { msgtype: string; actionCard: { title: string; text: string; btns: { title: string; actionURL: string }[] } }
  expect(ding.msgtype).toBe('actionCard')
  expect(ding.actionCard.title).toContain('需要你确认')
  expect(ding.actionCard.btns.map(btn => btn.title)).toEqual(['✅ 批准', '❌ 拒绝', '📄 完整改动'])
  expect(wecomBody(message)).toContain(`/拒绝 ${approval.id}`)

  // A message with no card stays one plain paragraph everywhere.
  const plain = { ...message, card: undefined }
  expect((qqBody(plain) as { msg_type: number }).msg_type).toBe(0)
  expect((telegramParams(plain) as { reply_markup?: unknown }).reply_markup).toBeUndefined()
  expect((dingtalkBody(plain) as { msgtype: string }).msgtype).toBe('text')
})

it('reads the commands people type and the payloads buttons send back', () => {
  expect(parseApprovalCommand('/批准 ap-1a2b3c4d')).toEqual({ action: 'approve', id: 'ap-1a2b3c4d' })
  expect(parseApprovalCommand('批准')).toEqual({ action: 'approve' })
  expect(parseApprovalCommand('/拒绝 ap-1a2b3c4d 还在跑测试')).toEqual({ action: 'deny', id: 'ap-1a2b3c4d', note: '还在跑测试' })
  expect(parseApprovalCommand('/待审批')).toEqual({ action: 'list' })
  // A sentence that merely starts with 同意 is ordinary talk, not a decision.
  expect(parseApprovalCommand('同意吗？')).toBeUndefined()
  expect(parseApprovalCommand('这个页边距再调一下')).toBeUndefined()
  expect(parseApprovalButton('approve:ap-1a2b3c4d')).toEqual({ action: 'approve', id: 'ap-1a2b3c4d' })
  expect(parseApprovalButton('deny:ap-1a2b3c4d')).toEqual({ action: 'deny', id: 'ap-1a2b3c4d' })
  expect(parseApprovalButton('ap-1a2b3c4d')).toBeUndefined()
})

let h: Host
beforeEach(async () => { h = await startRuntime() })
afterEach(async () => { await h.stop() })

it('queues a card into the ticket chat and decides the approval from a chat command', async () => {
  const trigger = feishu('1', '把页边距修好')
  h.runtime.store.tickets.save(ticket([trigger.channel!]))
  const raised = h.runtime.governance.requestCheckpoint({ ticket: 't-margin', subject: 'merge',
    detail: '把 feature/margin 合并到 main，构建和测试都过了', evidence: 'pnpm check 通过' })

  // The runtime queued it without anyone asking, as a card that names both decisions.
  const receipt = h.runtime.store.receipts.get(`approval-card:${raised.id}`)
  expect(receipt?.status).toBe('pending')
  expect(receipt?.kind).toBe('notice')
  expect(receipt?.card?.actions?.map(action => action.data)).toEqual([`approve:${raised.id}`, `deny:${raised.id}`])

  // A `/批准` from the chat decides it, and the audit records who did it.
  const ctx = h.runtime.context({ kind: 'feishu', health: [] })
  expect(ctx.approvals.pending().map(item => item.id)).toContain(raised.id)
  expect(runApprovalCommand(ctx, 'ou_alice', { action: 'approve', id: raised.id })).toBe(`✅ 已批准 ${raised.id}（ou_alice）。单元会继续把它做下去。`)
  expect(h.runtime.governance.approvals().find(item => item.id === raised.id)?.state).toBe('approved')

  // A denial without a reason is refused with the reason it needs, not silently accepted.
  const again = h.runtime.governance.requestCheckpoint({ ticket: 't-margin', subject: 'publish', detail: '发布到线上' })
  expect(runApprovalCommand(ctx, 'ou_alice', { action: 'deny', id: again.id })).toContain('理由')
  expect(h.runtime.governance.approvals().find(item => item.id === again.id)?.state).toBe('pending')
  expect(runApprovalCommand(ctx, 'ou_alice', { action: 'deny', id: again.id, note: '先在测试环境跑一遍' }))
    .toBe(`❌ 已拒绝 ${again.id}（ou_alice），会按你写的理由返工。`)
})

it('refuses a decision from someone the Source has not admitted', async () => {
  h.runtime.store.saveSettings(SettingsSchema.parse({ policy: { sources: { feishu: { allowed: [{ id: 'ou_alice' }] } } } }))
  const trigger = feishu('1', '把页边距修好')
  h.runtime.store.tickets.save(ticket([trigger.channel!]))
  const raised = h.runtime.governance.requestCheckpoint({ ticket: 't-margin', subject: 'merge', detail: '合并到 main' })
  const ctx = h.runtime.context({ kind: 'feishu', health: [] })
  expect(runApprovalCommand(ctx, 'ou_stranger', { action: 'approve', id: raised.id })).toContain('名单')
  expect(h.runtime.governance.approvals().find(item => item.id === raised.id)?.state).toBe('pending')
})
