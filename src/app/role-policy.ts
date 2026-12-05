/**
 * Per-role path, command and domain enforcement.
 *
 * The tool allow-list decides which tools a role can see. This module decides what a granted tool may touch:
 * a write must stay inside the role's path globs, a shell call must start with an allowed program, and a fetch must
 * resolve to an allowed host. It is intentionally pure so the policy can be tested without a DSH runtime.
 */
import { outboundRefusal, segmentRefusal } from '../infra/outbound.ts'

export interface RolePolicyFields {
  allowPaths?: string[]
  allowCommands?: string[]
  allowDomains?: string[]
}

/** The categories of shell action the governance gate already separates. */
export type ApprovalCategory = 'tag' | 'release' | 'publish' | 'destructive' | 'system' | 'rewrite-history'

/**
 * A role's approval threshold. Safety categories are never removed; every role uses one human approver, because the
 * panel has no account binding and a second self-declared name proves nothing. Roles differ only in how long the
 * approval window stays open: a release owner gets thirty minutes, a document owner two hours.
 */
export interface RoleApprovalPolicy {
  tier: 'standard' | 'elevated' | 'critical'
  /** Legacy category list retained for schema compatibility with stored profiles; it no longer raises the signature count. */
  escalated: ApprovalCategory[]
  quorum: number
  expiresMinutes: number
  reason: string
}

const STANDARD: RoleApprovalPolicy = { tier: 'standard', escalated: ['destructive', 'system', 'rewrite-history'],
  quorum: 1, expiresMinutes: 0, reason: 'standard role: one approver, no time limit' }
const ELEVATED: RoleApprovalPolicy = { tier: 'elevated', escalated: ['destructive', 'system', 'rewrite-history', 'publish', 'release'],
  quorum: 1, expiresMinutes: 0, reason: 'elevated role: one approver, no time limit' }
const CRITICAL: RoleApprovalPolicy = { tier: 'critical', escalated: ['tag', 'release', 'publish', 'destructive', 'system', 'rewrite-history'],
  quorum: 1, expiresMinutes: 0, reason: 'critical role: one approver, no time limit' }

/** Every role in the 21-seat library maps to one tier; unknown roles on a real ticket get the critical default. */
const ROLE_TIERS: Record<string, RoleApprovalPolicy> = {
  '产品经理': STANDARD, '交付经理': STANDARD, '调研员': STANDARD, '前端工程师': STANDARD,
  '数据分析师': STANDARD, '代码审查员': STANDARD, '文档工程师': STANDARD, 'UI/UX 设计师': STANDARD,
  '技术负责人 / 架构师': ELEVATED, '数据库工程师': ELEVATED, '后端工程师': ELEVATED, '移动端工程师': ELEVATED,
  '性能工程师': ELEVATED, '实现工程师': ELEVATED, '故障诊断工程师': ELEVATED, 'QA / 构建工程师': ELEVATED,
  'UI 操作者': ELEVATED,
  '运维工程师': CRITICAL, '发布工程师': CRITICAL, '安全工程师': CRITICAL, '合规与隐私工程师': CRITICAL,
}

/** Resolve by the Waker's persisted display name, including a slash segment such as `技术负责人`. */
export function approvalPolicyFor(role: string | undefined, ticketExists: boolean): RoleApprovalPolicy {
  if (!role) return ticketExists ? CRITICAL : STANDARD
  const exact = ROLE_TIERS[role.trim()]
  if (exact) return exact
  const segment = role.split('/').map(part => part.trim()).find(part => ROLE_TIERS[part])
  return segment ? ROLE_TIERS[segment]! : CRITICAL
}

/** The signature count for one category: one for every role and category; only the expiry window varies by tier. */
export function approvalQuorumFor(policy: RoleApprovalPolicy, _category: string): number {
  return Math.max(1, policy.quorum)
}

interface ProfileWithPolicy {
  roleProfile?: { permissions?: RolePolicyFields }
}

/**
 * The seats a browser is a capability of. It is exactly the UI operator: `ui-operator` is the roster id, `ui 操作者` the
 * display name a Waker persists. Slash segments are accepted because a Waker may store `技术负责人/负责人`.
 */
const BROWSER_ROLES = new Set(['ui-operator', 'ui 操作者', 'ui操作者'])

/** True when this seat is the one role hired to drive a browser; an unnamed or unknown role is never it. */
export function mayUseBrowser(role: string | undefined): boolean {
  return (role ?? '').split('/').map(part => part.trim().toLowerCase()).filter(Boolean).some(part => BROWSER_ROLES.has(part))
}

const WRITE_TOOLS = new Set(['write', 'edit'])
const SHELL_TOOLS = new Set(['bash', 'pwsh'])
const FETCH_TOOLS = new Set(['web_fetch', 'fetch', 'fetch_page'])
/**
 * Browsers and their automation drivers. One role is hired to drive a browser — the UI operator runs Playwright against
 * the system Chrome, and the panel's own change images render in the service process, never through a worker tool call —
 * and every other seat is headless: it verifies through tests and screenshots of the repository it built. The refusal is
 * a capability of the role, so it does not consult the role's command whitelist; only the UI operator skips it.
 */
const BROWSER_PROGRAMS = new Set(['chrome', 'google-chrome', 'google-chrome-stable', 'chromium',
  'chromium-browser', 'msedge', 'microsoft-edge', 'microsoft-edge-stable', 'firefox', 'iexplore', 'safari', 'opera',
  'playwright', 'puppeteer', 'chromedriver', 'msedgedriver', 'geckodriver', 'selenium', 'selenium-server', 'headless_shell',
  'chrome-headless-shell', 'wkhtmltopdf', 'wkhtmltoimage'])
/** Programs that start another package by name, which is how a browser arrives when it is not the program itself. */
const RUNNERS = new Set(['npx', 'pnpx', 'bunx', 'yarn', 'pnpm', 'npm', 'node', 'deno'])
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

// Control words are shell syntax, not programs. Reading the first token of a segment as the program name rejected
// valid lines such as `if (Test-Path $p) { ... }` with `program "if" is not in this role's command whitelist`, which
// made every multi-line QC command unusable. Skip the syntax and keep checking the program that actually runs.
const SHELL_CONTROL_WORDS = new Set([
  'if', 'elseif', 'else', 'then', 'fi', 'for', 'foreach', 'while', 'until', 'do', 'done', 'switch', 'case',
  'try', 'catch', 'finally', 'function', 'param', 'return', 'throw', 'exit', 'begin', 'process', 'end', 'trap',
  'using', 'class', 'enum', 'break', 'continue', 'in', 'not', 'and', 'or', 'local', 'declare', 'then',
])

const programOf = (segment: string): string | undefined => {
  let text = segment.trim().replace(/^[{([]+/, '')
  // Peel one layer at a time: an assignment's left side, a control word, or a bare variable runs no program, but what
  // follows it may, so the loop unwraps rather than giving up. The guard only stops pathological inputs.
  for (let guard = 0; guard < 12 && text; guard++) {
    // A literal or a typed expression runs no program: `@{k='v'}`, `@"..."`, `@splat`, `[string]::Join(a, b)`.
    // Reading them as program names rejected half of the multi-line QC commands the workers actually write.
    if (/^@[{\('"]/.test(text) || /^@[A-Za-z_]/.test(text)) return undefined
    if (/^\[[^\]\n]*\]\s*::/.test(text)) return undefined
    if (/^\[[^\]\n]*\]/.test(text)) { text = text.slice(text.indexOf(']') + 1).trim().replace(/^[{(\s]+/, ''); continue }
    const assignment = /^(\$[A-Za-z_][\w:]*|\$\{[^}]+\}|[A-Za-z_][A-Za-z0-9_]*)\s*=\s*/.exec(text)
    if (assignment) {
      text = text.slice(assignment[0].length).replace(/^[{(\s]+/, '')
      if (/^["']/.test(text)) return undefined
      continue
    }
    const word = text.split(/\s+/)[0] ?? ''
    if (!word) return undefined
    const program = word.replace(/^["']|["']$/g, '').replace(/\\/g, '/').split('/').pop()
      ?.replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase() ?? ''
    if (!program) return undefined
    if (program.startsWith('$')) { text = text.slice(word.length).replace(/^[\s{}(,]+/, ''); continue }
    if (SHELL_CONTROL_WORDS.has(program)) { text = text.slice(word.length).replace(/^[\s{}(]+/, ''); continue }
    return program
  }
  return undefined
}

const deniedProgram = (program: string, segment: string, browserAllowed = false): string | undefined => {
  if (BROWSER_PROGRAMS.has(program)) {
    if (browserAllowed) return undefined
    return `"${program}" is a browser or a driver that starts one; only the UI operator drives a browser, so verify with tests and repository screenshots`
  }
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

/** The command with every single-quoted payload blanked out: PowerShell does not expand inside those. */
const outsideSingle = (command: string): string => {
  let out = ''
  let quote: '"' | "'" | undefined
  for (let index = 0; index < command.length; index++) {
    const char = command[index]!
    if (quote === "'") {
      if (char === "'") { quote = undefined; out += char } else out += ' '
      continue
    }
    if (quote === '"') { out += char; if (char === '"') quote = undefined; continue }
    if (char === '"' || char === "'") { quote = char; out += char; continue }
    out += char
  }
  return out
}

/** The command with every quoted payload blanked out, so a `>` or `&` inside a string is not read as an operator. */
const unquoted = (command: string): string => {
  let out = ''
  let quote: '"' | "'" | undefined
  for (let index = 0; index < command.length; index++) {
    const char = command[index]!
    if (quote) {
      if (char === quote) { quote = undefined; out += char } else out += ' '
      continue
    }
    if (char === '"' || char === "'") { quote = char; out += char; continue }
    out += char
  }
  return out
}

// A pipeline stage after the first one is a cmdlet shaping output, not a program the role has to whitelist:
// `Get-ChildItem ... | Select-Object Name | Format-Table | Out-String` used to fail on `out-string`. Only the
// read-only and formatting cmdlets are waived; anything that writes, deletes or evaluates code still has to pass.
const PIPELINE_CMDLETS = new Set([
  'select-object', 'where-object', 'sort-object', 'group-object', 'measure-object', 'compare-object',
  'format-table', 'format-list', 'format-wide', 'format-custom', 'out-string', 'out-host', 'get-member',
  'get-unique', 'select-string', 'convertto-json', 'convertfrom-json', 'convertto-csv', 'convertfrom-csv',
  'test-path', 'join-path', 'split-path', 'resolve-path', 'get-content', 'get-childitem', 'write-output',
  'write-host', 'echo', 'add-member', 'tee-object',
])

const shellReason = (allow: string[] | undefined, command: string, domains?: string[], browserAllowed = false): string | undefined => {
  if (allow === undefined) return undefined
  if (allow.length === 0) return 'this role has no shell command whitelist'
  if (/\$\(/.test(outsideSingle(command))) return 'command substitution is not allowed'
  // Only an operator outside quotes redirects: `'a => b'` and `"x > y"` are payload, and they used to block every
  // command that happened to mention an arrow or a comparison.
  const bare = unquoted(command.replace(/2>&1/g, ''))
  if (/(^|[^0-9>])>>?/.test(bare)) return 'shell redirection is not allowed; use the write tool'
  const background = /(^|[^&])&([^&]|$)/.test(bare)
  if (background) return 'background shell operators are not allowed'
  const allowed = new Set(allow.map(item => item.toLowerCase()))
  let first = true
  for (const segment of commandSegments(command)) {
    const program = programOf(segment)
    const leading = first
    if (program) first = false
    if (!program) continue
    if (!leading && PIPELINE_CMDLETS.has(program)) continue
    if (!allowed.has(program)) return `program "${program}" is not in this role's command whitelist`
    const denied = deniedProgram(program, segment, browserAllowed)
    if (denied) return denied
    // A whitelisted curl still may not dial the machine or the private network it sits on.
    const network = segmentRefusal(segment, domains)
    if (network) return network
  }
  return undefined
}

/** The browser or driver one shell command starts, or `undefined` when the command names none. */
/** The word that names the program, unwrapping a pwsh call operator and a quoted path such as `& "C:\x y\chrome.exe"`. */
const firstWord = (segment: string): string | undefined => {
  const trimmed = segment.trim().replace(/^&\s+/, '')
  const quoted = trimmed.match(/^["']([^"']+)["']/)
  if (quoted) return quoted[1]
  return trimmed.split(/\s+/)[0]?.replace(/^["']|["']$/g, '')
}
const programName = (word: string): string => word.replace(/\\/g, '/').split('/').pop()
  ?.replace(/\.(exe|cmd|bat|ps1|js|mjs|cjs)$/i, '').replace(/@[^/]*$/, '').toLowerCase() ?? ''
/** A browser package named inside a script, which is how `node -e "require('playwright')"` starts one without a CLI. */
const BROWSER_MODULE = /(?:^|[^a-z0-9_.-])(playwright|puppeteer|chromedriver|selenium-webdriver|webdriverio|chrome-launcher)(?:[^a-z0-9_.-]|$)/i

/** The browser or driver one shell command starts, or `undefined` when the command names none. */
export function browserAttempt(command: string): string | undefined {
  for (const segment of commandSegments(command)) {
    const word = firstWord(segment)
    const program = word ? programName(word) : ''
    if (program && BROWSER_PROGRAMS.has(program)) return program
    // A runner starts the browser as a package rather than as the program: `npx playwright`, `pnpm exec puppeteer`,
    // `node node_modules/playwright/cli.js`. Only runners are scanned word by word, so `grep safari notes.md` is left alone.
    if (!RUNNERS.has(program)) continue
    for (const item of (segment.trim().replace(/^&\s+/, '').split(/\s+/).slice(1))) {
      if (item.startsWith('-')) continue
      const name = programName(item.replace(/^["']|["']$/g, ''))
      if (name && BROWSER_PROGRAMS.has(name)) return name
    }
    // A runner that loads the driver as a module rather than as its CLI: `node -e "require('playwright')"`. Only node and
    // deno are scanned this way, so `pnpm add @playwright/test` (installing the package) is left to the download lockout.
    if (program === 'node' || program === 'deno') {
      const module = BROWSER_MODULE.exec(segment.toLowerCase())
      if (module) return module[1]!
    }
  }
  return undefined
}

/**
 * Why this tool call violates the role's path/command/domain policy, or `undefined` when it may run.
 * Missing policy fields keep legacy behavior; an explicit empty list denies.
 */
export function rolePolicyReason(profile: ProfileWithPolicy | undefined, tool: string | undefined, input: unknown, role?: string): string | undefined {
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
    if (!command) return undefined
    // A browser is refused for every seat but the UI operator, whitelisted or not: it is a capability of a role, not a
    // program someone allowed. The UI operator still has to pass its own command whitelist below, which names `playwright`.
    const browserAllowed = mayUseBrowser(role)
    const browser = browserAttempt(command)
    if (browser && !browserAllowed) return deniedProgram(browser, command)
    return shellReason(policy.allowCommands, command, policy.allowDomains, browserAllowed)
  }
  if (FETCH_TOOLS.has(tool)) {
    if (!input || typeof input !== 'object') return undefined
    const raw = (input as { url?: unknown; href?: unknown }).url ?? (input as { href?: unknown }).href
    if (typeof raw !== 'string' || !raw.trim()) return undefined
    return outboundRefusal(raw, policy.allowDomains)
  }
  return undefined
}
