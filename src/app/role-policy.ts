/**
 * Per-role path, command and domain enforcement.
 *
 * The tool allow-list decides which tools a role can see. This module decides what a granted tool may touch:
 * a write must stay inside the role's path globs, a shell call must start with an allowed program, and a fetch must
 * resolve to an allowed host. It is intentionally pure so the policy can be tested without a DSH runtime.
 */

export interface RolePolicyFields {
  allowPaths?: string[]
  allowCommands?: string[]
  allowDomains?: string[]
}

interface ProfileWithPolicy {
  roleProfile?: { permissions?: RolePolicyFields }
}

const WRITE_TOOLS = new Set(['write', 'edit'])
const SHELL_TOOLS = new Set(['bash', 'pwsh'])
const FETCH_TOOLS = new Set(['web_fetch', 'fetch'])
/** Programs that can spawn another shell or destroy state; never allowed even if a profile lists them by mistake. */
const NEVER = new Set(['bash', 'sh', 'zsh', 'fish', 'pwsh', 'powershell', 'cmd', 'env', 'xargs', 'sudo', 'runas',
  'rm', 'del', 'rmdir', 'format', 'shutdown', 'taskkill', 'reg', 'bcdedit', 'diskpart', 'set-executionpolicy',
  'chmod', 'chown'])
const pathCache = new Map<string, RegExp>()

const normalizePath = (value: string): string => value.trim().replace(/\\/g, '/').replace(/^[A-Za-z]:/, '').replace(/^\/+/, '')

const globToRegExp = (glob: string): RegExp => {
  const cached = pathCache.get(glob)
  if (cached) return cached
  const pattern = glob.replace(/\\/g, '/')
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*')
    .replace(/\?/g, '[^/]')
  const regex = new RegExp(`(?:^|/)${pattern}$`, 'i')
  pathCache.set(glob, regex)
  return regex
}

const pathOf = (input: unknown): string | undefined => {
  if (!input || typeof input !== 'object') return undefined
  const object = input as Record<string, unknown>
  for (const key of ['path', 'file_path', 'filePath', 'target']) {
    const value = object[key]
    if (typeof value === 'string' && value.trim()) return normalizePath(value)
  }
  return undefined
}

const commandOf = (input: unknown): string | undefined => {
  if (!input || typeof input !== 'object') return undefined
  const value = (input as { command?: unknown }).command
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** Split a command line at real separators, not separators inside quotes. */
const commandSegments = (command: string): string[] => {
  const segments: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined
  for (let index = 0; index < command.length; index++) {
    const char = command[index]!
    if (quote) {
      current += char
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'") { quote = char; current += char; continue }
    if (char === ';' || char === '\n') { if (current.trim()) segments.push(current); current = ''; continue }
    if (char === '|') {
      if (command[index + 1] === '|') index++
      if (current.trim()) segments.push(current); current = ''; continue
    }
    if (char === '&' && command[index + 1] === '&') { index++; if (current.trim()) segments.push(current); current = ''; continue }
    current += char
  }
  if (current.trim()) segments.push(current)
  return segments
}

const programOf = (segment: string): string | undefined => {
  const word = segment.trim().split(/\s+/)[0]
  if (!word) return undefined
  return word.replace(/^["']|["']$/g, '').replace(/\\/g, '/').split('/').pop()
    ?.replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase()
}

const deniedProgram = (program: string, segment: string): string | undefined => {
  if (NEVER.has(program)) return `program "${program}" is not allowed`
  const lower = segment.toLowerCase()
  if (program === 'git') {
    if (/\breset\b[^\n]*--hard\b/.test(lower)) return 'git reset --hard is destructive'
    if (/\bclean\b[^\n]*\s-f/.test(lower)) return 'git clean -f is destructive'
    if (/\bpush\b/.test(lower)) return 'git push belongs to the dispatcher'
  }
  if (program === 'docker' && (/\brm\b/.test(lower) || /\bprune\b/.test(lower))) return 'docker rm/prune is destructive'
  if (program === 'kubectl' && /\bdelete\b/.test(lower)) return 'kubectl delete is destructive'
  if (program === 'helm' && /\buninstall\b/.test(lower)) return 'helm uninstall is destructive'
  if (program === 'terraform' && /\bdestroy\b/.test(lower)) return 'terraform destroy is destructive'
  if ((program === 'npm' || program === 'pnpm') && /\bpublish\b/.test(lower)) return 'publishing needs the dispatcher'
  if (program === 'gh' && /\bpr\b[^\n]*\b(create|merge|close|reopen)\b/.test(lower)) return 'pull requests belong to the dispatcher'
  return undefined
}

const shellReason = (allow: string[] | undefined, command: string): string | undefined => {
  if (allow === undefined) return undefined
  if (allow.length === 0) return 'this role has no shell command whitelist'
  if (/\$\(|`/.test(command)) return 'command substitution is not allowed'
  if (/(^|[^0-9])>>?/.test(command.replace(/2>&1/g, ''))) return 'shell redirection is not allowed; use the write tool'
  const background = /(^|[^&])&([^&]|$)/.test(command)
  if (background) return 'background shell operators are not allowed'
  const allowed = new Set(allow.map(item => item.toLowerCase()))
  for (const segment of commandSegments(command)) {
    const program = programOf(segment)
    if (!program) continue
    if (!allowed.has(program)) return `program "${program}" is not in this role's command whitelist`
    const denied = deniedProgram(program, segment)
    if (denied) return denied
  }
  return undefined
}

const domainAllowed = (allow: string[] | undefined, raw: string): string | undefined => {
  if (allow === undefined) return undefined
  if (allow.length === 0) return 'this role has no network domain whitelist'
  let host: string
  try { host = new URL(raw).hostname.toLowerCase() } catch { return 'web_fetch needs a valid absolute URL' }
  if (allow.includes('*')) return undefined
  const ok = allow.some(item => {
    const domain = item.toLowerCase()
    return domain === host || (domain.startsWith('*.') && host.endsWith(domain.slice(1)))
  })
  return ok ? undefined : `host "${host}" is not in this role's domain whitelist`
}

/**
 * Why this tool call violates the role's path/command/domain policy, or `undefined` when it may run.
 * Missing policy fields keep legacy behavior; an explicit empty list denies.
 */
export function rolePolicyReason(profile: ProfileWithPolicy | undefined, tool: string | undefined, input: unknown): string | undefined {
  const policy = profile?.roleProfile?.permissions
  if (!policy || !tool) return undefined
  if (WRITE_TOOLS.has(tool)) {
    const path = pathOf(input)
    if (!path) return `Role policy: ${tool} needs a path inside the role whitelist`
    if (path.split('/').includes('..')) return `Role policy: path traversal is not allowed`
    if (policy.allowPaths === undefined) return undefined
    if (!policy.allowPaths.length) return `Role policy: role may not write files`
    if (!policy.allowPaths.some(glob => globToRegExp(glob).test(path))) {
      return `Role policy: "${path}" is outside this role's path whitelist`
    }
    return undefined
  }
  if (SHELL_TOOLS.has(tool)) {
    const command = commandOf(input)
    return command ? shellReason(policy.allowCommands, command) : undefined
  }
  if (FETCH_TOOLS.has(tool)) {
    if (!input || typeof input !== 'object') return undefined
    const raw = (input as { url?: unknown; href?: unknown }).url ?? (input as { href?: unknown }).href
    if (typeof raw !== 'string' || !raw.trim()) return undefined
    return domainAllowed(policy.allowDomains, raw)
  }
  return undefined
}
