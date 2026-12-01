import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { workspaceGrantScript, workspaceWriteSid } from '../src/infra/environment.ts'

let dir: string | undefined
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined })

describe('Windows sandbox grant', () => {
  it('derives the DSH capability SID deterministically from the canonical workspace path', () => {
    dir = mkdtempSync(join(tmpdir(), 'workspace-sid-'))
    expect(workspaceWriteSid(dir)).toMatch(/^S-1-4-\d+-\d+$/)
    expect(workspaceWriteSid(dir)).toBe(workspaceWriteSid(dir))
  })

  it('uses DSH\'s exact access mask instead of .NET\'s generic Write bit', () => {
    // 1114454 is DSH's GRANT_MASK; GENERIC_WRITE would make the backend treat the ACE as different and re-propagate.
    expect(workspaceGrantScript('D:\\work', 'S-1-4-1-2')).toContain('[System.Security.AccessControl.FileSystemRights]1114454')
  })

  it('labels every file before adding directory inheritance, because one (OI)(CI) pass leaves files at Medium', () => {
    const script = workspaceGrantScript('D:\\work', 'S-1-4-1-2')
    expect(script).toContain('icacls $root /setintegritylevel L /T /C')
    expect(script).toContain('icacls $root /setintegritylevel "(OI)(CI)L" /T /C')
  })
})
