/**
 * Command-level denial for Executor Sessions.
 *
 * A ticket's worker may commit, but it may not push or open/merge/close a pull request: that final act belongs to whoever
 * dispatched the ticket. Instructions in a prompt are not a guarantee (the review ticket pushed and opened PR #2 while its
 * prompt said not to), so the same rule is enforced where the shell call is dispatched: a denied call never runs.
 */

/** Words a flag may take as its value, so `git -C <path> push` still resolves to `push`. */
const VALUE_FLAGS = {
  git: new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']),
  gh: new Set(['-R', '--repo', '--hostname']),
}

/** Splits a command line into words, dropping quotes and treating shell separators as boundaries. */
export function commandWords(command: string): string[] {
  const words: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined
  for (const char of command) {
    if (quote) {
      if (char === quote) quote = undefined
      else current += char
      continue
    }
    if (char === '"' || char === "'") { quote = char; continue }
    if (/\s/.test(char) || char === ';' || char === '|' || char === '&' || char === '(' || char === ')') {
      if (current) { words.push(current); current = '' }
      continue
    }
    current += char
  }
  if (current) words.push(current)
  return words
}

/** The first word after `program`'s flags: the subcommand a call runs. */
function subcommand(words: string[], program: 'git' | 'gh', at: number): string | undefined {
  for (let index = at + 1; index < words.length; index++) {
    const word = words[index]!
    if (word === '&&' || word === '||') return undefined
    if (word.startsWith('-')) { if (VALUE_FLAGS[program].has(word)) index++; continue }
    return word
  }
  return undefined
}

const GH_PR_VERBS = new Set(['create', 'merge', 'close', 'reopen'])

/** A write through `gh api` to the pull-request endpoints: the other way to open or merge one. */
function writesPullRequest(words: string[], from: number): boolean {
  let writes = false
  for (let index = from; index < words.length; index++) {
    const word = words[index]
    if (word === '-X' || word === '--method') {
      const method = words[index + 1]?.toUpperCase()
      if (method && method !== 'GET' && method !== 'HEAD') writes = true
      index++
      continue
    }
    if (word === '--method=POST' || word === '--method=PATCH' || word === '--method=PUT') writes = true
  }
  return writes && words.slice(from).some(word => /\/pulls?(\/|$)|\bmerges?\b|\/merge$/.test(word))
}

const DENIED = 'This ticket\'s worker may not push or open, merge, or close a pull request: pushing and the pull request '
  + 'belong to whoever dispatched the ticket, and the dispatcher does it once the ticket ends. Do not retry this command. '
  + 'Finish your work with a local commit and say in your report that the push is left to the dispatcher.\n'
  + '工单执行器禁止 git push 与 gh pr create/merge/close/reopen：推送和开 PR 由派单方在工单结束后完成，'
  + '不要重试这条命令；把改动留在本地提交，并在报告里说明 push 留给派单方。'

/**
 * Why a shell call is refused, or `undefined` when it may run.
 * Only the shell tools are judged; every other tool is left to its own gate.
 */
export function forbiddenCommand(name: string | undefined, input: unknown): string | undefined {
  if (name !== 'bash' && name !== 'pwsh') return undefined
  const command = (input as { command?: unknown } | undefined)?.command
  if (typeof command !== 'string' || !command.trim()) return undefined
  const words = commandWords(command)
  for (let index = 0; index < words.length; index++) {
    const word = words[index]!
    // `git` and `gh` may be spelled with a path or an extension: match the executable's base name.
    const program = /(?:^|[\\/])(git|gh)(?:\.exe|\.cmd|\.bat)?$/i.exec(word)?.[1]?.toLowerCase()
    if (program !== 'git' && program !== 'gh') continue
    if (program === 'git') {
      if (subcommand(words, 'git', index) === 'push') return DENIED
      continue
    }
    const verb = subcommand(words, 'gh', index)
    if (verb === 'api' && writesPullRequest(words, index + 1)) return DENIED
    if (verb !== 'pr') continue
    const action = subcommand(words, 'gh', words.indexOf('pr', index + 1))
    if (action && GH_PR_VERBS.has(action)) return DENIED
  }
  return undefined
}
