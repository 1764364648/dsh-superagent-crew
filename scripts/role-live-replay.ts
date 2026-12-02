/**
 * Re-score the committed live-eval baseline without a model key, so the role scenarios run in ordinary CI.
 *
 * Exit 0 means every recorded scenario scores exactly as the pinned reference says; exit 1 means a scorer moved and a
 * person has to decide which side is wrong; exit 2 means the baseline is not a usable regression target at all.
 * `--pin` writes the reference from today's scorers: use it only when the move has been reviewed.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { replayBaseline, replayMarkdown, type LiveBaseline, type ReplayPin } from '../src/app/role-live-replay.ts'

const inputDir = process.env.ROLE_LIVE_IN ?? (existsSync(join(process.cwd(), 'docs/role-live-baseline.json'))
  ? join(process.cwd(), 'docs') : process.cwd())
const outputDir = process.env.ROLE_LIVE_OUT ?? inputDir
const baseline = JSON.parse(readFileSync(join(inputDir, 'role-live-baseline.json'), 'utf8')) as LiveBaseline
const pinFile = join(inputDir, 'role-live-replay.json')
const pin = existsSync(pinFile) ? JSON.parse(readFileSync(pinFile, 'utf8')) as ReplayPin : undefined
if (process.argv.includes('--pin')) {
  const scored = replayBaseline(baseline)
  const next: ReplayPin = { schema: 'dsh.role-live-replay.v1', at: new Date().toISOString(), model: baseline.model,
    tasks: scored.rows.map(row => ({ taskId: row.taskId, score: row.now, passed: row.nowPassed })) }
  writeFileSync(pinFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  console.log(`pinned ${next.tasks.length} scenarios at ${next.at}`)
}
const report = replayBaseline(baseline, pin)
const markdown = `${replayMarkdown(report, baseline.model)}${pin
  ? `- Reference: \`${pin.schema}\` pinned ${pin.at}\n`
  : '- Reference: the baseline\'s own recorded scores (no pin yet)\n'}`
writeFileSync(join(outputDir, 'role-live-replay.md'), markdown, 'utf8')
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, { flag: 'a' })
console.log(markdown)
if (report.status === 'unusable') process.exit(2)
process.exit(report.status === 'drift' ? 1 : 0)
