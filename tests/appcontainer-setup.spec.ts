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

it('stays off when the profile is still not loopback-exempt, and leaves neither the launcher nor the SID behind', async () => {
  root = mkdtempSync(join(tmpdir(), 'dsh-appcontainer-'))
  const compiler = join(root, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  mkdirSync(dirname(compiler), { recursive: true })
  writeFileSync(compiler, '')
  process.env.SystemRoot = root
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.resetModules()
  const { prepareAppContainer, sandboxLauncher, sandboxSidFile } = await import('../src/infra/appcontainer.ts')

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
  expect(await prepareAppContainer(state, run, message => messages.push(message))).toBeUndefined()
  expect(existsSync(sandboxLauncher(state))).toBe(false)
  expect(existsSync(sandboxSidFile(state))).toBe(false)
  expect(messages.join('\n')).toContain('still not loopback-exempt')
})

it('stays off when the container cannot write the page scratch directory, rather than reading pages outside it', async () => {
  root = mkdtempSync(join(tmpdir(), 'dsh-appcontainer-'))
  const compiler = join(root, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  mkdirSync(dirname(compiler), { recursive: true })
  writeFileSync(compiler, '')
  process.env.SystemRoot = root
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.resetModules()
  const { prepareAppContainer, pageScratchDir, sandboxLauncher } = await import('../src/infra/appcontainer.ts')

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
  expect(await prepareAppContainer(state, run, message => messages.push(message))).toBeUndefined()
  expect(existsSync(sandboxLauncher(state))).toBe(false)
  expect(messages.join('\n')).toContain('page scratch directory is not writable')
})
