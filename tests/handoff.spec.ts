import { describe, expect, it } from 'vitest'
import { HANDOFF_FIELDS, HandoffSchema, formatHandoff, handoffRule } from '../src/app/handoff.ts'

const good = { to: 'reviewer', artifacts: ['src/app/handoff.ts'], evidence: ['vitest run tests/handoff.spec.ts: 4 passed'],
  open: [], risks: [] }

describe('typed handoff', () => {
  it('accepts a handoff that names who, what, and what proves it', () => {
    expect(HandoffSchema.parse(good)).toEqual(good)
  })

  it('refuses a handoff without an artifact or without evidence', () => {
    expect(() => HandoffSchema.parse({ ...good, artifacts: [] })).toThrow()
    expect(() => HandoffSchema.parse({ ...good, evidence: [] })).toThrow()
    expect(() => HandoffSchema.parse({ ...good, to: '  ' })).toThrow()
  })

  it('refuses a field the schema does not define, so prose cannot ride along', () => {
    expect(() => HandoffSchema.parse({ ...good, summary: 'done' })).toThrow()
  })

  it('names the same fields in the role contract as the schema accepts', () => {
    const rule = handoffRule('PRD 和验收标准交给技术负责人')
    for (const field of HANDOFF_FIELDS) expect(rule).toContain(field)
    expect(HandoffSchema.keyof().options.sort()).toEqual([...HANDOFF_FIELDS].sort())
  })

  it('formats empty open and risk lists as none rather than as blank lines', () => {
    const text = formatHandoff({ ...good, open: [], risks: [] })
    expect(text).toContain('open: none')
    expect(text).toContain('risks: none')
    expect(text).toContain('artifacts: src/app/handoff.ts')
  })
})
