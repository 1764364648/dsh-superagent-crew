/**
 * Per-role budget enforcement. A role profile declares token, wall-clock and cost
 * ceilings for one ticket; this module decides whether usage crossed one of them.
 * A zero ceiling means "not configured" and is never enforced.
 */
import type { RoleBudget } from './projects.ts'

export interface RoleBudgetUsage {
  totalTokens: number
  elapsedMinutes: number
}

export interface RoleBudgetBreach {
  metric: 'tokens' | 'minutes'
  used: number
  limit: number
}

/** The first ceiling a ticket crossed, in a fixed order so one crossing yields one event. */
export function roleBudgetBreach(budget: RoleBudget, usage: RoleBudgetUsage): RoleBudgetBreach | undefined {
  if (budget.maxTokens > 0 && usage.totalTokens >= budget.maxTokens) {
    return { metric: 'tokens', used: usage.totalTokens, limit: budget.maxTokens }
  }
  if (budget.maxMinutes > 0 && usage.elapsedMinutes >= budget.maxMinutes) {
    return { metric: 'minutes', used: Math.round(usage.elapsedMinutes), limit: budget.maxMinutes }
  }
  return undefined
}
