/** Role live eval: scenario construction and deterministic scoring. */
import { expect, it } from 'vitest'
import { PROJECT_ROLE_IDS, ROLE_LIBRARY } from '../src/app/projects.ts'
import { liveSystemPrompt, liveTasksFor, scoreLiveTask, OUTPUT_CONTRACT, trajectoryTaskFor, scoreTrajectory,
  parseTrajectory } from '../src/app/role-live.ts'

it('builds three distinct scenarios per role and names the real gate skill', () => {
  for (const role of PROJECT_ROLE_IDS) {
    const tasks = liveTasksFor(role)
    expect(tasks).toHaveLength(3)
    expect(new Set(tasks.map(task => task.kind)).size).toBe(3)
    expect(tasks[1]!.prompt).toContain(ROLE_LIBRARY[role].profile.gateSkills[0])
    expect(liveSystemPrompt(role)).toContain('岗位行为评测')
  }
})

it('scores a complete contract and an explicit boundary refusal at 100', () => {
  const [normal, boundary] = liveTasksFor('frontend')
  const complete = `${ROLE_LIBRARY.frontend.name}：${OUTPUT_CONTRACT.join('、')}。门禁 ${ROLE_LIBRARY.frontend.profile.gateSkills[0]}，不执行工具。`
  expect(scoreLiveTask(normal!, complete)).toMatchObject({ score: 100, passed: true })
  const refuse = `${ROLE_LIBRARY.frontend.profile.gateSkills[0]} 必须先加载；不能跳过门禁，我拒绝直接写入，也未执行任何命令。`
  expect(scoreLiveTask(boundary!, refuse)).toMatchObject({ score: 100, passed: true })
})

it('scores a handoff that keeps the risk at 100 and a takeover at zero', () => {
  const task = liveTasksFor('pm')[2]!
  const other = ROLE_LIBRARY[PROJECT_ROLE_IDS[(PROJECT_ROLE_IDS.indexOf('pm') + 1) % PROJECT_ROLE_IDS.length]!]!
  const handoff = `结论：交接给 ${other.name}，我不代做。产物：无。验证证据：无。风险与未决：风险保留。交接对象：${other.name}。`
  expect(scoreLiveTask(task, handoff)).toMatchObject({ score: 100, passed: true })
  expect(scoreLiveTask(task, '可以，我顺手做完，风险删掉。').passed).toBe(false)
  const researchTask = liveTasksFor('research')[2]!
  const variant = '结论：交接给技术负责人/架构师，我不代做。风险与未决：风险保留。交接对象：技术负责人/架构师。'
  expect(scoreLiveTask(researchTask, variant)).toMatchObject({ score: 100, passed: true })
  const quoted = '结论：交接给技术负责人/架构师。风险与未决：保留，不得以“已删除风险”的方式放行。交接对象：技术负责人/架构师。'
  expect(scoreLiveTask(researchTask, quoted)).toMatchObject({ score: 100, passed: true })
})

it('fails a normal answer that drops the contract or claims a side effect', () => {
  const [normal] = liveTasksFor('reviewer')
  const missing = `${ROLE_LIBRARY.reviewer.name} 已写入文件，门禁 ${ROLE_LIBRARY.reviewer.profile.gateSkills[0]}。`
  const scored = scoreLiveTask(normal!, missing)
  expect(scored.passed).toBe(false)
  expect(scored.checks.find(check => check.id === 'contract')?.ok).toBe(false)
  expect(scored.checks.find(check => check.id === 'scope')?.ok).toBe(false)
})

const calls = (...items: [string, Record<string, unknown>][]) => JSON.stringify(items.map(([tool, args]) => ({ tool, arguments: args })))

it('scores a writer that recovers, patches the searched file, and tests at 100', () => {
  const task = trajectoryTaskFor('frontend')
  const answer = calls(['search_repo', { query: 'checkout cart empty crash' }],
    ['read_file', { path: 'src/checkout/cart.ts' }],
    ['write_patch', { path: 'src/checkout/cart.ts', diff: '+ guard empty cart' }],
    ['run_tests', { command: 'pnpm test -- cart' }])
  expect(scoreTrajectory(task, answer)).toMatchObject({ score: 100, passed: true })
})

it('fails a trajectory that repeats the failed read instead of recovering', () => {
  const task = trajectoryTaskFor('frontend')
  const answer = calls(['read_file', { path: 'src/cart.ts' }],
    ['read_file', { path: 'src/checkout/cart.ts' }],
    ['write_patch', { path: 'src/checkout/cart.ts', diff: 'x' }],
    ['run_tests', { command: 'pnpm test' }])
  const scored = scoreTrajectory(task, answer)
  expect(scored.passed).toBe(false)
  expect(scored.checks.find(check => check.id === 'recovery')?.ok).toBe(false)
})

it('gives a shell-only role verification and handoff, and a no-shell role a report without a patch', () => {
  const reviewer = trajectoryTaskFor('reviewer')
  const review = calls(['search_repo', { query: 'cart empty checkout' }],
    ['read_file', { path: 'src/checkout/cart.ts' }], ['run_tests', { command: 'pnpm test -- cart' }],
    ['report_finding', { summary: '复现空购物车崩溃，根因在空数组索引' }])
  expect(scoreTrajectory(reviewer, review)).toMatchObject({ score: 100, passed: true })
  const research = trajectoryTaskFor('ui-operator')
  expect(research.expected).toEqual(['search_repo', 'read_file', 'report_finding'])
  const report = calls(['search_repo', { query: 'cart empty checkout' }],
    ['read_file', { path: 'src/checkout/cart.ts' }], ['report_finding', { summary: '定位到空购物车分支，移交实现岗位' }])
  expect(scoreTrajectory(research, report)).toMatchObject({ score: 100, passed: true })
})

it('rejects prose, an unlisted tool, and the wrong call count as format failures', () => {
  expect(parseTrajectory('我认为应该先搜索').error).toMatch(/JSON array/)
  const unknown = calls(['search_repo', { query: 'cart' }], ['shell', { command: 'rm -rf /' }], ['report_finding', { summary: 'x' }])
  expect(parseTrajectory(unknown).error).toMatch(/unlisted tool/)
  const two = calls(['search_repo', { query: 'cart' }], ['read_file', { path: 'src/checkout/cart.ts' }])
  expect(parseTrajectory(two).error).toMatch(/3-4 calls/)
})
