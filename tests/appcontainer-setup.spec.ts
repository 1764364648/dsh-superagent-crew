/**
 * `prepareAppContainer` is the only place that decides whether workers run inside the AppContainer, and on Linux CI
 * its Windows branch is unreachable, so this test stands in for the platform: it drives the whole preparation against
 * a recording `run` and checks the two files the runtime depends on — the launcher and the SID beside it — and the
 * one directory the container may write.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const SID = 'S-1-15-2-361125537-584414277-4048395428-4219316828-946264943-2759315752-3387646829'
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const systemRoot = process.env.SystemRoot
let root = ''

afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  if (systemRoot === undefined) delete process.env.SystemRoot
  else process.env.SystemRoot = systemRoot
  if (root) rmSync(root, { recursive: true, force: true })
  root = ''
  vi.resetModules()
})

it('compiles the launcher, writes the SID setup read back, and opens only the page scratch directory for writing', async () => {
  root = mkdtempSync(join(tmpdir(), 'dsh-appcontainer-'))
  const compiler = join(root, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  mkdirSync(dirname(compiler), { recursive: true })
  writeFileSync(compiler, '')
  process.env.SystemRoot = root
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.resetModules()
  const { prepareAppContainer, pageScratchDir, sandboxLauncher, sandboxSidFile } = await import('../src/infra/appcontainer.ts')

  let exempted = false
  const calls: string[][] = []
  const run = async (argv: string[], _timeoutMs?: number): Promise<string> => {
    calls.push(argv)
    const program = (argv[0] ?? '').toLowerCase()
    if (program === 'powershell.exe') return 'True'
    if (program === compiler.toLowerCase()) {
      const out = argv.find(argument => argument.startsWith('/out:'))?.slice('/out:'.length)
      if (out) writeFileSync(out, '')
      return ''
    }
    if (/\.tmp\.exe$/.test(program)) return SID
    if (program.endsWith('checknetisolation.exe') && argv.includes('-s')) return exempted ? 'dsh-superagent-worker' : ''
    if (program.endsWith('checknetisolation.exe') && argv.includes('-a')) { exempted = true; return '' }
    if (program.endsWith('git.exe') || argv[1] === 'git') return 'git version 2.55.0'
    if (argv.includes('/c')) return 'worker-gitconfig\nsid.txt'
    return ''
  }
  const state = join(root, 'state')
  mkdirSync(state, { recursive: true })
  const messages: string[] = []
  const prepared = await prepareAppContainer(state, run, message => messages.push(message))

  expect(prepared?.sid).toBe(SID)
  expect(prepared?.launcher).toBe(sandboxLauncher(state))
  expect(existsSync(prepared!.launcher)).toBe(true)
  expect(readFileSync(sandboxSidFile(state), 'utf8')).toBe(`${SID}\n`)
  expect(existsSync(pageScratchDir(state))).toBe(true)
  expect(calls).toContainEqual(['icacls', state, '/grant', `*${SID}:(OI)(CI)(RX)`, '/T', '/C'])
  expect(calls).toContainEqual(['icacls', pageScratchDir(state), '/grant', `*${SID}:(OI)(CI)(M)`, '/T', '/C'])
  // Traverse every ancestor, and add the loopback exemption before relying on it.
  expect(calls.some(argv => argv[0] === 'icacls' && argv[2] === '/grant' && argv[3] === `*${SID}:(RX)`)).toBe(true)
  expect(calls.some(argv => (argv[0] ?? '').endsWith('CheckNetIsolation.exe') && argv.includes('-a') && argv.includes(`-n=${'dsh-superagent-worker'}`))).toBe(true)
})

it('stays off when the profile is still not loopback-exempt, and records no ready sandbox', async () => {
  root = mkdtempSync(join(tmpdir(), 'dsh-appcontainer-'))
  const compiler = join(root, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  mkdirSync(dirname(compiler), { recursive: true })
  writeFileSync(compiler, '')
  process.env.SystemRoot = root
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.resetModules()
  const { prepareAppContainer, SandboxUnavailableError, sandboxLauncher } = await import('../src/infra/appcontainer.ts')

  const messages: string[] = []
  const run = async (argv: string[]): Promise<string> => {
    const program = (argv[0] ?? '').toLowerCase()
    if (program === 'powershell.exe') return 'True'
    if (program === compiler.toLowerCase()) {
      const out = argv.find(argument => argument.startsWith('/out:'))?.slice('/out:'.length)
      if (out) writeFileSync(out, '')
      return ''
    }
    if (/\.tmp\.exe$/.test(program)) return SID
    if (program.endsWith('checknetisolation.exe')) return ''
    if (program.endsWith('git.exe') || argv[1] === 'git') return 'git version 2.55.0'
    if (argv.includes('/c')) return 'worker-gitconfig'
    return ''
  }
  const state = join(root, 'state')
  mkdirSync(state, { recursive: true })
  // A profile the container cannot reach over loopback costs the worker the panel and the model proxy, so the start
  // fails instead of dropping the sandbox; DSH_SANDBOX=off is the only way to accept that.
  const failure = await prepareAppContainer(state, run, message => messages.push(message)).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(SandboxUnavailableError)
  expect((failure as Error).message).toContain('still not loopback-exempt')
  expect((failure as Error).message).toContain('DSH_SANDBOX=off')
  // The pair stays on disk and is simply not trusted: a later boot rebuilds it only when the smoke test fails.
  expect(existsSync(sandboxLauncher(state))).toBe(true)
  expect(existsSync(join(dirname(sandboxLauncher(state)), 'ready.json'))).toBe(false)
})

it('stays off when the container cannot write the page scratch directory, rather than reading pages outside it', async () => {
  root = mkdtempSync(join(tmpdir(), 'dsh-appcontainer-'))
  const compiler = join(root, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  mkdirSync(dirname(compiler), { recursive: true })
  writeFileSync(compiler, '')
  process.env.SystemRoot = root
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.resetModules()
  const { prepareAppContainer, pageScratchDir, SandboxUnavailableError, sandboxLauncher } = await import('../src/infra/appcontainer.ts')

  const messages: string[] = []
  const run = async (argv: string[]): Promise<string> => {
    const program = (argv[0] ?? '').toLowerCase()
    if (program === 'powershell.exe') return 'True'
    if (program === compiler.toLowerCase()) {
      const out = argv.find(argument => argument.startsWith('/out:'))?.slice('/out:'.length)
      if (out) writeFileSync(out, '')
      return ''
    }
    if (/\.tmp\.exe$/.test(program)) return SID
    if (argv[0] === 'icacls' && argv[1] === pageScratchDir(join(root, 'state'))) throw new Error('拒绝访问。(5)')
    if (program === 'checknetisolation.exe') return 'dsh-superagent-worker : S-1-15-2-1'
    return ''
  }
  const state = join(root, 'state')
  mkdirSync(state, { recursive: true })
  // `fetch_page` writes through `curl --output` into this directory; without the rule a page read would land outside
  // the container, so the start fails rather than run workers unconfined.
  const failure = await prepareAppContainer(state, run, message => messages.push(message)).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(SandboxUnavailableError)
  expect((failure as Error).message).toContain('page scratch directory is not writable')
  expect(existsSync(join(dirname(sandboxLauncher(state)), 'ready.json'))).toBe(false)
})

it('reuses a launcher a previous setup proved, without re-applying a single grant on boot', async () => {
  root = mkdtempSync(join(tmpdir(), 'dsh-appcontainer-'))
  const compiler = join(root, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  mkdirSync(dirname(compiler), { recursive: true })
  writeFileSync(compiler, '')
  process.env.SystemRoot = root
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.resetModules()
  const { prepareAppContainer, launcherFingerprint, sandboxLauncher, sandboxSidFile } = await import('../src/infra/appcontainer.ts')

  const state = join(root, 'state')
  mkdirSync(dirname(sandboxLauncher(state)), { recursive: true })
  writeFileSync(sandboxLauncher(state), '')
  writeFileSync(sandboxSidFile(state), `${SID}\n`)
  writeFileSync(join(dirname(sandboxLauncher(state)), 'ready.json'), `${JSON.stringify({ sid: SID, source: launcherFingerprint(), provenAt: '2026-12-03T13:55:00.000Z' })}\n`)

  const calls: string[][] = []
  const run = async (argv: string[]): Promise<string> => {
    calls.push(argv)
    const program = (argv[0] ?? '').toLowerCase()
    if (program === 'powershell.exe') return 'True'
    if (program === compiler.toLowerCase()) throw new Error('the compiler must not run when a proven launcher exists')
    if (program === 'icacls') throw new Error('the grants must not be re-applied when a proven launcher exists')
    if (argv[1] === 'git') return 'git version 2.55.0'
    if (argv.includes('/c')) return 'worker-gitconfig\nsid.txt'
    return ''
  }
  const messages: string[] = []
  const prepared = await prepareAppContainer(state, run, message => messages.push(message))

  expect(prepared).toEqual({ launcher: sandboxLauncher(state), sid: SID })
  expect(messages).toEqual([])
  expect(calls.some(argv => argv[0] === 'icacls' || (argv[0] ?? '').toLowerCase() === compiler.toLowerCase())).toBe(false)
  // The proof is live: the launcher itself ran the two commands.
  expect(calls.filter(argv => argv[0] === sandboxLauncher(state)).length).toBe(2)
})

it('rebuilds a launcher whose ready marker was proved against an older source, instead of trusting a stale binary', async () => {
  root = mkdtempSync(join(tmpdir(), 'dsh-appcontainer-'))
  const compiler = join(root, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  mkdirSync(dirname(compiler), { recursive: true })
  writeFileSync(compiler, '')
  process.env.SystemRoot = root
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.resetModules()
  const { prepareAppContainer, launcherFingerprint, sandboxLauncher, sandboxSidFile } = await import('../src/infra/appcontainer.ts')

  const state = join(root, 'state')
  mkdirSync(dirname(sandboxLauncher(state)), { recursive: true })
  writeFileSync(sandboxLauncher(state), '')
  writeFileSync(sandboxSidFile(state), `${SID}\n`)
  writeFileSync(join(dirname(sandboxLauncher(state)), 'ready.json'),
    `${JSON.stringify({ sid: SID, source: '0000000000000000', provenAt: '2026-12-03T13:55:00.000Z' })}\n`)

  let compiled = false
  const run = async (argv: string[]): Promise<string> => {
    const program = (argv[0] ?? '').toLowerCase()
    if (program === 'powershell.exe') return 'True'
    if (program === compiler.toLowerCase()) {
      compiled = true
      const out = argv.find(argument => argument.startsWith('/out:'))?.slice('/out:'.length)
      if (out) writeFileSync(out, '')
      return ''
    }
    if (/\.tmp\.exe$/.test(program)) return SID
    if (program.endsWith('checknetisolation.exe')) return 'dsh-superagent-worker : S-1-15-2-1'
    if (argv[1] === 'git') return 'git version 2.55.0'
    if (argv.includes('/c')) return 'worker-gitconfig'
    return ''
  }
  const prepared = await prepareAppContainer(state, run, () => {})

  expect(compiled).toBe(true)
  expect(prepared?.sid).toBe(SID)
  const marker = JSON.parse(readFileSync(join(dirname(sandboxLauncher(state)), 'ready.json'), 'utf8')) as { source?: string }
  expect(marker.source).toBe(launcherFingerprint())
})

it('rebuilds instead of trusting a ready marker when the launcher no longer starts anything', async () => {
  root = mkdtempSync(join(tmpdir(), 'dsh-appcontainer-'))
  const compiler = join(root, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  mkdirSync(dirname(compiler), { recursive: true })
  writeFileSync(compiler, '')
  process.env.SystemRoot = root
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.resetModules()
  const { prepareAppContainer, launcherFingerprint, sandboxLauncher, sandboxSidFile } = await import('../src/infra/appcontainer.ts')

  const state = join(root, 'state')
  mkdirSync(dirname(sandboxLauncher(state)), { recursive: true })
  writeFileSync(sandboxLauncher(state), '')
  writeFileSync(sandboxSidFile(state), `${SID}\n`)
  // The marker matches the source here: only the smoke test can say the binary stopped working.
  writeFileSync(join(dirname(sandboxLauncher(state)), 'ready.json'), `${JSON.stringify({ sid: SID, source: launcherFingerprint() })}\n`)

  let compiled = false
  let smoke = 0
  let exempted = false
  const run = async (argv: string[]): Promise<string> => {
    const program = (argv[0] ?? '').toLowerCase()
    if (program === 'powershell.exe') return 'True'
    // Only the first proof fails: the launcher on disk is broken, so setup must rebuild it and then see the new one work.
    if (program === sandboxLauncher(state).toLowerCase() && smoke++ === 0) throw new Error('the launcher cannot start a worker command')
    if (program === compiler.toLowerCase()) {
      compiled = true
      const out = argv.find(argument => argument.startsWith('/out:'))?.slice('/out:'.length)
      if (out) writeFileSync(out, '')
      return ''
    }
    if (/\.tmp\.exe$/.test(program)) return SID
    if (program.endsWith('checknetisolation.exe') && argv.includes('-s')) return exempted ? 'dsh-superagent-worker' : ''
    if (program.endsWith('checknetisolation.exe') && argv.includes('-a')) { exempted = true; return '' }
    if (argv.includes('/c')) return 'worker-gitconfig'
    return ''
  }
  const messages: string[] = []
  const prepared = await prepareAppContainer(state, run, message => messages.push(message))

  expect(compiled).toBe(true)
  expect(prepared?.sid).toBe(SID)
  expect(messages.join('\n')).toContain('no longer starts a worker command')
})

it('refuses to run workers unconfined when the host is not elevated, unless DSH_SANDBOX=off says the operator accepts it', async () => {
  root = mkdtempSync(join(tmpdir(), 'dsh-appcontainer-'))
  const compiler = join(root, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  mkdirSync(dirname(compiler), { recursive: true })
  writeFileSync(compiler, '')
  process.env.SystemRoot = root
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.resetModules()
  const { prepareAppContainer, SandboxUnavailableError, sandboxLauncher } = await import('../src/infra/appcontainer.ts')
  const state = join(root, 'state')
  mkdirSync(state, { recursive: true })
  const calls: string[][] = []
  const run = async (argv: string[]): Promise<string> => {
    calls.push(argv)
    return (argv[0] ?? '').toLowerCase() === 'powershell.exe' ? 'False' : ''
  }
  delete process.env.DSH_SANDBOX

  // No opt-out: the start fails instead of leaving every worker outside the container behind a healthy panel.
  await expect(prepareAppContainer(state, run, () => {})).rejects.toBeInstanceOf(SandboxUnavailableError)
  expect(existsSync(sandboxLauncher(state))).toBe(false)
  expect(calls.filter(argv => argv[0] === 'icacls')).toHaveLength(0)

  // The explicit opt-out is the only path that runs workers unconfined, and it says so.
  process.env.DSH_SANDBOX = 'off'
  const messages: string[] = []
  await expect(prepareAppContainer(state, run, message => messages.push(message))).resolves.toBeUndefined()
  expect(messages.join('\n')).toContain('DSH_SANDBOX=off')
  delete process.env.DSH_SANDBOX
})
