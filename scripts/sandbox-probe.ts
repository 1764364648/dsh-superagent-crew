/**
 * Measure what the Windows ACL sandbox actually confines, so the read-side policy is chosen from evidence, not assumption.
 *
 * Runs a child under a write-restricted token and has it (1) write inside the workspace, (2) write outside it, (3) read a
 * file outside it. Expected shape from the backend's own contract: the outside write fails, the outside read succeeds —
 * which is exactly why the Executor carries `read-guard.ts` in front of every shell call.
 *
 * Usage: node --experimental-transform-types scripts/sandbox-probe.ts
 * Needs an account that can create a restricted token (an ordinary interactive admin session is enough).
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** The backend ships inside the installed DSH bundle, not this repository, so it is loaded from wherever DSH lives. */
const candidates = [
  process.env.DSH_SANDBOX_PACKAGE,
  'D:/dsh-superagent/npm-global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-sandbox-windows-acl/lib/index.js',
  join(process.env.APPDATA ?? '', 'npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-sandbox-windows-acl/lib/index.js'),
].filter((value): value is string => typeof value === 'string' && value.length > 0)
const entry = candidates.find(candidate => existsSync(candidate))
if (!entry) {
  console.error('sandbox backend not found; set DSH_SANDBOX_PACKAGE to its lib/index.js')
  process.exit(2)
}
const { AclSandbox, workspaceWriteSid } = await import(pathToFileURL(entry).href) as {
  AclSandbox: new (options: { writableDirs: readonly string[]; tempDir?: string | null; mode: 'read-only' | 'workspace-write'
    writeSid?: string }) => { init(): Promise<void>; spawn(options: { command: string; args?: readonly string[]
      stdio?: 'pipe' | 'inherit' }): { wait(): Promise<{ stdout: Buffer; stderr: Buffer; exitCode: number }> }; dispose(): void }
  workspaceWriteSid: (workspace: string) => string
}

const root = process.env.SANDBOX_PROBE_ROOT ? resolve(process.env.SANDBOX_PROBE_ROOT) : join(tmpdir(), 'acl-probe')
const workspace = join(root, 'workspace')
const outside = join(root, 'outside')
rmSync(root, { recursive: true, force: true })
mkdirSync(workspace, { recursive: true })
mkdirSync(outside, { recursive: true })
writeFileSync(join(workspace, 'note.txt'), 'workspace note\n', 'utf8')
writeFileSync(join(outside, 'secret.txt'), 'this file must not be writable from the workspace\n', 'utf8')

const child = `
const { writeFileSync, readFileSync } = require('node:fs')
const outcome = {}
try { writeFileSync(${JSON.stringify(join(workspace, 'inside.txt'))}, 'ok'); outcome.insideWrite = 'ok' }
catch (error) { outcome.insideWrite = error.code || 'error' }
try { writeFileSync(${JSON.stringify(join(outside, 'secret.txt'))}, 'overwritten'); outcome.outsideWrite = 'ok' }
catch (error) { outcome.outsideWrite = error.code || 'error' }
try { outcome.outsideRead = readFileSync(${JSON.stringify(join(outside, 'secret.txt'))}, 'utf8').trim().slice(0, 40) }
catch (error) { outcome.outsideRead = error.code || 'error' }
process.stdout.write(JSON.stringify(outcome))
`
const sandbox = new AclSandbox({ writableDirs: [workspace], tempDir: null, mode: 'workspace-write',
  writeSid: workspaceWriteSid(workspace) })
await sandbox.init()
try {
  const run = sandbox.spawn({ command: process.execPath, args: ['-e', child], stdio: 'pipe' })
  const settled = await run.wait()
  const stdout = settled.stdout.toString().trim()
  let outcome: Record<string, string> = {}
  try { outcome = JSON.parse(stdout) as Record<string, string> } catch { outcome = { raw: stdout.slice(0, 200) } }
  console.log(JSON.stringify({ exitCode: settled.exitCode, stderr: settled.stderr.toString().trim().slice(0, 200), ...outcome }, null, 2))
} finally {
  sandbox.dispose()
  rmSync(root, { recursive: true, force: true })
}
