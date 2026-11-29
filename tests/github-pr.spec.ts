/** GitHub PR parsing and check rollup tests; no network and no gh process is used. */
import { expect, it } from 'vitest'
import { checksState, inspectGitHubPullRequest, issueFingerprint, parseGitHubPullRequestUrl } from '../src/app/github-pr.ts'

it('parses only canonical GitHub PR URLs', () => {
  expect(parseGitHubPullRequestUrl('https://github.com/owner/repo/pull/42')).toEqual({ repository: 'owner/repo', number: 42 })
  expect(() => parseGitHubPullRequestUrl('https://gitlab.com/owner/repo/pull/42')).toThrow('只支持')
  expect(() => parseGitHubPullRequestUrl('https://github.com/owner/repo/issues/42')).toThrow('格式')
  expect(() => parseGitHubPullRequestUrl('not a url')).toThrow('不合法')
})
it('requires every check to be green and treats an empty rollup as pending', () => {
  expect(checksState([])).toBe('pending')
  expect(checksState([{ name: 'pwsh', status: 'passed', detail: 'SUCCESS' }])).toBe('passed')
  expect(checksState([{ name: 'pwsh', status: 'passed', detail: 'SUCCESS' },
    { name: 'windows-powershell', status: 'pending', detail: 'IN_PROGRESS' }])).toBe('pending')
  expect(checksState([{ name: 'pwsh', status: 'passed', detail: 'SUCCESS' },
    { name: 'windows-powershell', status: 'failed', detail: 'FAILURE' }])).toBe('failed')
})
it('normalizes CheckRun and StatusContext results into one release-gate view', async () => {
  const payload = JSON.stringify({ number: 7, url: 'https://github.com/owner/repo/pull/7', state: 'OPEN', mergeable: 'MERGEABLE',
    headRefName: 'feature/x', headRefOid: 'abc123', baseRefName: 'main', statusCheckRollup: [
      { __typename: 'CheckRun', name: 'pwsh', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://example.test/1' },
      { __typename: 'StatusContext', context: 'ci/legacy', state: 'SUCCESS', targetUrl: 'https://example.test/2' },
    ] })
  const pr = await inspectGitHubPullRequest('https://github.com/owner/repo/pull/7', async args => {
    expect(args).toEqual(['pr', 'view', '7', '--repo', 'owner/repo', '--json',
      'number,url,state,mergeable,headRefName,headRefOid,baseRefName,mergedAt,statusCheckRollup'])
    return payload
  })
  expect(pr.state).toBe('open')
  expect(pr.repository).toBe('owner/repo')
  expect(pr.checksStatus).toBe('passed')
  expect(pr.checks.map(check => [check.name, check.status, check.detail])).toEqual([
    ['pwsh', 'passed', 'SUCCESS'], ['ci/legacy', 'passed', 'SUCCESS'],
  ])
})

it('fingerprints issue text so a later edit is visible as requirement drift', () => {
  const original = issueFingerprint('导出脱敏', '安卓 8 以上可用')
  expect(issueFingerprint(' 导出脱敏 ', ' 安卓 8 以上可用 ')).toBe(original)
  expect(issueFingerprint('导出脱敏', '安卓 8 以上可用，且支持分片')).not.toBe(original)
  expect(issueFingerprint('导出脱敏（改名）', '安卓 8 以上可用')).not.toBe(original)
})
