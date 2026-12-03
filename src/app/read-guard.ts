/**
 * Read-side confinement for a ticket's shell calls and file tools.
 *
 * The Windows ACL backend confines writes and deletes to the workspace with a write-restricted token. It does not
 * confine reads: the README of the backend says so plainly ("WRITE_RESTRICTED intersects write accesses only, so pair
 * this backend with a read-side policy"). A worker that can `cat` a credential file outside its worktree is a worker
 * that can hand the credential to its model, so the ticket's calls get this read policy in the same guard that already
 * decides whether a call may run at all.
 *
 * The policy is deliberately about paths a call names, not about proving a file's contents are safe: a call that names
 * an existing path outside the workspace and the read roots is refused, an escaped relative path is refused after
 * resolving it, and a path that names nothing is left alone (it can read nothing). The shell and the file tools are
 * both covered — `read`/`grep`/`glob` name their target in an argument rather than inside a command string, so a policy
 * over shell commands alone would leave the same files one tool call away. Shell calls that read through a variable, a
 * pipe, or a program's own configuration, and searches that start inside the worktree and walk out through a symlink,
 * are the documented residue; the token layer and the hand-off hard-link scan cover the rest.
 */
import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, relative, resolve, sep } from 'node:path'
import { commandWords } from './command-guard.ts'
import { skillRoots } from './installed-skills.ts'

/** True when `child` is `parent` or lies below it; Windows compares case-insensitively, POSIX case-sensitively. */
export function within(child: string, parent: string): boolean {
  const fold = (value: string): string => (process.platform === 'win32' ? value.toLowerCase() : value)
  const normalized = fold(resolve(child))
  const root = fold(resolve(parent))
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
  return commandWords(command).filter(looksLikePath).map(word => resolveArgument(word, directory))
}

/** The argument keys the file tools use to name their target; `read` uses `file_path`, `grep`/`glob` use `path`. */
const TARGET_KEYS = ['file_path', 'filePath', 'path', 'target'] as const

/** True for a word that already names a location rather than a path relative to something. */
function isRooted(word: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(word) || /^[\\/]{1,2}/.test(word)
}

/** Resolve one argument the way the worker's shell would, expanding `~` against the same home. */
function resolveArgument(word: string, directory: string): string {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? directory
  const expanded = word.startsWith('~/') || word.startsWith('~\\') ? resolve(home, word.slice(2)) : word
  return isAbsolute(expanded) ? resolve(expanded) : resolve(directory, expanded)
}

/** The path a file tool names in its arguments, or `undefined` when it names none. */
function targetPath(input: unknown, directory: string): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  for (const key of TARGET_KEYS) {
    const value = (input as Record<string, unknown>)[key]
    if (typeof value !== 'string' || !value.trim()) continue
    return resolveArgument(value.trim(), directory)
  }
  return undefined
}

/**
 * The root a `glob`/`grep` pattern itself names, when the pattern starts with an absolute location.
 * A pattern is not a path, so only its literal prefix before the first wildcard is resolved; a relative pattern is
 * the search root's own business, and the caller already judged that root.
 */
function patternRoot(pattern: unknown, directory: string): string | undefined {
  if (typeof pattern !== 'string') return undefined
  const literal = pattern.split(/[*?[{]/)[0] ?? ''
  if (!isRooted(literal)) return undefined
  const trimmed = literal.replace(/[\\/]+$/, '')
  return resolveArgument(trimmed || literal, directory)
}

/** Why the file tools would read outside the workspace, or `undefined` when the call may run. */
function forbiddenTarget(input: unknown, directory: string, roots: readonly string[]): string | undefined {
  const candidates = [targetPath(input, directory), patternRoot((input as { pattern?: unknown } | undefined)?.pattern, directory)]
  for (const candidate of candidates) {
    if (!candidate) continue
    if (within(candidate, directory) || roots.some(root => within(candidate, root))) continue
    // A path that names nothing can read nothing; visibility of a missing file is not a read.
    if (!existsSync(candidate)) continue
    return `${DENIED}\nRefused path: ${candidate}`
  }
  return undefined
}

const DENIED = 'This ticket\'s worker may read only inside its worktree and the read roots it needs to run tools. '
  + 'A path outside them is refused: it may hold the operator\'s credentials, another repository\'s code, or '
  + 'another ticket\'s work. Do not retry this call; work from a copy inside your worktree, or say in your '
  + 'report what you needed from outside.\n'
  + '工单执行器只允许读取自己工作区与运行工具所需目录，工作区外的已存在文件一律拒绝：那里可能有宿主凭据、'
  + '别的仓库或别的工单的改动。不要重试这条命令；需要外部内容时先在工作区内复制，或在报告里说明。'

/** The file tools that name their read target in an argument rather than inside a command string. */
const FILE_TOOLS = new Set(['read', 'grep', 'glob'])

/**
 * Why a call reads outside the workspace, or `undefined` when it may run.
 * @param name - the tool the model called.
 * @param input - its arguments.
 * @param directory - the ticket's worktree, the only writable root, and the base of relative paths.
 * @param roots - directories outside the worktree that tools legitimately read (system binaries, the Node install, the worker bin).
 */
export function forbiddenRead(name: string | undefined, input: unknown, directory: string,
  roots: readonly string[] = []): string | undefined {
  if (!name) return undefined
  if (FILE_TOOLS.has(name)) return forbiddenTarget(input, directory, roots)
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

/**
 * Directories outside a ticket that a worker's own toolchain must be able to read to run at all.
 *
 * Skills are part of that toolchain: a worker loads a skill by reading its `SKILL.md` and the scripts beside it, and
 * those live in the project's or the user's skill roots rather than in the worktree. They are read-only reference
 * material, so the same roots the catalog scan uses are admitted here — one list, so a skill a person binds in the
 * panel is a skill a worker can actually open. Nothing else under the DSH home is admitted.
 */
export function systemReadRoots(path: string, nodeExecutable: string, cwd = process.cwd()): string[] {
  // The roots a toolchain needs differ per platform; naming Windows directories on POSIX would admit nothing and
  // hide the ones that matter. `/etc` stays out on purpose: it holds the host's own credentials and ssh material.
  const system = process.platform === 'win32'
    ? [process.env.SystemRoot ?? 'C:\\Windows', process.env.ProgramFiles ?? 'C:\\Program Files',
      `${process.env.ProgramFiles ?? 'C:\\Program Files'} (x86)`, 'C:\\ProgramData\\Microsoft\\Windows\\WER']
    : ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/opt']
  return [...system, resolve(nodeExecutable, '..'), ...path.split(delimiter).filter(entry => isAbsolute(entry)),
    ...skillRoots(cwd).map(root => root.path)]
}
