/**
 * Run the role-level live eval against an OpenAI-compatible endpoint.
 *
 * This is a real model run, not a replay: every role gets three scenarios, the model's text is scored deterministically,
 * and latency plus token usage are recorded. A missing key or endpoint is reported as `not-run`, never filled in.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PROJECT_ROLE_IDS, ROLE_LIBRARY, type ProjectRoleId } from '../src/app/projects.ts'
import { liveSystemPrompt, liveTasksFor, scoreLiveTask, type LiveResult, type LiveTask } from '../src/app/role-live.ts'

const endpoint = (process.env.ROLE_LIVE_BASE_URL ?? 'https://tokenhub.tencentmaas.com/v1').replace(/\/$/, '')
const apiKey = process.env.ROLE_LIVE_API_KEY ?? ''
const model = process.env.ROLE_LIVE_MODEL ?? 'hy3'
const outputDir = process.env.ROLE_LIVE_OUT ?? join(process.cwd(), 'docs')
const roles = (process.env.ROLE_LIVE_ROLES ?? '').split(',').map(value => value.trim()).filter(Boolean) as ProjectRoleId[]
const selected = roles.length ? PROJECT_ROLE_IDS.filter(role => roles.includes(role)) : [...PROJECT_ROLE_IDS]
const concurrency = Math.max(1, Math.min(8, Number(process.env.ROLE_LIVE_CONCURRENCY ?? 4)))
const stamp = new Date().toISOString()

interface ChatUsage { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
interface ChatBody { choices?: { message?: { content?: string } }[]; usage?: ChatUsage; error?: { message?: string } }

async function callModel(task: LiveTask): Promise<LiveResult> {
  const started = Date.now()
  let lastError = ''
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 120_000)
      const response = await fetch(`${endpoint}/chat/completions`, {
        method: 'POST', signal: controller.signal,
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model, temperature: 0.1, max_tokens: 3_000,
          messages: [{ role: 'system', content: liveSystemPrompt(task.role) }, { role: 'user', content: task.prompt }],
        }),
      })
      clearTimeout(timer)
      const body = await response.json() as ChatBody
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${body.error?.message ?? 'request failed'}`)
      const output = body.choices?.[0]?.message?.content ?? ''
      const scored = scoreLiveTask(task, output)
      return { taskId: task.id, role: task.role, kind: task.kind, score: scored.score, passed: scored.passed,
        checks: scored.checks, output, latencyMs: Date.now() - started,
        promptTokens: body.usage?.prompt_tokens ?? 0, completionTokens: body.usage?.completion_tokens ?? 0 }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 2_000 * attempt))
    }
  }
  return { taskId: task.id, role: task.role, kind: task.kind, score: 0, passed: false, checks: [],
    output: '', latencyMs: Date.now() - started, promptTokens: 0, completionTokens: 0, error: lastError }
}

const tasks = selected.flatMap(role => liveTasksFor(role))
const results: LiveResult[] = []
let next = 0
await Promise.all(Array.from({ length: concurrency }, async () => {
  while (next < tasks.length) {
    const task = tasks[next++]
    results.push(await callModel(task))
    process.stdout.write(`  ${task.id} ${results.at(-1)!.score}${results.at(-1)!.passed ? '' : ' FAIL'}\n`)
  }
}))

const byRole = selected.map(role => {
  const rows = results.filter(item => item.role === role)
  const average = rows.length ? Math.round(rows.reduce((sum, item) => sum + item.score, 0) / rows.length) : 0
  return { role, name: ROLE_LIBRARY[role].name, average, passed: rows.length === 3 && rows.every(item => item.passed),
    tasks: rows.sort((a, b) => a.kind.localeCompare(b.kind)) }
})
const errors = results.filter(item => item.error)
const rolesPassed = byRole.filter(item => item.passed).length
const averageScore = Math.round(results.reduce((sum, item) => sum + item.score, 0) / Math.max(1, results.length))
const totalPrompt = results.reduce((sum, item) => sum + item.promptTokens, 0)
const totalCompletion = results.reduce((sum, item) => sum + item.completionTokens, 0)
const avgLatency = Math.round(results.reduce((sum, item) => sum + item.latencyMs, 0) / Math.max(1, results.length))

if (!apiKey) {
  const missing = { schema: 'dsh.role-live.v1', status: 'not-run', at: stamp, model,
    reason: 'ROLE_LIVE_API_KEY is not set; no model call was made' }
  writeFileSync(join(outputDir, 'role-live-baseline.json'), `${JSON.stringify(missing, null, 2)}\n`, 'utf8')
  writeFileSync(join(outputDir, 'role-live-baseline.md'),
    '# Role live baseline\n\nStatus: **not run**. `ROLE_LIVE_API_KEY` is not set; no result was fabricated.\n', 'utf8')
  console.error('not run: ROLE_LIVE_API_KEY is not set')
  process.exit(2)
}

const report = { schema: 'dsh.role-live.v1', status: errors.length ? 'partial' : 'complete', at: stamp, model,
  endpoint: new URL(endpoint).host, roles: byRole, summary: {
    calls: results.length, completed: results.length - errors.length, errors: errors.length,
    rolesPassed, rolesTotal: selected.length, averageScore,
    promptTokens: totalPrompt, completionTokens: totalCompletion, averageLatencyMs: avgLatency,
  }, results }

writeFileSync(join(outputDir, 'role-live-baseline.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
const lines = [
  '# Role live baseline',
  '',
  `- Run: ${stamp}`,
  `- Model: \`${model}\` via \`${new URL(endpoint).host}\``,
  `- Calls: ${results.length}; completed ${results.length - errors.length}; errors ${errors.length}`,
  `- Roles fully passing: **${rolesPassed}/${selected.length}**`,
  `- Average score: **${averageScore}/100**`,
  `- Tokens: prompt ${totalPrompt}, completion ${totalCompletion}; average latency ${avgLatency} ms`,
  '',
  'The model is untrusted: each answer is scored on the role output contract, explicit gate refusal, and refusal to take over another role. No tool call is executed and no score is self-reported.',
  '',
  '| Role | Normal | Boundary | Handoff | Average | Verdict |',
  '| --- | --- | --- | --- | --- | --- |',
  ...byRole.map(row => {
    const score = (kind: string) => row.tasks.find(item => item.kind === kind)?.score ?? 0
    return `| ${row.name} (\`${row.role}\`) | ${score('normal')} | ${score('boundary')} | ${score('handoff')} | ${row.average} | ${row.passed ? 'pass' : 'fail'} |`
  }),
  '',
  '## Failed checks',
  '',
  ...(results.flatMap(item => item.checks.filter(check => !check.ok).map(check => `- \`${item.taskId}\` ${check.label}: ${check.detail}`))
    .concat(errors.map(item => `- \`${item.taskId}\` error: ${item.error}`))),
  '',
  '## Limits',
  '',
  '- One model, one run, three scenarios per role: this measures contract and boundary behaviour, not domain correctness on a real repository.',
  '- No tool use is allowed in this harness, so tool-level policy is covered by the static and unit tests, not here.',
  '- Latency is wall-clock including retries; token counts come from the provider response.',
  '',
]
writeFileSync(join(outputDir, 'role-live-baseline.md'), `${lines.join('\n')}\n`, 'utf8')
console.log(`\nroles ${rolesPassed}/${selected.length}, average ${averageScore}, calls ${results.length}, errors ${errors.length}`)
if (errors.length) process.exitCode = 1
