/** The stall watch: a running Ticket that stops changing is reported once per episode, and never stopped. */
import { expect, it, vi } from 'vitest'
import { quietMinutes, stalledTickets, StallWatch, STALL_MINUTES } from '../src/app/stall-watch.ts'
import type { Ticket } from '../src/core/index.ts'

/** A Ticket as the watch reads it: its title, when it last changed, and its Assignments. */
const ticket = (id: string, updatedAt: string, state: 'pending' | 'running' | 'ended' = 'running'):
Pick<Ticket, 'id' | 'title' | 'updatedAt' | 'assignments'> => ({
  id, title: `ticket ${id}`, updatedAt, assignments: [{ id: `a-${id}`, ticketId: id, state, createdAt: updatedAt } as never],
})

it('measures quiet time and never goes negative', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z')
  expect(quietMinutes('2026-11-27T11:00:00.000Z', now)).toBe(60)
  expect(quietMinutes('2026-11-27T13:00:00.000Z', now)).toBe(0)
  expect(quietMinutes(undefined, now)).toBe(0)
  expect(quietMinutes('not a date', now)).toBe(0)
})

it('stops reporting a Ticket once its silence is an abandonment rather than a stall', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z')
  const tickets = [ticket('stalled', '2026-11-27T10:00:00.000Z'), ticket('abandoned', '2026-11-26T12:00:00.000Z')]
  expect(stalledTickets(tickets as never, now).map(item => item.id)).toEqual(['stalled'])
})

it('counts only Tickets with a running Assignment that have been quiet long enough', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z')
  const tickets = [ticket('quiet', '2026-11-27T11:00:00.000Z'), ticket('fresh', '2026-11-27T11:59:00.000Z'),
    ticket('ended', '2026-11-27T11:00:00.000Z', 'ended')]
  expect(stalledTickets(tickets as never, now, 45)).toEqual([
    { id: 'quiet', title: 'ticket quiet', quiet: 60, at: '2026-11-27T11:00:00.000Z' }])
  expect(stalledTickets(tickets as never, now, 10).map(t => t.id)).toEqual(['quiet'])
})

it('reports one episode once, and again once the Ticket moved and went quiet again', () => {
  const reported = vi.fn()
  let now = Date.parse('2026-11-27T12:00:00.000Z')
  let tickets = [ticket('a', '2026-11-27T11:00:00.000Z')] as never[]
  const watch = new StallWatch({ tickets: () => tickets as never, report: reported, log: vi.fn() })
  watch.tick(now)
  expect(reported).toHaveBeenCalledTimes(1)
  expect(reported.mock.calls[0]![0]).toMatchObject({ id: 'a', quiet: 60 })
  // Still quiet: one episode, one report.
  now += 15 * 60_000
  watch.tick(now)
  expect(reported).toHaveBeenCalledTimes(1)
  // The Ticket moved and then went quiet again: a new episode.
  tickets = [ticket('a', new Date(now - 50 * 60_000).toISOString())] as never[]
  watch.tick(now + 15 * 60_000)
  expect(reported).toHaveBeenCalledTimes(2)
  // Its Ticket ended: nothing more is said about it.
  tickets = [ticket('a', '2026-11-27T11:00:00.000Z', 'ended')] as never[]
  watch.tick(now + 30 * 60_000)
  expect(reported).toHaveBeenCalledTimes(2)
})

it('survives a failing look without throwing', () => {
  const log = vi.fn()
  const watch = new StallWatch({ tickets: () => { throw new Error('database closed') }, report: vi.fn(), log })
  expect(() => watch.tick()).not.toThrow()
  expect(log).toHaveBeenCalledWith(expect.stringContaining('database closed'))
})

it('defaults to the documented stall threshold', () => {
  expect(STALL_MINUTES).toBe(45)
})
