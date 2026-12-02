/** A token ceiling exists only when the person stated one in the requirement; a bare token count is not a budget. */
import { expect, it } from 'vitest'
import { parseDeclaredTokenBudget, sumProjectTokens } from '../src/app/token-budget.ts'

it('reads an explicit Chinese token ceiling', () => {
  expect(parseDeclaredTokenBudget('只消耗 2000 万 token')?.maxTokens).toBe(20_000_000)
  expect(parseDeclaredTokenBudget('这个项目只能消耗 2000 万 TOKEN，超了就停')?.maxTokens).toBe(20_000_000)
  expect(parseDeclaredTokenBudget('最多消耗2000万token')?.maxTokens).toBe(20_000_000)
  expect(parseDeclaredTokenBudget('项目预算：2000 万 token')?.maxTokens).toBe(20_000_000)
})

it('reads an explicit English or numeric-suffix ceiling', () => {
  expect(parseDeclaredTokenBudget('预算 5M tokens')?.maxTokens).toBe(5_000_000)
  expect(parseDeclaredTokenBudget('上限 80 万 token')?.maxTokens).toBe(800_000)
  expect(parseDeclaredTokenBudget('不超过 120k tokens')?.maxTokens).toBe(120_000)
})

it('does not invent a budget from a token count mentioned as data', () => {
  expect(parseDeclaredTokenBudget('日志里原来有 2000 token，需要按时间筛选')).toBeUndefined()
  expect(parseDeclaredTokenBudget('给导出功能加一个开关')).toBeUndefined()
})

it('rejects a value outside the supported range', () => {
  expect(parseDeclaredTokenBudget('预算 0 token')).toBeUndefined()
  expect(parseDeclaredTokenBudget('预算 2000 亿 token')).toBeUndefined()
})

it('sums every ticket in the project, including ended and reworked ones', () => {
  const items = [{ ticketId: 't-1' }, { ticketId: 't-2' }, { ticketId: undefined }, { ticketId: 't-3' }]
  expect(sumProjectTokens(items, id => ({ 't-1': 10, 't-2': 20, 't-3': 30 })[id] ?? 0)).toBe(60)
  expect(sumProjectTokens(items, () => -5)).toBe(0)
})
