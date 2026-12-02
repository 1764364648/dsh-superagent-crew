/**
 * Read-side confinement for a ticket's shell calls.
 *
 * The Windows ACL backend confines writes and deletes to the workspace with a write-restricted token. It does not
 * confine reads: the README of the backend says so plainly ("WRITE_RESTRICTED intersects write accesses only, so pair
 * this backend with a read-side policy"). A worker that can `cat` a credential file outside its worktree is a worker
 * that can hand the credential to its model, so the ticket's shell calls get this read policy in the same guard that
 * already decides whether a command may run at all.
 *
 * The policy is deliberately about paths a command names, not about proving a file's contents are safe: a call that
 * names an existing path outside the workspace and the read roots is refused, an escaped relative path is refused
 * after resolving it, and a path that names nothing is left alone (it can read nothing). Commands that read through a
 * variable, a pipe, or a program's own configuration are the documented residue; the token layer and the hand-off
 * hard-link scan cover the rest.
 */
import { existsSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { commandWords } from './command-guard.ts'

/** True when `child` is `parent` or lies below it, comparing case-insensitively as Windows does. */
export function within(child: string, parent: string): boolean {
  const normalized = resolve(child).toLowerCase()
  const root = resolve(parent).toLowerCase()
  return normalized === root || normalized.startsWith(root.endsWith(sep) ? root : root + sep)
}

/** A word a shell would treat as a file path rather than as a program name or a plain argument. */
function looksLikePath(word: string): boolean {
  if (word.startsWith('-')) return false
  if (/^(?:https?|git|ssh|file):/i.test(word)) return false
  return /^[A-Za-z]:[\\/]/.test(word) || /^[\\/]{1,2}/.test(word) || /^~[\\/]/.test(word)
    || (/[\\/]/.test(word) && !/^[A-Za-z][\w+.-]*$/.test(word))
}

/** The absolute paths one command names, with `~` and drive-less roots resolved as the worker's shell would. */
export function namedPaths(command: string, directory: string): string[] {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? directory
  const paths = commandWords(command).filter(looksLikePath).map(word => {
    const expanded = word.startsWith('~/') || word.startsWith('~\\') ? resolve(home, word.slice(2)) : word
    return isAbsolute(expanded) ? resolve(expanded) : resolve(directory, expanded)
  })
  return paths
}

const DENIED = 'This ticket\'s worker may read only inside its worktree and the read roots it needs to run tools. '
  + 'A path outside them is refused: it may hold the operator\'s credentials, another repository\'s code, or '
  + 'another ticket\'s work. Do not retry this command; work from a copy inside your worktree, or say in your '
  + 'report what you needed from outside.\n'
  + '工单执行器只允许读取自己工作区与运行工具所需目录，工作区外的已存在文件一律拒绝：那里可能有宿主凭据、'
  + '别的仓库或别的工单的改动。不要重试这条命令；需要外部内容时先在工作区内复制，或在报告里说明。'

/**
 * Why a shell call reads outside the workspace, or `undefined` when it may run.
 * @param name - the tool the model called.
 * @param input - its arguments.
 * @param directory - the ticket's worktree, the only writable root, and the base of relative paths.
 * @param roots - directories outside the worktree that tools legitimately read (system binaries, the Node install, the worker bin).
 */
export function forbiddenRead(name: string | undefined, input: unknown, directory: string,
  roots: readonly string[] = []): string | undefined {
  if (name !== 'bash' && name !== 'pwsh') return undefined
  const command = (input as { command?: unknown } | undefined)?.command
  if (typeof command !== 'string' || !command.trim()) return undefined
  for (const candidate of namedPaths(command, directory)) {
    if (within(candidate, directory) || roots.some(root => within(candidate, root))) continue
    // A path that names nothing can read nothing; the write side is already confined by the token.
    if (!existsSync(candidate)) continue
    return `${DENIED}\nRefused path: ${candidate}`
  }
  return undefined
}

/** Directories outside a ticket that a worker's own toolchain must be able to read to run at all. */
export function systemReadRoots(path: string, nodeExecutable: string): string[] {
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files'
  return [systemRoot, programFiles, `${programFiles} (x86)`, 'C:\\ProgramData\\Microsoft\\Windows\\WER',
    resolve(nodeExecutable, '..'), ...path.split(';').filter(entry => isAbsolute(entry))]
}
