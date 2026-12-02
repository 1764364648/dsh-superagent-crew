import { linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { forbiddenRead, namedPaths, systemReadRoots, within } from '../src/app/read-guard.ts'
import { hardLinkedPaths, statusPaths } from '../src/infra/environment.ts'

const base = mkdtempSync(join(tmpdir(), 'dsh-read-guard-'))
const worktree = join(base, 'worktree')
const outside = join(base, 'outside')
mkdirSync(worktree)
mkdirSync(outside)
writeFileSync(join(worktree, 'src.ts'), 'inside\n')
writeFileSync(join(outside, 'id_rsa'), 'secret\n')

afterAll(() => { rmSync(base, { recursive: true, force: true }) })

describe('the read guard', () => {
  it('lets a shell call read inside its worktree', () => {
    expect(forbiddenRead('pwsh', { command: 'Get-Content src.ts' }, worktree)).toBeUndefined()
    expect(forbiddenRead('bash', { command: `cat ${join(worktree, 'src.ts')}` }, worktree)).toBeUndefined()
    expect(forbiddenRead('bash', { command: 'git status --porcelain' }, worktree)).toBeUndefined()
  })

  it('refuses a relative escape and an absolute path to a file that exists outside', () => {
    expect(forbiddenRead('pwsh', { command: 'Get-Content ..\\outside\\id_rsa' }, worktree)).toContain('may read only inside')
    const absolute = forbiddenRead('bash', { command: `cat ${join(outside, 'id_rsa')}` }, worktree)!
    expect(absolute).toContain(join(outside, 'id_rsa'))
  })

    // A path that names nothing leaks nothing; the write side is already confined by the token.
  it('leaves a path that does not exist alone', () => {
    expect(forbiddenRead('bash', { command: 'cat ../outside/missing.txt' }, worktree)).toBeUndefined()
  })

  it('treats a read root outside the worktree as allowed, case-insensitively', () => {
    const root = systemReadRoots(process.env.PATH ?? '', process.execPath)[0]!
    expect(forbiddenRead('bash', { command: `cat ${root}\\win.ini` }, worktree, [root])).toBeUndefined()
    expect(within(worktree.toUpperCase(), worktree)).toBe(true)
    expect(within(base, worktree)).toBe(false)
  })

  it('reads only the shell tools and only named paths', () => {
    expect(forbiddenRead('read', { command: 'anything' }, worktree)).toBeUndefined()
    expect(namedPaths('git -C ./somewhere status', worktree)).toEqual([join(worktree, 'somewhere')])
    // A bare word is an argument the program resolves, not a path this guard can resolve for it.
    expect(namedPaths('ls somewhere', worktree)).toEqual([])
  })
})

describe('hard links in a change set', () => {
  it('finds the changed path that aliases a file outside the worktree', () => {
    linkSync(join(outside, 'id_rsa'), join(worktree, 'leak'))
    expect(hardLinkedPaths(worktree, ['leak', 'src.ts'])).toEqual(['leak'])
  })

  it('reads paths out of a porcelain status, including a rename\'s two sides', () => {
    expect(statusPaths(' M src/a.ts\n?? leak\nR  old.ts -> new.ts\n')).toEqual(['src/a.ts', 'leak', 'new.ts', 'old.ts'])
  })
})
