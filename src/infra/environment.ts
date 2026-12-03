/**
 * Process environment and CLI shims that bind git, gh, and lark-cli to the deployment's accounts and block disallowed commands.
 * Variables read by workers avoid `KEY|PASSWORD|SECRET|TOKEN` in their names because DSH strips credential-shaped variables from child environments.
 * Provides default-path guardrails rather than an OS-level security boundary, as workers run under the operator's OS user.
 */
import { lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import type { SubprocessOutputReader, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { Deployment } from '../deployment.ts'
import { SetupError } from '../setup.ts'
import { CliError } from './commands.ts'
import { sandboxLauncher, sandboxedArgv, sandboxOptOut } from './appcontainer.ts'

const MARKER = '# Written by dsh-superagent on every start; edits are lost.'
/** Markers of files written under the project's earlier names (`dsh-tag`, `dsh-go`, `dsh-freelancer`), which `dsh-superagent` owns and replaces too. */
const LEGACY_MARKERS = ['dsh-tag', 'dsh-go', 'dsh-freelancer'].map(name => `# Written by ${name} on every start; edits are lost.`)
/** Commands workers need, which `blockedCommands` cannot block: the shims and git. */
export const WORKER_COMMANDS: readonly string[] = ['gh', 'git', 'lark-cli']
/**
 * Browsers and drivers are deliberately not written as refusal shims. A worker shim directory is one directory for every
 * seat, so a shim cannot tell the UI operator — the one role hired to drive a browser — from the seats that may not start
 * one. The refusal therefore lives where the seat's role is known: the command gateway and the role policy
 * (`browserAttempt` / `mayUseBrowser` in `src/app/role-policy.ts`). What stays global is the environment: browser
 * pointers are cleared and toolchain downloads suppressed, so no seat ends up with its own Chromium copy.
 */
export const workerBin = (stateDir: string): string => join(stateDir, 'worker-bin')
export const workerGitConfig = (stateDir: string): string => join(stateDir, 'worker-gitconfig')
const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`
const gitQuote = (value: string): string => `"${value.replace(/[\\"]/g, char => `\\${char}`)}"`
/** Git for Windows runs a `!` helper through sh, which understands forward slashes but not backslash separators. */
const forwardSlash = (value: string): string => process.platform === 'win32' ? value.replaceAll('\\', '/') : value
export const credentialHelper = (cli: string): string => `!${gitQuote(forwardSlash(cli))} auth git-credential`
const WINDOWS = process.platform === 'win32'

export function sameDirectory(a: string, b: string): boolean {
  const real = (path: string): string => { try { return realpathSync(path) } catch { return resolve(path) } }
  return real(a) === real(b)
}

/**
 * Derive the DSH Windows sandbox's per-workspace capability SID. DSH writes this ACE only on the workspace root;
 * Windows does not retroactively propagate a parent's inheritable ACE to children that already exist, so a ticket
 * worktree populated before the first confined command leaves every pre-existing file read-only to the worker.
 */
export function workspaceWriteSid(workspaceRoot: string): string {
  const canonical = realpathSync.native(workspaceRoot)
  const digest = createHash('sha256').update(canonical, 'utf8').digest()
  return `S-1-4-${digest.readUInt32LE(0) % (2 ** 30 - 1) + 1}-${digest.readUInt32LE(4) % (2 ** 30 - 1) + 1}`
}

/** Single-quote a value for PowerShell; a literal quote becomes two. */
const powerShellLiteral = (value: string): string => `'${value.replaceAll("'", "''")}'`

/**
 * Makes an already-populated ticket directory carry the DSH Windows sandbox grant on every existing child, not just
 * its root. The service runs elevated, so it can write the DACL and the Low mandatory label; a Medium-integrity host
 * fails closed here instead of handing the worker a half-writable worktree.
 */
export function workspaceGrantScript(root: string, sid: string, containerSid?: string): string {
  return [
    '$ErrorActionPreference = \'Stop\'',
    `$root = ${powerShellLiteral(root)}`,
    `$sid = ${powerShellLiteral(sid)}`,
    // DSH's GRANT_MASK: WRITE_DATA, APPEND_DATA, WRITE_EA, WRITE_ATTR, DELETE_CHILD, DELETE, SYNCHRONIZE.
    // The numeric cast keeps the same raw mask; .NET's FileSystemRights.Write is GENERIC_WRITE and would not match.
    '$rights = [System.Security.AccessControl.FileSystemRights]1114454',
    'function Test-Cap([string]$path) {',
    '  $acl = Get-Acl -LiteralPath $path',
    '  return [bool]($acl.Access | Where-Object { $_.IdentityReference.Value -eq $sid -and $_.AccessControlType -eq \'Allow\' })',
    '}',
    'function Add-Cap([string]$path, [bool]$container) {',
    '  $acl = Get-Acl -LiteralPath $path',
    '  $inheritance = if ($container) { [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit } else { [System.Security.AccessControl.InheritanceFlags]::None }',
    '  $ace = New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($sid)), $rights, $inheritance, [System.Security.AccessControl.PropagationFlags]::None, [System.Security.AccessControl.AccessControlType]::Allow)',
    '  $acl.AddAccessRule($ace)',
    '  Set-Acl -LiteralPath $path -AclObject $acl',
    '}',
    'if (-not (Test-Cap $root)) { Add-Cap $root $true }',
    '$acl = Get-Acl -LiteralPath $root',
    '$deny = $acl.Access | Where-Object { $_.IdentityReference.Value -eq \'S-1-1-0\' -and $_.AccessControlType -eq \'Deny\' -and $_.FileSystemRights.ToString().Contains(\'DeleteSubdirectoriesAndFiles\') }',
    'if (-not $deny) {',
    '  $denyAce = New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier(\'S-1-1-0\')), [System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles, [System.Security.AccessControl.InheritanceFlags]::ContainerInherit, [System.Security.AccessControl.PropagationFlags]::None, [System.Security.AccessControl.AccessControlType]::Deny)',
    '  $acl.AddAccessRule($denyAce)',
    '  Set-Acl -LiteralPath $root -AclObject $acl',
    '}',
    // A single `(OI)(CI)L /T` pass labels directories but leaves every existing file at Medium, so a Low-integrity
    // worker can write through the capability ACE yet still be denied by the mandatory label on delete or overwrite.
    // The first pass labels every object; the second adds inheritance on directories without lowering files back.
    '& icacls $root /setintegritylevel L /T /C | Out-Null',
    'if ($LASTEXITCODE -ne 0) { throw "icacls (files) failed with exit code $LASTEXITCODE" }',
    '& icacls $root /setintegritylevel "(OI)(CI)L" /T /C | Out-Null',
    'if ($LASTEXITCODE -ne 0) { throw "icacls (directories) failed with exit code $LASTEXITCODE" }',
    '$missing = @()',
    'Get-ChildItem -LiteralPath $root -Directory -Force | ForEach-Object { if (-not (Test-Cap $_.FullName)) { $missing += $_.FullName } }',
    'if ($missing.Count -gt 0) {',
    '  foreach ($path in $missing) { Add-Cap $path $true; & icacls $path /setintegritylevel "(OI)(CI)L" /T /C | Out-Null }',
    '  $missing = @()',
    '  Get-ChildItem -LiteralPath $root -Directory -Force | ForEach-Object { if (-not (Test-Cap $_.FullName)) { $missing += $_.FullName } }',
    '  if ($missing.Count -gt 0) { throw "sandbox grant is missing on: $($missing -join \', \')" }',
    '}',
    // An AppContainer token carries neither the interactive user's groups nor the capability SID above, so the tree is
    // also opened to the worker profile itself. Modify rather than the write mask: git reads every path it writes.
    ...containerSid ? [
      `& icacls $root /grant "*${containerSid}:(OI)(CI)(M)" /T /C | Out-Null`,
      'if ($LASTEXITCODE -ne 0) { throw "icacls (app container) failed with exit code $LASTEXITCODE" }',
    ] : [],
  ].join('\n')
}

/**
 * Makes an already-populated ticket directory carry the DSH Windows sandbox grant on every existing child, not just
 * its root. The service runs elevated, so it can write the DACL and the Low mandatory label; a Medium-integrity host
 * fails closed here instead of handing the worker a half-writable worktree.
 */
export async function ensureWorkspaceGrant(directory: string, subprocess: SubprocessRuntime, signal: AbortSignal): Promise<void> {
  if (!WINDOWS) return
  const root = realpathSync.native(directory)
  const sid = workspaceWriteSid(root)
  const containerSid = await appContainerSid(subprocess, signal)
  const encoded = Buffer.from(workspaceGrantScript(root, sid, containerSid), 'utf16le').toString('base64')
  // The service inherits a restricted PSModulePath from the sandbox runtime, which can hide Windows PowerShell's
  // Microsoft.PowerShell.Security module and make Get-Acl unavailable. Pin the system module directories for this
  // grant pass so the ACL cmdlets load even when the host's ambient PSModulePath is unusual.
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const modulePath = [
    `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\Modules`,
    `${systemRoot}\\System32\\WindowsPowerShell\\v1.0`,
    `${process.env.ProgramFiles ?? 'C:\\Program Files'}\\WindowsPowerShell\\Modules`,
    process.env.PSModulePath,
  ].filter(Boolean).join(';')
  await runAsWorker(subprocess, ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    directory, AbortSignal.any([signal, AbortSignal.timeout(120_000)]), { PSModulePath: modulePath }, { host: true })
}
export function withoutDirectory(path: string, dir: string): string {
  return path.split(delimiter).filter(entry => !sameDirectory(entry, dir)).join(delimiter)
}

/**
 * The variables that tell git which repository, work tree and index to act on. A host started inside git, such as by
 * `git rebase --exec`, passes them on, and a git started below it would act on that repository. GIT_CEILING_DIRECTORIES is
 * kept: it names no repository, and it stops git's search for one where the operator chose.
 */
export const GIT_LOCATION: readonly string[] = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE']

/**
 * Returns environment variable overrides that strip ambient GitHub tokens, interactive prompts, the repository the host's own
 * environment may name, and operator git identity/config overrides.
 */
export function agentVariables(stateDir: string): Record<string, string | undefined> {
  return {
    GH_TOKEN: undefined, GITHUB_TOKEN: undefined,
    // A worker's git finds the repository from its directory, never from the host's environment.
    ...Object.fromEntries(GIT_LOCATION.map(name => [name, undefined])),
    GIT_CONFIG_GLOBAL: workerGitConfig(stateDir), GIT_CONFIG_NOSYSTEM: '1',
    // Clear environment git config overrides; configuration passed through the environment would otherwise reach every git command the agent runs.
    GIT_CONFIG_COUNT: undefined, GIT_CONFIG_PARAMETERS: undefined,
    // When the credential helper has no answer, git must fail rather than prompt; `GIT_ASKPASS: ''` also overrides `core.askPass` and `SSH_ASKPASS`.
    GIT_ASKPASS: '', SSH_ASKPASS: undefined, GIT_TERMINAL_PROMPT: '0',
    // Clear operator commit identity variables; prompts specify commit identity and operator env vars would override what a worker sets.
    GIT_AUTHOR_NAME: undefined, GIT_COMMITTER_NAME: undefined, GIT_AUTHOR_EMAIL: undefined, GIT_COMMITTER_EMAIL: undefined,
    // Only the UI operator drives a browser, and it drives the Chrome the host already has (see `docs/role-skills.md`):
    // clear the host's browser pointers and keep toolchains from downloading a Chromium, so a dependency install cannot
    // smuggle a second copy into any seat and a UI run resolves to the host binary rather than a half-installed one.
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1', PUPPETEER_SKIP_DOWNLOAD: '1', PLAYWRIGHT_BROWSERS_PATH: '0',
    BROWSER: undefined, BROWSER_PATH: undefined, CHROME_PATH: undefined, CHROME_BIN: undefined, CHROMIUM_PATH: undefined,
    EDGE_PATH: undefined, WEBDRIVER_HOME: undefined, SELENIUM_JAR_PATH: undefined,
    // On Windows, `setup` compiles the AppContainer launcher and this names it: a worker command that went through
    // the launcher runs with a token whose only network capability is outbound Internet, so its own code cannot reach
    // the panel on loopback, the LAN, or a cloud metadata address. Absent (or missing on disk), `runAsWorker` spawns
    // directly, which is what every other platform does.
    DSH_WORKER_SANDBOX_LAUNCHER: WINDOWS ? sandboxLauncher(stateDir) : undefined,
  }
}

/** The AppContainer launcher, when setup compiled one for this deployment. Existence is the switch `setup` flips. */
function sandboxLauncherIfReady(): string | undefined {
  if (!WINDOWS) return undefined
  const launcher = process.env.DSH_WORKER_SANDBOX_LAUNCHER
  return launcher && existsSync(launcher) ? launcher : undefined
}

/** The AppContainer profile's SID, created if it does not exist yet, or nothing when the sandbox is not in use. */
async function appContainerSid(subprocess: SubprocessRuntime, signal: AbortSignal): Promise<string | undefined> {
  const launcher = sandboxLauncherIfReady()
  if (!launcher) return undefined
  try {
    const sid = (await runAsWorker(subprocess, [launcher, '--sid'], dirname(launcher),
      AbortSignal.any([signal, AbortSignal.timeout(30_000)]), undefined, { host: true })).trim()
    return /^S-1-15-2-\d+(-\d+)+$/.test(sid) ? sid : undefined
  } catch { return undefined }
}

/** True when a regular file starts with the dsh-superagent marker in its first two lines; a symbolic link, directory, or other non-regular file never counts as written by dsh-superagent. */
async function written(file: string): Promise<boolean> {
  if (!(await lstat(file)).isFile()) return false
  // Only the first two lines count: a `#!` line carries the shim script, then the marker; a file that merely repeats
  // the marker further down is someone else's file, and overwriting it would destroy what its owner wrote.
  const head = (await readFile(file, 'utf8')).split(/\r?\n/, 2).map(line => line.trim())
  return [MARKER, ...LEGACY_MARKERS].some(marker => head.includes(marker) || head.includes(`REM ${marker}`) || head.includes(`:: ${marker}`))
}
async function own(file: string, text: string, mode = 0o644): Promise<void> {
  let foreign = false
  try { foreign = !await written(file) } catch { /* The file does not exist yet. */ }
  if (foreign) throw new SetupError('foreignFile', { file })
  const temporary = `${file}.${process.pid}.tmp`
  await writeFile(temporary, text, { mode })
  await rename(temporary, file)
}

/**
 * Atomically writes worker CLI shims and the isolated git configuration file into the state directory, refusing to overwrite foreign files.
 * Each shim strips the shim directory from PATH before exec so wrapper scripts resolving `gh` or `lark-cli` by name reach the real binary.
 */
export async function writeEnvironment(deployment: Pick<Deployment, 'stateDir' | 'repository' | 'github' | 'feishu'>, blockedCommands: readonly string[]): Promise<void> {
  const { stateDir, repository, github, feishu } = deployment
  const dir = workerBin(stateDir)
  await mkdir(dir, { recursive: true })
  const before = await readdir(dir)
  for (const name of before) { const file = join(dir, name); if (!await written(file)) throw new SetupError('foreignFile', { file }) }
  // Workers may be running concurrently: write each shim to a temp file and atomically rename it so no command ever resolves past the shim directory.
  const kept = new Set<string>()
  const fileName = (name: string): string => WINDOWS ? `${name}.cmd` : name
  const shim = async (name: string, body: string): Promise<void> => {
    const target = fileName(name)
    const temporary = join(dir, `.${target}.${process.pid}.tmp`)
    const text = WINDOWS ? `@echo off\r\nREM ${MARKER}\r\n${body}\r\n` : `#!/bin/sh\n${MARKER}\n${body}\n`
    await writeFile(temporary, text, { mode: WINDOWS ? 0o644 : 0o755 })
    await rename(temporary, join(dir, target))
    kept.add(target)
  }
  const withoutShims = [
    `self=${shellQuote(dir)}`, 'rest=', 'IFS=:', 'set -f',
    'for entry in $PATH; do [ "$entry" = "$self" ] || rest="${rest:+$rest:}$entry"; done',
    'set +f', 'unset IFS', 'PATH=$rest', 'export PATH',
  ].join('\n')
  /**
   * A cmd.exe shim cannot filter PATH cheaply, so on Windows it calls the CLI by absolute path and refuses a bare
   * command name: resolving one through PATH would land back on this shim and loop.
   */
  const failWindows = (message: string): string =>
    `echo ${message.replace(/[%^&|<>()]/g, char => char === '%' ? '%%' : `^${char}`)} 1>&2\r\nexit /b 1`
  const runWindows = (program: string): string => isAbsolute(program)
    ? `"${program}" %*`
    : failWindows(`dsh-superagent: the configured CLI "${program}" must be an absolute path on Windows; a command name would resolve back to this shim and loop.`)
  const run = (program: string): string => WINDOWS ? runWindows(program) : `${withoutShims}\nexec ${shellQuote(program)} "$@"`
  const fail = (message: string): string => WINDOWS ? failWindows(message) : `echo ${shellQuote(message)} >&2\nexit 1`
  await shim('gh', github.cli ? run(github.cli) : fail('gh is unavailable: this installation names no agent GitHub account.'))
  await shim('lark-cli', feishu ? run(feishu.cli) : fail('lark-cli is unavailable: this installation has no Feishu bot.'))
  for (const name of new Set(blockedCommands.filter(name => !WORKER_COMMANDS.includes(name)))) {
    await shim(name, fail(`${name} is blocked in this installation; use gh, which acts as ${github.login}.`))
  }
  for (const name of before) if (!kept.has(name)) await unlink(join(dir, name))
  // A local-only deployment has no agent account, so it writes no GitHub credential helper at all.
  const credential = github.cli ? ['[credential "https://github.com"]', `\thelper = ${gitQuote(credentialHelper(github.cli))}`] : []
  await own(workerGitConfig(stateDir), [
    MARKER,
    // Make git refuse to commit without an explicit identity set by the worker instead of guessing from the operator's OS user.
    '[user]', '\tuseConfigOnly = true',
    '[credential]', '\thelper =',
    ...credential,
    '[url "https://github.com/"]', '\tinsteadOf = git@github.com:', '\tinsteadOf = ssh://git@github.com/',
    // Include Git LFS filters because the operator's global gitconfig (which usually holds them) is ignored.
    '[filter "lfs"]', '\tclean = git-lfs clean -- %f', '\tsmudge = git-lfs smudge -- %f', '\tprocess = git-lfs filter-process', '\trequired = true',
  ].join('\n') + '\n')
}

/** Applies environment overrides and prepends worker shims to `process.env.PATH`, returning a restore callback. */
export function applyEnvironment(variables: Record<string, string | undefined>, stateDir: string, path: string): () => void {
  const values = { ...variables, PATH: [workerBin(stateDir), path].join(delimiter) }
  const previous = Object.fromEntries(Object.keys(values).map(name => [name, process.env[name]]))
  const apply = (env: Record<string, string | undefined>): void => { for (const [name, value] of Object.entries(env)) { if (value === undefined) delete process.env[name]; else process.env[name] = value } }
  apply(values)
  return () => { apply(previous) }
}

/**
 * A hard link inside a ticket's worktree aliases a file object that may sit outside it: access is granted per
 * directory, but a link reaches the target object itself, so a link planted inside the granted tree reads or writes
 * whatever that object allows. The platform cannot tell from the link where the other names live, so a change set
 * containing one is refused at hand-off rather than committed as if it were a plain file.
 *
 * This holds on every platform: on Windows a link carries the target's own security descriptor, and on POSIX systems
 * the kernel authorizes at the inode, so a granted directory does not contain a link's target. Refusing is the only
 * check that needs no directory walk, and a plain checkout never produces a multiply-linked file.
 */
export function hardLinkedPaths(directory: string, paths: readonly string[]): string[] {
  return paths.filter(relative => {
    try { return lstatSync(join(directory, relative)).nlink > 1 } catch { return false }
  })
}

/** The paths one `git status --porcelain` line names, with git's quoting undone. */
export function statusPaths(status: string): string[] {
  return status.split('\n').flatMap(line => {
    const path = line.slice(3).trim()
    if (!path) return []
    const [from, to] = path.includes(' -> ') ? path.split(' -> ') : [undefined, path]
    return [to!, ...from ? [from] : []].map(item => item.trim().replace(/^"(.*)"$/, '$1'))
  })
}

/**
 * Spawns a command through the DSH subprocess runtime, which strips credential-shaped environment variables.
 *
 * On Windows, when setup compiled the AppContainer launcher, every worker command goes through it: the process and
 * everything it spawns carry a token whose only network capability is `internetClient`, so no code inside a worker —
 * shell, `net.connect`, a native module, an absolute path to another binary — can reach loopback, the LAN, or a cloud
 * metadata address. `host: true` opts a caller out, for the few runs that must act with the service's own authority
 * (writing a worktree's DACL, which an AppContainer token cannot do).
 */
export async function runAsWorker(subprocess: SubprocessRuntime, argv: string[], cwd: string, signal: AbortSignal, env?: Record<string, string>, options?: { host?: boolean }): Promise<string> {
  const launcher = options?.host ? undefined : sandboxLauncherIfReady()
  // A launcher this deployment named but that is no longer on disk means the sandbox is gone under a running service:
  // a start that could not confine, or a deleted file. Running the command now would hand it the service's own network
  // authority, so it fails instead, unless DSH_SANDBOX=off says the operator accepts unconfined workers on this host.
  if (options?.host !== true && !launcher && WINDOWS && !sandboxOptOut()) {
    const named = process.env.DSH_WORKER_SANDBOX_LAUNCHER
    if (named && !existsSync(named)) throw new CliError(
      `the AppContainer launcher ${named} is gone, so this command cannot run confined inside a worker; run setup with administrator rights, or set DSH_SANDBOX=off to accept unconfined workers`, undefined, 125)
  }
  const spawned = launcher ? sandboxedArgv(launcher, argv) : argv
  const handle = subprocess.spawn({ argv: spawned, cwd, graceMs: 2000, signal, ...env ? { env } : {}, stdio: { stdin: 'ignore', stdout: { maxBytes: 1 << 20 }, stderr: { maxBytes: 1 << 16 } } })
  const { exitCode } = await handle.done
  const read = (reader: SubprocessOutputReader | undefined): string => reader?.readFrom(0).text ?? ''
  if (exitCode === 0) return read(handle.collected.stdout)
  const ended = exitCode === null ? 'was stopped before it finished' : `exited with ${exitCode}`
  // Native tools like icacls report their reason on stdout and leave stderr empty, so a message built from stderr
  // alone said only "exited with 1" and hid the cause. Prefer whichever stream actually carries text.
  const stderr = read(handle.collected.stderr).trim()
  const stdout = read(handle.collected.stdout).trim()
  throw new CliError(stderr || stdout || `${argv.join(' ')} ${ended}`, undefined, exitCode ?? undefined)
}

/** Verifies that worker git invocations resolve the deployment's GitHub credential helper. */
export async function verifyEnvironment(deployment: Pick<Deployment, 'github' | 'stateDir'>, subprocess: SubprocessRuntime, signal: AbortSignal): Promise<void> {
  const { github, stateDir } = deployment
  // A local-only deployment writes no credential helper, so there is nothing for git to fail to read.
  if (!github.cli) return
  // `-z` separates fields with NUL and never quotes paths.
  const helpers = (await runAsWorker(subprocess, ['git', 'config', '-z', '--show-origin', '--get-all', 'credential.https://github.com.helper'], stateDir, AbortSignal.any([signal, AbortSignal.timeout(60_000)])).catch(() => '')).split('\0')
  if (helpers.join('\0') !== [`file:${workerGitConfig(stateDir)}`, credentialHelper(github.cli), ''].join('\0')) throw new SetupError('gitTooOld')
}

/**
 * Verifies that a ticket directory's local or worktree git config defines no custom `credential.*` or `http.*extraheader`
 * keys, which the agent's git would read from the repository's own config and act on.
 */
export async function verifyDirectory(directory: string, subprocess: SubprocessRuntime, signal: AbortSignal): Promise<void> {
  const keys = ['git', 'config', '-z', '--show-scope', '--get-regexp', '^(credential\\..*|http\\..*extraheader)$']
  // `git config --get-regexp` exits with code 1 when no keys match.
  const output = await runAsWorker(subprocess, keys, directory, AbortSignal.any([signal, AbortSignal.timeout(60_000)]))
    .catch((error: unknown) => { if (error instanceof CliError && error.exitCode === 1) return ''; throw error })
  const scoped = output.split('\0')
  const local = scoped.flatMap((scope, index) => index % 2 === 0 && (scope === 'local' || scope === 'worktree') ? [scoped[index + 1]!.split('\n')[0]!] : [])
  if (local.length) throw new Error(`The git configuration of the repository in ${directory} sets ${local.join(', ')}, which the agent's git would also read; remove them.`)
}
