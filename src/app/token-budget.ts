/**
 * Read a token budget out of the user's own requirement text.
 *
 * A budget is a user decision, never a system default: this only returns a value when the requirement contains an
 * explicit ceiling phrase ("只消耗 2000 万 token", "预算 5M tokens", "上限 80 万 token"). A bare number next to the
 * word token is not enough, because requirements often mention token counts as data rather than as a limit.
 */

export interface DeclaredTokenBudget {
  maxTokens: number
  /** The sentence fragment that produced the number, kept for the project audit trail. */
  statement: string
}

const UNIT_FACTOR: Record<string, number> = {
  '': 1,
  k: 1_000,
  '千': 1_000,
  m: 1_000_000,
  w: 10_000,
  '万': 10_000,
  '亿': 100_000_000,
}

const BUDGET_PATTERN = new RegExp(
  '(?:只能?|仅能?|最多|至多|不超过|预算(?:为|是)?|上限(?:为|是)?|限额(?:为|是)?|控制在|限制在)'
  + '[：:]?\\s*(?:能|可以|可)?\\s*(?:消耗|使用|用|花费?|烧|占用)?\\s*(?:约|大概)?\\s*'
  + '(\\d+(?:\\.\\d+)?)\\s*(万|亿|千|[kKmMwW])?\\s*(?:个)?\\s*(?:tokens?|词元|令牌)',
  'i',
)

/** Largest accepted ceiling; the settings schema uses the same hard cap. */
export const MAX_TOKEN_BUDGET = 1_000_000_000

export function parseDeclaredTokenBudget(text: string): DeclaredTokenBudget | undefined {
  const match = BUDGET_PATTERN.exec(text)
  if (!match) return undefined
  const amount = Number(match[1])
  if (!Number.isFinite(amount) || amount <= 0) return undefined
  const factor = UNIT_FACTOR[(match[2] ?? '').toLowerCase()] ?? 1
  const maxTokens = Math.round(amount * factor)
  if (maxTokens <= 0 || maxTokens > MAX_TOKEN_BUDGET) return undefined
  return { maxTokens, statement: match[0].replace(/\s+/g, ' ').trim() }
}

/** Short Chinese label used in project events, prompts and blockers. */
export function formatTokenBudget(tokens: number): string {
  return `${tokens.toLocaleString('en-US')} tokens`
}

/** Cumulative tokens across every ticket a project has ever opened; ended tickets still count. */
export function sumProjectTokens(items: readonly { ticketId?: string }[], tokensOf: (ticket: string) => number): number {
  return items.reduce((sum, item) => sum + (item.ticketId ? Math.max(0, tokensOf(item.ticketId)) : 0), 0)
}
