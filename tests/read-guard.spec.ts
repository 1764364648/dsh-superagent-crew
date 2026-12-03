import { linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { forbiddenRead, namedPaths, systemReadRoots, within } from '../src/app/read-guard.ts'
import { skillRoots } from '../src/app/installed-skills.ts'
import { hardLinkedPaths, statusPaths } from '../src/infra/environment.ts'

const base = mkdtempSync(join(tmpdir(), 'dsh-read-guard-'))
const worktree = join(base, 'worktree')
const outside = join(base, 'outside')
/** A relative path written the way the test platform's shell writes it. */
const relative = (...parts: string[]): string => parts.join(sep)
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
    expect(forbiddenRead('pwsh', { command: `Get-Content ${relative('..', 'outside', 'id_rsa')}` }, worktree)).toContain('may read only inside')
    const absolute = forbiddenRead('bash', { command: `cat ${join(outside, 'id_rsa')}` }, worktree)!
    expect(absolute).toContain(join(outside, 'id_rsa'))
  })

    // A path that names nothing leaks nothing; the write side is already confined by the token.
  it('leaves a path that does not exist alone', () => {
    expect(forbiddenRead('bash', { command: 'cat ../outside/missing.txt' }, worktree)).toBeUndefined()
  })

  it('treats a read root outside the worktree as allowed, comparing case the way the platform does', () => {
    const root = systemReadRoots(process.env.PATH ?? '', process.execPath)[0]!
    expect(forbiddenRead('bash', { command: `cat ${join(root, 'win.ini')}` }, worktree, [root])).toBeUndefined()
    // Windows folds case; POSIX does not, and treating it as if it did would admit a different directory that merely
    // differs in case.
    expect(within(worktree.toUpperCase(), worktree)).toBe(process.platform === 'win32')
    expect(within(base, worktree)).toBe(false)
  })

  it('admits the skill roots a worker loads its skills from', () => {
    const roots = systemReadRoots(process.env.PATH ?? '', process.execPath, worktree)
    for (const root of skillRoots(worktree)) expect(roots).toContain(root.path)
    // A root on the list admits an existing file under it, which is what a skill directory is: reference material
    // outside the worktree that the worker must be able to open.
    expect(forbiddenRead('read', { file_path: join(outside, 'id_rsa') }, worktree, [base])).toBeUndefined()
    // Adding a skill root does not open the whole DSH home: a sibling directory of it is still refused.
    expect(forbiddenRead('read', { file_path: join(outside, 'id_rsa') }, worktree, [worktree])).toContain(outside)
  })

  it('reads the file tools by their own arguments, not by a command string', () => {
    expect(namedPaths('git -C ./somewhere status', worktree)).toEqual([join(worktree, 'somewhere')])
    // A bare word is an argument the program resolves, not a path this guard can resolve for it.
    expect(namedPaths('ls somewhere', worktree)).toEqual([])
    // `read` names `file_path`; a stray `command` on it is not something the tool reads.
    expect(forbiddenRead('read', { command: `cat ${join(outside, 'id_rsa')}` }, worktree)).toBeUndefined()
  })

  it('refuses a file tool that names an existing path outside the worktree', () => {
    const secret = join(outside, 'id_rsa')
    expect(forbiddenRead('read', { file_path: secret }, worktree)).toContain(secret)
    expect(forbiddenRead('read', { file_path: relative('..', 'outside', 'id_rsa') }, worktree)).toContain('may read only inside')
    expect(forbiddenRead('grep', { pattern: 'PRIVATE', path: outside }, worktree)).toContain(outside)
    expect(forbiddenRead('glob', { pattern: '*.ts', path: outside }, worktree)).toContain(outside)
  })

  it('lets a file tool read inside its worktree and leaves a missing path alone', () => {
    expect(forbiddenRead('read', { file_path: join(worktree, 'src.ts') }, worktree)).toBeUndefined()
    expect(forbiddenRead('read', { file_path: 'src.ts' }, worktree)).toBeUndefined()
    expect(forbiddenRead('grep', { pattern: 'inside' }, worktree)).toBeUndefined()
    expect(forbiddenRead('glob', { pattern: '**/*.ts' }, worktree)).toBeUndefined()
    expect(forbiddenRead('read', { file_path: join(outside, 'missing.txt') }, worktree)).toBeUndefined()
  })

  it('judges the absolute prefix a glob or grep pattern starts with', () => {
    expect(forbiddenRead('glob', { pattern: `${outside}${sep}**${sep}*.key` }, worktree)).toContain(outside)
    expect(forbiddenRead('grep', { pattern: 'x', path: worktree, include: '**/*.ts' }, worktree)).toBeUndefined()
  })

  it('leaves tools that read nothing on disk alone', () => {
    expect(forbiddenRead('write', { file_path: join(outside, 'id_rsa'), content: 'x' }, worktree)).toBeUndefined()
    expect(forbiddenRead('skill', { name: 'code-review' }, worktree)).toBeUndefined()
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
