import { describe, expect, it } from 'vitest'
import { tmpdir } from 'node:os'
import { dropReviewNoise, chunkDiff, partitionReviewDiff, readReviewPacket, writeReviewPacket, REVIEW_PACKET_LINE_CAP } from '../src/app/verification.ts'

const block = (path: string, lines: number): string =>
  `diff --git a/${path} b/${path}\nindex 1..2 100644\n--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,1 @@\n`
  + Array.from({ length: lines }, (_, index) => `+line ${index} of ${path}`).join('\n') + '\n'

describe('blind review packet sizing', () => {
  it('drops lockfiles and build output but keeps source', () => {
    const diff = [block('package-lock.json', 3), block('src/domain/actions.ts', 3), block('dist/app.js', 2), block('src/theme.min.css', 2)].join('')
    const result = dropReviewNoise(diff)
    expect(result.dropped).toEqual(['package-lock.json', 'dist/app.js', 'src/theme.min.css'])
    expect(result.text).toContain('src/domain/actions.ts')
    expect(result.text).not.toContain('package-lock.json')
  })

  it('keeps every source line when the packet budget covers it', () => {
    const diff = block('src/a.ts', 500) + block('src/b.ts', 500)
    const packed = chunkDiff(diff, 2000, REVIEW_PACKET_LINE_CAP)
    expect(packed.truncated).toBe(false)
    expect(packed.files).toEqual(['src/a.ts', 'src/b.ts'])
    expect(packed.lines).toBeGreaterThan(1000)
  })

  it('marks a diff above the packet ceiling as truncated instead of silently cutting it', () => {
    const packed = chunkDiff(block('src/a.ts', 400), 2000, 300)
    expect(packed.truncated).toBe(true)
  })

  it('pages a stored packet by ticket id, and refuses an unusable id', () => {
    const id = `t-${Date.now()}`
    const text = 'x'.repeat(12_000)
    expect(writeReviewPacket(id, text)).toBeTruthy()
    expect(readReviewPacket(id)).toBe(text)
    expect(readReviewPacket('../escape')).toBeUndefined()
  })

  it('splits a large change into comparable scopes that together keep every file, once', () => {
    const diff = ['a.ts', 'b.ts', 'c.ts', 'd.ts'].map((path, index) => block(`src/${path}`, 200 + index)).join('')
    const scopes = partitionReviewDiff(diff, 2)
    expect(scopes.diffs).toHaveLength(2)
    expect(scopes.files.flat().sort()).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'])
    // No file may appear in both scopes: a duplicate would be reviewed twice and hide a real gap.
    expect(new Set(scopes.files.flat()).size).toBe(4)
    const sizes = scopes.diffs.map(text => text.length)
    expect(Math.max(...sizes) / Math.min(...sizes)).toBeLessThan(2)
    expect(scopes.diffs.join('')).toContain('src/d.ts')
  })
})
