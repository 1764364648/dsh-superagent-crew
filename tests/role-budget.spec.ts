import { describe, expect, it } from 'vitest'
import { roleBudgetBreach } from '../src/app/role-budget.ts'

const budget = { maxTokens: 60_000, maxMinutes: 120, maxCostUsd: 1.5 }

describe('role budget breach', () => {
  it('stops a ticket at its token ceiling', () => {
    expect(roleBudgetBreach(budget, { totalTokens: 60_001, elapsedMinutes: 10 }))
      .toEqual({ metric: 'tokens', used: 60_001, limit: 60_000 })
  })

  it('stops a ticket at its wall-clock ceiling', () => {
    expect(roleBudgetBreach(budget, { totalTokens: 5_000, elapsedMinutes: 121 }))
      .toEqual({ metric: 'minutes', used: 121, limit: 120 })
  })

  it('prefers tokens over minutes when both crossed', () => {
    expect(roleBudgetBreach(budget, { totalTokens: 70_000, elapsedMinutes: 130 })?.metric).toBe('tokens')
  })

  it('allows a ticket below every ceiling', () => {
    expect(roleBudgetBreach(budget, { totalTokens: 59_999, elapsedMinutes: 119, costUsd: 1.49 })).toBeUndefined()
  })

  it('stops a ticket at its cost ceiling', () => {
    expect(roleBudgetBreach(budget, { totalTokens: 5_000, elapsedMinutes: 10, costUsd: 1.51 }))
      .toEqual({ metric: 'cost', used: 1.51, limit: 1.5 })
  })

  it('does not enforce cost when the ticket has no price estimate', () => {
    expect(roleBudgetBreach(budget, { totalTokens: 5_000, elapsedMinutes: 10 })).toBeUndefined()
  })

  it('treats a zero ceiling as not configured', () => {
    expect(roleBudgetBreach({ maxTokens: 0, maxMinutes: 0, maxCostUsd: 0 },
      { totalTokens: 1_000_000, elapsedMinutes: 1_000 })).toBeUndefined()
  })
})
