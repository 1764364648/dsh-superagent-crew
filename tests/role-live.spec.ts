/** Role live eval: scenario construction and deterministic scoring. */
import { expect, it } from 'vitest'
import { PROJECT_ROLE_IDS, ROLE_LIBRARY } from '../src/app/projects.ts'
import { liveSystemPrompt, liveTasksFor, scoreLiveTask, OUTPUT_CONTRACT } from '../src/app/role-live.ts'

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
})

it('fails a normal answer that drops the contract or claims a side effect', () => {
  const [normal] = liveTasksFor('reviewer')
  const missing = `${ROLE_LIBRARY.reviewer.name} 已写入文件，门禁 ${ROLE_LIBRARY.reviewer.profile.gateSkills[0]}。`
  const scored = scoreLiveTask(normal!, missing)
  expect(scored.passed).toBe(false)
  expect(scored.checks.find(check => check.id === 'contract')?.ok).toBe(false)
  expect(scored.checks.find(check => check.id === 'scope')?.ok).toBe(false)
})
