/** Project-manager staffing tests: model proposal, one repair round, and explicit rule fallback. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { Store } from '../src/app/store.ts'
import { proposeStaffing } from '../src/app/staffing.ts'

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orchestrator-staffing-'))
  store = new Store(join(directory, 'orchestrator.sqlite'))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

const contextWith = (answers: string[]): Context => {
  let call = 0
  return {
    llm: {
      listProviders: () => [{ id: 'deepseek-official', label: 'DeepSeek' }],
      listModels: async () => [{ id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' }],
      stream: () => (async function* () {
        const text = answers[Math.min(call, answers.length - 1)] ?? ''
        call += 1
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })(),
    },
  } as unknown as Context
}

const validRoster = JSON.stringify({
  roles: [
    { id: 'pm', reason: '需求需要先定验收标准' },
    { id: 'tech-lead', reason: '改导出链路需要技术方案' },
    { id: 'implementer', reason: '需要有人写实现' },
    { id: 'reviewer', reason: '实现后必须独立审查' },
    { id: 'qa', reason: '导出必须回归验证' },
    { id: 'devops', reason: '需要核对构建与回滚' },
    { id: 'release', reason: '需要发布检查' },
  ],
  rationale: '这次是单点导出开关，不需要交付和调研岗。',
})

it('accepts a valid model roster and records the model that proposed it', async () => {
  const staffing = await proposeStaffing(contextWith([validRoster]), store,
    { requirement: '给导出功能加一个开关，别影响现有导出' })
  expect(staffing.source).toBe('model')
  expect(staffing.model).toBe('deepseek-official/deepseek-v4-pro')
  expect(staffing.roles).toEqual(['pm', 'tech-lead', 'implementer', 'reviewer', 'qa', 'devops', 'release'])
  expect(staffing.rationale).toContain('单点导出开关')
})

it('sends a rejected roster back once for repair and accepts the corrected answer', async () => {
  const staffing = await proposeStaffing(contextWith([JSON.stringify({ roles: [{ id: 'pm' }], rationale: '漏了执行岗' }), validRoster]),
    store, { requirement: '给导出功能加一个开关，别影响现有导出' })
  expect(staffing.source).toBe('model')
  expect(staffing.roles).toContain('qa')
  expect(staffing.rationale).toContain('单点导出开关')
})

it('falls back to the rule roster when both model answers fail validation', async () => {
  const staffing = await proposeStaffing(contextWith([JSON.stringify({ roles: [], rationale: '空名册' })]), store,
    { requirement: '给导出功能加一个开关，别影响现有导出' })
  expect(staffing.source).toBe('rules')
  expect(staffing.roles).toEqual(expect.arrayContaining(['pm', 'tech-lead', 'implementer', 'reviewer', 'qa', 'devops', 'release']))
  expect(staffing.rationale).toContain('缺少核心工序')
})

it('falls back without calling a model when no provider is registered', async () => {
  const ctx = { llm: { listProviders: () => [], listModels: async () => [], stream: () => (async function* () {})() } } as unknown as Context
  const staffing = await proposeStaffing(ctx, store, { requirement: '修复导出崩溃', type: 'bugfix', risk: 'low' })
  expect(staffing.source).toBe('rules')
  expect(staffing.roles).toEqual(['debugger', 'implementer', 'reviewer', 'qa', 'devops', 'release'])
  expect(staffing.rationale).toContain('没有可用的模型提供商')
})
