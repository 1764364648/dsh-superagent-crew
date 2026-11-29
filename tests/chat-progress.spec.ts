/** The chat progress relay: one line per report, no repeats, and silence while the switch is off. */
import { describe, expect, it } from 'vitest'
import { ChatProgress, type ChatProgressItem } from '../src/app/chat-progress.ts'

const item = (state: string, at: string, brief = '走到一半'): ChatProgressItem =>
  ({ ticketId: 't1', chatId: 'chat-1', title: '修复登录', at, state, brief })

describe('chat progress', () => {
  it('sends the first report and each later change once, never the same report twice', () => {
    let report = item('progress', '2026-11-27T10:00:00Z')
    const sent: string[] = []
    const progress = new ChatProgress({ enabled: () => true, items: () => [report],
      send: async (_chat, requestId, text) => { sent.push(`${requestId}\n${text}`) }, log: () => {} })
    progress.tick()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('工单「修复登录」：进行中')
    expect(sent[0]).toContain('走到一半')
    expect(sent[0]).toContain('chat-progress:t1:20261127100000:progress')
    progress.tick()
    expect(sent).toHaveLength(1)
    report = item('waiting', '2026-11-27T10:01:00Z', '等回复')
    progress.tick()
    expect(sent).toHaveLength(2)
    expect(sent[1]).toContain('工单「修复登录」：等待中')
    expect(sent[1]).toContain('chat-progress:t1:20261127100100:waiting')
    expect(sent[1]).not.toContain('\n等回复\n')
  })

  it('stays silent while disabled and drops entries whose ticket is gone', () => {
    let enabled = false
    let items = [item('progress', '2026-11-27T10:00:00Z')]
    const sent: string[] = []
    const progress = new ChatProgress({ enabled: () => enabled, items: () => items,
      send: async (_chat, _requestId, text) => { sent.push(text) }, log: () => {} })
    progress.tick()
    expect(progress['seen'].size).toBe(0)
    enabled = true
    progress.tick()
    expect(sent).toHaveLength(1)
    items = []
    progress.tick()
    expect(progress['seen'].size).toBe(0)
  })

  it('maps the report states to Chinese and logs a delivery failure without throwing', () => {
    const errors: string[] = []
    const progress = new ChatProgress({ enabled: () => true, items: () => [item('blocked', '2026-11-27T10:01:00Z', '')],
      send: async () => { throw new Error('session not found') }, log: message => { errors.push(message) } })
    progress.tick()
    expect(errors).toEqual([]) // the rejection settles on a later microtask
    return Promise.resolve().then(() => { expect(errors[0]).toContain('session not found') })
  })
})
