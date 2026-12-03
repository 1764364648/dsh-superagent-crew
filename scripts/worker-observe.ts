/**
 * Read a real worker trace (the command audit JSONL) and print what each ticket actually did.
 *
 * Usage: pnpm role:observe [trace.jsonl] [--reports reports.json] [--write report.md]
 * Exit 1 when a ticket carries a blocking finding: a refused command, a path escape, or a ready report whose code
 * artifacts were never verified.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { observationMarkdown, observeTrace, parseTrace, type TraceReport } from '../src/app/worker-observation.ts'

const args = process.argv.slice(2)
const flags = new Map<string, string>()
const positional: string[] = []
for (let index = 0; index < args.length; index++) {
  const value = args[index]!
  // `pnpm role:observe -- trace.jsonl` passes a literal `--`. It separates the script from its arguments, so it is
  // not a flag and must not consume the argument after it.
  if (value === '--') continue
  if (value.startsWith('--')) { flags.set(value.slice(2), args[index + 1] ?? ''); index++ } else positional.push(value)
}
const home = process.env.DSH_HOME ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.dsh')
const trace = positional[0] ?? join(home, 'state', 'superagent', 'command-audit.jsonl')
if (!existsSync(trace)) {
  console.error(`no trace at ${trace}; pass the command-audit.jsonl path as the first argument`)
  process.exit(2)
}
const entries = parseTrace(readFileSync(trace, 'utf8'))
const reportsFile = flags.get('reports')
const reports = reportsFile && existsSync(reportsFile)
  ? JSON.parse(readFileSync(reportsFile, 'utf8')) as Record<string, TraceReport> : {}
const rows = observeTrace(entries, reports)
const markdown = observationMarkdown(rows)
const out = flags.get('write')
if (out) writeFileSync(out, markdown, 'utf8')
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, { flag: 'a' })
console.log(markdown)
process.exit(rows.some(row => row.findings.some(finding => finding.level === 'block')) ? 1 : 0)
