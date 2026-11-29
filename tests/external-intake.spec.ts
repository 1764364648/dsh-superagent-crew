/** External intake normalization tests: Jira ADF, Linear AgentSession payload, and the normalized relay shape. */
import { expect, it } from 'vitest'
import { normalizeExternalIntake } from '../src/app/external-intake.ts'

it('normalizes a Jira issue webhook and flattens its Atlassian document body', () => {
  const intake = normalizeExternalIntake('jira', {
    issue: { key: 'PAY-12', self: 'https://jira.example.com/rest/api/3/issue/PAY-12',
      fields: { summary: '退款回调要兼容旧签名', description: { type: 'doc', version: 1, content: [
        { type: 'paragraph', content: [{ type: 'text', text: '旧签名继续可用。' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '新增 v2 签名。' }] },
      ] } } },
  })
  expect(intake.ref).toBe('PAY-12')
  expect(intake.title).toBe('退款回调要兼容旧签名')
  expect(intake.description).toContain('旧签名继续可用。')
  expect(intake.description).toContain('新增 v2 签名。')
  expect(intake.url).toContain('PAY-12')
})

it('normalizes a Linear AgentSession payload and keeps the identifier as the ref', () => {
  const intake = normalizeExternalIntake('linear', { action: 'created',
    data: { issue: { identifier: 'LOG-88', title: '导出崩溃日志时脱敏',
      description: '导出前去掉设备标识和账号 token。', url: 'https://linear.app/acme/issue/LOG-88' } } })
  expect(intake).toMatchObject({ ref: 'LOG-88', title: '导出崩溃日志时脱敏',
    description: '导出前去掉设备标识和账号 token。', url: 'https://linear.app/acme/issue/LOG-88' })
})

it('accepts the normalized relay shape and rejects an empty provider payload', () => {
  expect(normalizeExternalIntake('linear', { title: '手动转发', description: '正文', ref: 'REL-1' }))
    .toMatchObject({ title: '手动转发', description: '正文', ref: 'REL-1' })
  expect(() => normalizeExternalIntake('jira', { issue: { fields: {} } })).toThrow('summary')
})
