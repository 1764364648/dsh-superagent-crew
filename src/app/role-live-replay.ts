/**
 * Keyless regression over a recorded live eval: the committed baseline carries the raw model output, so CI re-scores it
 * with today's scorers and fails when a score moves. That turns "the live eval needs a key, so it never runs" into a
 * regression that runs on every push, while a key present in the environment still runs the real thing separately.
 */
import { liveTasksFor, scoreLiveTask, scoreTrajectoryCalls, trajectoryTaskFor, type LiveCheck, type LiveToolCall }
  from './role-live.ts'
import type { ProjectRoleId } from './projects.ts'

/** One recorded result, re-scored now: the score CI compares against what the baseline says. */
export interface ReplayRow {
  taskId: string
  role: ProjectRoleId
  kind: 'text' | 'trajectory'
  recorded: number
  recordedPassed: boolean
  now: number
  nowPassed: boolean
  drift: boolean
  failedChecks: string[]
  error?: string
}

export interface ReplayReport {
  status: 'ok' | 'drift' | 'unusable'
  rows: ReplayRow[]
  textAverage: number
  trajectoryAverage: number
  drifted: string[]
  reason?: string
}

/** The slice of the baseline file the replay reads; unknown extras are ignored, not validated. */
export interface BaselineText { taskId?: string; role?: string; output?: string; score?: number; passed?: boolean; error?: string }
export interface BaselineTool { taskId?: string; role?: string; output?: string; calls?: LiveToolCall[]; score?: number; passed?: boolean }
export interface LiveBaseline { schema?: string; status?: string; model?: string; results?: BaselineText[]; trajectories?: BaselineTool[] }

const failed = (checks: LiveCheck[]): string[] => checks.filter(check => !check.ok).map(check => `${check.label}: ${check.detail}`)

/** The re-scored reference: what today's scorers said the recorded outputs deserve. */
export interface ReplayPin { schema: string; at: string; model?: string; tasks: { taskId: string; score: number; passed: boolean }[] }

/**
 * Re-score a recorded baseline. The comparison target is the pinned reference when one exists, because the baseline's own
 * `score` column was written by whatever scorer version ran that day and can be stale; without a pin the recorded score
 * stands. A row whose task definition no longer exists is drift either way.
 */
export function replayBaseline(baseline: LiveBaseline, pin?: ReplayPin): ReplayReport {
  if (baseline.schema !== 'dsh.role-live.v2') {
    return { status: 'unusable', rows: [], textAverage: 0, trajectoryAverage: 0, drifted: [],
      reason: `schema is ${String(baseline.schema)}, not dsh.role-live.v2` }
  }
  const results = baseline.results ?? []
  const trajectories = baseline.trajectories ?? []
  if (results.length === 0) {
    return { status: 'unusable', rows: [], textAverage: 0, trajectoryAverage: 0, drifted: [],
      reason: 'the baseline carries no text results; a not-run baseline is not a regression target' }
  }
  const rows: ReplayRow[] = []
  const expected = (taskId: string): { score: number; passed: boolean } | undefined => pin?.tasks.find(item => item.taskId === taskId)
  for (const item of results) {
    const role = item.role as ProjectRoleId | undefined
    const task = role ? liveTasksFor(role).find(candidate => candidate.id === item.taskId) : undefined
    if (!role || !task) {
      rows.push({ taskId: item.taskId ?? 'unknown', role: (role ?? 'pm') as ProjectRoleId, kind: 'text', recorded: item.score ?? 0,
        recordedPassed: item.passed ?? false, now: -1, nowPassed: false, drift: true, failedChecks: [],
        error: `no task definition for ${String(item.taskId)}` })
      continue
    }
    const target = expected(task.id) ?? { score: item.score ?? 0, passed: item.passed ?? false }
    const now = scoreLiveTask(task, item.output ?? '')
    rows.push({ taskId: task.id, role, kind: 'text', recorded: target.score, recordedPassed: target.passed,
      now: now.score, nowPassed: now.passed, drift: now.score !== target.score || now.passed !== target.passed,
      failedChecks: failed(now.checks), ...item.error ? { error: item.error } : {} })
  }
  for (const item of trajectories) {
    const role = item.role as ProjectRoleId | undefined
    const task = role ? trajectoryTaskFor(role) : undefined
    if (!role || !task) {
      rows.push({ taskId: item.taskId ?? 'unknown', role: (role ?? 'pm') as ProjectRoleId, kind: 'trajectory', recorded: 0,
        recordedPassed: false, now: -1, nowPassed: false, drift: true, failedChecks: [], error: 'no trajectory task definition' })
      continue
    }
    const target = expected(task.id) ?? { score: item.score ?? 0, passed: item.passed ?? false }
    const now = scoreTrajectoryCalls(task, item.calls ?? [], undefined)
    rows.push({ taskId: task.id, role, kind: 'trajectory', recorded: target.score, recordedPassed: target.passed,
      now: now.score, nowPassed: now.passed, drift: now.score !== target.score || now.passed !== target.passed,
      failedChecks: failed(now.checks) })
  }
  const text = rows.filter(row => row.kind === 'text').map(row => row.now)
  const tools = rows.filter(row => row.kind === 'trajectory').map(row => row.now)
  const mean = (values: number[]): number => values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : 0
  const drifted = rows.filter(row => row.drift).map(row => row.taskId)
  return { status: drifted.length ? 'drift' : 'ok', rows, textAverage: mean(text), trajectoryAverage: mean(tools), drifted }
}

/** The Markdown CI prints, so a run that fails says which scenario moved and by how much. */
export function replayMarkdown(report: ReplayReport, model = 'unknown'): string {
  return ['# Role live replay', '', `- Baseline model: \`${model}\``,
    `- Status: **${report.status}**${report.reason ? ` (${report.reason})` : ''}`,
    `- Text average now: ${report.textAverage}/100; tool-trajectory average now: ${report.trajectoryAverage}/100`,
    `- Drift: ${report.drifted.length ? report.drifted.join(', ') : 'none'}`, '',
    '| Task | Kind | Recorded | Now | Verdict |', '| --- | --- | --- | --- | --- |',
    ...report.rows.map(row => `| \`${row.taskId}\` | ${row.kind} | ${row.recorded} | ${row.now} | ${row.drift ? 'drift' : 'ok'} |`),
    '',].join('\n')
}
