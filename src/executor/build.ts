/**
 * Host-run build lane for project workers.
 *
 * A Windows ACL worker is a Low-integrity restricted token: it can write its worktree, but CreateProcess/CreatePipe
 * fails for the Java/Gradle child processes an Android build needs. The build therefore runs on the host, under the
 * operator's own token, while the worker still owns the code and reads the real command output and exit status.
 * The command is project configuration, not model input: a worker cannot change what runs.
 */
import { createHash } from 'node:crypto'
import { liveTicket, runningAssignment } from '../core/index.ts'
import { family } from '../kv.ts'
import { forbiddenCommand } from '../app/command-guard.ts'
import type { Store } from '../app/store.ts'

export interface BuildSpec { command: string; timeoutMinutes?: number }
export interface BuildResult {
  ok: boolean
  command: string
  checkedAt: string
  output: string
  timedOut?: boolean
}
interface Receipt { command: string; head: string; ok: boolean; checkedAt: string }
const receiptKey = family<Receipt, [ticket: string]>('worker-build:')
const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
interface Host {
  store: Pick<Store, 'tickets' | 'set'>
  /** The project's build command for this ticket, or undefined when the project has none. */
  commandFor(ticketId: string): BuildSpec | undefined
  run(argv: string[], cwd: string, signal: AbortSignal): Promise<string>
}

/** Runs one project build on the host and records the real outcome against the ticket's current Git HEAD. */
export class Build {
  constructor(private readonly host: Host) {}
  enabled(ticketId: string): boolean { return !!this.host.commandFor(ticketId)?.command.trim() }
  /** Run the configured command; a failing build is returned as `ok: false`, not thrown, so the worker can react. */
  async run(ticketId: string, signal: AbortSignal): Promise<BuildResult> {
    const spec = this.host.commandFor(ticketId)
    if (!spec?.command.trim()) throw new Error('This project has no host build command')
    const ticket = this.host.store.tickets.get(ticketId)
    if (!ticket || !liveTicket(ticket) || !runningAssignment(ticket) || !ticket.execution?.directory)
      throw new Error('Build requires a live worker assignment and workspace')
    const command = spec.command.trim()
    const refused = forbiddenCommand('pwsh', { command })
    if (refused) throw new Error(refused)
    const cwd = ticket.execution.directory
    const minutes = Math.min(Math.max(spec.timeoutMinutes ?? 0, 0), 120)
    const bounded = minutes > 0 ? AbortSignal.any([signal, AbortSignal.timeout(minutes * 60_000)]) : signal
    const git = (...args: string[]) => this.host.run(['git', ...args], cwd, bounded)
    const head = (await git('rev-parse', 'HEAD')).trim()
    let output = ''
    let ok = false
    let timedOut = false
    try {
      output = (await this.host.run(['pwsh', '-NoLogo', '-NoProfile', '-Command', command], cwd, bounded)).trim().slice(-4000)
      ok = true
    } catch (error) {
      timedOut = bounded.aborted
      output = (error instanceof Error ? error.message : String(error)).slice(-4000)
    }
    const after = (await git('rev-parse', 'HEAD')).trim()
    if (after !== head) throw new Error('The build changed Git HEAD; commit after the build and run it again')
    const checkedAt = new Date().toISOString()
    this.host.store.set(receiptKey(ticketId), { command: hash({ command, cwd }), head, ok, checkedAt })
    return { ok, command, checkedAt, output, ...(timedOut ? { timedOut: true } : {}) }
  }
}
