/** Durable chat links: survive restart, rebuild a missing record, and report only briefs that were never sent. */
import { describe, expect, it } from 'vitest'
import { chatLinkOf, markBriefSent, rememberChatLink, restoreChatLinks, type ChatLinkStore } from '../src/app/chat-links.ts'
import type { Ticket } from '../src/core/index.ts'

function host(seed: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>(Object.entries(seed))
  const tickets = new Map<string, Ticket>()
  const triggers = new Map<string, { meta?: Record<string, unknown> }>()
  const store: ChatLinkStore = {
    get: <V>(name: string) => values.get(name) as V | undefined,
    set: (name, value) => { values.set(name, value) },
    delete: name => { values.delete(name) },
    keys: prefix => [...values.keys()].filter(name => name.startsWith(prefix)),
    tickets: { get: id => tickets.get(id), list: () => [...tickets.values()] },
    triggers: { get: id => triggers.get(id) },
  }
  return { store, values, tickets, triggers }
}

const ticket = (id: string, ended = false): Ticket => ({ id, ended: ended ? { outcome: 'completed', at: '2026-01-01T00:00:00Z' } : undefined,
  origin: { triggerId: `trig-${id}` } }) as unknown as Ticket

describe('chat links', () => {
  it('records a dispatch before work starts and marks the one brief as sent', () => {
    const { store, values } = host()
    expect(rememberChatLink(store, 't1', 'chat-1')).toEqual({ chatId: 'chat-1', briefSent: false })
    expect(values.get('chat-link:t1')).toEqual({ chatId: 'chat-1', briefSent: false })
    expect(markBriefSent(store, 't1', { chatId: 'chat-1', briefSent: false }))
      .toEqual({ chatId: 'chat-1', briefSent: true })
  })
  it('hydrates active links and returns only ended tickets whose brief was not sent', () => {
    const { store, tickets } = host()
    tickets.set('open', ticket('open'))
    tickets.set('done', ticket('done', true))
    tickets.set('sent', ticket('sent', true))
    rememberChatLink(store, 'open', 'chat-1')
    rememberChatLink(store, 'done', 'chat-1')
    rememberChatLink(store, 'sent', 'chat-1')
    markBriefSent(store, 'sent', { chatId: 'chat-1', briefSent: false })
    const restored = restoreChatLinks(store)
    expect([...restored.links]).toEqual([['open', 'chat-1'], ['done', 'chat-1'], ['sent', 'chat-1']])
    expect(restored.pending.map(item => item.ticket.id)).toEqual(['done'])
  })
  it('drops a link whose ticket vanished and rebuilds one from a chat-dispatch trigger', () => {
    const { store, values, tickets, triggers } = host()
    values.set('chat-link:gone', { chatId: 'chat-1', briefSent: false })
    tickets.set('fresh', ticket('fresh'))
    triggers.set('trig-fresh', { meta: { session: 'chat-9', chatTicket: true } })
    const restored = restoreChatLinks(store)
    expect(values.has('chat-link:gone')).toBe(false)
    expect(restored.links.get('fresh')).toBe('chat-9')
    expect(chatLinkOf(store, 'fresh')).toEqual({ chatId: 'chat-9', briefSent: false })
  })
  it('does not adopt a ticket whose trigger was not a chat dispatch', () => {
    const { store, tickets, triggers } = host()
    tickets.set('other', ticket('other'))
    triggers.set('trig-other', { meta: { session: 'chat-9' } })
    expect(restoreChatLinks(store).links.size).toBe(0)
  })
})
