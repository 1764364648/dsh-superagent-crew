/** When the panel may move a person to the next node's Session on its own, and when it must stay put. */
import { describe, expect, it } from 'vitest'
import { followTarget, relayLook } from '../src/client/follow.ts'

const projects = [{ id: 'proj-1', workItems: [
  { status: 'done', ticketId: 'a' },
  { status: 'active', ticketId: 'b' },
  { status: 'pending' },
] }]

describe('baton auto-follow', () => {
  it('opens the next node Session once the baton changes hands', () => {
    expect(followTarget('worker-a', 'worker-b', true)).toBe('worker-b')
    // A project that held no baton between two nodes still counts as seen, so the dispatched node is followed.
    expect(followTarget('', 'worker-b', true)).toBe('worker-b')
  })

  it('stays put on the first look, on the same Session, or with no baton', () => {
    expect(followTarget(undefined, 'worker-a', true)).toBeUndefined()
    expect(followTarget('worker-a', 'worker-a', true)).toBeUndefined()
    expect(followTarget('worker-a', undefined, true)).toBeUndefined()
  })

  it('stays put while the switch is off', () => {
    expect(followTarget('worker-a', 'worker-b', false)).toBeUndefined()
  })

  it('reads the followed project and the Session of the node holding its baton', () => {
    expect(relayLook(projects, 'proj-1')).toEqual({ project: 'proj-1', sessionId: 'worker-b' })
    expect(relayLook(projects, null)).toBeUndefined()
    expect(relayLook(projects, 'proj-gone')).toBeUndefined()
    expect(relayLook([{ id: 'proj-2', workItems: [{ status: 'done', ticketId: 'a' }] }], 'proj-2'))
      .toEqual({ project: 'proj-2', sessionId: undefined })
  })
})
