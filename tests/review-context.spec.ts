/** Repository context for blind reviews: priority, bounds, and refusal to read outside the worktree. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { collectReviewContext, worktreeReader } from '../src/app/review-context.ts'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'orchestrator-review-context-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

const write = (path: string, content: string): void => {
  const full = join(root, path)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

const reader = (mentions: string[] = []) => {
  const base = worktreeReader(root, path => {
    try { return readFileSync(path, 'utf8') } catch { return undefined }
  })
  base.grep = async term => mentions.filter(path => {
    try { return readFileSync(join(root, path), 'utf8').includes(term) } catch { return false }
  })
  return base
}

it('collects changed files, direct relative imports, and mentioners within the caps', async () => {
  write('src/alpha.ts', 'import { beta } from "./beta"\nimport { x } from "pkg"\nexport const alpha = beta\n')
  write('src/beta.ts', 'export const beta = 1\n')
  write('src/gamma.ts', 'import { alpha } from "./alpha"\n// alpha is used here\n')
  write('README.md', 'alpha\n')
  const context = await collectReviewContext({ files: ['src/alpha.ts'], maxFiles: 3, maxChars: 10_000, reader: reader(['src/gamma.ts']) })
  expect(context.map(file => file.path)).toEqual(['src/alpha.ts', 'src/beta.ts', 'src/gamma.ts'])
  expect(context[0]?.reason).toBe('changed file')
  expect(context[1]?.reason).toContain('direct import')
  expect(context[2]?.reason).toContain('mentions alpha.ts')
  expect(context.every(file => !file.path.includes('pkg'))).toBe(true)
})

it('honors the file and character caps and marks a sliced file truncated', async () => {
  write('src/a.ts', 'x'.repeat(100))
  write('src/b.ts', 'y'.repeat(100))
  const capped = await collectReviewContext({ files: ['src/a.ts', 'src/b.ts'], maxFiles: 1, maxChars: 1000, reader: reader() })
  expect(capped).toHaveLength(1)
  const sliced = await collectReviewContext({ files: ['src/a.ts'], maxFiles: 1, maxChars: 5, reader: reader() })
  expect(sliced[0]).toMatchObject({ path: 'src/a.ts', content: 'xxxxx', truncated: true })
  expect(await collectReviewContext({ files: ['src/a.ts'], maxFiles: 0, maxChars: 1000, reader: reader() })).toEqual([])
})

it('skips generated, dependency, lock, and binary paths but still returns changed text files', async () => {
  write('node_modules/pkg/a.ts', 'x')
  write('src/a.ts', 'export const a = 1')
  write('package-lock.json', '{}')
  const context = await collectReviewContext({ files: ['node_modules/pkg/a.ts', 'src/a.ts', 'package-lock.json'],
    maxFiles: 5, maxChars: 10_000, reader: reader() })
  expect(context.map(file => file.path)).toEqual(['src/a.ts'])
})

it('refuses a worktree read that escapes the repository root', () => {
  write('src/a.ts', 'inside')
  const outside = join(root, '..', `outside-${process.pid}-${Date.now()}.txt`)
  writeFileSync(outside, 'outside', 'utf8')
  try {
    const reading = worktreeReader(root, path => {
      try { return readFileSync(path, 'utf8') } catch { return undefined }
    })
    expect(reading.read('src/a.ts')).toBe('inside')
    expect(reading.read(`../${basename(outside)}`)).toBeUndefined()
    expect(reading.read('/etc/hosts')).toBeUndefined()
  } finally { rmSync(outside, { force: true }) }
})
