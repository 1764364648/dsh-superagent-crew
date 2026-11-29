/** The worker's shell guard: pushes and pull requests are the dispatcher's act, and a denied call never runs. */
import { describe, expect, it } from 'vitest'
import { commandWords, forbiddenCommand } from '../src/app/command-guard.ts'

describe('forbiddenCommand', () => {
  it('refuses a push, however the command is spelled', () => {
    for (const command of [
      'git push',
      'git push origin agent/branch',
      'git -C D:/repos/loglens push',
      'git -c http.proxy=http://127.0.0.1:7897 push origin main',
      '"./git" push --force',
      'C:\\Program Files\\Git\\cmd\\git.exe push',
      'cd /tmp && git push',
      'echo done; git push',
    ]) expect(forbiddenCommand('bash', { command })).toMatch(/git push/)
  })

  it('refuses opening, merging, closing or reopening a pull request', () => {
    for (const command of [
      'gh pr create --title "x" --body "y"',
      'gh -R owner/repo pr create',
      'gh pr merge 2 --squash',
      'gh pr close 1',
      'gh pr reopen 1',
      'C:\\Program Files\\GitHub CLI\\gh.exe pr create -R owner/repo',
    ]) expect(forbiddenCommand('pwsh', { command })).toContain('gh pr create/merge/close/reopen')
  })

  it('lets the work itself through', () => {
    for (const command of [
      'git status',
      'git commit -m "fix: x"',
      'git rebase origin/main',
      'git fetch origin',
      'gh pr list --state open',
      'gh pr view 2',
      'gh api repos/o/r/pulls --jq ".[].number"',
      'gh issue list',
      'sh gradlew assembleDebug',
      'echo push && git status',
    ]) expect(forbiddenCommand('bash', { command })).toBeUndefined()
  })

  it('refuses the same act through the API', () => {
    for (const command of [
      'gh api -X POST repos/o/r/pulls -f title=x',
      'gh api --method POST repos/o/r/pulls/2/merges',
      'gh api repos/o/r/pulls/2 -X PATCH -f state=closed',
    ]) expect(forbiddenCommand('bash', { command })).toContain('gh pr create/merge/close/reopen')
    expect(forbiddenCommand('bash', { command: 'gh api repos/o/r/pulls/2 --jq ".title"' })).toBeUndefined()
    expect(forbiddenCommand('bash', { command: 'gh api -X POST repos/o/r/issues/2/comments -f body=x' })).toBeUndefined()
  })

  it('judges only shell tools', () => {
    expect(forbiddenCommand('read', { file_path: 'git push' })).toBeUndefined()
    expect(forbiddenCommand('bash', {})).toBeUndefined()
    expect(forbiddenCommand('bash', { command: '   ' })).toBeUndefined()
  })

  it('splits a command line into words, dropping quotes and separators', () => {
    expect(commandWords('git -C "D:/my repo" push; echo "a b"')).toEqual(['git', '-C', 'D:/my repo', 'push', 'echo', 'a b'])
  })
})
