/**
 * Append-only record of the worker's shell calls and the decision the command guard made.
 *
 * The guard is only worth having if what it judged can be read back: a refused push is evidence a person can check, and an
 * allowed `gh pr merge` that slipped through would show up too. The file lives under the state directory, never in a
 * ticket's worktree, rotates at a size cap, and a failed write never affects the command it describes.
 */
import { appendFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** One judged shell call: which ticket ran it, what it said, and whether the guard let it through. */
export interface CommandAuditEntry {
  at: string
  ticket: string
  /** The tool that carried the command: `bash` or `pwsh`. */
  tool: string
  /** The command line as the model wrote it, truncated before storage. */
  command: string
  decision: 'allow' | 'deny'
  reason?: string
}

/** The audit file of one instance, beside its other state files. */
export const commandAuditFile = (stateDir: string): string => join(stateDir, 'command-audit.jsonl')

/** Append-only JSONL record of judged shell calls, rotated to one `.1` sibling at a size cap. */
export class CommandAudit {
  /**
   * @param file - the JSONL file to append to.
   * @param maxBytes - the size at which the file is rotated, so growth stays bounded.
   */
  constructor(private readonly file: string, private readonly maxBytes = 1 << 20) {}

  /** Entries are written one after another, so the file keeps the order the calls were made in. */
  private tail: Promise<void> = Promise.resolve()

  /** Records one entry without waiting: the shell call it describes must never wait on, or fail with, this write. */
  append(entry: CommandAuditEntry): void { this.tail = this.tail.then(() => this.write(entry)) }

  private async write(entry: CommandAuditEntry): Promise<void> {
    try {
      await mkdir(dirname(this.file), { recursive: true })
      const size = await stat(this.file).then(info => info.size).catch(() => 0)
      if (size >= this.maxBytes) {
        // Windows refuses a rename onto an existing file, so the sibling goes first; a failure leaves the file readable.
        await rm(`${this.file}.1`, { force: true }).catch(() => {})
        await rename(this.file, `${this.file}.1`).catch(() => {})
      }
      await appendFile(this.file, `${JSON.stringify(entry)}\n`, 'utf8')
    } catch { /* A record that cannot be written is a gap in the audit, not a broken command. */ }
  }
}
