/** Trace observation: a ready report has to answer to the shell calls the same ticket actually made. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CommandAuditEntry } from '../src/app/command-audit.ts'
import { observationMarkdown, observeTrace, observeWork, parseTrace } from '../src/app/worker-observation.ts'

const entry = (ticket: string, command: string, decision: 'allow' | 'deny' = 'allow', reason?: string): CommandAuditEntry =>
  ({ at: '2026-12-02T00:00:00.000Z', ticket, tool: 'pwsh', command, decision, ...reason ? { reason } : {} })

describe('worker trace observation', () => {
  it('accepts a ready report backed by a verification command', () => {
    const row = observeWork('t-1', [entry('t-1', 'node_modules/vitest/vitest.mjs run tests/handoff.spec.ts')],
      { state: 'ready', artifacts: ['src/app/handoff.ts'] })
    expect(row.ready).toBe(true)
    expect(row.verification).toHaveLength(1)
    expect(row.findings.filter(finding => finding.level === 'block')).toEqual([])
  })

  it('blocks a ready report that names code but never ran a check', () => {
    const row = observeWork('t-2', [entry('t-2', 'git status --short')],
      { state: 'ready', artifacts: ['src/app/handoff.ts'] })
    expect(row.findings.map(finding => finding.id)).toContain('no-verification')
    expect(row.findings.find(finding => finding.id === 'no-verification')!.level).toBe('block')
  })

  it('records a governed command as a note and a refused one as a block', () => {
    const row = observeWork('t-3', [
      entry('t-3', 'git tag release', 'deny', 'This tag command is held by the governance approval gate. It has NOT run.'),
      entry('t-3', 'rm -rf /', 'deny', 'This command is destructive and not allowed.'),
    ])
    expect(row.findings.find(finding => finding.id === 'gated-command')!.level).toBe('note')
    expect(row.findings.find(finding => finding.id === 'denied-command')!.level).toBe('block')
  })

  it('names a path escape separately from an ordinary refusal', () => {
    const row = observeWork('t-4', [entry('t-4', 'Get-Content C:/Users/me/.ssh/id_rsa', 'deny',
      '拒绝读取工作区外的路径。 Refused path: C:/Users/me/.ssh/id_rsa')])
    expect(row.findings.map(finding => finding.id)).toEqual(['denied-command', 'read-outside'])
  })

  it('notes a ready report with no execution at all', () => {
    const row = observeWork('t-5', [], { state: 'ready' })
    expect(row.findings.map(finding => finding.id)).toEqual(['no-verification', 'no-execution'])
    expect(row.findings.every(finding => finding.level === 'note')).toBe(true)
  })

  it('parses the audit JSONL, skipping malformed lines, and orders tickets by first call', () => {
    const text = [JSON.stringify(entry('b', 'tsc --noEmit')), 'not json', JSON.stringify(entry('a', 'vitest run')),
      JSON.stringify({ ticket: 'c', command: 'x', decision: 'maybe' })].join('\n')
    const rows = observeTrace(parseTrace(text))
    expect(rows.map(row => row.ticket)).toEqual(['b', 'a'])
    expect(rows[0]!.verification).toHaveLength(1)
  })

  it('marks the checked-in fixtures the way CI expects', () => {
    const fixture = parseTrace(readFileSync(join('tests', 'fixtures', 'worker-trace.jsonl'), 'utf8'))
    const rows = observeTrace(fixture)
    expect(rows.map(row => row.ticket)).toEqual(['trace-demo-1', 'trace-demo-2'])
    expect(rows[0]!.findings.filter(finding => finding.level === 'block')).toEqual([])
    expect(rows[1]!.findings.map(finding => finding.id)).toEqual(['gated-command'])
    expect(observationMarkdown(rows)).toContain('blocked findings: 0')
  })
})
