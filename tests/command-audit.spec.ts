/** The command audit: every judged worker shell call is readable back, and a failed write never breaks the call. */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CommandAudit, commandAuditFile, type CommandAuditEntry } from '../src/app/command-audit.ts'

const dirs: string[] = []
const dir = (): string => { const made = mkdtempSync(join(tmpdir(), 'command-audit-')); dirs.push(made); return made }
afterEach(() => { for (const made of dirs.splice(0)) rmSync(made, { recursive: true, force: true }) })

const entry = (command: string, decision: 'allow' | 'deny' = 'deny'): CommandAuditEntry => ({
  at: '2026-11-27T12:00:00.000Z', ticket: 't-1', tool: 'pwsh', command, decision,
  ...(decision === 'deny' ? { reason: 'git push is the dispatcher\'s act' } : {}),
})

/** The lines the audit wrote so far, once the asynchronous append has landed. */
async function lines(file: string, count: number): Promise<string[]> {
  for (let tries = 0; tries < 50; tries++) {
    try {
      const written = readFileSync(file, 'utf8').split('\n').filter(Boolean)
      if (written.length >= count) return written
    } catch { /* The file appears only with its first entry. */ }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return readFileSync(file, 'utf8').split('\n').filter(Boolean)
}

it('records entries as JSON lines under the state directory', async () => {
  const root = dir()
  const audit = new CommandAudit(commandAuditFile(root))
  audit.append(entry('git push origin agent/x'))
  audit.append(entry('git status', 'allow'))
  const written = await lines(commandAuditFile(root), 2)
  expect(written.map(line => JSON.parse(line))).toMatchObject([
    { ticket: 't-1', tool: 'pwsh', decision: 'deny', command: 'git push origin agent/x' },
    { decision: 'allow', command: 'git status' },
  ])
})

it('rotates to a sibling once the file reaches its cap', async () => {
  const root = dir()
  const file = commandAuditFile(root)
  writeFileSync(file, `${'x'.repeat(80)}\n`, 'utf8')
  const audit = new CommandAudit(file, 64)
  audit.append(entry('gh pr create'))
  for (let tries = 0; tries < 50 && !existsSync(`${file}.1`); tries++) await new Promise(resolve => setTimeout(resolve, 20))
  await lines(file, 1)
  expect(readFileSync(`${file}.1`, 'utf8').trim()).toBe('x'.repeat(80))
  expect(JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1)!)).toMatchObject({ command: 'gh pr create', decision: 'deny' })
})

it('never throws when the record cannot be written', async () => {
  // A regular file where the audit's directory should be makes every write fail.
  const root = dir()
  const blocker = join(root, 'blocker')
  writeFileSync(blocker, 'not a directory')
  const audit = new CommandAudit(join(blocker, 'command-audit.jsonl'))
  expect(() => audit.append(entry('git push'))).not.toThrow()
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(readFileSync(blocker, 'utf8')).toBe('not a directory')
})

it('keeps the state directory as the only place it writes', () => {
  expect(commandAuditFile('D:/state')).toBe(join('D:/state', 'command-audit.jsonl'))
})
