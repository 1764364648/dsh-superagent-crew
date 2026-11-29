/** Fallback selection: the primary stays unless its provider is unroutable and the fallback provider is routable. */
import { expect, it, vi } from 'vitest'

const { chooseRoleModel, ModelCircuit } = await import('../src/app/role-models.ts')
const primary = { provider: 'primary', model: 'flash' }
const fallback = { provider: 'backup', model: 'pro' }
const ctxFor = (routable: string[]) => ({ llm: { resolveCallConfig: vi.fn(async (selection: { provider: string }) => {
  if (!routable.includes(selection.provider)) throw new Error('provider unavailable')
  return selection
}) } })

it('keeps the primary while its provider is routable', async () => {
  expect(await chooseRoleModel(ctxFor(['primary', 'backup']) as never, primary, fallback)).toEqual({ model: primary, fellBack: false })
})
it('switches to the fallback when only the fallback provider is routable', async () => {
  expect(await chooseRoleModel(ctxFor(['backup']) as never, primary, fallback)).toEqual({ model: fallback, fellBack: true })
})
it('keeps the primary when neither provider is routable', async () => {
  expect(await chooseRoleModel(ctxFor([]) as never, primary, fallback)).toEqual({ model: primary, fellBack: false })
})
it('skips an open primary circuit and uses the fallback', async () => {
  const circuit = new ModelCircuit(3, 60_000)
  for (let index = 0; index < 3; index++) circuit.fail('primary')
  expect(await chooseRoleModel(ctxFor(['primary', 'backup']) as never, primary, fallback, circuit)).toEqual({ model: fallback, fellBack: true })
})
it('opens a provider circuit after three transient failures, then probes it half-open after cooldown', () => {
  vi.useFakeTimers()
  try {
    const circuit = new ModelCircuit(3, 60_000)
    circuit.fail('primary'); circuit.fail('primary')
    expect(circuit.isOpen('primary')).toBe(false)
    circuit.fail('primary')
    expect(circuit.isOpen('primary')).toBe(true)
    expect(circuit.snapshot()).toEqual([{ provider: 'primary', failures: 3, open: true }])
    vi.advanceTimersByTime(60_001)
    expect(circuit.isOpen('primary')).toBe(false)
    circuit.fail('primary')
    expect(circuit.isOpen('primary')).toBe(true)
    circuit.success('primary')
    expect(circuit.isOpen('primary')).toBe(false)
  } finally { vi.useRealTimers() }
})
