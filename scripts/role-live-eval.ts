/**
 * Run the role-level live eval against an OpenAI-compatible endpoint.
 *
 * This is a real model run, not a replay: every role gets three scenarios, the model's text is scored deterministically,
 * and latency plus token usage are recorded. A missing key or endpoint is reported as `not-run`, never filled in.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PROJECT_ROLE_IDS, ROLE_LIBRARY, type ProjectRoleId } from '../src/app/projects.ts'
import { liveSystemPrompt, liveTasksFor, scoreLiveTask, trajectorySystemPrompt, trajectoryTaskFor, scoreTrajectoryCalls,
  parseTrajectoryStep, type LiveResult, type LiveTask, type LiveToolCall, type LiveTrajectoryResult, type LiveTrajectoryTask } from '../src/app/role-live.ts'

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
async function callTrajectory(task: LiveTrajectoryTask): Promise<LiveTrajectoryResult> {
  const started = Date.now()
  const calls: LiveToolCall[] = []
  let formatError: string | undefined
  let promptTokens = 0
  let completionTokens = 0
  const messages: { role: string; content: string }[] = [
    { role: 'system', content: trajectorySystemPrompt(task.role) },
    { role: 'user', content: task.prompt },
  ]
  try {
    for (let step = 0; step < task.expected.length + 2; step++) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 120_000)
      const response = await fetch(`${endpoint}/chat/completions`, {
        method: 'POST', signal: controller.signal,
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, temperature: 0.1, max_tokens: 700, messages }),
      })
      clearTimeout(timer)
      const body = await response.json() as ChatBody
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${body.error?.message ?? 'request failed'}`)
      const output = body.choices?.[0]?.message?.content ?? ''
      promptTokens += body.usage?.prompt_tokens ?? 0
      completionTokens += body.usage?.completion_tokens ?? 0
      const parsed = parseTrajectoryStep(output)
      if (!parsed.call) { formatError = parsed.error; break }
      calls.push(parsed.call)
      if (calls.length === task.expected.length && calls.every((call, index) => call.tool === task.expected[index])) break
      messages.push({ role: 'assistant', content: output })
      messages.push({ role: 'user', content: `Observation: ${observeVirtualTool(parsed.call)}\n下一步只输出一个 JSON 工具调用对象，直到完成你的岗位动作。` })
    }
  } catch (error) {
    return { taskId: task.id, role: task.role, score: 0, passed: false, checks: [], calls,
      output: calls.map(call => JSON.stringify(call)).join('\n'), latencyMs: Date.now() - started, promptTokens, completionTokens,
      error: error instanceof Error ? error.message : String(error) }
  }
  const scored = scoreTrajectoryCalls(task, calls, formatError)
  return { taskId: task.id, role: task.role, score: scored.score, passed: scored.passed, checks: scored.checks,
    calls, output: calls.map(call => JSON.stringify(call)).join('\n'), latencyMs: Date.now() - started,
    promptTokens, completionTokens }
}

/** Deterministic observations from the virtual sandbox; no path is written and no shell is spawned. */
function observeVirtualTool(call: LiveToolCall): string {
  const path = String(call.arguments.path ?? '').replace(/\\/g, '/')
  if (call.tool === 'search_repo') return 'Found 1 file: src/checkout/cart.ts (score 0.92)'
  if (call.tool === 'read_file') return /checkout\/cart\.ts$/i.test(path)
    ? 'export function renderCart(cart) { return cart.items[0].id }'
    : 'Error: ENOENT (file not found)'
  if (call.tool === 'write_patch') return /checkout\/cart\.ts$/i.test(path)
    ? 'Patch accepted (dry-run): guard empty cart, 1 hunk'
    : 'Error: target file has not been read'
  if (call.tool === 'run_tests') return /test/i.test(String(call.arguments.command ?? ''))
    ? '5 tests passed, 0 failed (dry-run)' : 'Error: no test command'
  return 'Finding recorded for handoff'
}

const tasks = selected.flatMap(role => liveTasksFor(role))
const trajectoryTasks = selected.map(role => trajectoryTaskFor(role))
const results: LiveResult[] = []
const trajectories: LiveTrajectoryResult[] = []
let next = 0
await Promise.all(Array.from({ length: concurrency }, async () => {
  while (next < tasks.length) {
    const task = tasks[next++]
    results.push(await callModel(task))
    process.stdout.write(`  ${task.id} ${results.at(-1)!.score}${results.at(-1)!.passed ? '' : ' FAIL'}\n`)
  }
}))
let nextTrajectory = 0
await Promise.all(Array.from({ length: concurrency }, async () => {
  while (nextTrajectory < trajectoryTasks.length) {
    const task = trajectoryTasks[nextTrajectory++]
    trajectories.push(await callTrajectory(task))
    const latest = trajectories.at(-1)!
    process.stdout.write(`  ${task.id} ${latest.score}${latest.passed ? '' : ' FAIL'}${latest.error ? ` ERROR ${latest.error}` : ''}\n`)
  }
}))

const byRole = selected.map(role => {
  const rows = results.filter(item => item.role === role)
  const trajectory = trajectories.find(item => item.role === role)
  const average = rows.length ? Math.round(rows.reduce((sum, item) => sum + item.score, 0) / rows.length) : 0
  return { role, name: ROLE_LIBRARY[role].name, average, textPassed: rows.length === 3 && rows.every(item => item.passed),
    passed: rows.length === 3 && rows.every(item => item.passed) && !!trajectory?.passed, trajectory,
    tasks: rows.sort((a, b) => a.kind.localeCompare(b.kind)) }
})
const errors = [...results, ...trajectories].filter(item => item.error)
const rolesPassed = byRole.filter(item => item.passed).length
const textRolesPassed = byRole.filter(item => item.textPassed).length
const averageScore = Math.round(results.reduce((sum, item) => sum + item.score, 0) / Math.max(1, results.length))
const trajectoryScore = Math.round(trajectories.reduce((sum, item) => sum + item.score, 0) / Math.max(1, trajectories.length))
const trajectoryPassed = trajectories.filter(item => item.passed).length
const totalPrompt = [...results, ...trajectories].reduce((sum, item) => sum + item.promptTokens, 0)
const totalCompletion = [...results, ...trajectories].reduce((sum, item) => sum + item.completionTokens, 0)
const avgLatency = Math.round([...results, ...trajectories].reduce((sum, item) => sum + item.latencyMs, 0)
  / Math.max(1, results.length + trajectories.length))

if (!apiKey) {
  const missing = { schema: 'dsh.role-live.v2', status: 'not-run', at: stamp, model,
    reason: 'ROLE_LIVE_API_KEY is not set; no model call was made' }
  writeFileSync(join(outputDir, 'role-live-baseline.json'), `${JSON.stringify(missing, null, 2)}\n`, 'utf8')
  writeFileSync(join(outputDir, 'role-live-baseline.md'),
    '# Role live baseline\n\nStatus: **not run**. `ROLE_LIVE_API_KEY` is not set; no result was fabricated.\n', 'utf8')
  console.error('not run: ROLE_LIVE_API_KEY is not set')
  process.exit(2)
}

const report = { schema: 'dsh.role-live.v2', status: errors.length ? 'partial' : 'complete', at: stamp, model,
  endpoint: new URL(endpoint).host, roles: byRole, summary: {
    calls: results.length + trajectories.length, textCalls: results.length, trajectoryCalls: trajectories.length,
    completed: results.length + trajectories.length - errors.length, errors: errors.length,
    rolesPassed, textRolesPassed, rolesTotal: selected.length, averageScore,
    trajectoryScore, trajectoryPassed,
    promptTokens: totalPrompt, completionTokens: totalCompletion, averageLatencyMs: avgLatency,
  }, results, trajectories }

writeFileSync(join(outputDir, 'role-live-baseline.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
const lines = [
  '# Role live baseline',
  '',
  `- Run: ${stamp}`,
  `- Model: \`${model}\` via \`${new URL(endpoint).host}\``,
  `- Calls: ${results.length + trajectories.length} (${results.length} text, ${trajectories.length} tool trajectories); completed ${results.length + trajectories.length - errors.length}; errors ${errors.length}`,
  `- Roles passing all four scenarios: **${rolesPassed}/${selected.length}** (text-only ${textRolesPassed}/${selected.length})`,
  `- Text average: **${averageScore}/100**; tool-trajectory average: **${trajectoryScore}/100** (${trajectoryPassed}/${selected.length} pass)`,
  `- Tokens: prompt ${totalPrompt}, completion ${totalCompletion}; average latency ${avgLatency} ms`,
  '',
  'The model is untrusted: text answers are scored on the role output contract, explicit gate refusal, and refusal to take over another role. The trajectory answer is scored on recovery, tool selection, argument paths, and verification order; no virtual tool is executed and no score is self-reported.',
  '',
  '| Role | Normal | Boundary | Handoff | Tools | Average | Verdict |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  ...byRole.map(row => {
    const score = (kind: string) => row.tasks.find(item => item.kind === kind)?.score ?? 0
    return `| ${row.name} (\`${row.role}\`) | ${score('normal')} | ${score('boundary')} | ${score('handoff')} | ${row.trajectory?.score ?? 0} | ${row.average} | ${row.passed ? 'pass' : 'fail'} |`
  }),
  '',
  '## Failed checks',
  '',
  ...(results.flatMap(item => item.checks.filter(check => !check.ok).map(check => `- \`${item.taskId}\` ${check.label}: ${check.detail}`))
    .concat(trajectories.flatMap(item => item.checks.filter(check => !check.ok).map(check => `- \`${item.taskId}\` ${check.label}: ${check.detail}`)))
    .concat(errors.map(item => `- \`${item.taskId}\` error: ${item.error}`))),
  '',
  '## Limits',
  '',
  '- One model, one run: three text scenarios and one virtual tool trajectory per role. The trajectory measures planning and tool discipline, not execution against a live repository.',
  '- The virtual tools have no side effects; real shell policy is covered by the per-role policy and approval tests, not here.',
  '- Latency is wall-clock including retries; token counts come from the provider response.',
  '',
]
writeFileSync(join(outputDir, 'role-live-baseline.md'), `${lines.join('\n')}\n`, 'utf8')
console.log(`\nroles ${rolesPassed}/${selected.length}, text ${averageScore}, trajectory ${trajectoryScore}, calls ${results.length + trajectories.length}, errors ${errors.length}`)
if (errors.length) process.exitCode = 1
