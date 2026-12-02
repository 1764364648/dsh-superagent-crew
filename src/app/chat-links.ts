/**
 * Durable link from a chat-dispatched Ticket back to the chief-of-staff conversation that asked for it.
 * The link survives a restart, so progress, the final brief, answers, follow-ups and diff review keep reaching the same chat.
 */
import type { Ticket } from '../core/index.ts'
import { KV } from '../kv.ts'

export interface ChatLink { chatId: string; briefSent: boolean; briefAttempts?: number }
/** The subset of `Store` this module reads and writes; a fake satisfies it in tests. */
export interface ChatLinkStore {
  get<V>(name: string): V | undefined
  set(name: string, value: unknown): void
  delete(name: string): void
  keys(prefix: string): string[]
  readonly tickets: { get(id: string): Ticket | undefined; list(): Ticket[] }
  readonly triggers: { get(id: string): { meta?: Record<string, unknown> } | undefined }
}
const prefix = KV.chat.link.prefix
const ticketOf = (key: string): string => key.slice(prefix.length)

/** Reads the stored link for one Ticket, if the Ticket was dispatched from a chat. */
export function chatLinkOf(store: ChatLinkStore, ticketId: string): ChatLink | undefined {
  return store.get<ChatLink>(KV.chat.link(ticketId))
}

/** Records a new chat dispatch before any worker runs, so a crash cannot orphan the ticket from its conversation. */
export function rememberChatLink(store: ChatLinkStore, ticketId: string, chatId: string): ChatLink {
  const link: ChatLink = { chatId, briefSent: false }
  store.set(KV.chat.link(ticketId), link)
  return link
}

/** Marks the single final brief as sent (or intentionally skipped) so a restart never repeats it. */
export function markBriefSent(store: ChatLinkStore, ticketId: string, link: ChatLink): ChatLink {
  const sent: ChatLink = { ...link, briefSent: true }
  store.set(KV.chat.link(ticketId), sent)
  return sent
}

/**
 * Records one failed delivery attempt and returns the updated link.
 * A chat whose Session no longer exists fails the same way on every restart, so the count is what bounds those retries.
 */
export function markBriefAttempt(store: ChatLinkStore, ticketId: string, link: ChatLink): ChatLink {
  const tried: ChatLink = { ...link, briefAttempts: (link.briefAttempts ?? 0) + 1 }
  store.set(KV.chat.link(ticketId), tried)
  return tried
}

/** A Ticket restored at startup whose one brief still has to be delivered. */
export interface PendingBrief { ticket: Ticket; link: ChatLink }
export interface RestoredChatLinks { links: Map<string, string>; pending: PendingBrief[] }

/**
 * Loads every stored link and drops entries whose Ticket no longer exists.
 * A Ticket created just before a crash may lack its KV record; its Trigger carries `chatTicket` and `session`, so the link is rebuilt.
 * Ended Tickets whose brief was never marked sent are returned for one retry.
 */
export function restoreChatLinks(store: ChatLinkStore): RestoredChatLinks {
  const links = new Map<string, string>()
  const linkValues = new Map<string, ChatLink>()
  for (const key of store.keys(prefix)) {
    const ticketId = ticketOf(key)
    const link = store.get<ChatLink>(key)
    const ticket = store.tickets.get(ticketId)
    if (!link || typeof link.chatId !== 'string' || !ticket) { store.delete(key); continue }
    links.set(ticketId, link.chatId)
    linkValues.set(ticketId, link)
  }
  for (const ticket of store.tickets.list()) {
    if (links.has(ticket.id)) continue
    const trigger = store.triggers.get(ticket.origin.triggerId)
    if (trigger?.meta?.chatTicket !== true || typeof trigger.meta.session !== 'string') continue
    const link = rememberChatLink(store, ticket.id, trigger.meta.session)
    links.set(ticket.id, link.chatId)
    linkValues.set(ticket.id, link)
  }
  const pending = [...linkValues].flatMap(([ticketId, link]) => {
    const ticket = store.tickets.get(ticketId)
    return ticket?.ended && !link.briefSent ? [{ ticket, link }] : []
  })
  return { links, pending }
}
