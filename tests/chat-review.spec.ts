/** Diff review: committed and uncommitted edits against the branch point, with a bounded patch. */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { captureChatReview, CHAT_REVIEW_MAX } from '../src/app/chat-review.ts'

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' })
const run = async (argv: string[], cwd: string): Promise<string> =>
  String(execFileSync(argv[0]!, argv.slice(1), { cwd, encoding: 'utf8' }))
const signal = new AbortController().signal
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'chat-review-'))
  git(dir, 'init', '-b', 'main')
  git(dir, 'config', 'user.email', 'review@example.com')
  git(dir, 'config', 'user.name', 'Review')
  git(dir, 'config', 'core.autocrlf', 'false')
  writeFileSync(join(dir, 'app.txt'), 'one\ntwo\nthree\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-m', 'base')
  return dir
}

describe('chat review', () => {
  it('captures both commits on the worker branch and its uncommitted edits against main', async () => {
    const dir = repo()
    git(dir, 'checkout', '-b', 'work')
    writeFileSync(join(dir, 'app.txt'), 'one\ntwo\nthree\nfour\n')
    git(dir, 'commit', '-am', 'add four')
    writeFileSync(join(dir, 'app.txt'), 'one\nTWO\nthree\nfour\n')
    const review = await captureChatReview(run, dir, signal)
    expect(review).toBeDefined()
    expect(review!.base).toBe(git(dir, 'rev-parse', 'main').trim())
    expect(review!.patch).toContain('+four')
    expect(review!.patch).toContain('+TWO')
    expect(review!.files).toEqual([{ path: 'app.txt', additions: 2, deletions: 1 }])
  }, 20_000)
  it('uses the recorded worktree base so a moved main branch does not appear in the ticket diff', async () => {
    const dir = repo()
    const base = git(dir, 'rev-parse', 'HEAD').trim()
    git(dir, 'checkout', '-b', 'work')
    writeFileSync(join(dir, 'app.txt'), 'one\ntwo\nthree\nfour\n')
    git(dir, 'commit', '-am', 'ticket change')
    git(dir, 'checkout', 'main')
    writeFileSync(join(dir, 'elsewhere.txt'), 'main moved\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-m', 'main moved')
    git(dir, 'checkout', 'work')
    git(dir, 'config', 'dsh.base', base)
    const review = await captureChatReview(run, dir, signal)
    expect(review!.base).toBe(base)
    expect(review!.files.map(file => file.path)).toEqual(['app.txt'])
  }, 20_000)
  it('returns undefined when the worktree is identical to its base', async () => {
    expect(await captureChatReview(run, repo(), signal)).toBeUndefined()
  }, 20_000)
  it('bounds a huge patch and says it was cut', async () => {
    const dir = repo()
    writeFileSync(join(dir, 'huge.txt'), `${'line\n'.repeat(Math.ceil(CHAT_REVIEW_MAX / 4))}`)
    git(dir, 'add', '-N', 'huge.txt')
    const review = await captureChatReview(run, dir, signal)
    expect(review?.truncated).toBe(true)
    expect(review!.patch).toContain(`[diff truncated at ${CHAT_REVIEW_MAX} characters]`)
    expect(review!.patch.indexOf('[diff truncated')).toBe(CHAT_REVIEW_MAX + 2)
  }, 20_000)
})
