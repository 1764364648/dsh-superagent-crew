/**
 * Diff review captured when a chat-dispatched Ticket ends: the worker's net change against its branch point,
 * including both commits and uncommitted edits, stored so a restart does not lose the review.
 */
export interface ChatReviewFile { path: string; additions: number | null; deletions: number | null }
export interface ChatReviewRecord {
  at: string
  base?: string
  /** Tree this review was captured from, when a stable worktree tree was available. */
  tree?: string
  stat: string
  patch: string
  files: ChatReviewFile[]
  truncated: boolean
}
/** Characters kept from a patch; the panel only needs a readable review and the store must stay small. */
export const CHAT_REVIEW_MAX = 200_000
const TIMEOUT_MS = 60_000

type Run = (argv: string[], cwd: string, signal: AbortSignal) => Promise<string>
const git = (run: Run, cwd: string, args: string[], signal: AbortSignal) =>
  run(['git', ...args], cwd, AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]))
const firstLine = (text: string): string => text.trim().split(/\r?\n/)[0] ?? ''

/** Finds the branch point a worktree was created from, so committed and uncommitted edits are both in the review. */
async function baseOf(run: Run, cwd: string, signal: AbortSignal): Promise<string | undefined> {
  // A ticket worktree records the commit it was cut from, so its review excludes history that predates the ticket.
  try {
    const recorded = firstLine(await git(run, cwd, ['config', '--get', 'dsh.base'], signal))
    if (/^[0-9a-f]{7,40}$/.test(recorded)) return recorded
  } catch { /* Worktrees prepared before `dsh.base` existed fall through to the repository's main branch. */ }
  for (const ref of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
    try {
      const merge = firstLine(await git(run, cwd, ['merge-base', ref, 'HEAD'], signal))
      if (merge) return merge
    } catch { /* Try the next likely base; a repository may use any of these names or none. */ }
  }
  return undefined
}

/** Parses `git diff --numstat`, where binary files report `-` instead of a line count. */
function filesOf(numstat: string): ChatReviewFile[] {
  return numstat.split(/\r?\n/).flatMap(line => {
    const [add, del, ...path] = line.split('\t')
    if (!path.length || add === undefined || del === undefined) return []
    return [{ path: path.join('\t'), additions: add === '-' ? null : Number(add), deletions: del === '-' ? null : Number(del) }]
  })
}

/** Captures the review for one ticket directory; returns undefined when git cannot describe any change. */
export async function captureChatReview(run: Run, cwd: string, signal: AbortSignal, at = new Date().toISOString(), baseOverride?: string, treeOverride?: string):
  Promise<ChatReviewRecord | undefined> {
  const base = baseOverride && /^[0-9a-f]{7,40}$/.test(baseOverride) ? baseOverride : await baseOf(run, cwd, signal)
  // With a base, `git diff <base>` spans commits plus the worker's uncommitted edits; without one, fall back to the working tree.
  // A tree built from a throwaway index already contains untracked files, so compare base against it directly.
  const range = treeOverride ? [base ?? 'HEAD', treeOverride] : base ? [base, '--'] : ['HEAD', '--']
  let stat: string, patch: string, numstat: string
  try {
    [stat, patch, numstat] = await Promise.all([
      git(run, cwd, ['diff', '--stat', '--find-renames', '--no-color', ...range], signal),
      git(run, cwd, ['diff', '--find-renames', '--no-color', '--unified=3', ...range], signal),
      git(run, cwd, ['diff', '--numstat', '--find-renames', ...range], signal),
    ])
  } catch { return undefined }
  if (!patch.trim()) return undefined
  const truncated = patch.length > CHAT_REVIEW_MAX
  return { at, ...base ? { base } : {}, ...treeOverride ? { tree: treeOverride } : {}, stat: stat.trimEnd(), patch: truncated
    ? `${patch.slice(0, CHAT_REVIEW_MAX)}\n\n[diff truncated at ${CHAT_REVIEW_MAX} characters]` : patch,
    files: filesOf(numstat), truncated }
}
