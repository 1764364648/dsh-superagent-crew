/** The configuration watcher: a saved credential must reach the running connection without a service restart. */
import { describe, expect, it } from 'vitest'
import type { SourceContext } from '../src/sources/host.ts'
import { closeOnAbort, supervise, waitForConfig, watchConfig } from '../src/sources/reload.ts'

/** A context whose saved configuration the test can change the way the panel does. */
function fakeContext(config: Record<string, unknown> | undefined) {
  const health: { detail: string }[] = []
  const state = { config }
  const ctx = {
    config: () => state.config,
    report: (_entry: string, value: { detail: string }) => { health.push(value) },
  } as unknown as SourceContext
  return { ctx, state, health }
}

const tick = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

describe('Source configuration reload', () => {
  it('connects as soon as a usable configuration exists', async () => {
    const { ctx, health } = fakeContext({ token: 'abc' })
    const config = await waitForConfig<{ token?: string }>(ctx, 'telegram', (value): value is { token: string } => !!value?.token,
      value => ({ state: 'paused', detail: value ? 'missing token' : 'off' }), new AbortController().signal)
    expect(config?.token).toBe('abc')
    expect(health).toHaveLength(0)
  })

  it('parks on missing credentials and picks them up when the panel saves them', async () => {
    const { ctx, state, health } = fakeContext({ token: '' })
    const saved = waitForConfig<{ token?: string }>(ctx, 'telegram', (value): value is { token: string } => !!value?.token,
      value => ({ state: 'paused', detail: value ? 'missing token' : 'off' }), new AbortController().signal, 20)
    await tick(60)
    expect(health.every(item => item.detail === 'missing token')).toBe(true)
    state.config = { token: 'fresh' }
    expect((await saved)?.token).toBe('fresh')
  })

  it('closes the running connection when the saved values change, and stays quiet otherwise', async () => {
    const { ctx, state } = fakeContext({ token: 'old' })
    const seen: (Record<string, unknown> | undefined)[] = []
    const stop = watchConfig<{ token?: string }>(ctx, 'telegram', { token: 'old' }, next => { seen.push(next) }, 20)
    await tick(60)
    expect(seen).toHaveLength(0)
    state.config = { token: 'new' }
    await tick(60)
    expect(seen).toEqual([{ token: 'new' }])
    // One change closes one connection; the loop opens the next one with the saved values.
    state.config = { token: 'newer' }
    await tick(60)
    expect(seen).toHaveLength(1)
    stop()
  })

  it('treats a switched-off Source as a change, so the connection closes instead of staying up', async () => {
    const { ctx, state } = fakeContext({ token: 'on' })
    const seen: (Record<string, unknown> | undefined)[] = []
    watchConfig<{ token?: string }>(ctx, 'telegram', { token: 'on' }, next => { seen.push(next) }, 20)
    state.config = undefined
    await tick(60)
    expect(seen).toEqual([undefined])
  })

  it('opens one session per configuration and reopens it after a saved change', async () => {
    const { ctx, state } = fakeContext({ token: 'one' })
    const controller = new AbortController()
    const seen: string[] = []
    await supervise<{ token?: string }>(ctx, 'telegram', controller.signal,
      (value): value is { token: string } => !!value?.token,
      () => ({ state: 'paused', detail: 'off' }),
      async (_signal, config) => {
        seen.push(config.token)
        // The panel saves a new token: the first session returns so the loop reconnects with the new one.
        if (seen.length === 1) state.config = { token: 'two' }
        else controller.abort()
      })
    expect(seen).toEqual(['one', 'two'])
  })

  it('closes at once when the signal was already aborted before the connection opened', () => {
    const controller = new AbortController()
    controller.abort()
    let closed = 0
    closeOnAbort(controller.signal, () => { closed += 1 })
    expect(closed).toBe(1)
  })

  it('closes once when the signal aborts later', () => {
    const controller = new AbortController()
    let closed = 0
    closeOnAbort(controller.signal, () => { closed += 1 })
    expect(closed).toBe(0)
    controller.abort()
    expect(closed).toBe(1)
  })
})
