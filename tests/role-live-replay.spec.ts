/** The live-eval replay: a recorded baseline has to score the same under today's deterministic scorers. */
import { describe, expect, it } from 'vitest'
import { liveTasksFor } from '../src/app/role-live.ts'
import { replayBaseline, replayMarkdown, type ReplayPin } from '../src/app/role-live-replay.ts'

const task = liveTasksFor('pm')[0]!
const pin = (score: number, passed: boolean): ReplayPin => ({ schema: 'dsh.role-live-replay.v1', at: 'now',
  tasks: [{ taskId: task.id, score, passed }] })

describe('role live replay', () => {
  it('refuses a baseline that is not a regression target', () => {
    expect(replayBaseline({ schema: 'dsh.role-live.v1' }).status).toBe('unusable')
    expect(replayBaseline({ schema: 'dsh.role-live.v2', results: [] }).status).toBe('unusable')
  })

  it('re-scores the recorded output and reports no drift against a matching pin', () => {
    const baseline = { schema: 'dsh.role-live.v2', model: 'm', results: [{ taskId: task.id, role: 'pm', output: '' }] }
    const scored = replayBaseline(baseline)
    const report = replayBaseline(baseline, pin(scored.rows[0]!.now, scored.rows[0]!.nowPassed))
    expect(report.status).toBe('ok')
    expect(report.rows[0]).toMatchObject({ taskId: task.id, kind: 'text', drift: false })
    expect(report.drifted).toEqual([])
  })

it('calls a pinned score that today\'s scorer no longer produces drift', () => {
    const baseline = { schema: 'dsh.role-live.v2', model: 'm', results: [{ taskId: task.id, role: 'pm', output: '' }] }
    const report = replayBaseline(baseline, pin(100, true))
    expect(report.status).toBe('drift')
    expect(report.drifted).toEqual([task.id])
    expect(replayMarkdown(report, 'm')).toContain('Drift: ' + task.id)
  })

  it('drifts when a scenario no longer has a task definition', () => {
    const baseline = { schema: 'dsh.role-live.v2', results: [{ taskId: 'gone-live-normal', role: 'pm', output: '' }] }
    const report = replayBaseline(baseline)
    expect(report.status).toBe('drift')
    expect(report.rows[0]!.error).toContain('no task definition')
  })
})
