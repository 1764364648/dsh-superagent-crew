/**
 * Operator-run checks: a receipt binds real command success to one Assignment, one request set and one repository state,
 * so a ready report cannot claim a passing test that was never run, or one run before the code changed.
 */
import { createHash } from 'node:crypto'
import { liveTicket, runningAssignment, type Ticket } from '../core/index.ts'
import { family } from '../kv.ts'
import { forbiddenCommand } from '../app/command-guard.ts'
import type { Store } from '../app/store.ts'

export interface VerificationReceipt { fingerprint: string; checkedAt: string }
const receiptKey = family<VerificationReceipt, [ticket: string]>('worker-verification:')
/** One receipt per ticket: the fingerprint of the request/code it ran against and when it passed. */
export const verificationReceiptKey = receiptKey
const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
/** The shell a configured verify command runs in, matching the worker's own shell. */
export const verifyShell = (): { name: 'pwsh' | 'bash'; argv: string[] } => process.platform === 'win32'
  ? { name: 'pwsh', argv: ['pwsh', '-NoLogo', '-NoProfile', '-Command'] }
  : { name: 'bash', argv: ['sh', '-c'] }
interface Host {
  store: Pick<Store, 'tickets' | 'get' | 'set' | 'delete' | 'settings'>
  run(argv: string[], cwd: string, signal: AbortSignal): Promise<string>
}
/** Produces host-owned test receipts and checks their code and request identity before a ready report is recorded. */
export class Verification {
  private readonly checking = new Set<string>()
  constructor(private readonly host: Host) {}
  get enabled(): boolean { return !!this.host.store.settings().executor.verify.trim() }
  /** Everything a receipt vouches for besides the repository state: the Assignment, request set, workspace and command. */
  private contract(id: string): string {
    const ticket = this.ticket(id)
    return hash({ assignment: runningAssignment(ticket)!.id, mandate: ticket.mandate, cwd: ticket.execution!.directory,
      command: this.host.store.settings().executor.verify,
      inputs: ticket.inputs.map(input => ({ id: input.id, kind: input.kind,
        ...input.kind === 'text' || input.kind === 'note' ? { text: input.text } : {},
        ...input.kind === 'trigger' ? { triggerId: input.triggerId, note: input.note } : {} })) })
  }
  private ticket(id: string): Ticket {
    const ticket = this.host.store.tickets.get(id)
    if (!ticket || !liveTicket(ticket) || !runningAssignment(ticket) || !ticket.execution?.directory)
      throw new Error('Verification requires a live worker assignment and workspace')
    return ticket
  }
  /** The contract plus the Git HEAD and the hashes of every tracked or untracked-but-unignored file. */
  private async fingerprint(id: string, signal: AbortSignal): Promise<string> {
    const ticket = this.ticket(id), contract = this.contract(id)
    const cwd = ticket.execution!.directory
    const git = (...args: string[]) => this.host.run(['git', ...args], cwd, signal)
    const head = (await git('rev-parse', 'HEAD')).trim()
    if (!/^[a-f0-9]{40,64}$/.test(head)) throw new Error('Verification requires a readable Git HEAD')
    const paths = (await git('ls-files', '-z', '--cached', '--others', '--exclude-standard')).split('\0').filter(Boolean)
    const deleted = new Set((await git('ls-files', '-z', '--deleted')).split('\0'))
    const files = [...new Set(paths)].filter(path => !deleted.has(path)).sort()
    if (files.length > 10_000) throw new Error('Verification snapshot exceeds 10000 files; use a smaller workspace')
    const objects: string[] = []
    for (let start = 0; start < files.length; start += 32)
      objects.push(await git('hash-object', '--no-filters', '--', ...files.slice(start, start + 32)))
    if (contract !== this.contract(id)) throw new Error('Verification request changed while inspecting the repository')
    return hash({ contract, head, files, objects })
  }
  /** Runs the configured command in the worker's workspace and records the receipt, at most once at a time per Ticket. */
  async run(id: string, signal: AbortSignal): Promise<{ verified: true; checkedAt: string }> {
    if (!this.enabled) throw new Error('No operator verification command is configured')
    if (this.checking.has(id)) throw new Error('Verification is already running for this ticket')
    this.checking.add(id)
    this.host.store.delete(receiptKey(id))
    try {
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)])
      const before = await this.fingerprint(id, bounded), ticket = this.ticket(id)
      const command = this.host.store.settings().executor.verify
      const shell = verifyShell()
      const refused = forbiddenCommand(shell.name, { command })
      if (refused) throw new Error(refused)
      await this.host.run([...shell.argv, command], ticket.execution!.directory, bounded)
      const after = await this.fingerprint(id, bounded)
      if (before !== after) throw new Error('Repository, assignment, request or verification command changed during checks; run verification again')
      bounded.throwIfAborted()
      const checkedAt = new Date().toISOString()
      this.host.store.set(receiptKey(id), { fingerprint: after, checkedAt })
      return { verified: true, checkedAt }
    } finally { this.checking.delete(id) }
  }
  /**
   * Returns a check to run at commit time when a ready report needs a matching receipt, throws when it does not match,
   * and returns `undefined` when no verification command is configured.
   */
  async ready(id: string, signal: AbortSignal): Promise<(() => void) | undefined> {
    if (!this.enabled) return
    if (this.checking.has(id)) throw new Error('Verification is still running')
    const contract = this.contract(id)
    const receipt = this.host.store.get(receiptKey(id))
    if (!receipt || receipt.fingerprint !== await this.fingerprint(id, signal))
      throw new Error('Run orchestrator_verify successfully for the current assignment, request and code before reporting ready')
    return () => {
      if (contract !== this.contract(id) || this.host.store.get(receiptKey(id))?.fingerprint !== receipt.fingerprint)
        throw new Error('Verification changed before the ready report was committed')
    }
  }
}
